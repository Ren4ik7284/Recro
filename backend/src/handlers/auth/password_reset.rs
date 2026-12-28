use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::net::SocketAddr;
use zeroize::Zeroizing;

use crate::auth::{
    build_logout_cookie_header, delete_all_user_sessions, hash_password,
    normalize_and_validate_email, validate_password, ForgotPasswordRequest, ResetPasswordRequest,
};
use crate::security::{check_rate_limit, get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

const GENERIC_FORGOT_MSG: &str =
    "Если аккаунт с таким email существует, мы отправили одноразовую ссылку для сброса пароля.";

fn email_rate_key(email: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"recro:pw-forgot-rl:v1:");
    hasher.update(email.trim().to_ascii_lowercase().as_bytes());
    hex::encode(&hasher.finalize()[..12])
}

fn resolve_reset_base_url() -> String {
    let configured = crate::config::get_base_url();
    if configured.starts_with("https://") || configured.starts_with("http://") {
        return configured.trim_end_matches('/').to_string();
    }
    if let Ok(origins) = std::env::var("ALLOWED_ORIGINS") {
        for origin in origins.split(',') {
            let trimmed = origin.trim().trim_end_matches('/');
            if trimmed.starts_with("https://") {
                return trimmed.to_string();
            }
        }
    }
    "https://recro-player.ru".to_string()
}

pub async fn forgot_password(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<ForgotPasswordRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let ip = get_client_ip(&headers, Some(addr));

    if check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("pw_forgot_ip:{}", ip),
        5,
        900,
    )
    .is_err()
    {
        log_security_event("password_reset_rate_limited", &ip, "anonymous", "ip_limit");
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Слишком много запросов на сброс пароля. Подождите 15 минут." })),
        ));
    }

    let clean_email = normalize_and_validate_email(&payload.email)
        .map_err(|err| (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))))?;
    let masked = mask_identifier(&clean_email);

    if check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("pw_forgot_email:{}", email_rate_key(&clean_email)),
        3,
        900,
    )
    .is_err()
    {
        log_security_event("password_reset_rate_limited", &ip, &masked, "email_limit");
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Слишком много запросов для этого email. Подождите 15 минут." })),
        ));
    }

    // Never reveal whether the account exists or whether email delivery succeeded.
    let mailer_cfg = match crate::email::MailerConfig::from_env() {
        Ok(cfg) => cfg,
        Err(_) => {
            log_security_event("password_reset_mailer_unconfigured", &ip, &masked, "skipped");
            return Ok(Json(json!({
                "status": "ok",
                "message": GENERIC_FORGOT_MSG
            })));
        }
    };

    let row = sqlx::query(
        "SELECT id, username, email FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?) LIMIT 1",
    )
    .bind(&clean_email)
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    let user_opt = match row {
        Some(r) => {
            let uid: String = r.get("id");
            let uname: String = r.get("username");
            let umail: String = r.get("email");
            Some((uid, uname, umail.trim().to_ascii_lowercase()))
        }
        None => {
            if let Some((cid, cname, cpass, cmail, cverified, cavatar, cbanner, ctags)) =
                crate::turso::query_user_for_login(&clean_email).await
            {
                if let Some(ref em) = cmail {
                    let _ = sqlx::query(
                        "INSERT INTO users (id, username, password_hash, email, email_verified, avatar_url, banner_url, profile_tags, created_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON CONFLICT(id) DO NOTHING",
                    )
                    .bind(&cid)
                    .bind(&cname)
                    .bind(&cpass)
                    .bind(em)
                    .bind(if cverified { 1i64 } else { 0i64 })
                    .bind(&cavatar)
                    .bind(&cbanner)
                    .bind(&ctags)
                    .bind(chrono::Utc::now().timestamp())
                    .execute(&state.pool)
                    .await;
                    Some((cid, cname, em.trim().to_ascii_lowercase()))
                } else {
                    None
                }
            } else {
                None
            }
        }
    };

    if let Some((user_id, username, user_email)) = user_opt {
        let now = chrono::Utc::now().timestamp();
        let expires_at = now + crate::email::PASSWORD_RESET_TTL_SECS;
        let raw_token = Zeroizing::new(crate::email::generate_password_reset_token());
        let token_hash = crate::email::hash_password_reset_token(&raw_token);

        let _ = sqlx::query("DELETE FROM password_reset_tokens WHERE user_id = ? OR expires_at <= ?")
            .bind(&user_id)
            .bind(now)
            .execute(&state.pool)
            .await;

        if sqlx::query(
            "INSERT INTO password_reset_tokens (token_hash, user_id, email, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
        )
        .bind(&token_hash)
        .bind(&user_id)
        .bind(&user_email)
        .bind(expires_at)
        .bind(now)
        .execute(&state.pool)
        .await
        .is_ok()
        {
            let reset_url = format!(
                "{}/?reset_token={}",
                resolve_reset_base_url(),
                urlencoding::encode(&raw_token)
            );
            if let Err(err) = crate::email::send_password_reset_email(
                &mailer_cfg,
                &user_email,
                &username,
                &reset_url,
            )
            .await
            {
                let _ = sqlx::query("DELETE FROM password_reset_tokens WHERE token_hash = ?")
                    .bind(&token_hash)
                    .execute(&state.pool)
                    .await;
                log_security_event(
                    "password_reset_email_failed",
                    &ip,
                    &masked,
                    &format!("{:?}", err),
                );
            } else {
                log_security_event("password_reset_requested", &ip, &masked, "link_sent");
            }
        }
    } else {
        log_security_event("password_reset_requested_unknown", &ip, &masked, "ignored");
    }

    Ok(Json(json!({
        "status": "ok",
        "message": GENERIC_FORGOT_MSG
    })))
}

pub async fn reset_password(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<ResetPasswordRequest>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let ip = get_client_ip(&headers, Some(addr));

    if check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("pw_reset_ip:{}", ip),
        10,
        900,
    )
    .is_err()
    {
        log_security_event("password_reset_confirm_rate_limited", &ip, "anonymous", "ip_limit");
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Слишком много попыток сброса пароля. Подождите 15 минут." })),
        ));
    }

    let clean_token = crate::email::validate_reset_token_format(&payload.token).map_err(|err| {
        log_security_event("password_reset_invalid_token", &ip, "anonymous", "bad_format");
        (StatusCode::BAD_REQUEST, Json(json!({ "error": err })))
    })?;

    if let Err(err) = validate_password(&payload.new_password) {
        return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": err }))));
    }

    let token_hash = crate::email::hash_password_reset_token(&clean_token);
    let now = chrono::Utc::now().timestamp();

    let mut tx = state.pool.begin().await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    // Atomically mark the token as used so concurrent requests cannot reuse the link.
    let consume_res = sqlx::query(
        "UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
    )
    .bind(now)
    .bind(&token_hash)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    if consume_res.rows_affected() == 0 {
        let _ = tx.rollback().await;
        log_security_event(
            "password_reset_invalid_token",
            &ip,
            "anonymous",
            "missing_used_or_expired",
        );
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Ссылка для сброса пароля недействительна, уже использована или истекла" })),
        ));
    }

    let row = sqlx::query("SELECT user_id, email FROM password_reset_tokens WHERE token_hash = ?")
        .bind(&token_hash)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    let user_id: String = row.get("user_id");
    let email: String = row.get("email");
    let masked = mask_identifier(&email);

    let password_raw = Zeroizing::new(payload.new_password.clone());
    let new_hash = tokio::task::spawn_blocking(move || hash_password(&password_raw))
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка хэширования пароля" })),
            )
        })?
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Не удалось захэшировать пароль" })),
            )
        })?;

    let updated = sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?")
        .bind(&new_hash)
        .bind(&user_id)
        .execute(&mut *tx)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Не удалось обновить пароль" })),
            )
        })?;

    if updated.rows_affected() == 0 {
        let _ = tx.rollback().await;
        return Err((
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Пользователь не найден" })),
        ));
    }

    let _ = sqlx::query("DELETE FROM password_reset_tokens WHERE user_id = ?")
        .bind(&user_id)
        .execute(&mut *tx)
        .await;

    tx.commit().await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    crate::turso::execute_write(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        vec![
            crate::turso::TursoValue::text(&new_hash),
            crate::turso::TursoValue::text(&user_id),
        ],
    );

    // Revoke every active session on password reset so stolen tokens stop working immediately.
    delete_all_user_sessions(&state.pool, &user_id).await;

    log_security_event("password_reset_completed", &ip, &masked, "all_sessions_revoked");

    let mut resp = Json(json!({
        "status": "ok",
        "message": "Пароль успешно изменён. Все активные сессии завершены — войдите с новым паролем."
    }))
    .into_response();
    resp.headers_mut().insert(
        axum::http::header::SET_COOKIE,
        build_logout_cookie_header(),
    );
    Ok(resp)
}
