use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use hmac::{Hmac, Mac};
use jsonwebtoken::{
    decode, encode, Algorithm as JwtAlgorithm, DecodingKey, EncodingKey, Header, Validation,
};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::fmt;
use zeroize::Zeroize;

type HmacSha256 = Hmac<Sha256>;

pub const PENDING_EMAIL_VERIFY_PURPOSE: &str = "email_verification";
pub const PENDING_EMAIL_VERIFY_TTL_SECS: i64 = 1800;
pub const SESSION_TTL_SECS: i64 = 30 * 24 * 3600; // 30 days

const KNOWN_BAD_JWT_SECRETS: &[&str] = &[
    "super_secret_jwt_random_key_replace_in_prod",
    "recro_production_jwt_master_secret_2026_super_stable_key_998877_permanent",
];

/// OWASP-recommended Argon2id baseline parameters (safe for 512 MB containers).
pub const ARGON2_MEMORY_KIB: u32 = 19_456; // 19 MiB
pub const ARGON2_ITERATIONS: u32 = 2;
pub const ARGON2_PARALLELISM: u32 = 1;
pub const ARGON2_OUTPUT_LEN: usize = 32;

pub const MIN_PASSWORD_CHARS: usize = 6;
pub const MAX_PASSWORD_CHARS: usize = 128;
pub const MAX_PASSWORD_BYTES: usize = 256;

#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub username: String,
    pub exp: usize,
}

#[derive(Deserialize)]
pub struct RegisterRequest {
    #[serde(alias = "login")]
    pub username: String,
    #[serde(default)]
    pub email: Option<String>,
    pub password: String,
}

impl fmt::Debug for RegisterRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RegisterRequest")
            .field("username", &self.username)
            .field("email", &self.email)
            .field("password", &"[REDACTED]")
            .finish()
    }
}

impl Drop for RegisterRequest {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

#[derive(Deserialize)]
pub struct LoginRequest {
    #[serde(alias = "username")]
    pub login: String,
    pub password: String,
}

impl fmt::Debug for LoginRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LoginRequest")
            .field("login", &self.login)
            .field("password", &"[REDACTED]")
            .finish()
    }
}

impl Drop for LoginRequest {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UserInfo {
    pub id: String,
    pub username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_verified: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_tags: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateProfileRequest {
    pub username: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    pub avatar_url: Option<String>,
    pub banner_url: Option<String>,
    pub profile_tags: Option<String>,
}

#[derive(Deserialize)]
pub struct GoogleAuthRequest {
    pub credential: String,
    #[serde(default)]
    pub mode: Option<String>,
}

impl fmt::Debug for GoogleAuthRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GoogleAuthRequest")
            .field("credential", &"[REDACTED]")
            .finish()
    }
}

impl Drop for GoogleAuthRequest {
    fn drop(&mut self) {
        self.credential.zeroize();
    }
}

#[derive(Debug, Serialize)]
pub struct AuthConfigResponse {
    pub google_client_id: Option<String>,
    pub google_auth_enabled: bool,
    pub email_verification_enabled: bool,
}

#[derive(Deserialize)]
pub struct VerifyEmailCodeRequest {
    pub code: String,
}

impl fmt::Debug for VerifyEmailCodeRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VerifyEmailCodeRequest")
            .field("code", &"[REDACTED]")
            .finish()
    }
}

impl Drop for VerifyEmailCodeRequest {
    fn drop(&mut self) {
        self.code.zeroize();
    }
}

#[derive(Debug, Deserialize)]
pub struct ForgotPasswordRequest {
    pub email: String,
}

#[derive(Deserialize)]
pub struct ResetPasswordRequest {
    pub email: String,
    pub code: String,
    pub new_password: String,
    #[serde(default)]
    pub confirm_password: Option<String>,
}

impl fmt::Debug for ResetPasswordRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResetPasswordRequest")
            .field("email", &self.email)
            .field("code", &"[REDACTED]")
            .field("new_password", &"[REDACTED]")
            .field("confirm_password", &"[REDACTED]")
            .finish()
    }
}

impl Drop for ResetPasswordRequest {
    fn drop(&mut self) {
        self.code.zeroize();
        self.new_password.zeroize();
        if let Some(ref mut confirm) = self.confirm_password {
            confirm.zeroize();
        }
    }
}

#[derive(Debug, Serialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: UserInfo,
}

#[derive(Debug, Serialize)]
pub struct VerificationRequiredResponse {
    pub status: &'static str,
    pub verification_token: String,
    pub user: UserInfo,
    pub code_sent: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown_secs: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_secs: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PendingEmailVerifyClaims {
    pub sub: String,
    pub email: String,
    pub purpose: String,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub enum EmailVerifyPrincipal {
    Pending { user_id: String, email: String },
    Authenticated { user_id: String },
}

static DYNAMIC_JWT_SECRET: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
static DUMMY_ARGON2_HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();

fn build_argon2id() -> Result<Argon2<'static>, StatusCode> {
    let params = Params::new(
        ARGON2_MEMORY_KIB,
        ARGON2_ITERATIONS,
        ARGON2_PARALLELISM,
        Some(ARGON2_OUTPUT_LEN),
    )
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
}

fn get_dummy_hash() -> &'static str {
    DUMMY_ARGON2_HASH.get_or_init(|| {
        hash_password("dummy_password_timing_protect_recro_2026")
            .unwrap_or_else(|_| String::new())
    })
}

pub fn verify_dummy_password() {
    let dummy_hash = get_dummy_hash();
    if !dummy_hash.is_empty() {
        let _ = verify_password("dummy_password_timing_protect", dummy_hash);
    }
}

pub(crate) fn get_jwt_secret() -> &'static [u8] {
    DYNAMIC_JWT_SECRET.get_or_init(|| {
        if let Ok(val) = std::env::var("JWT_SECRET") {
            let trimmed = val.trim();
            if KNOWN_BAD_JWT_SECRETS.contains(&trimmed) {
                eprintln!("[SECURITY] CRITICAL: JWT_SECRET matches a known placeholder or leaked key; ignoring it and falling back to CSPRNG key.");
            } else if trimmed.len() >= 32 {
                return trimmed.as_bytes().to_vec();
            } else if !trimmed.is_empty() {
                eprintln!("[SECURITY] WARNING: JWT_SECRET is shorter than 32 bytes; ignoring weak value and falling back to CSPRNG key.");
            }
        }

        // Try reading persistent secret from disk so restarts do not invalidate tokens
        for path_str in &["/app/data/.jwt_secret", "/data/.jwt_secret", ".jwt_secret", "backend/.jwt_secret"] {
            let secret_path = std::path::Path::new(path_str);
            if let Ok(existing) = std::fs::read_to_string(secret_path) {
                let trimmed = existing.trim();
                if trimmed.len() >= 32 {
                    return trimmed.as_bytes().to_vec();
                }
            }
        }

        // If no secret file exists, generate a strong CSPRNG 64-char hex key (256 bits) and persist it with 0o600
        let new_secret = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        {
            use std::io::Write;
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            if let Ok(mut file) = opts.open(".jwt_secret") {
                let _ = file.write_all(new_secret.as_bytes());
                return new_secret.into_bytes();
            }
        }
        // If another thread/process created .jwt_secret concurrently, try reading it back before overwriting
        if let Ok(existing) = std::fs::read_to_string(".jwt_secret") {
            let trimmed = existing.trim();
            if trimmed.len() >= 32 {
                return trimmed.as_bytes().to_vec();
            }
        }
        new_secret.into_bytes()
    })
}

pub fn create_jwt(user_id: &str, username: &str) -> Result<String, String> {
    let expiration = chrono::Utc::now()
        .checked_add_signed(chrono::Duration::days(30))
        .expect("valid timestamp")
        .timestamp() as usize;

    let claims = Claims {
        sub: user_id.to_string(),
        username: username.to_string(),
        exp: expiration,
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(get_jwt_secret()),
    )
    .map_err(|e| e.to_string())
}

pub fn verify_jwt(token: &str) -> Result<Claims, String> {
    let mut validation = Validation::new(JwtAlgorithm::HS256);
    validation.validate_exp = true;
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(get_jwt_secret()),
        &validation,
    )
    .map(|data| data.claims)
    .map_err(|_| "Invalid token".to_string())
}

fn derive_pending_email_verify_key() -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(get_jwt_secret())
        .expect("HMAC-SHA256 accepts keys of any length");
    mac.update(b"recro:email-verify-token-key:v1");
    let result = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&result);
    out
}

/// Creates a short-lived domain-separated token that only grants access to
/// email verification endpoints (`/api/auth/email/send-code` and `/verify-code`).
pub fn create_pending_verification_token(user_id: &str, email: &str) -> Result<String, String> {
    let exp = chrono::Utc::now()
        .checked_add_signed(chrono::Duration::seconds(PENDING_EMAIL_VERIFY_TTL_SECS))
        .ok_or_else(|| "Timestamp overflow".to_string())?
        .timestamp() as usize;
    let claims = PendingEmailVerifyClaims {
        sub: user_id.to_string(),
        email: email.trim().to_ascii_lowercase(),
        purpose: PENDING_EMAIL_VERIFY_PURPOSE.to_string(),
        exp,
    };
    let key = derive_pending_email_verify_key();
    encode(
        &Header::new(JwtAlgorithm::HS256),
        &claims,
        &EncodingKey::from_secret(&key),
    )
    .map_err(|e| e.to_string())
}

pub fn verify_pending_verification_token(token: &str) -> Result<PendingEmailVerifyClaims, ()> {
    let mut validation = Validation::new(JwtAlgorithm::HS256);
    validation.validate_exp = true;
    let key = derive_pending_email_verify_key();
    let data = decode::<PendingEmailVerifyClaims>(
        token,
        &DecodingKey::from_secret(&key),
        &validation,
    )
    .map_err(|_| ())?;
    if data.claims.purpose != PENDING_EMAIL_VERIFY_PURPOSE
        || data.claims.sub.trim().is_empty()
        || data.claims.email.trim().is_empty()
    {
        return Err(());
    }
    Ok(data.claims)
}

/// Accepts either a pending email-verification token (from register/login gate)
/// or a full authenticated session (for users verifying email from Profile).
pub async fn authenticate_email_verify_request(
    pool: &crate::db::DbPool,
    headers: &HeaderMap,
) -> Result<EmailVerifyPrincipal, (StatusCode, &'static str)> {
    let token = extract_token_from_headers(headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing Authorization header or cookie"))?;

    if let Ok(claims) = verify_pending_verification_token(token) {
        return Ok(EmailVerifyPrincipal::Pending {
            user_id: claims.sub,
            email: claims.email,
        });
    }

    let claims = authenticate_request(pool, headers).await?;
    Ok(EmailVerifyPrincipal::Authenticated {
        user_id: claims.sub,
    })
}

pub fn extract_token_from_cookie(headers: &HeaderMap) -> Option<&str> {
    let cookie_header = headers.get(axum::http::header::COOKIE)?.to_str().ok()?;
    for part in cookie_header.split(';') {
        let part = part.trim();
        if let Some(val) = part.strip_prefix("recro_auth_token=") {
            return Some(val);
        }
        if let Some(val) = part.strip_prefix("recro_jwt_token=") {
            return Some(val);
        }
    }
    None
}

pub fn build_auth_cookie_header(token: &str, max_age_secs: i64) -> HeaderValue {
    let cookie_str = format!(
        "recro_auth_token={}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age={}",
        token, max_age_secs
    );
    HeaderValue::from_str(&cookie_str).unwrap_or_else(|_| HeaderValue::from_static(""))
}

pub fn build_logout_cookie_header() -> HeaderValue {
    HeaderValue::from_static("recro_auth_token=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0")
}

pub fn extract_token_from_headers(headers: &HeaderMap) -> Option<&str> {
    let auth_header = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok());

    if let Some(ah) = auth_header {
        let trimmed = ah.trim();
        if let Some(stripped) = trimmed.strip_prefix("Bearer ").or_else(|| trimmed.strip_prefix("bearer ")) {
            let t = stripped.trim();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }

    extract_token_from_cookie(headers).map(|s| s.trim()).filter(|s| !s.is_empty())
}

pub async fn create_session(
    pool: &crate::db::DbPool,
    user_id: &str,
    username: &str,
) -> Result<String, String> {
    let token = format!(
        "rs_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let now = chrono::Utc::now().timestamp();
    let expires_at = now + SESSION_TTL_SECS;

    sqlx::query(
        "INSERT OR REPLACE INTO user_sessions (token, user_id, username, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&token)
    .bind(user_id)
    .bind(username)
    .bind(now)
    .bind(expires_at)
    .execute(pool)
    .await
    .map_err(|_| "Failed to persist session".to_string())?;

    crate::turso::execute_write(
        "INSERT OR REPLACE INTO user_sessions (token, user_id, username, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        vec![
            crate::turso::TursoValue::text(&token),
            crate::turso::TursoValue::text(user_id),
            crate::turso::TursoValue::text(username),
            crate::turso::TursoValue::int(now),
            crate::turso::TursoValue::int(expires_at),
        ],
    );

    Ok(token)
}

pub async fn delete_session(pool: &crate::db::DbPool, token: &str) {
    let _ = sqlx::query("DELETE FROM user_sessions WHERE token = ?")
        .bind(token)
        .execute(pool)
        .await;

    crate::turso::execute_write(
        "DELETE FROM user_sessions WHERE token = ?",
        vec![crate::turso::TursoValue::text(token)],
    );
}

pub async fn delete_all_user_sessions(pool: &crate::db::DbPool, user_id: &str) {
    let _ = sqlx::query("DELETE FROM user_sessions WHERE user_id = ?")
        .bind(user_id)
        .execute(pool)
        .await;

    crate::turso::execute_write(
        "DELETE FROM user_sessions WHERE user_id = ?",
        vec![crate::turso::TursoValue::text(user_id)],
    );
}

pub async fn authenticate_request(
    pool: &crate::db::DbPool,
    headers: &HeaderMap,
) -> Result<Claims, (StatusCode, &'static str)> {
    let token = extract_token_from_headers(headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing Authorization header or cookie"))?;

    let now = chrono::Utc::now().timestamp();

    // 1. Check local SQLite user_sessions
    if let Ok(Some(row)) = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT user_id, username, expires_at FROM user_sessions WHERE token = ? LIMIT 1",
    )
    .bind(token)
    .fetch_optional(pool)
    .await
    {
        let (user_id, username, expires_at) = row;
        if expires_at > now {
            return Ok(Claims {
                sub: user_id,
                username,
                exp: expires_at as usize,
            });
        } else {
            delete_session(pool, token).await;
            return Err((StatusCode::UNAUTHORIZED, "Session expired"));
        }
    }

    // 2. Fallback to Turso cloud user_sessions (handles multi-node / container restarts).
    // Stateless JWT fallback is intentionally disabled so revoked/logged-out tokens cannot be reused.
    if let Some((user_id, username, expires_at)) = crate::turso::query_session_by_token(token).await {
        if expires_at > now {
            let _ = sqlx::query(
                "INSERT OR REPLACE INTO user_sessions (token, user_id, username, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
            )
            .bind(token)
            .bind(&user_id)
            .bind(&username)
            .bind(now)
            .bind(expires_at)
            .execute(pool)
            .await;

            return Ok(Claims {
                sub: user_id,
                username,
                exp: expires_at as usize,
            });
        }
    }

    Err((StatusCode::UNAUTHORIZED, "Invalid or expired token"))
}

#[allow(dead_code)]
pub fn extract_claims_from_headers(headers: &HeaderMap) -> Result<Claims, (StatusCode, &'static str)> {
    let token = extract_token_from_headers(headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing Authorization header or cookie"))?;

    verify_jwt(token).map_err(|_| (StatusCode::UNAUTHORIZED, "Invalid or expired token"))
}

pub fn hash_password(password: &str) -> Result<String, StatusCode> {
    let argon2 = build_argon2id()?;
    let salt = SaltString::generate(&mut OsRng);
    argon2
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    if hash.starts_with("$argon2") {
        let Ok(parsed) = PasswordHash::new(hash) else {
            return false;
        };
        Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok()
    } else if hash.starts_with("$2a$") || hash.starts_with("$2b$") || hash.starts_with("$2y$") {
        bcrypt::verify(password, hash).unwrap_or(false)
    } else {
        false
    }
}

/// Returns true for legacy bcrypt hashes or Argon2 hashes weaker than the current OWASP baseline.
pub fn password_hash_needs_upgrade(hash: &str) -> bool {
    if !hash.starts_with("$argon2id$") {
        return true;
    }
    let Ok(parsed) = PasswordHash::new(hash) else {
        return true;
    };
    let m = parsed.params.get_decimal("m").unwrap_or(0);
    let t = parsed.params.get_decimal("t").unwrap_or(0);
    let p = parsed.params.get_decimal("p").unwrap_or(0);
    m < ARGON2_MEMORY_KIB || t < ARGON2_ITERATIONS || p < ARGON2_PARALLELISM
}

pub fn validate_username(username: &str) -> Result<(), &'static str> {
    let trimmed = username.trim();
    if trimmed.is_empty() {
        return Err("Имя пользователя обязательно для заполнения");
    }
    if trimmed.contains(' ') || trimmed.contains('\t') || trimmed.contains('\n') {
        return Err("Имя пользователя не должно содержать пробелы");
    }
    if trimmed.len() < 3 {
        return Err("Имя пользователя должно содержать не менее 3 символов");
    }
    if trimmed.len() > 30 {
        return Err("Имя пользователя не должно превышать 30 символов");
    }
    if !trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("Имя пользователя может содержать только латинские буквы, цифры, '_' и '-'");
    }
    Ok(())
}

/// Validates password without trimming leading or trailing spaces.
pub fn validate_password(password: &str) -> Result<(), &'static str> {
    if password.is_empty() {
        return Err("Пароль обязателен для заполнения");
    }
    let char_count = password.chars().count();
    if char_count < MIN_PASSWORD_CHARS {
        return Err("Пароль должен содержать не менее 6 символов");
    }
    if char_count > MAX_PASSWORD_CHARS || password.len() > MAX_PASSWORD_BYTES {
        return Err("Пароль не должен превышать 128 символов");
    }
    Ok(())
}

/// Normalizes an email address to lowercase and validates RFC-safe ASCII syntax.
pub fn normalize_and_validate_email(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Email не может быть пустым");
    }
    if trimmed.len() > 254 {
        return Err("Email не должен превышать 254 символа");
    }
    if !trimmed.is_ascii() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Некорректный формат email");
    }
    let mut parts = trimmed.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err("Некорректный формат email");
    };
    if local.is_empty() || local.len() > 64 {
        return Err("Некорректный формат email");
    }
    if local.starts_with('.') || local.ends_with('.') || local.contains("..") {
        return Err("Некорректный формат email");
    }
    if !local
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-'))
    {
        return Err("Некорректный формат email");
    }
    if domain.len() < 3 || domain.len() > 253 || !domain.contains('.') {
        return Err("Некорректный домен email");
    }
    if domain.starts_with('.') || domain.ends_with('.') || domain.contains("..") {
        return Err("Некорректный домен email");
    }
    let labels: Vec<&str> = domain.split('.').collect();
    for label in &labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("Некорректный домен email");
        }
    }
    let Some(tld) = labels.last() else {
        return Err("Некорректный домен email");
    };
    if tld.len() < 2 || !tld.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err("Некорректный домен email");
    }
    Ok(trimmed.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_jwt_create_and_verify() {
        let user_id = "test-user-uuid-123";
        let username = "alex_smith";
        let token = create_jwt(user_id, username).expect("JWT creation should succeed");
        assert!(!token.is_empty());

        let claims = verify_jwt(&token).expect("JWT verification should succeed");
        assert_eq!(claims.sub, user_id);
        assert_eq!(claims.username, username);
    }

    #[test]
    fn test_validate_username() {
        assert!(validate_username("alex_123").is_ok());
        assert!(validate_username("john-doe").is_ok());
        assert!(validate_username("al").is_err());
        assert!(validate_username("alex smith").is_err());
        assert!(validate_username("alex@smith").is_err());
    }

    #[test]
    fn test_validate_password() {
        assert!(validate_password("123456").is_ok());
        assert!(validate_password("  ab  ").is_ok()); // preserves leading/trailing spaces
        assert!(validate_password("a".repeat(120).as_str()).is_ok()); // > 72 chars allowed
        assert!(validate_password("short").is_err());
        assert!(validate_password("").is_err());
        assert!(validate_password("a".repeat(129).as_str()).is_err());
    }

    #[test]
    fn test_normalize_and_validate_email() {
        assert_eq!(
            normalize_and_validate_email("  User.Name+tag@Gmail.COM ").unwrap(),
            "user.name+tag@gmail.com"
        );
        assert!(normalize_and_validate_email("simple@example.org").is_ok());
        assert!(normalize_and_validate_email("").is_err());
        assert!(normalize_and_validate_email("no-at-sign.com").is_err());
        assert!(normalize_and_validate_email("a@b@c.com").is_err());
        assert!(normalize_and_validate_email("user name@gmail.com").is_err());
        assert!(normalize_and_validate_email("user@gmail.com\r\nBcc:evil@x.com").is_err());
        assert!(normalize_and_validate_email(".dot@gmail.com").is_err());
        assert!(normalize_and_validate_email("dot..dot@gmail.com").is_err());
        assert!(normalize_and_validate_email("user@localhost").is_err());
        assert!(normalize_and_validate_email("user@-bad.com").is_err());
        assert!(normalize_and_validate_email("user@bad.1").is_err());
    }

    #[test]
    fn test_password_hash_and_verify() {
        let pass = "strong_password_99";
        let hash = hash_password(pass).expect("Argon2id hashing should succeed");
        assert!(hash.starts_with("$argon2id$"));
        assert!(!password_hash_needs_upgrade(&hash));
        assert!(verify_password(pass, &hash));
        assert!(!verify_password("wrong_password", &hash));
        assert!(!verify_password(" strong_password_99", &hash));
    }

    #[test]
    fn test_argon2id_preserves_long_passwords_beyond_72_bytes() {
        let base = "A".repeat(72);
        let pass1 = format!("{}1_secret", base);
        let pass2 = format!("{}2_other", base);
        let hash = hash_password(&pass1).expect("long password hash");
        assert!(verify_password(&pass1, &hash));
        assert!(!verify_password(&pass2, &hash));
    }

    #[test]
    fn test_legacy_bcrypt_verification_and_upgrade_detection() {
        let pass = "legacy_pass_123";
        let legacy_hash = bcrypt::hash(pass, 4).expect("bcrypt hash");
        assert!(verify_password(pass, &legacy_hash));
        assert!(!verify_password("wrong_pass", &legacy_hash));
        assert!(password_hash_needs_upgrade(&legacy_hash));
        assert!(!verify_password(pass, "not_a_valid_hash"));
        assert!(password_hash_needs_upgrade("not_a_valid_hash"));
    }

    #[test]
    fn test_dummy_hash_is_valid_argon2id() {
        let dummy = get_dummy_hash();
        assert!(dummy.starts_with("$argon2id$"));
        assert!(PasswordHash::new(dummy).is_ok());
        verify_dummy_password();
    }

    #[test]
    fn test_debug_redacts_secrets() {
        let reg = RegisterRequest {
            username: "alice".to_string(),
            email: Some("alice@gmail.com".to_string()),
            password: "SuperSecretPassword!123".to_string(),
        };
        let reg_dbg = format!("{:?}", reg);
        assert!(!reg_dbg.contains("SuperSecretPassword!123"));
        assert!(reg_dbg.contains("[REDACTED]"));

        let login = LoginRequest {
            login: "alice".to_string(),
            password: "AnotherSecretPassword!456".to_string(),
        };
        let login_dbg = format!("{:?}", login);
        assert!(!login_dbg.contains("AnotherSecretPassword!456"));
        assert!(login_dbg.contains("[REDACTED]"));

        let google = GoogleAuthRequest {
            credential: "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.secret_token".to_string(),
            mode: None,
        };
        let google_dbg = format!("{:?}", google);
        assert!(!google_dbg.contains("secret_token"));
        assert!(google_dbg.contains("[REDACTED]"));
    }

    #[test]
    fn test_extract_token_from_cookie() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            "session=xyz; recro_auth_token=jwt_sample_token_123; other=abc".parse().unwrap(),
        );
        let extracted = extract_token_from_cookie(&headers);
        assert_eq!(extracted, Some("jwt_sample_token_123"));

        let empty_headers = HeaderMap::new();
        assert_eq!(extract_token_from_cookie(&empty_headers), None);
    }

    #[test]
    fn test_build_auth_cookie_header() {
        let header = build_auth_cookie_header("test_jwt", 3600);
        let val = header.to_str().unwrap();
        assert!(val.contains("recro_auth_token=test_jwt"));
        assert!(val.contains("HttpOnly"));
        assert!(val.contains("Secure"));
        assert!(val.contains("SameSite=Lax"));
        assert!(val.contains("Max-Age=3600"));
    }

    #[tokio::test]
    async fn test_db_session_lifecycle_independent_of_jwt_secret() {
        use sqlx::sqlite::SqlitePoolOptions;

        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");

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

        let token = create_session(&pool, "user-42", "ren4ik").await.unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", token).parse().unwrap(),
        );

        let claims = authenticate_request(&pool, &headers).await.expect("session should authenticate");
        assert_eq!(claims.sub, "user-42");
        assert_eq!(claims.username, "ren4ik");

        // Also verify an opaque/non-JWT token stored in user_sessions authenticates
        let now = chrono::Utc::now().timestamp();
        sqlx::query(
            "INSERT INTO user_sessions (token, user_id, username, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind("foreign_node_token_xyz")
        .bind("user-99")
        .bind("cross_node_user")
        .bind(now)
        .bind(now + 3600)
        .execute(&pool)
        .await
        .unwrap();

        let mut foreign_headers = HeaderMap::new();
        foreign_headers.insert(
            axum::http::header::COOKIE,
            "recro_auth_token=foreign_node_token_xyz".parse().unwrap(),
        );
        let foreign_claims = authenticate_request(&pool, &foreign_headers)
            .await
            .expect("DB session should authenticate even if not a valid local JWT");
        assert_eq!(foreign_claims.sub, "user-99");

        delete_session(&pool, &token).await;
        assert!(authenticate_request(&pool, &headers).await.is_err());
    }

    #[tokio::test]
    async fn test_pending_verification_token_is_strictly_scoped() {
        use sqlx::sqlite::SqlitePoolOptions;

        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");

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

        let pending = create_pending_verification_token("user-p1", "Pending@Gmail.com").unwrap();

        // Must never verify as a normal session JWT or authenticate protected endpoints
        assert!(verify_jwt(&pending).is_err());
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", pending).parse().unwrap(),
        );
        assert!(authenticate_request(&pool, &headers).await.is_err());

        // Must authenticate email verification endpoints with normalized email scope
        match authenticate_email_verify_request(&pool, &headers).await.unwrap() {
            EmailVerifyPrincipal::Pending { user_id, email } => {
                assert_eq!(user_id, "user-p1");
                assert_eq!(email, "pending@gmail.com");
            }
            EmailVerifyPrincipal::Authenticated { .. } => {
                panic!("Expected pending verification principal");
            }
        }

        // Normal session JWT must not verify as a pending verification token
        let session_jwt = create_jwt("user-p1", "pending_user").unwrap();
        assert!(verify_pending_verification_token(&session_jwt).is_err());
    }
}
