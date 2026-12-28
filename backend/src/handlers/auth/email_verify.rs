use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use sqlx::Row;
use std::net::SocketAddr;

use crate::auth::{
    authenticate_email_verify_request, build_auth_cookie_header, create_session, get_jwt_secret,
    EmailVerifyPrincipal,
    UserInfo, VerifyEmailCodeRequest,
};
use crate::security::{get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

use super::*;

pub async fn send_email_verification_code(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let principal = authenticate_email_verify_request(&state.pool, &headers)
        .await
        .map_err(|(code, msg)| (code, Json(json!({ "error": msg }))))?;
    let (user_id, scoped_email) = match &principal {
        EmailVerifyPrincipal::Pending { user_id, email } => (user_id.clone(), Some(email.clone())),
        EmailVerifyPrincipal::Authenticated { user_id } => (user_id.clone(), None),
    };
    let ip = get_client_ip(&headers, Some(addr));

    crate::security::check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("email_send_ip:{}", ip),
        10,
        600,
    )
    .map_err(|code| {
        (
            code,
            Json(json!({ "error": "Слишком много запросов отправки кода. Подождите 10 минут." })),
        )
    })?;

    crate::security::check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("email_send_user:{}", user_id),
        5,
        600,
    )
    .map_err(|code| {
        (
            code,
            Json(json!({ "error": "Слишком много запросов отправки кода. Подождите 10 минут." })),
        )
    })?;

    let mailer_cfg = mailer_config_or_503()?;

    let row = sqlx::query("SELECT username, email, email_verified FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_optional(&state.pool)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    let (username, email_opt, email_verified) = match row {
        Some(r) => (
            r.get::<String, _>("username"),
            r.get::<Option<String>, _>("email"),
            parse_email_verified_flag(&r),
        ),
        None => {
            return Err((
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "Пользователь не найден" })),
            ));
        }
    };

    let Some(email) = email_opt
        .map(|e| e.trim().to_ascii_lowercase())
        .filter(|e| !e.is_empty())
    else {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Сначала укажите email в профиле" })),
        ));
    };

    if let Some(ref expected_email) = scoped_email {
        if !email.eq_ignore_ascii_case(expected_email) {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Email изменился. Войдите заново." })),
            ));
        }
    }

    if email_verified {
        return Ok(Json(json!({
            "status": "already_verified",
            "email_verified": true
        })));
    }

    match issue_verification_code_for_user(&state, &mailer_cfg, &user_id, &username, &email).await {
        Ok(cooldown_secs) => Ok(Json(json!({
            "status": "sent",
            "email": email,
            "expires_in_secs": crate::email::CODE_TTL_SECS,
            "cooldown_secs": cooldown_secs
        }))),
        Err((status, msg, retry_after)) => {
            let mut body = json!({ "error": msg });
            if let Some(secs) = retry_after {
                body["retry_after_secs"] = json!(secs);
            }
            Err((status, Json(body)))
        }
    }
}

pub async fn verify_email_code(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<VerifyEmailCodeRequest>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let principal = authenticate_email_verify_request(&state.pool, &headers)
        .await
        .map_err(|(code, msg)| (code, Json(json!({ "error": msg }))))?;
    let (user_id, scoped_email, is_pending_flow) = match &principal {
        EmailVerifyPrincipal::Pending { user_id, email } => (user_id.clone(), Some(email.clone()), true),
        EmailVerifyPrincipal::Authenticated { user_id } => (user_id.clone(), None, false),
    };
    let ip = get_client_ip(&headers, Some(addr));

    crate::security::check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("email_verify_ip:{}", ip),
        20,
        600,
    )
    .map_err(|code| {
        (
            code,
            Json(json!({ "error": "Слишком много попыток проверки. Подождите 10 минут." })),
        )
    })?;

    crate::security::check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("email_verify_user:{}", user_id),
        10,
        600,
    )
    .map_err(|code| {
        (
            code,
            Json(json!({ "error": "Слишком много попыток проверки. Подождите 10 минут." })),
        )
    })?;

    let clean_code = crate::email::validate_code_format(&payload.code)
        .map_err(|msg| (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))))?;

    let user_row = sqlx::query(
        "SELECT id, username, email, email_verified, avatar_url, banner_url, profile_tags FROM users WHERE id = ?",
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

    let Some(u) = user_row else {
        return Err((
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Пользователь не найден" })),
        ));
    };

    let id: String = u.get("id");
    let username: String = u.get("username");
    let email_opt: Option<String> = u.get("email");
    let already_verified = parse_email_verified_flag(&u);
    let avatar_url: Option<String> = u.get("avatar_url");
    let banner_url: Option<String> = u.get("banner_url");
    let profile_tags: Option<String> = u.get("profile_tags");

    let Some(email) = email_opt
        .map(|e| e.trim().to_ascii_lowercase())
        .filter(|e| !e.is_empty())
    else {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Сначала укажите email в профиле" })),
        ));
    };

    if let Some(ref expected_email) = scoped_email {
        if !email.eq_ignore_ascii_case(expected_email) {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Email изменился. Войдите заново." })),
            ));
        }
    }

    if already_verified {
        let user_info = UserInfo {
            id: id.clone(),
            username: username.clone(),
            email: Some(email),
            email_verified: Some(true),
            avatar_url,
            banner_url,
            profile_tags,
        };
        if is_pending_flow {
            let session_token = create_session(&state.pool, &id, &username).await.map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": "Не удалось сгенерировать токен авторизации" })),
                )
            })?;
            let mut resp = Json(json!({
                "status": "verified",
                "email_verified": true,
                "token": session_token,
                "user": user_info
            }))
            .into_response();
            resp.headers_mut().insert(
                axum::http::header::SET_COOKIE,
                build_auth_cookie_header(&session_token, crate::auth::SESSION_TTL_SECS),
            );
            return Ok(resp);
        }
        return Ok(Json(json!({
            "status": "verified",
            "email_verified": true,
            "user": user_info
        }))
        .into_response());
    }

    let pending = sqlx::query(
        "SELECT email, code_hash, expires_at, attempts FROM email_verification_codes WHERE user_id = ?",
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
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Код подтверждения не найден. Запросите новый код." })),
        ));
    };

    let row_email: String = pending_row.get("email");
    let code_hash: String = pending_row.get("code_hash");
    let expires_at: i64 = pending_row.get("expires_at");
    let attempts: i64 = pending_row.get("attempts");
    let now = chrono::Utc::now().timestamp();

    if !row_email.eq_ignore_ascii_case(&email) {
        let _ = sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ? AND code_hash = ?")
            .bind(&user_id)
            .bind(&code_hash)
            .execute(&state.pool)
            .await;
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Email изменился. Запросите новый код." })),
        ));
    }

    if now >= expires_at {
        let _ = sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ? AND code_hash = ?")
            .bind(&user_id)
            .bind(&code_hash)
            .execute(&state.pool)
            .await;
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Срок действия кода истёк. Запросите новый код." })),
        ));
    }

    if attempts >= crate::email::MAX_VERIFY_ATTEMPTS {
        let _ = sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ? AND code_hash = ?")
            .bind(&user_id)
            .bind(&code_hash)
            .execute(&state.pool)
            .await;
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Превышено количество попыток. Запросите новый код." })),
        ));
    }

    // Consume an attempt atomically before verifying to block concurrent brute-force races.
    let attempt_res = sqlx::query(
        "UPDATE email_verification_codes SET attempts = attempts + 1 WHERE user_id = ? AND code_hash = ? AND attempts < ?",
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

    if !crate::email::verify_code_hash(&user_id, &email, &clean_code, &code_hash, get_jwt_secret()) {
        let remaining = (crate::email::MAX_VERIFY_ATTEMPTS - (attempts + 1)).max(0);
        log_security_event(
            "email_verify_failed",
            &ip,
            &mask_identifier(&email),
            if remaining == 0 { "attempts_exhausted" } else { "wrong_code" },
        );
        if remaining == 0 {
            let _ = sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ? AND code_hash = ?")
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

    let mut tx = state.pool.begin().await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    let updated = sqlx::query("UPDATE users SET email_verified = 1 WHERE id = ? AND LOWER(email) = LOWER(?)")
        .bind(&user_id)
        .bind(&email)
        .execute(&mut *tx)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Не удалось обновить статус подтверждения" })),
            )
        })?;

    if updated.rows_affected() == 0 {
        let _ = tx.rollback().await;
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Email изменился. Запросите новый код." })),
        ));
    }

    sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ?")
        .bind(&user_id)
        .execute(&mut *tx)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    tx.commit().await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    crate::turso::execute_write(
        "UPDATE users SET email_verified = 1 WHERE id = ? AND LOWER(email) = LOWER(?)",
        vec![
            crate::turso::TursoValue::text(&user_id),
            crate::turso::TursoValue::text(&email),
        ],
    );

    let _ = state.sync_channel.send(format!("{}:profile_updated", user_id));

    let user_info = UserInfo {
        id: id.clone(),
        username: username.clone(),
        email: Some(email),
        email_verified: Some(true),
        avatar_url,
        banner_url,
        profile_tags,
    };

    if is_pending_flow {
        let session_token = create_session(&state.pool, &id, &username).await.map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Не удалось сгенерировать токен авторизации" })),
            )
        })?;
        let mut resp = Json(json!({
            "status": "verified",
            "email_verified": true,
            "token": session_token,
            "user": user_info
        }))
        .into_response();
        resp.headers_mut().insert(
            axum::http::header::SET_COOKIE,
            build_auth_cookie_header(&session_token, crate::auth::SESSION_TTL_SECS),
        );
        return Ok(resp);
    }

    Ok(Json(json!({
        "status": "verified",
        "email_verified": true,
        "user": user_info
    }))
    .into_response())
}

