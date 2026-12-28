use axum::{
    body::Bytes,
    extract::{ConnectInfo, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use crate::models::CoverParams;
use crate::security::{check_rate_limit, check_url_ssrf, get_client_ip};
use crate::AppState as BackendState;

const MAX_EXTERNAL_URL_LEN: usize = 2048;
const DEFAULT_COVER_DISK_CACHE_MAX_BYTES: u64 = 200 * 1024 * 1024;

static RESOLVE_HTTP_CLIENT: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(|| {
    crate::security::build_ssrf_safe_client(
        Duration::from_secs(12),
        10,
        Some("facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"),
    )
});

static RESOLVE_NO_REDIRECT_CLIENT: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(|| {
    crate::security::build_ssrf_safe_client(Duration::from_secs(8), 0, None)
});

fn is_http_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && url.len() <= MAX_EXTERNAL_URL_LEN
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

#[derive(Deserialize)]
pub struct ResolveMediaParams {
    pub url: String,
}

#[derive(Serialize)]
pub struct ResolveMediaResponse {
    pub success: bool,
    pub media_url: String,
    pub media_type: String, // "video" or "image"
    pub original_url: String,
    pub title: Option<String>,
}

pub async fn resolve_media(
    State(state): State<BackendState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<ResolveMediaParams>,
) -> Result<Json<ResolveMediaResponse>, (StatusCode, String)> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("resolve_media:{}", client_ip),
        20,
        60,
    )
    .map_err(|code| (code, "Too many resolve requests".to_string()))?;

    let raw_target = params.url.trim();
    if raw_target.is_empty() || raw_target.len() > MAX_EXTERNAL_URL_LEN {
        return Err((StatusCode::BAD_REQUEST, "Invalid URL".to_string()));
    }

    if check_url_ssrf(raw_target).await.is_err() {
        return Err((StatusCode::BAD_REQUEST, "Invalid or prohibited URL".to_string()));
    }

    let lower = raw_target.to_lowercase();

    // 1. Прямые ссылки на видео
    if lower.ends_with(".mp4") || lower.ends_with(".webm") || lower.ends_with(".mov") || lower.ends_with(".m4v") {
        return Ok(Json(ResolveMediaResponse {
            success: true,
            media_url: raw_target.to_string(),
            media_type: "video".to_string(),
            original_url: raw_target.to_string(),
            title: Some("Direct Video".to_string()),
        }));
    }

    // 2. Прямые ссылки на изображения/GIF
    if lower.ends_with(".gif") || lower.ends_with(".webp") || lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        return Ok(Json(ResolveMediaResponse {
            success: true,
            media_url: raw_target.to_string(),
            media_type: "image".to_string(),
            original_url: raw_target.to_string(),
            title: Some("Direct Image/GIF".to_string()),
        }));
    }

    // 3. Pinterest (pin.it или pinterest.com)
    let is_pinterest = lower.contains("pin.it") || lower.contains("pinterest.");
    let client = &*RESOLVE_HTTP_CLIENT;

    let mut target_url = raw_target.to_string();

    // Если это короткая ссылка pin.it, следуем за редиректом
    if crate::security::is_allowed_host(raw_target, &["pin.it"]) {
        let no_redirect_client = &*RESOLVE_NO_REDIRECT_CLIENT;

        if let Ok(resp) = no_redirect_client.get(raw_target).send().await {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION) {
                if let Ok(loc_str) = loc.to_str() {
                    if let Ok(base) = reqwest::Url::parse(raw_target) {
                        if let Ok(resolved_loc) = base.join(loc_str) {
                            let loc_url = resolved_loc.to_string();
                            if check_url_ssrf(&loc_url).await.is_ok() {
                                target_url = loc_url;
                            }
                        }
                    }
                }
            }
        }
    }

    // Извлекаем pin ID если есть (например из /pin/1058838562413046444/)
    let pin_id_opt = if let Some(pos) = target_url.find("/pin/") {
        let slice = &target_url[pos + 5..];
        let id_part: String = slice.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !id_part.is_empty() {
            Some(id_part)
        } else {
            None
        }
    } else {
        None
    };

    let fetch_url = if let Some(ref pin_id) = pin_id_opt {
        format!("https://www.pinterest.com/pin/{}/", pin_id)
    } else {
        target_url.clone()
    };

    if check_url_ssrf(&fetch_url).await.is_err() {
        return Err((StatusCode::BAD_REQUEST, "Invalid or prohibited URL".to_string()));
    }

    let mut page_resp = client.get(&fetch_url).send().await
        .map_err(|_| (StatusCode::BAD_GATEWAY, "Failed to fetch target URL".to_string()))?;

    const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;
    if page_resp.content_length().is_some_and(|l| l > MAX_PAGE_BYTES as u64) {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, "Target page too large".to_string()));
    }
    let mut page_buf = Vec::new();
    while let Ok(Some(chunk)) = page_resp.chunk().await {
        if page_buf.len() + chunk.len() > MAX_PAGE_BYTES {
            break;
        }
        page_buf.extend_from_slice(&chunk);
    }
    let body = String::from_utf8_lossy(&page_buf).into_owned();

    // Проверяем наличие mp4 (видео обои Pinterest)
    if is_pinterest || body.contains(".mp4") {
        if let Some(pos) = body.find("https://v1.pinimg.com/videos/iht/") {
            let slice = &body[pos..];
            if let Some(end) = slice.find(".mp4") {
                let mp4_url = &slice[..end + 4];
                if is_http_url(mp4_url) {
                    return Ok(Json(ResolveMediaResponse {
                        success: true,
                        media_url: mp4_url.to_string(),
                        media_type: "video".to_string(),
                        original_url: raw_target.to_string(),
                        title: Some("Pinterest Animated Wallpaper".to_string()),
                    }));
                }
            }
        }

        // Любой .mp4 в теле
        if let Some(pos) = body.find("https://") {
            let mut search_slice = &body[pos..];
            while let Some(mp4_idx) = search_slice.find(".mp4") {
                let candidate = &search_slice[..mp4_idx + 4];
                if let Some(http_pos) = candidate.rfind("https://") {
                    let mp4_url = &candidate[http_pos..];
                    if !mp4_url.contains(' ') && !mp4_url.contains('"') && !mp4_url.contains('\\') {
                        return Ok(Json(ResolveMediaResponse {
                            success: true,
                            media_url: mp4_url.to_string(),
                            media_type: "video".to_string(),
                            original_url: raw_target.to_string(),
                            title: Some("Video Background".to_string()),
                        }));
                    }
                }
                search_slice = &search_slice[mp4_idx + 4..];
            }
        }
    }

    // Проверяем OpenGraph og:video
    if let Some(pos) = body.find("property=\"og:video\"") {
        let start = body.floor_char_boundary(pos.saturating_sub(100));
        let end = body.ceil_char_boundary(std::cmp::min(body.len(), pos + 250));
        let snippet = &body[start..end];
        if let Some(c_pos) = snippet.find("content=\"") {
            let after = &snippet[c_pos + 9..];
            if let Some(end) = after.find('"') {
                let video_url = &after[..end];
                if is_http_url(video_url) {
                    return Ok(Json(ResolveMediaResponse {
                        success: true,
                        media_url: video_url.to_string(),
                        media_type: "video".to_string(),
                        original_url: raw_target.to_string(),
                        title: Some("Video Wallpaper".to_string()),
                    }));
                }
            }
        }
    }

    // Проверяем high-res Pinterest image (originals)
    if let Some(pos) = body.find("https://i.pinimg.com/originals/") {
        let slice = &body[pos..];
        if let Some(end) = slice.find('"') {
            let img_url = &slice[..end];
            if is_http_url(img_url) {
                return Ok(Json(ResolveMediaResponse {
                    success: true,
                    media_url: img_url.to_string(),
                    media_type: "image".to_string(),
                    original_url: raw_target.to_string(),
                    title: Some("Pinterest Image".to_string()),
                }));
            }
        }
    }

    // Проверяем og:image
    if let Some(pos) = body.find("property=\"og:image\"") {
        let start = body.floor_char_boundary(pos.saturating_sub(100));
        let end = body.ceil_char_boundary(std::cmp::min(body.len(), pos + 250));
        let snippet = &body[start..end];
        if let Some(c_pos) = snippet.find("content=\"") {
            let after = &snippet[c_pos + 9..];
            if let Some(end) = after.find('"') {
                let img_url = &after[..end];
                if is_http_url(img_url) {
                    return Ok(Json(ResolveMediaResponse {
                        success: true,
                        media_url: img_url.to_string(),
                        media_type: "image".to_string(),
                        original_url: raw_target.to_string(),
                        title: Some("Web Image".to_string()),
                    }));
                }
            }
        }
    }

    // Фолбек на переданный URL
    Ok(Json(ResolveMediaResponse {
        success: true,
        media_url: raw_target.to_string(),
        media_type: if lower.contains("video") || lower.contains(".mp4") { "video".to_string() } else { "image".to_string() },
        original_url: raw_target.to_string(),
        title: Some("Custom Media".to_string()),
    }))
}

pub async fn health_check() -> &'static str {
    "Recro // Rust Engine Online"
}

fn quick_xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn generate_svg_cover(title: &str, artist: &str) -> String {
    let mut hash: u64 = 5381;
    for b in format!("{} {}", artist, title).bytes() {
        hash = (hash << 5).wrapping_add(hash).wrapping_add(b as u64);
    }

    let palettes = [
        ("#6366f1", "#ec4899"), // Indigo -> Pink
        ("#8b5cf6", "#06b6d4"), // Violet -> Cyan
        ("#3b82f6", "#10b981"), // Blue -> Emerald
        ("#f43f5e", "#fb923c"), // Rose -> Orange
        ("#a855f7", "#ec4899"), // Purple -> Pink
        ("#06b6d4", "#3b82f6"), // Cyan -> Blue
        ("#e11d48", "#9333ea"), // Crimson -> Purple
    ];
    let (c1, c2) = palettes[(hash as usize) % palettes.len()];

    let display_artist = if artist.trim().is_empty() {
        "SIGNAL"
    } else {
        artist.trim()
    };
    let display_title = if title.trim().is_empty() {
        "AUDIO"
    } else {
        title.trim()
    };

    let initials = display_artist
        .split_whitespace()
        .filter_map(|w| w.chars().next())
        .take(2)
        .collect::<String>()
        .to_uppercase();
    let initials = if initials.is_empty() {
        "SG".to_string()
    } else {
        initials
    };

    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500" viewBox="0 0 500 500">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#070a13"/>
      <stop offset="50%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#020617"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="{c1}"/>
      <stop offset="100%" stop-color="{c2}"/>
    </linearGradient>
    <radialGradient id="glowGrad" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="{c1}" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="{c2}" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="{c2}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="500" height="500" rx="24" fill="url(#bg)"/>
  <circle cx="250" cy="210" r="185" fill="url(#glowGrad)"/>
  <circle cx="250" cy="210" r="100" fill="none" stroke="url(#accent)" stroke-width="2.5" opacity="0.45"/>
  <circle cx="250" cy="210" r="70" fill="none" stroke="url(#accent)" stroke-width="1.5" stroke-dasharray="5 7" opacity="0.55"/>
  <circle cx="250" cy="210" r="42" fill="#090d16" stroke="url(#accent)" stroke-width="2.5"/>
  <text x="250" y="222" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="28" font-weight="800" fill="#ffffff" letter-spacing="2">{initials}</text>
  <text x="250" y="375" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="22" font-weight="700" fill="#f8fafc" letter-spacing="0.5">{title_esc}</text>
  <text x="250" y="410" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="16" font-weight="500" fill="#94a3b8" letter-spacing="0.5">{artist_esc}</text>
</svg>"##,
        c1 = c1,
        c2 = c2,
        initials = quick_xml_escape(&initials),
        title_esc = quick_xml_escape(display_title),
        artist_esc = quick_xml_escape(display_artist),
    )
}

static COVER_HTTP_CLIENT: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(|| {
    crate::security::build_ssrf_safe_client(Duration::from_millis(5000), 5, None)
});

fn sniff_raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn sanitize_cover_content_type(raw_ct: &str, bytes: &[u8]) -> Option<&'static str> {
    let base_ct = raw_ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if base_ct.contains("svg") {
        return None;
    }
    match base_ct.as_str() {
        "image/jpeg" | "image/jpg" => Some("image/jpeg"),
        "image/png" => Some("image/png"),
        "image/webp" => Some("image/webp"),
        "image/gif" => Some("image/gif"),
        "image/avif" => Some("image/avif"),
        "image/bmp" => Some("image/bmp"),
        "image/x-icon" | "image/vnd.microsoft.icon" => Some("image/x-icon"),
        "application/octet-stream" => sniff_raster_mime(bytes),
        _ => None,
    }
}

const MAX_COVER_CACHE_ITEMS: usize = 250;
const MAX_COVER_CACHE_BYTES: usize = 24 * 1024 * 1024;
const MAX_CACHEABLE_COVER_BYTES: usize = 1024 * 1024;

fn insert_cover_cache_map(
    cover_cache: &crate::CoverCache,
    key: String,
    bytes: Bytes,
    ct: HeaderValue,
) {
    if bytes.is_empty() || bytes.len() > MAX_CACHEABLE_COVER_BYTES {
        return;
    }
    if let Ok(mut guard) = cover_cache.lock() {
        let now = Instant::now();
        let max_age = Duration::from_secs(86400);
        guard.retain(|_, (_, _, cached_at)| now.duration_since(*cached_at) < max_age);

        let mut total_bytes: usize = guard.values().map(|(b, _, _)| b.len()).sum();
        while guard.len() >= MAX_COVER_CACHE_ITEMS || total_bytes + bytes.len() > MAX_COVER_CACHE_BYTES {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, (_, _, at))| *at)
                .map(|(k, _)| k.clone())
            {
                if let Some((removed, _, _)) = guard.remove(&oldest_key) {
                    total_bytes = total_bytes.saturating_sub(removed.len());
                } else {
                    break;
                }
            } else {
                break;
            }
        }
        guard.insert(key, (bytes, ct, now));
    }
}

fn insert_cover_cache(
    state: &BackendState,
    key: String,
    bytes: Bytes,
    ct: HeaderValue,
) {
    insert_cover_cache_map(&state.cover_cache, key, bytes, ct);
}

static COVER_RESIZE_SEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

fn normalize_cover_width(w: Option<u32>) -> Option<u32> {
    match w {
        Some(v) if v > 0 && v <= 140 => Some(120),
        Some(v) if v > 140 && v <= 320 => Some(240),
        _ => None,
    }
}

fn cover_cache_hash(key: &str) -> String {
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0xaf63bd4c8601b7df;
    for &b in key.as_bytes() {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 = h2.wrapping_mul(0x100000001b3);
        h2 ^= b as u64;
    }
    format!("{:016x}{:016x}", h1, h2)
}

fn get_cover_disk_cache_path(key: &str) -> Option<std::path::PathBuf> {
    let base_dir = std::env::var("CACHE_DIR").unwrap_or_else(|_| "/var/www/recro/cache".to_string());
    let base_path = std::path::Path::new(&base_dir);
    if !base_path.exists() {
        return None;
    }
    let covers_dir = base_path.join("covers");
    if std::fs::create_dir_all(&covers_dir).is_err() {
        return None;
    }
    Some(covers_dir.join(format!("{}.webp", cover_cache_hash(key))))
}

pub fn enforce_covers_lru_limit() {
    let base_dir = std::env::var("CACHE_DIR").unwrap_or_else(|_| "/var/www/recro/cache".to_string());
    let covers_dir = std::path::Path::new(&base_dir).join("covers");
    if !covers_dir.exists() || !covers_dir.is_dir() {
        return;
    }
    let max_bytes: u64 = std::env::var("COVER_CACHE_MAX_BYTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_COVER_DISK_CACHE_MAX_BYTES);

    let Ok(entries) = std::fs::read_dir(&covers_dir) else {
        return;
    };
    let mut files: Vec<(std::path::PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                let len = meta.len();
                let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                total_bytes = total_bytes.saturating_add(len);
                files.push((path, len, mtime));
            }
        }
    }
    if total_bytes <= max_bytes {
        return;
    }
    files.sort_by_key(|(_, _, mtime)| *mtime);
    for (path, len, _) in files {
        if total_bytes <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
        }
    }
}

async fn resize_cover_webp(raw: &[u8], width: u32) -> Option<Vec<u8>> {
    use tokio::io::AsyncWriteExt;
    let _permit = COVER_RESIZE_SEM.acquire().await.ok()?;
    let vf = format!(
        "scale={0}:{0}:force_original_aspect_ratio=increase,crop={0}:{0}",
        width
    );
    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.kill_on_drop(true)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .args([
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "pipe",
            "-threads",
            "1",
            "-i",
            "pipe:0",
            "-vf",
            &vf,
            "-frames:v",
            "1",
            "-f",
            "webp",
            "-q:v",
            "80",
            "-compression_level",
            "4",
            "pipe:1",
        ]);

    let mut child = cmd.spawn().ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(raw).await;
        let _ = stdin.shutdown().await;
    }
    let out = tokio::time::timeout(Duration::from_secs(4), child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if out.status.success() && !out.stdout.is_empty() {
        Some(out.stdout)
    } else {
        None
    }
}

pub async fn proxy_cover(
    State(state): State<BackendState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<CoverParams>,
) -> Result<Response, StatusCode> {
    let raw_target = params.url.as_deref().unwrap_or("").trim();
    if raw_target.len() > MAX_EXTERNAL_URL_LEN {
        return Err(StatusCode::BAD_REQUEST);
    }
    let title = params.title.as_deref().unwrap_or("").trim();
    let artist = params.artist.as_deref().unwrap_or("").trim();
    let target_w = normalize_cover_width(params.w);

    // Cache key incorporates URL or Title+Artist plus discrete target width
    let base_key = if !raw_target.is_empty() {
        raw_target.to_string()
    } else {
        format!("meta:{}:{}", artist, title)
    };
    let cache_key = match target_w {
        Some(w) => format!("{}:w{}", base_key, w),
        None => base_key,
    };

    // 1. In-Memory RAM Cache: Sub-millisecond serving directly from memory!
    if let Ok(guard) = state.cover_cache.lock() {
        if let Some((cached_bytes, cached_ct, cached_at)) = guard.get(&cache_key) {
            if cached_at.elapsed() < Duration::from_secs(604800) && !cached_bytes.is_empty() {
                let mut res_headers = HeaderMap::new();
                res_headers.insert(header::CONTENT_TYPE, cached_ct.clone());
                res_headers.insert(
                    header::X_CONTENT_TYPE_OPTIONS,
                    HeaderValue::from_static("nosniff"),
                );
                if cached_ct.to_str().unwrap_or("").contains("svg") {
                    res_headers.insert(
                        header::CONTENT_SECURITY_POLICY,
                        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
                    );
                }
                res_headers.insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=2592000, immutable"),
                );
                return Ok((StatusCode::OK, res_headers, cached_bytes.clone()).into_response());
            }
        }
    }

    // 1.5 Persistent disk cache for resized WebP thumbnails on VPS
    let disk_cache_path = if target_w.is_some() {
        get_cover_disk_cache_path(&cache_key)
    } else {
        None
    };
    if let Some(ref disk_path) = disk_cache_path {
        if let Ok(disk_bytes) = tokio::fs::read(disk_path).await {
            if !disk_bytes.is_empty() {
                let bytes = Bytes::from(disk_bytes);
                let ct = HeaderValue::from_static("image/webp");
                insert_cover_cache(&state, cache_key.clone(), bytes.clone(), ct.clone());
                let mut res_headers = HeaderMap::new();
                res_headers.insert(header::CONTENT_TYPE, ct);
                res_headers.insert(
                    header::X_CONTENT_TYPE_OPTIONS,
                    HeaderValue::from_static("nosniff"),
                );
                res_headers.insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=2592000, immutable"),
                );
                return Ok((StatusCode::OK, res_headers, bytes).into_response());
            }
        }
    }

    // 2. If valid HTTP target is supplied, attempt fetch with intelligent fallback
    if !raw_target.is_empty() && (raw_target.starts_with("http://") || raw_target.starts_with("https://")) {
        let client_ip = get_client_ip(&headers, Some(addr));
        check_rate_limit(
            &state.endpoint_rate_limits,
            &format!("cover_fetch:{}", client_ip),
            120,
            60,
        )?;
        if check_url_ssrf(raw_target).await.is_ok() {
            let mut candidate_urls = Vec::new();

            if let Some(tw) = target_w {
                if raw_target.contains("mzstatic.com") && raw_target.contains("600x600bb") {
                    let sz = if tw <= 120 { "200x200bb" } else { "300x300bb" };
                    candidate_urls.push(raw_target.replace("600x600bb", sz));
                    candidate_urls.push(raw_target.to_string());
                } else if raw_target.contains("maxresdefault.jpg")
                    || raw_target.contains("sddefault.jpg")
                    || raw_target.contains("hqdefault.jpg")
                {
                    let mq = raw_target
                        .replace("maxresdefault.jpg", "mqdefault.jpg")
                        .replace("sddefault.jpg", "mqdefault.jpg")
                        .replace("hqdefault.jpg", "mqdefault.jpg");
                    let hq = raw_target
                        .replace("maxresdefault.jpg", "hqdefault.jpg")
                        .replace("sddefault.jpg", "hqdefault.jpg");
                    candidate_urls.push(mq);
                    if hq != raw_target {
                        candidate_urls.push(hq);
                    }
                    candidate_urls.push(raw_target.to_string());
                } else if raw_target.contains("-t500x500.")
                    || raw_target.contains("-original.")
                    || raw_target.contains("-large.")
                {
                    let pref = if tw <= 120 { "-large." } else { "-t300x300." };
                    candidate_urls.push(
                        raw_target
                            .replace("-t500x500.", pref)
                            .replace("-original.", pref)
                            .replace("-large.", pref),
                    );
                    candidate_urls.push(raw_target.to_string());
                } else if raw_target.contains("/1000x1000-")
                    || raw_target.contains("/500x500-")
                    || raw_target.contains("/250x250-")
                {
                    let pref = if tw <= 120 { "/120x120-" } else { "/250x250-" };
                    candidate_urls.push(
                        raw_target
                            .replace("/1000x1000-", pref)
                            .replace("/500x500-", pref)
                            .replace("/250x250-", pref),
                    );
                    candidate_urls.push(raw_target.to_string());
                }
            } else {
                // 1. YouTube Lossless Visual Scaling: prefer maxresdefault (1080p) -> sddefault (640p) -> hqdefault (480p)
                if raw_target.contains("hqdefault.jpg") || raw_target.contains("mqdefault.jpg") || raw_target.contains("sddefault.jpg") {
                    candidate_urls.push(raw_target.replace("hqdefault.jpg", "maxresdefault.jpg").replace("mqdefault.jpg", "maxresdefault.jpg").replace("sddefault.jpg", "maxresdefault.jpg"));
                    candidate_urls.push(raw_target.replace("hqdefault.jpg", "sddefault.jpg").replace("mqdefault.jpg", "sddefault.jpg"));
                    candidate_urls.push(raw_target.to_string());
                } else if raw_target.contains("maxresdefault.jpg") {
                    candidate_urls.push(raw_target.to_string());
                    candidate_urls.push(raw_target.replace("maxresdefault.jpg", "sddefault.jpg"));
                    candidate_urls.push(raw_target.replace("maxresdefault.jpg", "hqdefault.jpg"));
                }

                // 2. SoundCloud Lossless Visual Scaling: prefer -t500x500 (500x500) / -original -> -large (100x100)
                if raw_target.contains("-large.") {
                    candidate_urls.push(raw_target.replace("-large.", "-t500x500."));
                    candidate_urls.push(raw_target.replace("-large.", "-original."));
                    candidate_urls.push(raw_target.to_string());
                } else if raw_target.contains("-t500x500.") {
                    candidate_urls.push(raw_target.replace("-t500x500.", "-original."));
                    candidate_urls.push(raw_target.to_string());
                    candidate_urls.push(raw_target.replace("-t500x500.", "-large."));
                } else if raw_target.contains("-original.") {
                    candidate_urls.push(raw_target.to_string());
                    candidate_urls.push(raw_target.replace("-original.", "-t500x500."));
                    candidate_urls.push(raw_target.replace("-original.", "-large."));
                }

                // 3. Deezer Lossless Visual Scaling: prefer 1000x1000 -> 500x500 -> 250x250
                if raw_target.contains("/250x250-") || raw_target.contains("/120x120-") {
                    candidate_urls.push(raw_target.replace("/250x250-", "/1000x1000-").replace("/120x120-", "/1000x1000-"));
                    candidate_urls.push(raw_target.replace("/120x120-", "/500x500-").replace("/250x250-", "/500x500-"));
                    candidate_urls.push(raw_target.to_string());
                }
            }

            if candidate_urls.is_empty() {
                candidate_urls.push(raw_target.to_string());
            }

            let client = &*COVER_HTTP_CLIENT;
            for cand in candidate_urls {
                if let Ok(mut resp) = client
                    .get(&cand)
                    .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        const MAX_PROXY_COVER_BYTES: usize = 10 * 1024 * 1024;
                        if resp.content_length().is_some_and(|l| l > MAX_PROXY_COVER_BYTES as u64) {
                            continue;
                        }
                        let content_type = resp
                            .headers()
                            .get(header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("image/jpeg")
                            .to_string();

                        let ct_lower = content_type.to_ascii_lowercase();
                        let base_ct = ct_lower.split(';').next().unwrap_or("").trim();
                        if !base_ct.contains("svg") && (base_ct.starts_with("image/") || base_ct == "application/octet-stream") {
                            let mut buf = Vec::new();
                            let mut exceeded = false;
                            while let Ok(Some(chunk)) = resp.chunk().await {
                                if buf.len() + chunk.len() > MAX_PROXY_COVER_BYTES {
                                    exceeded = true;
                                    break;
                                }
                                buf.extend_from_slice(&chunk);
                            }
                            if !exceeded && !buf.is_empty() {
                                if let Some(safe_mime) = sanitize_cover_content_type(&content_type, &buf) {
                                    let (bytes, valid_ct) = if let (Some(tw), true) = (target_w, safe_mime != "image/gif") {
                                        if let Some(resized) = resize_cover_webp(&buf, tw).await {
                                            if let Some(ref disk_path) = disk_cache_path {
                                                let path_clone = disk_path.clone();
                                                let data_clone = resized.clone();
                                                tokio::spawn(async move {
                                                    let tmp = path_clone.with_extension("webp.tmp");
                                                    if tokio::fs::write(&tmp, &data_clone).await.is_ok() {
                                                        let _ = tokio::fs::rename(&tmp, &path_clone).await;
                                                    }
                                                });
                                            }
                                            (Bytes::from(resized), HeaderValue::from_static("image/webp"))
                                        } else {
                                            (Bytes::from(buf), HeaderValue::from_static(safe_mime))
                                        }
                                    } else {
                                        (Bytes::from(buf), HeaderValue::from_static(safe_mime))
                                    };

                                    // Store in RAM cache with LRU / TTL / byte-budget eviction protection
                                    insert_cover_cache(&state, cache_key.clone(), bytes.clone(), valid_ct.clone());

                                    let mut res_headers = HeaderMap::new();
                                    res_headers.insert(header::CONTENT_TYPE, valid_ct);
                                    res_headers.insert(
                                        header::X_CONTENT_TYPE_OPTIONS,
                                        HeaderValue::from_static("nosniff"),
                                    );
                                    res_headers.insert(
                                        header::CACHE_CONTROL,
                                        HeaderValue::from_static("public, max-age=2592000, immutable"),
                                    );

                                    return Ok((StatusCode::OK, res_headers, bytes).into_response());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Guaranteed Unbreakable SVG Generator:
    // If the network image fails, expires or is missing, NEVER return a broken 404/502!
    // Produce a stylish, modern neon SVG cover with genre glow and typography.
    let svg = generate_svg_cover(title, artist);
    let svg_bytes = Bytes::from(svg);
    let svg_ct = HeaderValue::from_static("image/svg+xml; charset=utf-8");

    insert_cover_cache(&state, cache_key, svg_bytes.clone(), svg_ct.clone());

    let mut res_headers = HeaderMap::new();
    res_headers.insert(header::CONTENT_TYPE, svg_ct);
    res_headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res_headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    res_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400, immutable"),
    );

    Ok((StatusCode::OK, res_headers, svg_bytes).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    #[test]
    fn test_cover_cache_enforces_item_and_byte_limits() {
        let cache: crate::CoverCache = Arc::new(Mutex::new(HashMap::new()));
        let ct = HeaderValue::from_static("image/jpeg");

        // Oversized (> 1 MB) item must not be cached in RAM
        let huge = Bytes::from(vec![1u8; MAX_CACHEABLE_COVER_BYTES + 10]);
        insert_cover_cache_map(&cache, "huge".to_string(), huge, ct.clone());
        assert_eq!(cache.lock().unwrap().len(), 0);

        // Insert 30 items * 1 MB => byte limit (24 MB) keeps <= 24 items
        for i in 0..30 {
            let chunk = Bytes::from(vec![2u8; MAX_CACHEABLE_COVER_BYTES]);
            insert_cover_cache_map(&cache, format!("k{}", i), chunk, ct.clone());
        }
        let guard = cache.lock().unwrap();
        let total: usize = guard.values().map(|(b, _, _)| b.len()).sum();
        assert!(total <= MAX_COVER_CACHE_BYTES);
        assert!(guard.len() <= MAX_COVER_CACHE_ITEMS);
        assert!(guard.contains_key("k29"));
    }

    #[test]
    fn test_normalize_cover_width_and_svg_no_blur() {
        assert_eq!(normalize_cover_width(None), None);
        assert_eq!(normalize_cover_width(Some(0)), None);
        assert_eq!(normalize_cover_width(Some(44)), Some(120));
        assert_eq!(normalize_cover_width(Some(120)), Some(120));
        assert_eq!(normalize_cover_width(Some(240)), Some(240));
        assert_eq!(normalize_cover_width(Some(600)), None);

        let svg = generate_svg_cover("Don't Stop", "Artist");
        assert!(!svg.contains("feGaussianBlur"));
        assert!(svg.contains("radialGradient"));
    }
}
