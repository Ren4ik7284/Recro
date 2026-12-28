mod email_verify;
mod google;
mod password_reset;
mod profile;
mod session;
#[cfg(test)]
mod tests;

pub use email_verify::{send_email_verification_code, verify_email_code};
pub use google::google_login;
pub use password_reset::{forgot_password, reset_password};
pub use profile::{get_auth_config, get_me, update_profile};
pub use session::{login, logout, register};

#[cfg(test)]
use google::{create_google_user, parse_google_register_mode};
#[cfg(test)]
use session::register_impl;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use sqlx::Row;

use crate::auth::{
    build_auth_cookie_header,
    build_logout_cookie_header, get_jwt_secret, AuthResponse,
    UserInfo, VerificationRequiredResponse,
};
use crate::AppState;


pub(super) fn is_unique_constraint_error(err: &sqlx::Error) -> bool {
    if let Some(db_err) = err.as_database_error() {
        if let Some(code) = db_err.code() {
            if code == "2067" || code == "1555" {
                return true;
            }
        }
        return db_err.message().contains("UNIQUE constraint failed");
    }
    false
}

pub(super) fn db_error_code(err: &sqlx::Error) -> String {
    err.as_database_error()
        .and_then(|e| e.code())
        .map(|c| c.to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

pub(super) fn parse_email_verified_flag(row: &sqlx::sqlite::SqliteRow) -> bool {
    row.try_get::<i64, _>("email_verified").unwrap_or(0) != 0
}

pub(super) fn auth_response_with_cookie(token: String, user: UserInfo) -> Response {
    let cookie_header = build_auth_cookie_header(&token, crate::auth::SESSION_TTL_SECS);
    let mut resp = Json(AuthResponse { token, user }).into_response();
    resp.headers_mut().insert(axum::http::header::SET_COOKIE, cookie_header);
    resp
}

pub(super) fn verification_required_response(
    verification_token: String,
    user: UserInfo,
    send_outcome: Result<i64, (StatusCode, String, Option<i64>)>,
) -> Response {
    let (code_sent, cooldown_secs, retry_after_secs, email_error) = match send_outcome {
        Ok(cooldown) => (true, Some(cooldown), None, None),
        Err((_status, msg, retry_after)) => (false, None, retry_after, Some(msg)),
    };
    let mut resp = Json(VerificationRequiredResponse {
        status: "verification_required",
        verification_token,
        user,
        code_sent,
        cooldown_secs,
        retry_after_secs,
        email_error,
    })
    .into_response();
    resp.headers_mut().insert(
        axum::http::header::SET_COOKIE,
        build_logout_cookie_header(),
    );
    resp
}

pub(super) async fn issue_verification_code_for_user(
    state: &AppState,
    mailer_cfg: &crate::email::MailerConfig,
    user_id: &str,
    username: &str,
    email: &str,
) -> Result<i64, (StatusCode, String, Option<i64>)> {
    let now = chrono::Utc::now().timestamp();
    let code = crate::email::generate_verification_code();
    let code_hash = crate::email::hash_verification_code(user_id, email, &code, get_jwt_secret());
    let expires_at = now + crate::email::CODE_TTL_SECS;

    // Atomically claim the send slot to prevent concurrent duplicate sends and enforce cooldown.
    let upsert_res = sqlx::query(
        r#"
        INSERT INTO email_verification_codes (user_id, email, code_hash, expires_at, attempts, last_sent_at, created_at)
        VALUES (?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
            email = excluded.email,
            code_hash = excluded.code_hash,
            expires_at = excluded.expires_at,
            attempts = 0,
            last_sent_at = excluded.last_sent_at,
            created_at = excluded.created_at
        WHERE LOWER(email_verification_codes.email) != LOWER(excluded.email)
           OR (excluded.last_sent_at - email_verification_codes.last_sent_at) >= ?
        "#,
    )
    .bind(user_id)
    .bind(email)
    .bind(&code_hash)
    .bind(expires_at)
    .bind(now)
    .bind(now)
    .bind(crate::email::RESEND_COOLDOWN_SECS)
    .execute(&state.pool)
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Ошибка сохранения кода подтверждения".to_string(),
            None,
        )
    })?;

    if upsert_res.rows_affected() == 0 {
        let last_sent: Option<i64> = sqlx::query_scalar(
            "SELECT last_sent_at FROM email_verification_codes WHERE user_id = ?",
        )
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
        let retry_after = last_sent
            .map(|t| (crate::email::RESEND_COOLDOWN_SECS - (now - t)).max(1))
            .unwrap_or(crate::email::RESEND_COOLDOWN_SECS);
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            format!("Подождите {} сек. перед повторной отправкой кода", retry_after),
            Some(retry_after),
        ));
    }

    if let Err(err) = crate::email::send_verification_email(mailer_cfg, email, username, &code).await
    {
        // Roll back only our own row so a failed upstream send doesn't trap the user in cooldown.
        let _ = sqlx::query(
            "DELETE FROM email_verification_codes WHERE user_id = ? AND code_hash = ?",
        )
        .bind(user_id)
        .bind(&code_hash)
        .execute(&state.pool)
        .await;

        let msg = match err {
            crate::email::EmailSendError::Unauthorized => {
                "Почтовый сервис отклонил API-ключ".to_string()
            }
            crate::email::EmailSendError::InvalidResponse => {
                "Почтовый сервис вернул некорректный ответ".to_string()
            }
            _ => "Не удалось отправить письмо с кодом. Попробуйте позже.".to_string(),
        };
        return Err((StatusCode::BAD_GATEWAY, msg, None));
    }

    Ok(crate::email::RESEND_COOLDOWN_SECS)
}

pub(super) fn mailer_config_or_503() -> Result<crate::email::MailerConfig, (StatusCode, Json<Value>)> {
    crate::email::MailerConfig::from_env().map_err(|err| {
        let msg = match err {
            crate::email::EmailSendError::InvalidFromAddress => {
                "Некорректный адрес отправителя на сервере"
            }
            _ => "Отправка писем временно не настроена на сервере",
        };
        (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": msg })))
    })
}

