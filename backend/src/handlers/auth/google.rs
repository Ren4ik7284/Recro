use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::auth::{
    build_auth_cookie_header, create_session, hash_password, GoogleAuthRequest,
    UserInfo,
};
use crate::security::{get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

use super::*;

#[derive(Debug, Deserialize)]
struct GoogleTokenInfo {
    iss: String,
    sub: String,
    aud: String,
    email: Option<String>,
    #[serde(default)]
    email_verified: Option<Value>,
    name: Option<String>,
    picture: Option<String>,
    exp: Option<Value>,
}

pub(super) fn parse_google_register_mode(mode: Option<&str>) -> Result<bool, (StatusCode, Json<Value>)> {
    match mode.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(false),
        Some(m) if m.eq_ignore_ascii_case("login") => Ok(false),
        Some(m) if m.eq_ignore_ascii_case("register") => Ok(true),
        Some(_) => Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Некорректный режим авторизации Google" })),
        )),
    }
}

fn sanitize_google_username_base(name: Option<&str>, email: Option<&str>, google_id: &str) -> String {
    let from_name = name
        .map(|n| {
            let cleaned: String = n
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
                .collect();
            let trimmed = cleaned.trim_matches('_');
            if trimmed.len() >= 3 {
                trimmed[..trimmed.len().min(20)].to_string()
            } else {
                String::new()
            }
        })
        .unwrap_or_default();

    if !from_name.is_empty() {
        return from_name;
    }

    if let Some(email) = email {
        let prefix = email.split('@').next().unwrap_or("user");
        let cleaned: String = prefix
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let trimmed = cleaned.trim_matches('_');
        if trimmed.len() >= 3 {
            return trimmed[..trimmed.len().min(20)].to_string();
        }
    }

    format!("user_{}", &google_id[..6.min(google_id.len())])
}

pub(super) async fn create_google_user(
    state: &AppState,
    google_id: String,
    name_opt: Option<String>,
    email_opt: Option<String>,
    avatar_opt: Option<String>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let base_name = sanitize_google_username_base(
        name_opt.as_deref(),
        email_opt.as_deref(),
        &google_id,
    );

    let mut chosen_username = base_name.clone();
    let mut counter = 1;
    loop {
        let exists = sqlx::query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)")
            .bind(&chosen_username)
            .fetch_optional(&state.pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка базы данных" }))))?;

        if exists.is_none() {
            break;
        }

        chosen_username = format!("{}_{}", &base_name[..base_name.len().min(16)], counter);
        counter += 1;
        if counter > 100 {
            chosen_username = format!("user_{}", &Uuid::new_v4().to_string()[..8]);
            break;
        }
    }

    let random_pass = Zeroizing::new(format!(
        "goog_{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    ));
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&random_pass))
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка хэширования" }))))?
        .map_err(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось сгенерировать хэш" })))
        })?;

    let user_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();
    let email_verified_int = if email_opt.is_some() { 1i64 } else { 0i64 };

    sqlx::query(
        "INSERT INTO users (id, username, password_hash, google_id, email, email_verified, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&user_id)
    .bind(&chosen_username)
    .bind(&password_hash)
    .bind(&google_id)
    .bind(&email_opt)
    .bind(email_verified_int)
    .bind(&avatar_opt)
    .bind(now)
    .execute(&state.pool)
    .await
    .map_err(|e| {
        if is_unique_constraint_error(&e) {
            return (StatusCode::CONFLICT, Json(json!({ "error": "Аккаунт с таким логином или email уже существует" })));
        }
        eprintln!("Google auth user creation DB error code: {}", db_error_code(&e));
        (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось создать аккаунт Google" })))
    })?;

    crate::turso::execute_write(
        "INSERT INTO users (id, username, password_hash, google_id, email, email_verified, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            crate::turso::TursoValue::text(&user_id),
            crate::turso::TursoValue::text(&chosen_username),
            crate::turso::TursoValue::text(&password_hash),
            crate::turso::TursoValue::text(&google_id),
            crate::turso::TursoValue::text_opt(email_opt.clone()),
            crate::turso::TursoValue::int(email_verified_int),
            crate::turso::TursoValue::text_opt(avatar_opt.clone()),
            crate::turso::TursoValue::int(now),
        ],
    );

    let token = create_session(&state.pool, &user_id, &chosen_username).await.map_err(|_| {
        (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось сгенерировать токен" })))
    })?;

    let cookie_header = build_auth_cookie_header(&token, crate::auth::SESSION_TTL_SECS);
    let mut resp = Json(json!({
        "token": token,
        "is_new_user": true,
        "user": UserInfo {
            id: user_id,
            username: chosen_username,
            email_verified: email_opt.as_ref().map(|_| true),
            email: email_opt,
            avatar_url: avatar_opt,
            banner_url: None,
            profile_tags: None,
        },
    }))
    .into_response();
    resp.headers_mut().insert(axum::http::header::SET_COOKIE, cookie_header);
    Ok(resp)
}

pub async fn google_login(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<GoogleAuthRequest>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let ip = get_client_ip(&headers, Some(addr));

    {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let window = Duration::from_secs(300);

        crate::security::prune_rate_limit_map(&mut attempts, now, window, 10_000);

        let ip_entry = attempts.entry(format!("g_ip:{}", ip)).or_insert((0, now));
        if now.duration_since(ip_entry.1) > window {
            *ip_entry = (1, now);
        } else {
            ip_entry.0 += 1;
            if ip_entry.0 > 20 {
                log_security_event("google_login_rate_limited", &ip, "google", "ip_limit");
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({ "error": "Слишком много попыток входа через Google. Подождите 5 минут." })),
                ));
            }
        }
    }

    let allow_register = parse_google_register_mode(payload.mode.as_deref())?;

    let expected_client_id = match std::env::var("GOOGLE_CLIENT_ID") {
        Ok(val) if !val.trim().is_empty() => val.trim().to_string(),
        _ => "248976454900-cs1ni5j4idhdgs5e8docklsruqlrio3v.apps.googleusercontent.com".to_string(),
    };

    let cred = payload.credential.trim();
    if cred.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Отсутствует Google токен (credential)" })),
        ));
    }

    let resp = state
        .http_client
        .post("https://oauth2.googleapis.com/tokeninfo")
        .header(axum::http::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(format!("id_token={}", urlencoding::encode(cred)))
        .send()
        .await
        .map_err(|e| {
            eprintln!("Google auth network error: {}", e.without_url());
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "Не удалось связаться с серверами Google для проверки подлинности" })),
            )
        })?;

    if !resp.status().is_success() {
        log_security_event("google_login_failed", &ip, "google", "invalid_id_token");
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Недействительный или просроченный токен Google" })),
        ));
    }

    let info: GoogleTokenInfo = resp.json().await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка обработки ответа Google" })),
        )
    })?;

    if info.iss != "https://accounts.google.com" && info.iss != "accounts.google.com" {
        log_security_event("google_login_failed", &ip, "google", "invalid_issuer");
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Неверный издатель токена Google (iss)" })),
        ));
    }

    if info.aud != expected_client_id {
        log_security_event("google_login_failed", &ip, "google", "invalid_audience");
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Токен выдан для другого Client ID" })),
        ));
    }

    let exp_timestamp = match &info.exp {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(s)) => s.parse::<i64>().ok(),
        _ => None,
    };
    let Some(exp) = exp_timestamp else {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Отсутствует срок действия токена Google" })),
        ));
    };
    if chrono::Utc::now().timestamp() >= exp {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Срок действия токена Google истёк" })),
        ));
    }

    let email_verified = match &info.email_verified {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.eq_ignore_ascii_case("true"),
        _ => false,
    };
    if !email_verified {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Email вашего Google-аккаунта не подтверждён" })),
        ));
    }

    let google_id = info.sub.trim().to_string();
    if google_id.is_empty() {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Отсутствует идентификатор Google-аккаунта" })),
        ));
    }
    let email_opt = info.email.as_ref().map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty());
    let avatar_opt = info.picture.as_ref().map(|p| p.trim().to_string()).filter(|p| !p.is_empty());

    let user_by_google = sqlx::query("SELECT id, username, email, email_verified, avatar_url, banner_url, profile_tags FROM users WHERE google_id = ?")
        .bind(&google_id)
        .fetch_optional(&state.pool)
        .await
        .map_err(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка базы данных" })))
        })?;

    if let Some(row) = user_by_google {
        let user_id: String = row.get("id");
        let username: String = row.get("username");
        let current_email: Option<String> = row.get("email");
        let current_verified = parse_email_verified_flag(&row);
        let current_avatar: Option<String> = row.get("avatar_url");
        let current_banner: Option<String> = row.get("banner_url");
        let current_tags: Option<String> = row.get("profile_tags");

        if (avatar_opt.is_some() && current_avatar != avatar_opt)
            || (email_opt.is_some() && (current_email != email_opt || !current_verified))
        {
            let _ = sqlx::query("UPDATE users SET avatar_url = COALESCE(?, avatar_url), email = COALESCE(?, email), email_verified = CASE WHEN ? IS NOT NULL THEN 1 ELSE email_verified END WHERE id = ?")
                .bind(&avatar_opt)
                .bind(&email_opt)
                .bind(&email_opt)
                .bind(&user_id)
                .execute(&state.pool)
                .await;

            crate::turso::execute_write(
                "UPDATE users SET avatar_url = COALESCE(?, avatar_url), email = COALESCE(?, email), email_verified = CASE WHEN ? IS NOT NULL THEN 1 ELSE email_verified END WHERE id = ?",
                vec![
                    crate::turso::TursoValue::text_opt(avatar_opt.clone()),
                    crate::turso::TursoValue::text_opt(email_opt.clone()),
                    crate::turso::TursoValue::text_opt(email_opt.clone()),
                    crate::turso::TursoValue::text(&user_id),
                ],
            );
        }

        let token = create_session(&state.pool, &user_id, &username).await.map_err(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка генерации токена" })))
        })?;

        let final_email = email_opt.or(current_email);
        let final_verified = final_email.as_ref().map(|_| true);

        return Ok(auth_response_with_cookie(
            token,
            UserInfo {
                id: user_id,
                username,
                email: final_email,
                email_verified: final_verified,
                avatar_url: avatar_opt.or(current_avatar),
                banner_url: current_banner,
                profile_tags: current_tags,
            },
        ));
    }

    if let Some(ref email) = email_opt {
        let user_by_email = sqlx::query("SELECT id, username, email, email_verified, avatar_url, banner_url, profile_tags, google_id FROM users WHERE LOWER(email) = LOWER(?)")
            .bind(email)
            .fetch_optional(&state.pool)
            .await
            .map_err(|_| {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка базы данных" })))
            })?;

        if let Some(row) = user_by_email {
            let existing_google_id: Option<String> = row.get("google_id");
            if let Some(ref gid) = existing_google_id {
                if gid != &google_id {
                    log_security_event("google_login_conflict", &ip, &mask_identifier(email), "different_google_id");
                    return Err((
                        StatusCode::CONFLICT,
                        Json(json!({ "error": "Этот email уже привязан к другому Google-аккаунту" })),
                    ));
                }
            }

            // Prevent pre-hijacking: never auto-link a verified Google identity to an unverified manual email.
            let existing_email_verified = parse_email_verified_flag(&row);
            if existing_google_id.as_deref() != Some(google_id.as_str()) && !existing_email_verified {
                log_security_event("google_login_conflict", &ip, &mask_identifier(email), "unverified_manual_account");
                return Err((
                    StatusCode::CONFLICT,
                    Json(json!({ "error": "Этот email уже указан в неподтверждённом аккаунте. Войдите по логину и паролю." })),
                ));
            }

            let user_id: String = row.get("id");
            let username: String = row.get("username");
            let current_avatar: Option<String> = row.get("avatar_url");
            let current_banner: Option<String> = row.get("banner_url");
            let current_tags: Option<String> = row.get("profile_tags");

            let _ = sqlx::query("UPDATE users SET google_id = ?, email_verified = 1, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?")
                .bind(&google_id)
                .bind(&avatar_opt)
                .bind(&user_id)
                .execute(&state.pool)
                .await;

            crate::turso::execute_write(
                "UPDATE users SET google_id = ?, email_verified = 1, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?",
                vec![
                    crate::turso::TursoValue::text(&google_id),
                    crate::turso::TursoValue::text_opt(avatar_opt.clone()),
                    crate::turso::TursoValue::text(&user_id),
                ],
            );

            let token = create_session(&state.pool, &user_id, &username).await.map_err(|_| {
                (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка генерации токена" })))
            })?;

            return Ok(auth_response_with_cookie(
                token,
                UserInfo {
                    id: user_id,
                    username,
                    email: Some(email.clone()),
                    email_verified: Some(true),
                    avatar_url: avatar_opt.or(current_avatar),
                    banner_url: current_banner,
                    profile_tags: current_tags,
                },
            ));
        }
    }

    if let Some((cid, cname, cmail, cverified, cavatar, existing_gid)) =
        crate::turso::query_user_by_google_or_email(&google_id, email_opt.as_deref()).await
    {
        if let Some(ref gid) = existing_gid {
            if gid != &google_id {
                return Err((
                    StatusCode::CONFLICT,
                    Json(json!({ "error": "Этот email уже привязан к другому Google-аккаунту" })),
                ));
            }
        }
        if existing_gid.as_deref() != Some(google_id.as_str()) && !cverified {
            return Err((
                StatusCode::CONFLICT,
                Json(json!({ "error": "Этот email уже указан в неподтверждённом аккаунте. Войдите по логину и паролю." })),
            ));
        }
        let _ = sqlx::query(
            "INSERT INTO users (id, username, password_hash, google_id, email, email_verified, avatar_url, created_at)
             VALUES (?, ?, '', ?, ?, 1, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               google_id = COALESCE(excluded.google_id, users.google_id),
               email = COALESCE(excluded.email, users.email),
               email_verified = 1,
               avatar_url = COALESCE(excluded.avatar_url, users.avatar_url)",
        )
        .bind(&cid)
        .bind(&cname)
        .bind(&google_id)
        .bind(&email_opt.clone().or(cmail.clone()))
        .bind(&avatar_opt.clone().or(cavatar.clone()))
        .bind(chrono::Utc::now().timestamp())
        .execute(&state.pool)
        .await;

        let token = create_session(&state.pool, &cid, &cname).await.map_err(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка генерации токена" })))
        })?;

        let final_email = email_opt.or(cmail);
        let final_verified = final_email.as_ref().map(|_| true);

        return Ok(auth_response_with_cookie(
            token,
            UserInfo {
                id: cid,
                username: cname,
                email: final_email,
                email_verified: final_verified,
                avatar_url: avatar_opt.or(cavatar),
                banner_url: None,
                profile_tags: None,
            },
        ));
    }

    if allow_register {
        return create_google_user(&state, google_id, info.name, email_opt, avatar_opt).await;
    }

    // On Login tab, never auto-create accounts for unknown Google users.
    Err((
        StatusCode::NOT_FOUND,
        Json(json!({
            "error": "Такого аккаунта ещё нет. Перейдите во вкладку «Регистрация» и нажмите Google ещё раз.",
            "code": "ACCOUNT_NOT_FOUND"
        })),
    ))
}

