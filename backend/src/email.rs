use argon2::password_hash::rand_core::{OsRng, RngCore};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use std::sync::OnceLock;
use std::time::Duration;
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

pub const DEFAULT_SENDER_NAME: &str = "Recro";
pub const DEFAULT_FROM_EMAIL: &str = "noreply@mail.recro-player.ru";
pub const VERIFICATION_CODE_LEN: usize = 6;
pub const VERIFICATION_CODE_SPACE: u32 = 1_000_000;
pub const CODE_TTL_SECS: i64 = 600;
pub const RESEND_COOLDOWN_SECS: i64 = 60;
pub const MAX_VERIFY_ATTEMPTS: i64 = 5;
pub const PASSWORD_RESET_TOKEN_BYTES: usize = 32;
pub const PASSWORD_RESET_TOKEN_HEX_LEN: usize = PASSWORD_RESET_TOKEN_BYTES * 2;
pub const PASSWORD_RESET_TTL_SECS: i64 = 1800; // 30 minutes
const RESEND_API_URL: &str = "https://api.resend.com/emails";
const RESEND_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

static RESEND_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

#[derive(Clone)]
pub struct MailerConfig {
    pub api_key: String,
    pub from_email: String,
    pub sender_name: String,
}

impl fmt::Debug for MailerConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MailerConfig")
            .field("api_key", &"[REDACTED]")
            .field("from_email", &self.from_email)
            .field("sender_name", &self.sender_name)
            .finish()
    }
}

fn validate_from_email(raw: &str) -> Result<String, EmailSendError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains(['\r', '\n', '<', '>', ' ', '"'])
        || !trimmed.contains('@')
    {
        return Err(EmailSendError::InvalidFromAddress);
    }
    let Some((local, domain)) = trimmed.split_once('@') else {
        return Err(EmailSendError::InvalidFromAddress);
    };
    if local.is_empty() || domain.is_empty() || domain.contains('@') || !domain.contains('.') {
        return Err(EmailSendError::InvalidFromAddress);
    }
    Ok(trimmed.to_string())
}

fn sanitize_sender_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| !matches!(c, '\r' | '\n' | '<' | '>' | '"'))
        .take(64)
        .collect::<String>()
        .trim()
        .to_string()
}

impl MailerConfig {
    pub fn from_env() -> Result<Self, EmailSendError> {
        let api_key = std::env::var("RESEND_API_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .ok_or(EmailSendError::NotConfigured)?;

        let from_email = match std::env::var("RESEND_FROM_EMAIL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
        {
            Some(raw) => validate_from_email(&raw)?,
            None => DEFAULT_FROM_EMAIL.to_string(),
        };

        let sender_name = std::env::var("EMAIL_SENDER_NAME")
            .ok()
            .map(|v| sanitize_sender_name(&v))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_SENDER_NAME.to_string());

        Ok(Self {
            api_key,
            from_email,
            sender_name,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmailSendError {
    NotConfigured,
    InvalidFromAddress,
    Network,
    Rejected(u16),
    Unauthorized,
    InvalidResponse,
}

pub fn is_email_verification_configured() -> bool {
    MailerConfig::from_env().is_ok()
}

fn get_resend_http_client() -> &'static reqwest::Client {
    RESEND_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(RESEND_REQUEST_TIMEOUT)
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default()
    })
}

/// Generates a uniform 6-digit verification code using OS CSPRNG with rejection sampling.
pub fn generate_verification_code() -> String {
    let limit = u32::MAX - (u32::MAX % VERIFICATION_CODE_SPACE);
    let value = loop {
        let candidate = OsRng.next_u32();
        if candidate < limit {
            break candidate % VERIFICATION_CODE_SPACE;
        }
    };
    format!("{:0width$}", value, width = VERIFICATION_CODE_LEN)
}

pub fn validate_code_format(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if trimmed.len() != VERIFICATION_CODE_LEN || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Код должен состоять ровно из 6 цифр");
    }
    Ok(trimmed.to_string())
}

fn compute_code_mac(user_id: &str, email: &str, code: &str, secret: &[u8]) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(secret)
        .expect("HMAC-SHA256 accepts keys of any length");
    mac.update(b"recro:email-verify:v1:");
    mac.update(&(user_id.len() as u64).to_le_bytes());
    mac.update(user_id.as_bytes());
    let email_lower = email.trim().to_ascii_lowercase();
    mac.update(&(email_lower.len() as u64).to_le_bytes());
    mac.update(email_lower.as_bytes());
    mac.update(code.as_bytes());
    let result = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&result);
    out
}

/// Computes a domain-separated, server-peppered HMAC-SHA256 hex digest for a verification code.
pub fn hash_verification_code(user_id: &str, email: &str, code: &str, secret: &[u8]) -> String {
    let mac = compute_code_mac(user_id, email, code, secret);
    hex::encode(mac)
}

/// Verifies a candidate 6-digit code against the stored HMAC-SHA256 hex digest in constant time.
pub fn verify_code_hash(
    user_id: &str,
    email: &str,
    candidate_code: &str,
    expected_hex: &str,
    secret: &[u8],
) -> bool {
    if validate_code_format(candidate_code).is_err() {
        return false;
    }
    let Ok(expected_bytes) = hex::decode(expected_hex.trim()) else {
        return false;
    };
    if expected_bytes.len() != 32 {
        return false;
    }
    let computed = compute_code_mac(user_id, email, candidate_code.trim(), secret);
    computed.ct_eq(expected_bytes.as_slice()).into()
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

#[derive(Serialize)]
struct ResendEmailPayload<'a> {
    from: String,
    to: [&'a str; 1],
    subject: &'a str,
    html: &'a str,
    text: &'a str,
}

#[derive(Debug, Deserialize)]
struct ResendEmailResponse {
    #[serde(default)]
    id: Option<String>,
}

fn parse_resend_response(body: &str) -> Result<(), EmailSendError> {
    let parsed: ResendEmailResponse =
        serde_json::from_str(body).map_err(|_| EmailSendError::InvalidResponse)?;
    if parsed
        .id
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err(EmailSendError::InvalidResponse)
    }
}

fn build_verification_email_bodies(username: &str, code: &str) -> (String, String) {
    let safe_name = escape_html(username);
    let safe_code = escape_html(code);
    let html = format!(
        concat!(
            "<div style=\"font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;",
            "background:#111114;color:#f4f4f5;border-radius:12px;border:1px solid #27272a;\">",
            "<h2 style=\"margin:0 0 12px;font-size:20px;\">Подтверждение почты в Recro</h2>",
            "<p style=\"margin:0 0 16px;color:#d4d4d8;\">Привет, {}! Вот твой код подтверждения:</p>",
            "<div style=\"font-size:32px;font-weight:700;letter-spacing:6px;text-align:center;",
            "padding:14px 16px;background:#18181b;border-radius:8px;color:#ffffff;\">{}</div>",
            "<p style=\"margin:16px 0 0;font-size:13px;color:#a1a1aa;\">Код действует 10 минут. ",
            "Если ты не запрашивал подтверждение, просто проигнорируй это письмо.</p>",
            "</div>"
        ),
        safe_name, safe_code
    );
    let text = format!(
        "Привет, {}!\n\nТвой код подтверждения почты в Recro: {}\n\nКод действует 10 минут. Если ты не запрашивал подтверждение, просто проигнорируй это письмо.",
        username, code
    );
    (html, text)
}

/// Sends a transactional verification code email via the Resend HTTP API
/// without logging API keys or verification codes.
pub async fn send_verification_email(
    cfg: &MailerConfig,
    to_email: &str,
    username: &str,
    code: &str,
) -> Result<(), EmailSendError> {
    let (html, text) = build_verification_email_bodies(username, code);
    let payload = ResendEmailPayload {
        from: format!("{} <{}>", cfg.sender_name, cfg.from_email),
        to: [to_email],
        subject: "Код подтверждения почты — Recro",
        html: &html,
        text: &text,
    };

    let client = get_resend_http_client();
    let resp = client
        .post(RESEND_API_URL)
        .bearer_auth(&cfg.api_key)
        .header(axum::http::header::ACCEPT, "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            eprintln!("[Email] Resend request failed: {}", e.without_url());
            EmailSendError::Network
        })?;

    let status = resp.status();
    if status == axum::http::StatusCode::UNAUTHORIZED
        || status == axum::http::StatusCode::FORBIDDEN
    {
        eprintln!("[Email] Resend rejected API key (HTTP {})", status.as_u16());
        return Err(EmailSendError::Unauthorized);
    }
    if !status.is_success() {
        eprintln!("[Email] Resend returned HTTP {}", status.as_u16());
        return Err(EmailSendError::Rejected(status.as_u16()));
    }

    let body = resp.text().await.map_err(|_| {
        eprintln!("[Email] Failed to read Resend response body");
        EmailSendError::InvalidResponse
    })?;

    match parse_resend_response(&body) {
        Ok(()) => Ok(()),
        Err(err) => {
            eprintln!("[Email] Resend response invalid: {:?}", err);
            Err(err)
        }
    }
}

/// Generates a 256-bit cryptographically random one-time password reset token (64 hex chars).
pub fn generate_password_reset_token() -> String {
    let mut bytes = [0u8; PASSWORD_RESET_TOKEN_BYTES];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Validates and normalizes a password reset token (strictly 64 ASCII hex characters).
pub fn validate_reset_token_format(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if trimmed.len() != PASSWORD_RESET_TOKEN_HEX_LEN
        || !trimmed.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("Некорректный токен сброса пароля");
    }
    Ok(trimmed.to_ascii_lowercase())
}

/// Computes a domain-separated SHA-256 hex digest of a 256-bit reset token for safe DB storage.
pub fn hash_password_reset_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"recro:password-reset:v1:");
    hasher.update(token.trim().to_ascii_lowercase().as_bytes());
    hex::encode(hasher.finalize())
}

fn build_password_reset_email_bodies(username: &str, reset_url: &str) -> (String, String) {
    let safe_name = escape_html(username);
    let safe_url = escape_html(reset_url);
    let html = format!(
        concat!(
            "<div style=\"font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;",
            "background:#111114;color:#f4f4f5;border-radius:12px;border:1px solid #27272a;\">",
            "<h2 style=\"margin:0 0 12px;font-size:20px;\">Сброс пароля в Recro</h2>",
            "<p style=\"margin:0 0 16px;color:#d4d4d8;\">Привет, {}! Мы получили запрос на сброс пароля для твоего аккаунта.</p>",
            "<p style=\"margin:0 0 20px;text-align:center;\">",
            "<a href=\"{}\" style=\"display:inline-block;padding:12px 24px;background:#fafafa;color:#09090b;",
            "text-decoration:none;font-weight:700;border-radius:8px;\">Сбросить пароль</a></p>",
            "<p style=\"margin:0 0 10px;font-size:12px;color:#a1a1aa;word-break:break-all;\">",
            "Если кнопка не работает, открой ссылку: {}</p>",
            "<p style=\"margin:16px 0 0;font-size:13px;color:#a1a1aa;\">Ссылка одноразовая и действует 30 минут. ",
            "Если ты не запрашивал сброс пароля, просто проигнорируй это письмо.</p>",
            "</div>"
        ),
        safe_name, safe_url, safe_url
    );
    let text = format!(
        "Привет, {}!\n\nЧтобы сбросить пароль в Recro, перейди по одноразовой ссылке:\n{}\n\nСсылка действует 30 минут. Если ты не запрашивал сброс пароля, просто проигнорируй это письмо.",
        username, reset_url
    );
    (html, text)
}

/// Sends a one-time password reset email via the Resend HTTP API without logging tokens or API keys.
pub async fn send_password_reset_email(
    cfg: &MailerConfig,
    to_email: &str,
    username: &str,
    reset_url: &str,
) -> Result<(), EmailSendError> {
    let (html, text) = build_password_reset_email_bodies(username, reset_url);
    let payload = ResendEmailPayload {
        from: format!("{} <{}>", cfg.sender_name, cfg.from_email),
        to: [to_email],
        subject: "Сброс пароля — Recro",
        html: &html,
        text: &text,
    };

    let client = get_resend_http_client();
    let resp = client
        .post(RESEND_API_URL)
        .bearer_auth(&cfg.api_key)
        .header(axum::http::header::ACCEPT, "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            eprintln!("[Email] Resend reset request failed: {}", e.without_url());
            EmailSendError::Network
        })?;

    let status = resp.status();
    if status == axum::http::StatusCode::UNAUTHORIZED
        || status == axum::http::StatusCode::FORBIDDEN
    {
        eprintln!("[Email] Resend rejected API key (HTTP {})", status.as_u16());
        return Err(EmailSendError::Unauthorized);
    }
    if !status.is_success() {
        eprintln!("[Email] Resend returned HTTP {}", status.as_u16());
        return Err(EmailSendError::Rejected(status.as_u16()));
    }

    let body = resp.text().await.map_err(|_| EmailSendError::InvalidResponse)?;
    parse_resend_response(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_verification_code_format() {
        for _ in 0..100 {
            let code = generate_verification_code();
            assert_eq!(code.len(), VERIFICATION_CODE_LEN);
            assert!(code.bytes().all(|b| b.is_ascii_digit()));
        }
    }

    #[test]
    fn test_validate_code_format() {
        assert_eq!(validate_code_format("123456"), Ok("123456".to_string()));
        assert_eq!(validate_code_format(" 000042 "), Ok("000042".to_string()));
        assert!(validate_code_format("12345").is_err());
        assert!(validate_code_format("1234567").is_err());
        assert!(validate_code_format("12345a").is_err());
        assert!(validate_code_format("").is_err());
    }

    #[test]
    fn test_hash_and_verify_code_domain_binding() {
        let secret = b"test_secret_key_for_email_verification_1234567890";
        let digest = hash_verification_code("u-1", "User@Gmail.com", "482910", secret);
        assert_eq!(digest.len(), 64);

        assert!(verify_code_hash("u-1", "user@gmail.com", "482910", &digest, secret));
        assert!(!verify_code_hash("u-1", "user@gmail.com", "482911", &digest, secret));
        assert!(!verify_code_hash("u-2", "user@gmail.com", "482910", &digest, secret));
        assert!(!verify_code_hash("u-1", "other@gmail.com", "482910", &digest, secret));
        assert!(!verify_code_hash("u-1", "user@gmail.com", "482910", &digest, b"wrong_secret"));
        assert!(!verify_code_hash("u-1", "user@gmail.com", "482910", "not-hex", secret));
    }

    #[test]
    fn test_escape_html_prevents_markup_injection() {
        let (html, text) = build_verification_email_bodies("<script>alert('x')</script>", "012345");
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"));
        assert!(html.contains("012345"));
        assert!(text.contains("012345"));
    }

    #[test]
    fn test_validate_from_email() {
        assert_eq!(
            validate_from_email("noreply@mail.recro-player.ru"),
            Ok("noreply@mail.recro-player.ru".to_string())
        );
        assert!(validate_from_email("").is_err());
        assert!(validate_from_email("not-an-email").is_err());
        assert!(validate_from_email("bad@domain").is_err());
        assert!(validate_from_email("a@b.ru\r\nBcc: evil@x.ru").is_err());
        assert!(validate_from_email("Recro <noreply@mail.recro-player.ru>").is_err());
    }

    #[test]
    fn test_parse_resend_response() {
        assert_eq!(
            parse_resend_response(r#"{"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}"#),
            Ok(())
        );
        assert_eq!(
            parse_resend_response(r#"{"id":""}"#),
            Err(EmailSendError::InvalidResponse)
        );
        assert_eq!(
            parse_resend_response(r#"{"error":"bad"}"#),
            Err(EmailSendError::InvalidResponse)
        );
        assert_eq!(
            parse_resend_response("not json"),
            Err(EmailSendError::InvalidResponse)
        );
    }

    #[test]
    fn test_mailer_config_debug_redacts_secrets() {
        let cfg = MailerConfig {
            api_key: "re_super_secret_token_value".to_string(),
            from_email: "noreply@mail.recro-player.ru".to_string(),
            sender_name: "Recro".to_string(),
        };
        let rendered = format!("{:?}", cfg);
        assert!(!rendered.contains("re_super_secret_token_value"));
        assert!(rendered.contains("[REDACTED]"));
        assert!(rendered.contains("noreply@mail.recro-player.ru"));
        assert!(rendered.contains("Recro"));
    }

    #[test]
    fn test_password_reset_token_and_email_escape() {
        let token = generate_password_reset_token();
        assert_eq!(token.len(), PASSWORD_RESET_TOKEN_HEX_LEN);
        assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));

        let norm = validate_reset_token_format(&token.to_ascii_uppercase()).unwrap();
        assert_eq!(norm, token);
        assert!(validate_reset_token_format("short").is_err());
        assert!(validate_reset_token_format(&"g".repeat(PASSWORD_RESET_TOKEN_HEX_LEN)).is_err());

        let h1 = hash_password_reset_token(&token);
        let h2 = hash_password_reset_token(&token.to_ascii_uppercase());
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 64);
        assert_ne!(h1, token);

        let (html, _text) = build_password_reset_email_bodies(
            "<b>evil</b>",
            "https://recro-player.ru/?reset_token=abc\" onclick=\"alert(1)",
        );
        assert!(!html.contains("<b>evil</b>"));
        assert!(!html.contains("onclick=\"alert(1)"));
        assert!(html.contains("&lt;b&gt;evil&lt;/b&gt;"));
    }
}
