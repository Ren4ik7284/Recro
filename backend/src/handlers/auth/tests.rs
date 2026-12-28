    use super::*;
    use axum::extract::{ConnectInfo, State};
    use axum::http::header::AUTHORIZATION;
    use axum::http::HeaderMap;
    use std::net::SocketAddr;
    use crate::auth::{
        authenticate_request, create_session, hash_password, password_hash_needs_upgrade,
        verify_password, LoginRequest, RegisterRequest, UpdateProfileRequest, VerifyEmailCodeRequest,
    };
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

        sqlx::query(
            "CREATE TABLE password_reset_codes (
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
            search_singleflight: crate::resilience::Singleflight::new(),
            stream_singleflight: crate::resilience::Singleflight::new(),
            upstream_breaker: crate::resilience::CircuitBreaker::new(4, std::time::Duration::from_secs(45)),
        }
    }

    #[tokio::test]
    async fn test_register_with_email_and_duplicate_checks() {
        use axum::body::to_bytes;

        let state = make_test_state().await;
        let addr: SocketAddr = "127.0.0.1:12345".parse().unwrap();

        let no_email = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "no_mail".to_string(),
                email: None,
                password: "Password123!".to_string(),
            },
            None,
        )
        .await;
        assert_eq!(no_email.unwrap_err().0, StatusCode::BAD_REQUEST);

        let resp = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "alice_1".to_string(),
                email: Some("  Alice.Test@Gmail.COM ".to_string()),
                password: "  Secret_pass!  ".to_string(),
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

        let mut pending_headers = HeaderMap::new();
        pending_headers.insert(AUTHORIZATION, format!("Bearer {}", pending_token).parse().unwrap());
        assert!(authenticate_request(&state.pool, &pending_headers).await.is_err());

        let sessions_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_sessions")
            .fetch_one(&state.pool)
            .await
            .unwrap();
        assert_eq!(sessions_before, 0);

        let (alice_id, stored_hash, stored_email, stored_verified): (String, String, Option<String>, i64) =
            sqlx::query_as("SELECT id, password_hash, email, email_verified FROM users WHERE username = 'alice_1'")
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert!(stored_hash.starts_with("$argon2id$"));
        assert!(!stored_hash.contains("secret_pass"));
        assert_eq!(stored_email.as_deref(), Some("alice.test@gmail.com"));
        assert_eq!(stored_verified, 0);

        let dup = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "bob_2".to_string(),
                email: Some("ALICE.TEST@gmail.com".to_string()),
                password: "Another_password!".to_string(),
            },
            None,
        )
        .await;
        assert_eq!(dup.unwrap_err().0, StatusCode::CONFLICT);

        let bad_email = register_impl(
            state.clone(),
            addr,
            HeaderMap::new(),
            RegisterRequest {
                username: "charlie_3".to_string(),
                email: Some("not-an-email".to_string()),
                password: "Another_password!".to_string(),
            },
            None,
        )
        .await;
        assert_eq!(bad_email.unwrap_err().0, StatusCode::BAD_REQUEST);

        let wrong_ws = login(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "alice.test@gmail.com".to_string(),
                password: "Secret_pass!".to_string(),
            }),
        )
        .await;
        assert_eq!(wrong_ws.unwrap_err().0, StatusCode::UNAUTHORIZED);

        let unverified_login = login(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "ALICE.TEST@gmail.com".to_string(),
                password: "  Secret_pass!  ".to_string(),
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

        let ok = login(
            State(state),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(LoginRequest {
                login: "ALICE.TEST@gmail.com".to_string(),
                password: "  Secret_pass!  ".to_string(),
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

        let bad_fmt = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "12ab".to_string() }),
        )
        .await;
        assert_eq!(bad_fmt.unwrap_err().0, StatusCode::BAD_REQUEST);

        let wrong = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "111111".to_string() }),
        )
        .await;
        assert_eq!(wrong.as_ref().unwrap_err().0, StatusCode::BAD_REQUEST);
        assert_eq!(wrong.unwrap_err().1 .0["remaining_attempts"], 4);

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

        seed_verification_code(&state, "u-ev2", "ev2@gmail.com", "123456", now - 5, 0, now - 605).await;
        let expired = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "123456".to_string() }),
        )
        .await;
        assert_eq!(expired.unwrap_err().0, StatusCode::BAD_REQUEST);

        seed_verification_code(&state, "u-ev2", "ev2@gmail.com", "123456", now + 600, crate::email::MAX_VERIFY_ATTEMPTS - 1, now).await;
        let exhausted = verify_email_code(
            State(state.clone()),
            ConnectInfo(addr),
            headers.clone(),
            Json(VerifyEmailCodeRequest { code: "000000".to_string() }),
        )
        .await;
        assert_eq!(exhausted.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);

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

    #[tokio::test]
    async fn test_password_reset_code_is_single_use_checks_confirm_and_revokes_sessions() {
        use crate::auth::{create_session, get_jwt_secret, ForgotPasswordRequest, ResetPasswordRequest};
        use crate::email::hash_password_reset_code;

        let state = make_test_state().await;
        let addr: SocketAddr = "127.0.0.1:4242".parse().unwrap();
        let uid = "u-reset";
        let old_session_headers =
            seed_user_with_session(&state, uid, "ResetUser", "reset@gmail.com", true).await;
        let second_session = create_session(&state.pool, uid, "ResetUser").await.unwrap();

        let unknown_res = forgot_password(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(ForgotPasswordRequest {
                email: "nobody@gmail.com".to_string(),
            }),
        )
        .await
        .expect("forgot password should return generic ok");
        assert_eq!(unknown_res.0["status"], "ok");

        let code = "482910";
        let code_hash = hash_password_reset_code(uid, "reset@gmail.com", code, get_jwt_secret());
        let now = chrono::Utc::now().timestamp();
        sqlx::query(
            "INSERT INTO password_reset_codes (user_id, email, code_hash, expires_at, attempts, last_sent_at, created_at)
             VALUES (?, ?, ?, ?, 0, ?, ?)",
        )
        .bind(uid)
        .bind("reset@gmail.com")
        .bind(&code_hash)
        .bind(now + 600)
        .bind(now)
        .bind(now)
        .execute(&state.pool)
        .await
        .unwrap();

        let mismatch = reset_password(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(ResetPasswordRequest {
                email: "reset@gmail.com".to_string(),
                code: code.to_string(),
                new_password: "New_strong_password_123!".to_string(),
                confirm_password: Some("Different_password_123!".to_string()),
            }),
        )
        .await;
        assert_eq!(mismatch.unwrap_err().0, StatusCode::BAD_REQUEST);

        let wrong = reset_password(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(ResetPasswordRequest {
                email: "reset@gmail.com".to_string(),
                code: "000000".to_string(),
                new_password: "New_strong_password_123!".to_string(),
                confirm_password: Some("New_strong_password_123!".to_string()),
            }),
        )
        .await;
        assert_eq!(wrong.unwrap_err().0, StatusCode::BAD_REQUEST);

        let ok_resp = reset_password(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(ResetPasswordRequest {
                email: "reset@gmail.com".to_string(),
                code: code.to_string(),
                new_password: "New_strong_password_123!".to_string(),
                confirm_password: Some("New_strong_password_123!".to_string()),
            }),
        )
        .await
        .expect("valid reset code should succeed");
        assert_eq!(ok_resp.status(), StatusCode::OK);

        let stored_hash: String =
            sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?")
                .bind(uid)
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert!(stored_hash.starts_with("$argon2id$"));
        assert!(verify_password("New_strong_password_123!", &stored_hash));

        assert!(authenticate_request(&state.pool, &old_session_headers).await.is_err());
        let mut second_headers = HeaderMap::new();
        second_headers.insert(AUTHORIZATION, format!("Bearer {}", second_session).parse().unwrap());
        assert!(authenticate_request(&state.pool, &second_headers).await.is_err());

        let replay = reset_password(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(ResetPasswordRequest {
                email: "reset@gmail.com".to_string(),
                code: code.to_string(),
                new_password: "Another_password_456!".to_string(),
                confirm_password: Some("Another_password_456!".to_string()),
            }),
        )
        .await;
        assert_eq!(replay.unwrap_err().0, StatusCode::BAD_REQUEST);

        let fresh_hash = hash_password_reset_code(uid, "reset@gmail.com", "112233", get_jwt_secret());
        sqlx::query(
            "INSERT INTO password_reset_codes (user_id, email, code_hash, expires_at, attempts, last_sent_at, created_at)
             VALUES (?, ?, ?, ?, 0, ?, ?)",
        )
        .bind(uid)
        .bind("reset@gmail.com")
        .bind(&fresh_hash)
        .bind(now + 600)
        .bind(now)
        .bind(now)
        .execute(&state.pool)
        .await
        .unwrap();

        for i in 0..4 {
            let r = reset_password(
                State(state.clone()),
                ConnectInfo(addr),
                HeaderMap::new(),
                Json(ResetPasswordRequest {
                    email: "reset@gmail.com".to_string(),
                    code: format!("99999{}", i),
                    new_password: "Brute_password_123!".to_string(),
                    confirm_password: Some("Brute_password_123!".to_string()),
                }),
            )
            .await;
            assert_eq!(r.unwrap_err().0, StatusCode::BAD_REQUEST);
        }
        let fifth = reset_password(
            State(state.clone()),
            ConnectInfo(addr),
            HeaderMap::new(),
            Json(ResetPasswordRequest {
                email: "reset@gmail.com".to_string(),
                code: "999999".to_string(),
                new_password: "Brute_password_123!".to_string(),
                confirm_password: Some("Brute_password_123!".to_string()),
            }),
        )
        .await;
        assert_eq!(fifth.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);
        let remaining_rows: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM password_reset_codes WHERE user_id = ?")
                .bind(uid)
                .fetch_one(&state.pool)
                .await
                .unwrap();
        assert_eq!(remaining_rows, 0);
    }

    #[test]
    fn test_safe_media_url_and_mask_identifier() {
        use crate::security::{is_safe_media_url, mask_identifier};

        assert!(is_safe_media_url("https://example.com/a.jpg", false));
        assert!(is_safe_media_url("/api/cover?url=abc", false));
        assert!(is_safe_media_url("data:image/png;base64,AAAA", true));
        assert!(!is_safe_media_url("data:image/svg+xml;base64,PHN2Zz4=", true));
        assert!(!is_safe_media_url("data:text/html,<script>alert(1)</script>", true));
        assert!(!is_safe_media_url("javascript:alert(1)", true));
        assert!(!is_safe_media_url("//evil.com/x.png", true));
        assert!(!is_safe_media_url("https://evil.com/a\nb", false));

        assert_eq!(mask_identifier("alice@gmail.com"), "a***@g***.com");
        assert_eq!(mask_identifier("ren4ik"), "re***");
        assert_eq!(mask_identifier(""), "anonymous");
    }

    #[test]
    fn test_get_client_ip_falls_through_loopback_xff_to_cf_header() {
        use crate::security::get_client_ip;

        let prev = std::env::var("TRUST_PROXY").ok();
        std::env::set_var("TRUST_PROXY", "true");

        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "127.0.0.1".parse().unwrap());
        headers.insert("cf-connecting-ip", "1.1.1.1".parse().unwrap());
        assert_eq!(get_client_ip(&headers, None), "1.1.1.1");

        headers.insert("x-forwarded-for", "8.8.8.8, 127.0.0.1".parse().unwrap());
        assert_eq!(get_client_ip(&headers, None), "8.8.8.8");

        if let Some(v) = prev {
            std::env::set_var("TRUST_PROXY", v);
        } else {
            std::env::remove_var("TRUST_PROXY");
        }
    }
