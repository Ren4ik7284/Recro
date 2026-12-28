use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde_json::{json, Value};
use sqlx::Row;
use std::net::SocketAddr;

use crate::auth::{
    authenticate_request,
    normalize_and_validate_email,
    validate_username, AuthConfigResponse, UpdateProfileRequest,
    UserInfo,
};
use crate::security::{check_rate_limit, get_client_ip, is_safe_media_url};
use crate::AppState;

use super::*;

pub async fn get_me(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<UserInfo>, (StatusCode, Json<Value>)> {
    let ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("auth_me:{}", ip), 120, 60)
        .map_err(|code| (code, Json(json!({ "error": "Слишком много запросов" }))))?;
    let claims = authenticate_request(&state.pool, &headers).await.map_err(|(code, msg)| {
        (code, Json(json!({ "error": msg })))
    })?;

    let row = sqlx::query("SELECT id, username, email, email_verified, avatar_url, banner_url, profile_tags FROM users WHERE id = ?")
        .bind(&claims.sub)
        .fetch_optional(&state.pool)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    let (id, username, email, email_verified, avatar_url, banner_url, profile_tags) = match row {
        Some(r) => {
            let id: String = r.get("id");
            let username: String = r.get("username");
            let email: Option<String> = r.get("email");
            let email_verified = parse_email_verified_flag(&r);
            let avatar_url: Option<String> = r.get("avatar_url");
            let banner_url: Option<String> = r.get("banner_url");
            let profile_tags: Option<String> = r.get("profile_tags");
            (id, username, email, email_verified, avatar_url, banner_url, profile_tags)
        }
        None => {
            // Если в локальном SQLite на Render контейнере пользователь еще не появился, запрашиваем Turso напрямую
            if let Some((cid, cname, cmail, cverified, cavatar, cbanner, ctags)) = crate::turso::query_user_by_id(&claims.sub).await {
                // Кэшируем в локальный SQLite без затирания password_hash
                let _ = sqlx::query(
                    "INSERT INTO users (id, username, password_hash, email, email_verified, avatar_url, banner_url, profile_tags, created_at)
                     VALUES (?, ?, '', ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(id) DO UPDATE SET
                       username = excluded.username,
                       email = excluded.email,
                       email_verified = CASE WHEN excluded.email_verified != 0 THEN 1 ELSE users.email_verified END,
                       avatar_url = excluded.avatar_url,
                       banner_url = excluded.banner_url,
                       profile_tags = excluded.profile_tags"
                )
                .bind(&cid)
                .bind(&cname)
                .bind(&cmail)
                .bind(if cverified { 1i64 } else { 0i64 })
                .bind(&cavatar)
                .bind(&cbanner)
                .bind(&ctags)
                .bind(chrono::Utc::now().timestamp())
                .execute(&state.pool)
                .await;

                (cid, cname, cmail, cverified, cavatar, cbanner, ctags)
            } else {
                return Err((
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": "Пользователь не найден" })),
                ));
            }
        }
    };

    Ok(Json(UserInfo {
        id,
        username,
        email_verified: email.as_ref().map(|_| email_verified),
        email,
        avatar_url,
        banner_url,
        profile_tags,
    }))
}

pub async fn update_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<UpdateProfileRequest>,
) -> Result<Json<UserInfo>, (StatusCode, Json<Value>)> {
    let claims = authenticate_request(&state.pool, &headers).await.map_err(|(code, msg)| {
        (code, Json(json!({ "error": msg })))
    })?;

    let user_id = &claims.sub;
    crate::security::check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("profile_update:{}", user_id),
        20,
        60,
    )
    .map_err(|code| (code, Json(json!({ "error": "Слишком частые обновления профиля" }))))?;

    if let Some(ref new_name) = payload.username {
        let clean = new_name.trim();
        if clean.is_empty() {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": "Имя пользователя не может быть пустым" }))));
        }
        if let Err(e) = validate_username(clean) {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": e }))));
        }
        let exists = sqlx::query("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?")
            .bind(clean)
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка базы данных" }))))?;

        if exists.is_some() {
            return Err((StatusCode::CONFLICT, Json(json!({ "error": "Имя пользователя уже занято" }))));
        }
        if let Some(remote_id) = crate::turso::query_user_id_by_username(clean).await {
            if remote_id != *user_id {
                return Err((StatusCode::CONFLICT, Json(json!({ "error": "Имя пользователя уже занято" }))));
            }
        }

        sqlx::query("UPDATE users SET username = ? WHERE id = ?")
            .bind(clean)
            .bind(user_id)
            .execute(&state.pool)
            .await
            .map_err(|err| {
                if is_unique_constraint_error(&err) {
                    (StatusCode::CONFLICT, Json(json!({ "error": "Имя пользователя уже занято" })))
                } else {
                    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" })))
                }
            })?;

        crate::turso::execute_write(
            "UPDATE users SET username = ? WHERE id = ?",
            vec![
                crate::turso::TursoValue::text(clean),
                crate::turso::TursoValue::text(user_id),
            ],
        );
    }

    if let Some(ref raw_email) = payload.email {
        let trimmed = raw_email.trim();
        if trimmed.is_empty() {
            sqlx::query("UPDATE users SET email = NULL, email_verified = 0 WHERE id = ?")
                .bind(user_id)
                .execute(&state.pool)
                .await
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" }))))?;

            let _ = sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ?")
                .bind(user_id)
                .execute(&state.pool)
                .await;

            crate::turso::execute_write(
                "UPDATE users SET email = NULL, email_verified = 0 WHERE id = ?",
                vec![crate::turso::TursoValue::text(user_id)],
            );
        } else {
            let normalized = normalize_and_validate_email(trimmed)
                .map_err(|e| (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))))?;

            let current_email: Option<String> = sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
                .bind(user_id)
                .fetch_optional(&state.pool)
                .await
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка базы данных" }))))?
                .flatten();

            let unchanged = current_email
                .as_deref()
                .map(|c| c.eq_ignore_ascii_case(&normalized))
                .unwrap_or(false);

            if !unchanged {
                let exists = sqlx::query(
                    "SELECT id FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?) AND id != ?",
                )
                .bind(&normalized)
                .bind(user_id)
                .fetch_optional(&state.pool)
                .await
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка базы данных" }))))?;

                if exists.is_some() {
                    return Err((StatusCode::CONFLICT, Json(json!({ "error": "Этот email уже используется другим аккаунтом" }))));
                }
                if let Some(remote_id) = crate::turso::query_user_id_by_email(&normalized).await {
                    if remote_id != *user_id {
                        return Err((StatusCode::CONFLICT, Json(json!({ "error": "Этот email уже используется другим аккаунтом" }))));
                    }
                }

                sqlx::query("UPDATE users SET email = ?, email_verified = 0 WHERE id = ?")
                    .bind(&normalized)
                    .bind(user_id)
                    .execute(&state.pool)
                    .await
                    .map_err(|err| {
                        if is_unique_constraint_error(&err) {
                            (StatusCode::CONFLICT, Json(json!({ "error": "Этот email уже используется другим аккаунтом" })))
                        } else {
                            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" })))
                        }
                    })?;

                let _ = sqlx::query("DELETE FROM email_verification_codes WHERE user_id = ?")
                    .bind(user_id)
                    .execute(&state.pool)
                    .await;

                crate::turso::execute_write(
                    "UPDATE users SET email = ?, email_verified = 0 WHERE id = ?",
                    vec![
                        crate::turso::TursoValue::text(&normalized),
                        crate::turso::TursoValue::text(user_id),
                    ],
                );
            }
        }
    }

    let validate_profile_media_url = |raw: &str| -> Result<Option<String>, (StatusCode, Json<Value>)> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        if trimmed.len() > 2048 {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": "URL изображения слишком длинный" }))));
        }
        if !is_safe_media_url(trimmed, true) {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": "Недопустимый формат URL изображения" }))));
        }
        Ok(Some(trimmed.to_string()))
    };

    if let Some(ref new_avatar) = payload.avatar_url {
        let val = validate_profile_media_url(new_avatar)?;
        sqlx::query("UPDATE users SET avatar_url = ? WHERE id = ?")
            .bind(&val)
            .bind(user_id)
            .execute(&state.pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" }))))?;

        crate::turso::execute_write(
            "UPDATE users SET avatar_url = ? WHERE id = ?",
            vec![
                crate::turso::TursoValue::text_opt(val),
                crate::turso::TursoValue::text(user_id),
            ],
        );
    }

    if let Some(ref new_banner) = payload.banner_url {
        let val = validate_profile_media_url(new_banner)?;
        sqlx::query("UPDATE users SET banner_url = ? WHERE id = ?")
            .bind(&val)
            .bind(user_id)
            .execute(&state.pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" }))))?;

        crate::turso::execute_write(
            "UPDATE users SET banner_url = ? WHERE id = ?",
            vec![
                crate::turso::TursoValue::text_opt(val),
                crate::turso::TursoValue::text(user_id),
            ],
        );
    }

    if let Some(ref new_tags) = payload.profile_tags {
        let clean_tags = new_tags.trim();
        if clean_tags.chars().count() > 8192 {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": "Теги профиля слишком длинные (максимум 8192 символов)" }))));
        }
        let val = if clean_tags.is_empty() { None } else { Some(clean_tags.to_string()) };
        sqlx::query("UPDATE users SET profile_tags = ? WHERE id = ?")
            .bind(&val)
            .bind(user_id)
            .execute(&state.pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" }))))?;

        crate::turso::execute_write(
            "UPDATE users SET profile_tags = ? WHERE id = ?",
            vec![
                crate::turso::TursoValue::text_opt(val),
                crate::turso::TursoValue::text(user_id),
            ],
        );
    }

    let updated = sqlx::query("SELECT id, username, email, email_verified, avatar_url, banner_url, profile_tags FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось загрузить профиль" }))))?;

    let id: String = updated.get("id");
    let username: String = updated.get("username");
    let email: Option<String> = updated.get("email");
    let email_verified = parse_email_verified_flag(&updated);
    let avatar_url: Option<String> = updated.get("avatar_url");
    let banner_url: Option<String> = updated.get("banner_url");
    let profile_tags: Option<String> = updated.get("profile_tags");

    let _ = state.sync_channel.send(format!("{}:profile_updated", user_id));

    Ok(Json(UserInfo {
        id,
        username,
        email_verified: email.as_ref().map(|_| email_verified),
        email,
        avatar_url,
        banner_url,
        profile_tags,
    }))
}

pub async fn get_auth_config(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<AuthConfigResponse>, StatusCode> {
    let ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("auth_cfg:{}", ip), 60, 60)?;
    let client_id = std::env::var("GOOGLE_CLIENT_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| Some("248976454900-cs1ni5j4idhdgs5e8docklsruqlrio3v.apps.googleusercontent.com".to_string()));
    let enabled = client_id.is_some();
    Ok(Json(AuthConfigResponse {
        google_client_id: client_id,
        google_auth_enabled: enabled,
        email_verification_enabled: crate::email::is_email_verification_configured(),
    }))
}

