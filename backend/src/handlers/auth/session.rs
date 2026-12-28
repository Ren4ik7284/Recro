use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use sqlx::Row;
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::auth::{
    build_logout_cookie_header, create_pending_verification_token, create_session,
    delete_session, extract_token_from_headers, hash_password,
    normalize_and_validate_email, password_hash_needs_upgrade, validate_password,
    validate_username, verify_dummy_password, verify_password, LoginRequest, RegisterRequest,
    UserInfo,
};
use crate::security::{check_rate_limit, get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

use super::*;

pub async fn logout(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let ip = get_client_ip(&headers, Some(addr));
    let _ = check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("logout:{}", ip),
        30,
        60,
    );
    if let Some(token) = extract_token_from_headers(&headers) {
        delete_session(&state.pool, token).await;
        log_security_event("logout", &ip, "session", "revoked");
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

pub(super) async fn register_impl(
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
                log_security_event("register_rate_limited", &ip, &mask_identifier(&payload.username), "ip_limit");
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
    let masked_login = mask_identifier(&clean_login);
    let ip = get_client_ip(&headers, Some(addr));
    let acct_ip_key = format!("acct_ip:{}:{}", clean_login, ip);
    let acct_key = format!("acct:{}", clean_login);
    let ip_key = format!("ip:{}", ip);
    let mut had_recent_failures = false;

    {
        let mut attempts = state.login_attempts.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let window = Duration::from_secs(300);
        let acct_window = Duration::from_secs(900);

        crate::security::prune_rate_limit_map(&mut attempts, now, acct_window, 10_000);

        if !clean_login.is_empty() {
            if let Some(acct_entry) = attempts.get(&acct_ip_key) {
                if now.duration_since(acct_entry.1) <= window {
                    had_recent_failures = acct_entry.0 > 0;
                    if acct_entry.0 >= 5 {
                        log_security_event("login_blocked_brute_force", &ip, &masked_login, "acct_ip_lockout");
                        return Err((
                            StatusCode::TOO_MANY_REQUESTS,
                            Json(json!({ "error": "Слишком много неудачных попыток входа для этой связки логина и IP. Подождите 5 минут." })),
                        ));
                    }
                }
            }
            if let Some(global_acct_entry) = attempts.get(&acct_key) {
                if now.duration_since(global_acct_entry.1) <= acct_window {
                    if global_acct_entry.0 > 0 {
                        had_recent_failures = true;
                    }
                    if global_acct_entry.0 >= 25 {
                        log_security_event("login_blocked_brute_force", &ip, &masked_login, "acct_distributed_lockout");
                        return Err((
                            StatusCode::TOO_MANY_REQUESTS,
                            Json(json!({ "error": "Слишком много неудачных попыток входа в этот аккаунт. Подождите 15 минут." })),
                        ));
                    }
                }
            }
        }

        if let Some(ip_entry) = attempts.get(&ip_key) {
            if now.duration_since(ip_entry.1) <= window && ip_entry.0 >= 20 {
                log_security_event("login_blocked_brute_force", &ip, &masked_login, "ip_lockout");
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
        let acct_window = Duration::from_secs(900);
        crate::security::prune_rate_limit_map(&mut attempts, now, acct_window, 10_000);

        if !clean_login.is_empty() {
            let entry = attempts.entry(acct_ip_key.clone()).or_insert((0, now));
            if now.duration_since(entry.1) > window {
                *entry = (1, now);
            } else {
                entry.0 += 1;
            }

            let global_entry = attempts.entry(acct_key.clone()).or_insert((0, now));
            if now.duration_since(global_entry.1) > acct_window {
                *global_entry = (1, now);
            } else {
                global_entry.0 += 1;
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
                log_security_event("login_failed", &ip, &masked_login, "unknown_user");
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
        log_security_event(
            "login_failed",
            &ip,
            &masked_login,
            if password_hash.trim().is_empty() { "oauth_only_account" } else { "wrong_password" },
        );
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
        attempts.remove(&acct_key);
    }

    if had_recent_failures {
        log_security_event("login_success_after_failures", &ip, &masked_login, "suspicious");
    } else {
        log_security_event("login_success", &ip, &masked_login, "ok");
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

