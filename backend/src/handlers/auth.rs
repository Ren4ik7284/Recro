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
    authenticate_email_verify_request, authenticate_request, build_auth_cookie_header,
    build_logout_cookie_header, create_pending_verification_token, create_session,
    delete_session, extract_token_from_headers, get_jwt_secret, hash_password,
    normalize_and_validate_email, password_hash_needs_upgrade, validate_password,
    validate_username, verify_dummy_password, verify_password, AuthConfigResponse, AuthResponse,
    EmailVerifyPrincipal, GoogleAuthRequest, LoginRequest, RegisterRequest, UpdateProfileRequest,
    UserInfo, VerificationRequiredResponse, VerifyEmailCodeRequest,
};
use crate::security::get_client_ip;
use crate::AppState;

fn is_unique_constraint_error(err: &sqlx::Error) -> bool {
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

fn db_error_code(err: &sqlx::Error) -> String {
    err.as_database_error()
        .and_then(|e| e.code())
        .map(|c| c.to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

fn parse_email_verified_flag(row: &sqlx::sqlite::SqliteRow) -> bool {
    row.try_get::<i64, _>("email_verified").unwrap_or(0) != 0
}

fn auth_response_with_cookie(token: String, user: UserInfo) -> Response {
    let cookie_header = build_auth_cookie_header(&token, 365 * 24 * 3600);
    let mut resp = Json(AuthResponse { token, user }).into_response();
    resp.headers_mut().insert(axum::http::header::SET_COOKIE, cookie_header);
    resp
}

fn verification_required_response(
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

async fn issue_verification_code_for_user(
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

fn mailer_config_or_503() -> Result<crate::email::MailerConfig, (StatusCode, Json<Value>)> {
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
    let mailer_cfg = mailer_config_or_503()?;
    register_impl(state, addr, headers, payload, Some(&mailer_cfg)).await
}

async fn register_impl(
    state: AppState,
    addr: SocketAddr,
    headers: HeaderMap,
    payload: RegisterRequest,
    mailer_cfg: Option<&crate::email::MailerConfig>,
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

    let raw_email = payload.email.as_deref().map(str::trim).unwrap_or("");
    if raw_email.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Укажите email для регистрации и подтверждения аккаунта" })),
        ));
    }
    let clean_email = normalize_and_validate_email(raw_email)
        .map_err(|err| (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))))?;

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

    if exists.is_some() || crate::turso::query_user_id_by_username(&clean_username).await.is_some() {
        return Err((
            StatusCode::CONFLICT,
            Json(json!({ "error": "Пользователь с таким логином уже существует" })),
        ));
    }

    let email_exists = sqlx::query(
        "SELECT id FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?)",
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

    if email_exists.is_some() || crate::turso::query_user_id_by_email(&clean_email).await.is_some() {
        return Err((
            StatusCode::CONFLICT,
            Json(json!({ "error": "Этот email уже используется другим аккаунтом" })),
        ));
    }

    // Preserve exact password bytes (do not trim whitespace) and wipe plaintext on drop.
    let password_raw = Zeroizing::new(payload.password.clone());
    let password_hash = tokio::task::spawn_blocking(move || hash_password(&password_raw))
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
        "INSERT INTO users (id, username, password_hash, email, email_verified, created_at) VALUES (?, ?, ?, ?, 0, ?)",
    )
    .bind(&user_id)
    .bind(&clean_username)
    .bind(&password_hash)
    .bind(&clean_email)
    .bind(now)
    .execute(&state.pool)
    .await
    .map_err(|err| {
        if is_unique_constraint_error(&err) {
            return (
                StatusCode::CONFLICT,
                Json(json!({ "error": "Пользователь с таким логином или email уже существует" })),
            );
        }
        eprintln!("Registration DB error code: {}", db_error_code(&err));
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Не удалось зарегистрировать пользователя" })),
        )
    })?;

    crate::turso::execute_write(
        "INSERT INTO users (id, username, password_hash, email, email_verified, created_at) VALUES (?, ?, ?, ?, 0, ?)",
        vec![
            crate::turso::TursoValue::text(&user_id),
            crate::turso::TursoValue::text(&clean_username),
            crate::turso::TursoValue::text(&password_hash),
            crate::turso::TursoValue::text(&clean_email),
            crate::turso::TursoValue::int(now),
        ],
    );

    let verification_token = create_pending_verification_token(&user_id, &clean_email).map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Не удалось создать токен подтверждения" })),
        )
    })?;

    let send_outcome = match mailer_cfg {
        Some(cfg) => issue_verification_code_for_user(&state, cfg, &user_id, &clean_username, &clean_email).await,
        None => Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Отправка писем временно не настроена на сервере".to_string(),
            None,
        )),
    };

    Ok(verification_required_response(
        verification_token,
        UserInfo {
            id: user_id,
            username: clean_username,
            email: Some(clean_email),
            email_verified: Some(false),
            avatar_url: None,
            banner_url: None,
            profile_tags: None,
        },
        send_outcome,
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
    // Preserve exact password bytes (do not trim whitespace).
    let password = payload.password.as_str();

    if login.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Введите имя пользователя или email" })),
        ));
    }

    if password.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Введите пароль" })),
        ));
    }

    let row = sqlx::query(
        "SELECT id, username, password_hash, email, email_verified, avatar_url, banner_url, profile_tags 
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

    let (user_id, db_username, password_hash, user_email, user_email_verified, user_avatar, user_banner, user_tags) = match row {
        Some(r) => {
            let uid: String = r.get("id");
            let uname: String = r.get("username");
            let phash: String = r.get("password_hash");
            let umail: Option<String> = r.get("email");
            let uverified = parse_email_verified_flag(&r);
            let uavatar: Option<String> = r.get("avatar_url");
            let ubanner: Option<String> = r.get("banner_url");
            let utags: Option<String> = r.get("profile_tags");
            (uid, uname, phash, umail, uverified, uavatar, ubanner, utags)
        }
        None => {
            // Если локальный SQLite не содержит пользователя, проверяем Turso cloud
            if let Some((cid, cname, cpass, cmail, cverified, cavatar, cbanner, ctags)) = crate::turso::query_user_for_login(login).await {
                let _ = sqlx::query(
                    "INSERT INTO users (id, username, password_hash, email, email_verified, avatar_url, banner_url, profile_tags, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(id) DO UPDATE SET
                       username = excluded.username,
                       password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
                       email = excluded.email,
                       email_verified = CASE WHEN excluded.email_verified != 0 THEN 1 ELSE users.email_verified END,
                       avatar_url = excluded.avatar_url,
                       banner_url = excluded.banner_url,
                       profile_tags = excluded.profile_tags"
                )
                .bind(&cid)
                .bind(&cname)
                .bind(&cpass)
                .bind(&cmail)
                .bind(if cverified { 1i64 } else { 0i64 })
                .bind(&cavatar)
                .bind(&cbanner)
                .bind(&ctags)
                .bind(chrono::Utc::now().timestamp())
                .execute(&state.pool)
                .await;

                (cid, cname, cpass, cmail, cverified, cavatar, cbanner, ctags)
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

    let should_upgrade_hash = !password_hash.trim().is_empty() && password_hash_needs_upgrade(&password_hash);
    let password_owned = Zeroizing::new(password.to_string());
    let hash_for_verify = password_hash.clone();
    let is_valid = if hash_for_verify.trim().is_empty() {
        let _ = tokio::task::spawn_blocking(verify_dummy_password).await;
        false
    } else {
        tokio::task::spawn_blocking(move || verify_password(&password_owned, &hash_for_verify))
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

    // Transparently migrate legacy bcrypt or weaker Argon2 hashes to Argon2id on successful login.
    if should_upgrade_hash {
        let password_for_rehash = Zeroizing::new(password.to_string());
        if let Ok(Ok(new_hash)) = tokio::task::spawn_blocking(move || hash_password(&password_for_rehash)).await {
            let update_res = sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?")
                .bind(&new_hash)
                .bind(&user_id)
                .execute(&state.pool)
                .await;

            if update_res.is_ok() {
                crate::turso::execute_write(
                    "UPDATE users SET password_hash = ? WHERE id = ?",
                    vec![
                        crate::turso::TursoValue::text(&new_hash),
                        crate::turso::TursoValue::text(&user_id),
                    ],
                );
            }
        }
    }

    {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        attempts.remove(&acct_ip_key);
    }

    // Block session issuance until an attached email address is verified.
    if let Some(ref email) = user_email {
        let normalized_email = email.trim().to_ascii_lowercase();
        if !normalized_email.is_empty() && !user_email_verified {
            let verification_token =
                create_pending_verification_token(&user_id, &normalized_email).map_err(|_| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": "Не удалось создать токен подтверждения" })),
                    )
                })?;

            let send_outcome = match crate::email::MailerConfig::from_env() {
                Ok(cfg) => {
                    issue_verification_code_for_user(
                        &state,
                        &cfg,
                        &user_id,
                        &db_username,
                        &normalized_email,
                    )
                    .await
                }
                Err(_) => Err((
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Отправка писем временно не настроена на сервере".to_string(),
                    None,
                )),
            };

            return Ok(verification_required_response(
                verification_token,
                UserInfo {
                    id: user_id,
                    username: db_username,
                    email: Some(normalized_email),
                    email_verified: Some(false),
                    avatar_url: user_avatar,
                    banner_url: user_banner,
                    profile_tags: user_tags,
                },
                send_outcome,
            ));
        }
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
            email_verified: user_email.as_ref().map(|_| user_email_verified),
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
        email_verification_enabled: crate::email::is_email_verification_configured(),
    })
}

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
                build_auth_cookie_header(&session_token, 365 * 24 * 3600),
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
            build_auth_cookie_header(&session_token, 365 * 24 * 3600),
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

fn parse_google_register_mode(mode: Option<&str>) -> Result<bool, (StatusCode, Json<Value>)> {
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

async fn create_google_user(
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

    let cookie_header = build_auth_cookie_header(&token, 365 * 24 * 3600);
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
                    return Err((
                        StatusCode::CONFLICT,
                        Json(json!({ "error": "Этот email уже привязан к другому Google-аккаунту" })),
                    ));
                }
            }

            // Prevent pre-hijacking: never auto-link a verified Google identity to an unverified manual email.
            let existing_email_verified = parse_email_verified_flag(&row);
            if existing_google_id.as_deref() != Some(google_id.as_str()) && !existing_email_verified {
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header::AUTHORIZATION;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    async fn make_test_state() -> AppState {
        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");

        sqlx::query(
            "CREATE TABLE users (
                id TEXT PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                google_id TEXT UNIQUE,
                email TEXT,
                email_verified INTEGER NOT NULL DEFAULT 0,
                avatar_url TEXT,
                banner_url TEXT,
                profile_tags TEXT,
                created_at INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE UNIQUE INDEX idx_users_email_unique_lower ON users(LOWER(email)) WHERE email IS NOT NULL AND TRIM(email) != ''",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE TABLE user_sessions (
                token TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                username TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE TABLE email_verification_codes (
                user_id TEXT PRIMARY KEY,
                email TEXT NOT NULL,
                code_hash TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_sent_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        let (sync_channel, _) = tokio::sync::broadcast::channel(16);
        AppState {
            pool,
            login_attempts: Arc::new(Mutex::new(HashMap::new())),
            endpoint_rate_limits: Arc::new(Mutex::new(HashMap::new())),
            heavy_process_semaphore: Arc::new(tokio::sync::Semaphore::new(2)),
            stream_semaphore: Arc::new(tokio::sync::Semaphore::new(2)),
            stream_cache: Arc::new(Mutex::new(HashMap::new())),
            active_transcodes: Arc::new(Mutex::new(std::collections::HashSet::new())),
            lyrics_cache: Arc::new(Mutex::new(HashMap::new())),
            search_cache: Arc::new(Mutex::new(HashMap::new())),
            cover_cache: Arc::new(Mutex::new(HashMap::new())),
            soundcloud: crate::soundcloud::SoundCloudClient::new(),
            sync_channel,
            http_client: reqwest::Client::new(),
        }
    }

    #[tokio::test]
    async fn test_register_with_email_and_duplicate_checks() {
        use axum::body::to_bytes;

        let state = make_test_state().await;
        let addr: SocketAddr = "127.0.0.1:12345".parse().unwrap();

        // Missing email is rejected
        let no_email = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "no_mail".to_string(),
                email: None,
                password: "password123".to_string(),
            },
            None,
        )
        .await;
        assert_eq!(no_email.unwrap_err().0, StatusCode::BAD_REQUEST);

        // Register with Gmail (mixed case + outer spaces normalized) returns verification_required without session
        let resp = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "alice_1".to_string(),
                email: Some("  Alice.Test@Gmail.COM ".to_string()),
                password: "  secret_pass  ".to_string(),
            },
            None,
        )
        .await
        .expect("registration should succeed");
        assert_eq!(resp.status(), StatusCode::OK);
        let set_cookie = resp
            .headers()
            .get(axum::http::header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(set_cookie.contains("Max-Age=0"), "register must not set an active auth cookie");
        let reg_bytes = to_bytes(resp.into_body(), 1024 * 64).await.unwrap();
        let reg_json: Value = serde_json::from_slice(&reg_bytes).unwrap();
        assert_eq!(reg_json["status"], "verification_required");
        assert!(reg_json.get("token").is_none());
        let pending_token = reg_json["verification_token"].as_str().unwrap().to_string();

        // Pending token must not authenticate regular protected endpoints
        let mut pending_headers = HeaderMap::new();
        pending_headers.insert(AUTHORIZATION, format!("Bearer {}", pending_token).parse().unwrap());
        assert!(authenticate_request(&state.pool, &pending_headers).await.is_err());

        // No session created in user_sessions before email verification
        let sessions_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_sessions")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(sessions_before, 0);

        // Verify hash in DB is Argon2id and NOT plaintext, email is lowercased and unverified
        let (alice_id, stored_hash, stored_email, stored_verified): (String, String, Option<String>, i64) =
            sqlx::query_as("SELECT id, password_hash, email, email_verified FROM users WHERE username = 'alice_1'")
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert!(stored_hash.starts_with("$argon2id$"));
        assert!(!stored_hash.contains("secret_pass"));
        assert_eq!(stored_email.as_deref(), Some("alice.test@gmail.com"));
        assert_eq!(stored_verified, 0);

        // Duplicate email (case-insensitive) -> 409 Conflict
        let dup = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "bob_2".to_string(),
                email: Some("ALICE.TEST@gmail.com".to_string()),
                password: "another_password".to_string(),
            },
            None,
        )
        .await;
        assert_eq!(dup.unwrap_err().0, StatusCode::CONFLICT);

        // Invalid email -> 400 Bad Request
        let bad_email = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "charlie_3".to_string(),
                email: Some("not-an-email".to_string()),
                password: "another_password".to_string(),
            },
            None,
        )
        .await;
        assert_eq!(bad_email.unwrap_err().0, StatusCode::BAD_REQUEST);

        // Login with trimmed password must FAIL (spaces are preserved!)
        let wrong_ws = login(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "alice.test@gmail.com".to_string(),
                password: "secret_pass".to_string(),
            }),
        )
        .await;
        assert_eq!(wrong_ws.unwrap_err().0, StatusCode::UNAUTHORIZED);

        // Login while unverified returns verification_required and still creates zero sessions
        let unverified_login = login(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "ALICE.TEST@gmail.com".to_string(),
                password: "  secret_pass  ".to_string(),
            }),
        )
        .await
        .unwrap();
        let ul_bytes = to_bytes(unverified_login.into_body(), 1024 * 64).await.unwrap();
        let ul_json: Value = serde_json::from_slice(&ul_bytes).unwrap();
        assert_eq!(ul_json["status"], "verification_required");
        assert!(ul_json.get("token").is_none());
        let sessions_still_zero: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_sessions")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(sessions_still_zero, 0);

        // Completing email verification with pending token issues a real session and cookie
        let now = chrono::Utc::now().timestamp();
        seed_verification_code(&state, &alice_id, "alice.test@gmail.com", "135790", now + 600, 0, now).await;
        let verified_resp = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            pending_headers,
            Json(VerifyEmailCodeRequest { code: "135790".to_string() }),
        )
        .await
        .unwrap();
        let verified_cookie = verified_resp
            .headers()
            .get(axum::http::header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(verified_cookie.contains("recro_auth_token=rs_"));
        let v_bytes = to_bytes(verified_resp.into_body(), 1024 * 64).await.unwrap();
        let v_json: Value = serde_json::from_slice(&v_bytes).unwrap();
        assert_eq!(v_json["status"], "verified");
        assert_eq!(v_json["email_verified"], true);
        assert!(v_json["token"].as_str().unwrap().starts_with("rs_"));

        // Login after verification issues a full session token
        let ok = login(
            State(state),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "ALICE.TEST@gmail.com".to_string(),
                password: "  secret_pass  ".to_string(),
            }),
        )
        .await
        .unwrap();
        let ok_bytes = to_bytes(ok.into_body(), 1024 * 64).await.unwrap();
        let ok_json: Value = serde_json::from_slice(&ok_bytes).unwrap();
        assert!(ok_json["token"].as_str().unwrap().starts_with("rs_"));
    }

    #[tokio::test]
    async fn test_login_transparently_migrates_legacy_bcrypt_to_argon2id() {
        use axum::body::to_bytes;

        let state = make_test_state().await;
        let addr: SocketAddr = "127.0.0.1:22222".parse().unwrap();
        let legacy_hash = bcrypt::hash("old_password_99", 4).unwrap();

        sqlx::query(
            "INSERT INTO users (id, username, password_hash, email, email_verified, created_at) VALUES (?, ?, ?, NULL, 0, ?)",
        )
        .bind("u-legacy")
        .bind("legacy_user")
        .bind(&legacy_hash)
        .bind(0i64)
        .execute(&state.pool)
        .await
        .unwrap();

        // Wrong password must NOT upgrade hash
        let bad = login(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "legacy_user".to_string(),
                password: "wrong".to_string(),
            }),
        )
        .await;
        assert_eq!(bad.unwrap_err().0, StatusCode::UNAUTHORIZED);
        let unchanged: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = 'u-legacy'")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(unchanged, legacy_hash);

        // Legacy username-only account (email IS NULL) logs in directly AND migrates hash to Argon2id
        let ok = login(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "legacy_user".to_string(),
                password: "old_password_99".to_string(),
            }),
        )
        .await
        .unwrap();
        let ok_bytes = to_bytes(ok.into_body(), 1024 * 64).await.unwrap();
        let ok_json: Value = serde_json::from_slice(&ok_bytes).unwrap();
        assert!(ok_json["token"].as_str().unwrap().starts_with("rs_"));

        let upgraded: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = 'u-legacy'")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert!(upgraded.starts_with("$argon2id$"));
        assert!(!password_hash_needs_upgrade(&upgraded));
        assert!(verify_password("old_password_99", &upgraded));
    }

    #[tokio::test]
    async fn test_update_profile_email_flow_and_verified_preservation() {
        let state = make_test_state().await;
        sqlx::query(
            "INSERT INTO users (id, username, password_hash, email, email_verified, created_at) VALUES (?, ?, ?, ?, 1, ?)",
        )
        .bind("u-1")
        .bind("verified_user")
        .bind(hash_password("pass_123456").unwrap())
        .bind("verified@gmail.com")
        .bind(0i64)
        .execute(&state.pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO users (id, username, password_hash, email, email_verified, created_at) VALUES (?, ?, ?, ?, 0, ?)",
        )
        .bind("u-2")
        .bind("other_user")
        .bind(hash_password("pass_654321").unwrap())
        .bind("other@gmail.com")
        .bind(0i64)
        .execute(&state.pool)
        .await
        .unwrap();

        let token = create_session(&state.pool, "u-1", "verified_user").await.unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, format!("Bearer {}", token).parse().unwrap());

        // Sending the same email keeps email_verified = 1
        let same = update_profile(
            State(state.clone()),
            headers.clone(),
            Json(UpdateProfileRequest {
                username: None,
                email: Some("VERIFIED@gmail.com".to_string()),
                avatar_url: None,
                banner_url: None,
                profile_tags: None,
            }),
        )
        .await
        .unwrap();
        assert_eq!(same.0.email_verified, Some(true));

        // Trying to steal u-2's email -> 409 Conflict
        let conflict = update_profile(
            State(state.clone()),
            headers.clone(),
            Json(UpdateProfileRequest {
                username: None,
                email: Some("other@gmail.com".to_string()),
                avatar_url: None,
                banner_url: None,
                profile_tags: None,
            }),
        )
        .await;
        assert_eq!(conflict.unwrap_err().0, StatusCode::CONFLICT);

        // Changing to a new email resets email_verified to 0
        let changed = update_profile(
            State(state.clone()),
            headers.clone(),
            Json(UpdateProfileRequest {
                username: None,
                email: Some("new_addr@gmail.com".to_string()),
                avatar_url: None,
                banner_url: None,
                profile_tags: None,
            }),
        )
        .await
        .unwrap();
        assert_eq!(changed.0.email.as_deref(), Some("new_addr@gmail.com"));
        assert_eq!(changed.0.email_verified, Some(false));

        // Clearing email sets NULL and clears email_verified
        let cleared = update_profile(
            State(state),
            headers,
            Json(UpdateProfileRequest {
                username: None,
                email: Some("   ".to_string()),
                avatar_url: None,
                banner_url: None,
                profile_tags: None,
            }),
        )
        .await
        .unwrap();
        assert_eq!(cleared.0.email, None);
        assert_eq!(cleared.0.email_verified, None);
    }

    async fn seed_user_with_session(
        state: &AppState,
        user_id: &str,
        username: &str,
        email: &str,
        verified: bool,
    ) -> HeaderMap {
        sqlx::query(
            "INSERT INTO users (id, username, password_hash, email, email_verified, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(username)
        .bind(hash_password("pass_123456").unwrap())
        .bind(email)
        .bind(if verified { 1i64 } else { 0i64 })
        .bind(0i64)
        .execute(&state.pool)
        .await
        .unwrap();
        let token = create_session(&state.pool, user_id, username).await.unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, format!("Bearer {}", token).parse().unwrap());
        headers
    }

    async fn seed_verification_code(
        state: &AppState,
        user_id: &str,
        email: &str,
        code: &str,
        expires_at: i64,
        attempts: i64,
        last_sent_at: i64,
    ) {
        let code_hash = crate::email::hash_verification_code(user_id, email, code, get_jwt_secret());
        sqlx::query(
            "INSERT OR REPLACE INTO email_verification_codes (user_id, email, code_hash, expires_at, attempts, last_sent_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(user_id)
        .bind(email)
        .bind(code_hash)
        .bind(expires_at)
        .bind(attempts)
        .bind(last_sent_at)
        .bind(last_sent_at)
        .execute(&state.pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn test_verify_email_code_happy_path_and_invalid_attempt_tracking() {
        let state = make_test_state().await;
        let addr: SocketAddr = "127.0.0.1:33333".parse().unwrap();
        let headers = seed_user_with_session(&state, "u-ev1", "ev_user", "ev@gmail.com", false).await;
        let now = chrono::Utc::now().timestamp();
        seed_verification_code(&state, "u-ev1", "ev@gmail.com", "654321", now + 600, 0, now).await;

        // Invalid format rejected without consuming an attempt
        let bad_fmt = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "12ab".to_string() }),
        )
        .await;
        assert_eq!(bad_fmt.unwrap_err().0, StatusCode::BAD_REQUEST);

        // Wrong code returns 400 and decrements attempts
        let wrong = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "111111".to_string() }),
        )
        .await;
        assert_eq!(wrong.as_ref().unwrap_err().0, StatusCode::BAD_REQUEST);
        assert_eq!(wrong.unwrap_err().1 .0["remaining_attempts"], 4);

        // Correct code succeeds, marks verified, and removes pending code
        let ok_resp = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "654321".to_string() }),
        )
        .await
        .unwrap();
        let ok_bytes = axum::body::to_bytes(ok_resp.into_body(), 1024 * 64).await.unwrap();
        let ok: Value = serde_json::from_slice(&ok_bytes).unwrap();
        assert_eq!(ok["email_verified"], true);

        let verified_flag: i64 = sqlx::query_scalar("SELECT email_verified FROM users WHERE id = 'u-ev1'")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(verified_flag, 1);

        let pending_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM email_verification_codes WHERE user_id = 'u-ev1'")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(pending_count, 0);
    }

    #[tokio::test]
    async fn test_verify_email_code_expiry_exhaustion_and_email_change() {
        let state = make_test_state().await;
        let addr: SocketAddr = "127.0.0.1:44444".parse().unwrap();
        let headers = seed_user_with_session(&state, "u-ev2", "ev_user2", "ev2@gmail.com", false).await;
        let now = chrono::Utc::now().timestamp();

        // Expired code is rejected and deleted
        seed_verification_code(&state, "u-ev2", "ev2@gmail.com", "123456", now - 5, 0, now - 605).await;
        let expired = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "123456".to_string() }),
        )
        .await;
        assert_eq!(expired.unwrap_err().0, StatusCode::BAD_REQUEST);

        // Exhausted last attempt deletes row and returns 429
        seed_verification_code(&state, "u-ev2", "ev2@gmail.com", "123456", now + 600, crate::email::MAX_VERIFY_ATTEMPTS - 1, now).await;
        let exhausted = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "000000".to_string() }),
        )
        .await;
        assert_eq!(exhausted.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);

        // Changing email via update_profile deletes pending verification code
        seed_verification_code(&state, "u-ev2", "ev2@gmail.com", "222222", now + 600, 0, now).await;
        let _ = update_profile(
            State(state.clone()),
            headers.clone(),
            Json(UpdateProfileRequest {
                username: None,
                email: Some("ev2-new@gmail.com".to_string()),
                avatar_url: None,
                banner_url: None,
                profile_tags: None,
            }),
        )
        .await
        .unwrap();

        let pending_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM email_verification_codes WHERE user_id = 'u-ev2'")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(pending_count, 0);

        // Unauthenticated call returns 401
        let unauth = verify_email_code(
            State(state),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(VerifyEmailCodeRequest { code: "222222".to_string() }),
        )
        .await;
        assert_eq!(unauth.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn test_parse_google_register_mode_validation() {
        assert_eq!(parse_google_register_mode(None).unwrap(), false);
        assert_eq!(parse_google_register_mode(Some("")).unwrap(), false);
        assert_eq!(parse_google_register_mode(Some("login")).unwrap(), false);
        assert_eq!(parse_google_register_mode(Some("LOGIN")).unwrap(), false);
        assert_eq!(parse_google_register_mode(Some("register")).unwrap(), true);
        assert_eq!(parse_google_register_mode(Some(" Register ")).unwrap(), true);
        assert_eq!(
            parse_google_register_mode(Some("admin")).unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test]
    async fn test_create_google_user_uniqueness_and_verified_email() {
        let state = make_test_state().await;
        let _ = seed_user_with_session(&state, "u-existing", "Alex", "existing@gmail.com", true).await;

        let resp = create_google_user(
            &state,
            "goog-sub-123".to_string(),
            Some("Alex".to_string()),
            Some("alex.new@gmail.com".to_string()),
            None,
        )
        .await
        .expect("google user creation should succeed");

        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 16 * 1024).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["is_new_user"], true);
        assert_eq!(json["user"]["username"], "Alex_1");
        assert_eq!(json["user"]["email"], "alex.new@gmail.com");
        assert_eq!(json["user"]["email_verified"], true);
        assert!(json["token"].as_str().unwrap_or("").starts_with("rs_"));
    }
}
