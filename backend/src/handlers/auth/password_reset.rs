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
    build_logout_cookie_header, delete_all_user_sessions, get_jwt_secret, hash_password,
    normalize_and_validate_email, validate_password, ForgotPasswordRequest, ResetPasswordRequest,
};
use crate::security::{check_rate_limit, get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

const GENERIC_FORGOT_MSG: &str =
    "Если аккаунт с таким email существует, мы отправили 6-значный код для сброса пароля.";
const GENERIC_INVALID_CODE_MSG: &str =
    "Неверный или просроченный код сброса пароля.";

fn email_rate_key(email: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"recro:pw-forgot-rl:v1:");
    hasher.update(email.trim().to_ascii_lowercase().as_bytes());
    hex::encode(&hasher.finalize()[..12])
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

    // Always return the same generic response to prevent email enumeration.
    let mailer_cfg = match crate::email::MailerConfig::from_env() {
        Ok(cfg) => cfg,
        Err(_) => {
            log_security_event("password_reset_mailer_unconfigured", &ip, &masked, "skipped");
            return Ok(Json(json!({
                "status": "ok",
                "cooldown_secs": crate::email::RESEND_COOLDOWN_SECS,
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
        let code = Zeroizing::new(crate::email::generate_verification_code());
        let code_hash = crate::email::hash_password_reset_code(
            &user_id,
            &user_email,
            &code,
            get_jwt_secret(),
        );
        let expires_at = now + crate::email::CODE_TTL_SECS;

        // Atomically enforce the 60s resend cooldown and reset attempts for the fresh code.
        let upsert_res = sqlx::query(
            r#"
            INSERT INTO password_reset_codes (user_id, email, code_hash, expires_at, attempts, last_sent_at, created_at)
            VALUES (?, ?, ?, ?, 0, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                email = excluded.email,
                code_hash = excluded.code_hash,
                expires_at = excluded.expires_at,
                attempts = 0,
                last_sent_at = excluded.last_sent_at,
                created_at = excluded.created_at
            WHERE LOWER(password_reset_codes.email) != LOWER(excluded.email)
               OR (excluded.last_sent_at - password_reset_codes.last_sent_at) >= ?
            "#,
        )
        .bind(&user_id)
        .bind(&user_email)
        .bind(&code_hash)
        .bind(expires_at)
        .bind(now)
        .bind(now)
        .bind(crate::email::RESEND_COOLDOWN_SECS)
        .execute(&state.pool)
        .await;

        match upsert_res {
            Ok(res) if res.rows_affected() > 0 => {
                if let Err(err) = crate::email::send_password_reset_code_email(
                    &mailer_cfg,
                    &user_email,
                    &username,
                    &code,
                )
                .await
                {
                    let _ = sqlx::query(
                        "DELETE FROM password_reset_codes WHERE user_id = ? AND code_hash = ?",
                    )
                    .bind(&user_id)
                    .bind(&code_hash)
                    .execute(&state.pool)
                    .await;
                    log_security_event(
                        "password_reset_email_failed",
                        &ip,
                        &masked,
                        &format!("{:?}", err),
                    );
                } else {
                    log_security_event("password_reset_code_sent", &ip, &masked, "ok");
                }
            }
            Ok(_) => {
                log_security_event("password_reset_cooldown_hit", &ip, &masked, "throttled");
            }
            Err(_) => {
                log_security_event("password_reset_db_error", &ip, &masked, "upsert_failed");
            }
        }
    } else {
        log_security_event("password_reset_requested_unknown", &ip, &masked, "ignored");
    }

    Ok(Json(json!({
        "status": "ok",
        "cooldown_secs": crate::email::RESEND_COOLDOWN_SECS,
        "expires_in_secs": crate::email::CODE_TTL_SECS,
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

    let clean_email = normalize_and_validate_email(&payload.email)
        .map_err(|err| (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))))?;
    let masked = mask_identifier(&clean_email);

    if check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("pw_reset_email:{}", email_rate_key(&clean_email)),
        10,
        900,
    )
    .is_err()
    {
        log_security_event("password_reset_confirm_rate_limited", &ip, &masked, "email_limit");
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Слишком много попыток сброса пароля. Подождите 15 минут." })),
        ));
    }

    let clean_code = crate::email::validate_code_format(&payload.code)
        .map_err(|err| (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))))?;

    if let Err(err) = validate_password(&payload.new_password) {
        return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": err }))));
    }

    if let Some(ref confirm) = payload.confirm_password {
        if confirm != &payload.new_password {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Пароли не совпадают" })),
            ));
        }
    }

    let user_row = sqlx::query(
        "SELECT id FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?) LIMIT 1",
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

    let Some(u) = user_row else {
        log_security_event("password_reset_invalid_code", &ip, &masked, "unknown_email");
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": GENERIC_INVALID_CODE_MSG })),
        ));
    };
    let user_id: String = u.get("id");

    let pending = sqlx::query(
        "SELECT email, code_hash, expires_at, attempts FROM password_reset_codes WHERE user_id = ?",
    )
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    let Some(pending_row) = pending else {
        log_security_event("password_reset_invalid_code", &ip, &masked, "no_pending_code");
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": GENERIC_INVALID_CODE_MSG })),
        ));
    };

    let row_email: String = pending_row.get("email");
    let code_hash: String = pending_row.get("code_hash");
    let expires_at: i64 = pending_row.get("expires_at");
    let attempts: i64 = pending_row.get("attempts");
    let now = chrono::Utc::now().timestamp();

    if !row_email.eq_ignore_ascii_case(&clean_email) || now >= expires_at {
        let _ = sqlx::query("DELETE FROM password_reset_codes WHERE user_id = ? AND code_hash = ?")
            .bind(&user_id)
            .bind(&code_hash)
            .execute(&state.pool)
            .await;
        log_security_event("password_reset_invalid_code", &ip, &masked, "expired_or_email_changed");
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Срок действия кода истёк. Запросите новый код." })),
        ));
    }

    if attempts >= crate::email::MAX_VERIFY_ATTEMPTS {
        let _ = sqlx::query("DELETE FROM password_reset_codes WHERE user_id = ? AND code_hash = ?")
            .bind(&user_id)
            .bind(&code_hash)
            .execute(&state.pool)
            .await;
        log_security_event("password_reset_invalid_code", &ip, &masked, "attempts_exhausted");
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Превышено количество попыток. Запросите новый код." })),
        ));
    }

    // Consume an attempt atomically before verifying to block concurrent brute-force races.
    let attempt_res = sqlx::query(
        "UPDATE password_reset_codes SET attempts = attempts + 1 WHERE user_id = ? AND code_hash = ? AND attempts < ?",
    )
    .bind(&user_id)
    .bind(&code_hash)
    .bind(crate::email::MAX_VERIFY_ATTEMPTS)
    .execute(&state.pool)
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    if attempt_res.rows_affected() == 0 {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Превышено количество попыток или код устарел. Запросите новый код." })),
        ));
    }

    if !crate::email::verify_password_reset_code_hash(
        &user_id,
        &clean_email,
        &clean_code,
        &code_hash,
        get_jwt_secret(),
    ) {
        let remaining = (crate::email::MAX_VERIFY_ATTEMPTS - (attempts + 1)).max(0);
        log_security_event(
            "password_reset_invalid_code",
            &ip,
            &masked,
            if remaining == 0 { "attempts_exhausted" } else { "wrong_code" },
        );
        if remaining == 0 {
            let _ = sqlx::query("DELETE FROM password_reset_codes WHERE user_id = ? AND code_hash = ?")
                .bind(&user_id)
                .bind(&code_hash)
                .execute(&state.pool)
                .await;
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": "Превышено количество попыток. Запросите новый код.",
                    "remaining_attempts": 0
                })),
            ));
        }
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": format!("Неверный код. Осталось попыток: {}", remaining),
                "remaining_attempts": remaining
            })),
        ));
    }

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

    let mut tx = state.pool.begin().await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    // Single-use guarantee: consume the exact code row inside the same transaction as updating the password.
    let del_res = sqlx::query("DELETE FROM password_reset_codes WHERE user_id = ? AND code_hash = ?")
        .bind(&user_id)
        .bind(&code_hash)
        .execute(&mut *tx)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    if del_res.rows_affected() == 0 {
        let _ = tx.rollback().await;
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": GENERIC_INVALID_CODE_MSG })),
        ));
    }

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

    // Revoke every active session immediately after password change.
    delete_all_user_sessions(&state.pool, &user_id).await;

    log_security_event("password_reset_completed", &ip, &masked, "all_sessions_revoked");

    let mut resp = Json(json!({
        "status": "ok",
        "message": "Пароль успешно изменён. Войдите с новым паролем."
    }))
    .into_response();
    resp.headers_mut().insert(
        axum::http::header::SET_COOKIE,
        build_logout_cookie_header(),
    );
    Ok(resp)
}
