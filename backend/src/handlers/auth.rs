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

use crate::auth::{
    authenticate_request, build_auth_cookie_header, build_logout_cookie_header, create_session,
    delete_session, extract_token_from_headers, hash_password, validate_password, validate_username,
    verify_dummy_password, verify_password, AuthConfigResponse, AuthResponse, GoogleAuthRequest,
    LoginRequest, RegisterRequest, UpdateProfileRequest, UserInfo,
};
use crate::security::get_client_ip;
use crate::AppState;

fn auth_response_with_cookie(token: String, user: UserInfo) -> Response {
    let cookie_header = build_auth_cookie_header(&token, 365 * 24 * 3600);
    let mut resp = Json(AuthResponse { token, user }).into_response();
    resp.headers_mut().insert(axum::http::header::SET_COOKIE, cookie_header);
    resp
}

pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    if let Some(token) = extract_token_from_headers(&headers) {
        delete_session(&state.pool, token).await;
    }
    let mut resp = Json(json!({ "status": "ok" })).into_response();
    resp.headers_mut().insert(axum::http::header::SET_COOKIE, build_logout_cookie_header());
    resp
}

pub async fn register(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<RegisterRequest>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let ip = get_client_ip(&headers, Some(addr));

    {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let window = Duration::from_secs(600);

        crate::security::prune_rate_limit_map(&mut attempts, now, window, 10_000);

        let reg_entry = attempts.entry(format!("reg:{}", ip)).or_insert((0, now));
        if now.duration_since(reg_entry.1) > window {
            *reg_entry = (1, now);
        } else {
            reg_entry.0 += 1;
            if reg_entry.0 > 5 {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({ "error": "Слишком много попыток регистрации. Подождите 10 минут." })),
                ));
            }
        }
    }

    if let Err(err) = validate_username(&payload.username) {
        return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": err }))));
    }
    let clean_username = payload.username.trim().to_string();

    if let Err(err) = validate_password(&payload.password) {
        return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": err }))));
    }

    let exists = sqlx::query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)")
        .bind(&clean_username)
        .fetch_optional(&state.pool)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    if exists.is_some() || crate::turso::query_user_for_login(&clean_username).await.is_some() {
        return Err((
            StatusCode::CONFLICT,
            Json(json!({ "error": "Пользователь с таким логином уже существует" })),
        ));
    }

    let password_clean = payload.password.trim().to_string();
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&password_clean))
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка хэширования" })),
            )
        })?
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Не удалось захэшировать пароль" })),
            )
        })?;

    let user_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();

    sqlx::query(
        "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(&user_id)
    .bind(&clean_username)
    .bind(&password_hash)
    .bind(now)
    .execute(&state.pool)
    .await
    .map_err(|err| {
        eprintln!("Registration DB error: {}", err);
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Не удалось зарегистрировать пользователя" })),
        )
    })?;

    crate::turso::execute_write(
        "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
        vec![
            crate::turso::TursoValue::text(&user_id),
            crate::turso::TursoValue::text(&clean_username),
            crate::turso::TursoValue::text(&password_hash),
            crate::turso::TursoValue::int(now),
        ],
    );

    let token = create_session(&state.pool, &user_id, &clean_username).await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Не удалось сгенерировать токен авторизации" })),
        )
    })?;

    Ok(auth_response_with_cookie(
        token,
        UserInfo {
            id: user_id,
            username: clean_username,
            email: None,
            avatar_url: None,
            banner_url: None,
            profile_tags: None,
        },
    ))
}

pub async fn login(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let clean_login = payload.login.trim().to_lowercase();
    let ip = get_client_ip(&headers, Some(addr));
    let acct_ip_key = format!("acct_ip:{}:{}", clean_login, ip);
    let ip_key = format!("ip:{}", ip);

    {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let window = Duration::from_secs(300);

        crate::security::prune_rate_limit_map(&mut attempts, now, window, 10_000);

        if !clean_login.is_empty() {
            if let Some(acct_entry) = attempts.get(&acct_ip_key) {
                if now.duration_since(acct_entry.1) <= window && acct_entry.0 >= 5 {
                    return Err((
                        StatusCode::TOO_MANY_REQUESTS,
                        Json(json!({ "error": "Слишком много неудачных попыток входа для этой связки логина и IP. Подождите 5 минут." })),
                    ));
                }
            }
        }

        if let Some(ip_entry) = attempts.get(&ip_key) {
            if now.duration_since(ip_entry.1) <= window && ip_entry.0 >= 20 {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({ "error": "Слишком много неудачных запросов с вашего IP. Подождите 5 минут." })),
                ));
            }
        }
    }

    let login = payload.login.trim();
    let password = payload.password.trim();

    if login.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Введите имя пользователя" })),
        ));
    }

    if password.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Введите пароль" })),
        ));
    }

    let row = sqlx::query(
        "SELECT id, username, password_hash, email, avatar_url, banner_url, profile_tags 
         FROM users 
         WHERE username = ? COLLATE NOCASE 
            OR LOWER(username) = LOWER(?) 
            OR (email IS NOT NULL AND (email = ? COLLATE NOCASE OR LOWER(email) = LOWER(?)))"
    )
    .bind(login)
    .bind(login)
    .bind(login)
    .bind(login)
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Ошибка базы данных" })),
        )
    })?;

    let record_attempt = || {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let window = Duration::from_secs(300);
        crate::security::prune_rate_limit_map(&mut attempts, now, window, 10_000);

        if !clean_login.is_empty() {
            let entry = attempts.entry(acct_ip_key.clone()).or_insert((0, now));
            if now.duration_since(entry.1) > window {
                *entry = (1, now);
            } else {
                entry.0 += 1;
            }
        }

        let ip_entry = attempts.entry(ip_key.clone()).or_insert((0, now));
        if now.duration_since(ip_entry.1) > window {
            *ip_entry = (1, now);
        } else {
            ip_entry.0 += 1;
        }
    };

    let (user_id, db_username, password_hash, user_email, user_avatar, user_banner, user_tags) = match row {
        Some(r) => {
            let uid: String = r.get("id");
            let uname: String = r.get("username");
            let phash: String = r.get("password_hash");
            let umail: Option<String> = r.get("email");
            let uavatar: Option<String> = r.get("avatar_url");
            let ubanner: Option<String> = r.get("banner_url");
            let utags: Option<String> = r.get("profile_tags");
            (uid, uname, phash, umail, uavatar, ubanner, utags)
        }
        None => {
            // Если локальный SQLite не содержит пользователя, проверяем Turso cloud
            if let Some((cid, cname, cpass, cmail, cavatar, cbanner, ctags)) = crate::turso::query_user_for_login(login).await {
                let _ = sqlx::query(
                    "INSERT INTO users (id, username, password_hash, email, avatar_url, banner_url, profile_tags, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(id) DO UPDATE SET
                       username = excluded.username,
                       password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
                       email = excluded.email,
                       avatar_url = excluded.avatar_url,
                       banner_url = excluded.banner_url,
                       profile_tags = excluded.profile_tags"
                )
                .bind(&cid)
                .bind(&cname)
                .bind(&cpass)
                .bind(&cmail)
                .bind(&cavatar)
                .bind(&cbanner)
                .bind(&ctags)
                .bind(chrono::Utc::now().timestamp())
                .execute(&state.pool)
                .await;

                (cid, cname, cpass, cmail, cavatar, cbanner, ctags)
            } else {
                record_attempt();
                let _ = tokio::task::spawn_blocking(|| {
                    verify_dummy_password();
                })
                .await;
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "error": "Неверный логин или пароль" })),
                ));
            }
        }
    };

    let password_owned = password.to_string();
    let is_valid = if password_hash.trim().is_empty() {
        let _ = tokio::task::spawn_blocking(verify_dummy_password).await;
        false
    } else {
        tokio::task::spawn_blocking(move || verify_password(&password_owned, &password_hash))
            .await
            .unwrap_or(false)
    };

    if !is_valid {
        record_attempt();
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Неверный логин или пароль" })),
        ));
    }

    {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        attempts.remove(&acct_ip_key);
    }

    let token = create_session(&state.pool, &user_id, &db_username).await.map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Не удалось сгенерировать токен авторизации" })),
        )
    })?;

    Ok(auth_response_with_cookie(
        token,
        UserInfo {
            id: user_id,
            username: db_username,
            email: user_email,
            avatar_url: user_avatar,
            banner_url: user_banner,
            profile_tags: user_tags,
        },
    ))
}

pub async fn get_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<UserInfo>, (StatusCode, Json<Value>)> {
    let claims = authenticate_request(&state.pool, &headers).await.map_err(|(code, msg)| {
        (code, Json(json!({ "error": msg })))
    })?;

    let row = sqlx::query("SELECT id, username, email, avatar_url, banner_url, profile_tags FROM users WHERE id = ?")
        .bind(&claims.sub)
        .fetch_optional(&state.pool)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Ошибка базы данных" })),
            )
        })?;

    let (id, username, email, avatar_url, banner_url, profile_tags) = match row {
        Some(r) => {
            let id: String = r.get("id");
            let username: String = r.get("username");
            let email: Option<String> = r.get("email");
            let avatar_url: Option<String> = r.get("avatar_url");
            let banner_url: Option<String> = r.get("banner_url");
            let profile_tags: Option<String> = r.get("profile_tags");
            (id, username, email, avatar_url, banner_url, profile_tags)
        }
        None => {
            // Если в локальном SQLite на Render контейнере пользователь еще не появился, запрашиваем Turso напрямую
            if let Some((cid, cname, cmail, cavatar, cbanner, ctags)) = crate::turso::query_user_by_id(&claims.sub).await {
                // Кэшируем в локальный SQLite без затирания password_hash
                let _ = sqlx::query(
                    "INSERT INTO users (id, username, password_hash, email, avatar_url, banner_url, profile_tags, created_at)
                     VALUES (?, ?, '', ?, ?, ?, ?, ?)
                     ON CONFLICT(id) DO UPDATE SET
                       username = excluded.username,
                       email = excluded.email,
                       avatar_url = excluded.avatar_url,
                       banner_url = excluded.banner_url,
                       profile_tags = excluded.profile_tags"
                )
                .bind(&cid)
                .bind(&cname)
                .bind(&cmail)
                .bind(&cavatar)
                .bind(&cbanner)
                .bind(&ctags)
                .bind(chrono::Utc::now().timestamp())
                .execute(&state.pool)
                .await;

                (cid, cname, cmail, cavatar, cbanner, ctags)
            } else {
                return Err((
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": "Пользователь не найден" })),
                ));
            }
        }
    };

    Ok(Json(UserInfo { id, username, email, avatar_url, banner_url, profile_tags }))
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

        sqlx::query("UPDATE users SET username = ? WHERE id = ?")
            .bind(clean)
            .bind(user_id)
            .execute(&state.pool)
            .await
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка сохранения профиля" }))))?;

        crate::turso::execute_write(
            "UPDATE users SET username = ? WHERE id = ?",
            vec![
                crate::turso::TursoValue::text(clean),
                crate::turso::TursoValue::text(user_id),
            ],
        );
    }

    let validate_profile_media_url = |raw: &str| -> Result<Option<String>, (StatusCode, Json<Value>)> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        if trimmed.len() > 2048 {
            return Err((StatusCode::BAD_REQUEST, Json(json!({ "error": "URL изображения слишком длинный" }))));
        }
        let lower = trimmed.to_ascii_lowercase();
        let valid_scheme = lower.starts_with("https://")
            || lower.starts_with("http://")
            || lower.starts_with('/')
            || lower.starts_with("data:image/png;base64,")
            || lower.starts_with("data:image/jpeg;base64,")
            || lower.starts_with("data:image/jpg;base64,")
            || lower.starts_with("data:image/webp;base64,")
            || lower.starts_with("data:image/gif;base64,");
        if !valid_scheme {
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

    let updated = sqlx::query("SELECT id, username, email, avatar_url, banner_url, profile_tags FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось загрузить профиль" }))))?;

    let id: String = updated.get("id");
    let username: String = updated.get("username");
    let email: Option<String> = updated.get("email");
    let avatar_url: Option<String> = updated.get("avatar_url");
    let banner_url: Option<String> = updated.get("banner_url");
    let profile_tags: Option<String> = updated.get("profile_tags");

    let _ = state.sync_channel.send(format!("{}:profile_updated", user_id));

    Ok(Json(UserInfo { id, username, email, avatar_url, banner_url, profile_tags }))
}

pub async fn get_auth_config() -> Json<AuthConfigResponse> {
    let client_id = std::env::var("GOOGLE_CLIENT_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| Some("248976454900-cs1ni5j4idhdgs5e8docklsruqlrio3v.apps.googleusercontent.com".to_string()));
    let enabled = client_id.is_some();
    Json(AuthConfigResponse {
        google_client_id: client_id,
        google_auth_enabled: enabled,
    })
}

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
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({ "error": "Слишком много попыток входа через Google. Подождите 5 минут." })),
                ));
            }
        }
    }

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
        .get("https://oauth2.googleapis.com/tokeninfo")
        .query(&[("id_token", cred)])
        .send()
        .await
        .map_err(|e| {
            eprintln!("Google auth network error: {}", e);
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "Не удалось связаться с серверами Google для проверки подлинности" })),
            )
        })?;

    if !resp.status().is_success() {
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
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Неверный издатель токена Google (iss)" })),
        ));
    }

    if info.aud != expected_client_id {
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

    let user_by_google = sqlx::query("SELECT id, username, email, avatar_url FROM users WHERE google_id = ?")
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
        let current_avatar: Option<String> = row.get("avatar_url");

        if (avatar_opt.is_some() && current_avatar != avatar_opt) || (email_opt.is_some() && current_email != email_opt) {
            let _ = sqlx::query("UPDATE users SET avatar_url = COALESCE(?, avatar_url), email = COALESCE(?, email) WHERE id = ?")
                .bind(&avatar_opt)
                .bind(&email_opt)
                .bind(&user_id)
                .execute(&state.pool)
                .await;

            crate::turso::execute_write(
                "UPDATE users SET avatar_url = COALESCE(?, avatar_url), email = COALESCE(?, email) WHERE id = ?",
                vec![
                    crate::turso::TursoValue::text_opt(avatar_opt.clone()),
                    crate::turso::TursoValue::text_opt(email_opt.clone()),
                    crate::turso::TursoValue::text(&user_id),
                ],
            );
        }

        let token = create_session(&state.pool, &user_id, &username).await.map_err(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка генерации токена" })))
        })?;

        return Ok(auth_response_with_cookie(
            token,
            UserInfo {
                id: user_id,
                username,
                email: email_opt.or(current_email),
                avatar_url: avatar_opt.or(current_avatar),
                banner_url: None,
                profile_tags: None,
            },
        ));
    }

    if let Some(ref email) = email_opt {
        let user_by_email = sqlx::query("SELECT id, username, email, avatar_url, google_id FROM users WHERE LOWER(email) = LOWER(?)")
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
                    return Err((
                        StatusCode::CONFLICT,
                        Json(json!({ "error": "Этот email уже привязан к другому Google-аккаунту" })),
                    ));
                }
            }

            let user_id: String = row.get("id");
            let username: String = row.get("username");
            let current_avatar: Option<String> = row.get("avatar_url");

            let _ = sqlx::query("UPDATE users SET google_id = ?, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?")
                .bind(&google_id)
                .bind(&avatar_opt)
                .bind(&user_id)
                .execute(&state.pool)
                .await;

            crate::turso::execute_write(
                "UPDATE users SET google_id = ?, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?",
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
                    avatar_url: avatar_opt.or(current_avatar),
                    banner_url: None,
                    profile_tags: None,
                },
            ));
        }
    }

    if let Some((cid, cname, cmail, cavatar, existing_gid)) =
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
        let _ = sqlx::query(
            "INSERT INTO users (id, username, password_hash, google_id, email, avatar_url, created_at)
             VALUES (?, ?, '', ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               google_id = COALESCE(excluded.google_id, users.google_id),
               email = COALESCE(excluded.email, users.email),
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

        return Ok(auth_response_with_cookie(
            token,
            UserInfo {
                id: cid,
                username: cname,
                email: email_opt.or(cmail),
                avatar_url: avatar_opt.or(cavatar),
                banner_url: None,
                profile_tags: None,
            },
        ));
    }

    let base_name = if let Some(ref name) = info.name {
        let cleaned: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let trimmed = cleaned.trim_matches('_');
        if trimmed.len() >= 3 {
            trimmed[..trimmed.len().min(20)].to_string()
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    let base_name = if base_name.is_empty() {
        if let Some(ref email) = email_opt {
            let prefix = email.split('@').next().unwrap_or("user");
            let cleaned: String = prefix
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
                .collect();
            let trimmed = cleaned.trim_matches('_');
            if trimmed.len() >= 3 {
                trimmed[..trimmed.len().min(20)].to_string()
            } else {
                format!("user_{}", &google_id[..6.min(google_id.len())])
            }
        } else {
            format!("user_{}", &google_id[..6.min(google_id.len())])
        }
    } else {
        base_name
    };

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

    let random_pass = format!("goog_{}_{}", Uuid::new_v4(), fastrand::u64(..));
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&random_pass))
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Ошибка хэширования" }))))?
        .map_err(|_| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось сгенерировать хэш" })))
        })?;

    let user_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();

    sqlx::query(
        "INSERT INTO users (id, username, password_hash, google_id, email, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&user_id)
    .bind(&chosen_username)
    .bind(&password_hash)
    .bind(&google_id)
    .bind(&email_opt)
    .bind(&avatar_opt)
    .bind(now)
    .execute(&state.pool)
    .await
    .map_err(|e| {
        eprintln!("Google auth user creation error: {}", e);
        (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось создать аккаунт Google" })))
    })?;

    crate::turso::execute_write(
        "INSERT INTO users (id, username, password_hash, google_id, email, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        vec![
            crate::turso::TursoValue::text(&user_id),
            crate::turso::TursoValue::text(&chosen_username),
            crate::turso::TursoValue::text(&password_hash),
            crate::turso::TursoValue::text(&google_id),
            crate::turso::TursoValue::text_opt(email_opt.clone()),
            crate::turso::TursoValue::text_opt(avatar_opt.clone()),
            crate::turso::TursoValue::int(now),
        ],
    );

    let token = create_session(&state.pool, &user_id, &chosen_username).await.map_err(|_| {
        (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Не удалось сгенерировать токен" })))
    })?;

    Ok(auth_response_with_cookie(
        token,
        UserInfo {
            id: user_id,
            username: chosen_username,
            email: email_opt,
            avatar_url: avatar_opt,
            banner_url: None,
            profile_tags: None,
        },
    ))
}
