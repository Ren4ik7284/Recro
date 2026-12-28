use axum::{
    extract::{ConnectInfo, Multipart, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Json},
};
use serde_json::json;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::fs;
use tokio::process::Command;
use uuid::Uuid;

use crate::auth::authenticate_request;
use crate::security::{check_rate_limit, get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

static BG_TRANSCODE_SEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

const DEFAULT_BG_CACHE_MAX_BYTES: u64 = 500 * 1024 * 1024;

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn cleanup_orphaned_bg_temp_files() {
    let temp_dir = std::env::temp_dir();
    let Ok(entries) = std::fs::read_dir(&temp_dir) else {
        return;
    };
    let now = std::time::SystemTime::now();
    let max_age = std::time::Duration::from_secs(1800);
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("raw_bg_") {
            continue;
        }
        let is_old = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| now.duration_since(t).map(|d| d > max_age).unwrap_or(false))
            .unwrap_or(true);
        if is_old {
            let _ = std::fs::remove_file(&path);
        }
    }
}

pub fn enforce_backgrounds_lru_limit() {
    let bg_dir = get_backgrounds_dir();
    if !bg_dir.exists() || !bg_dir.is_dir() {
        return;
    }
    let max_bytes: u64 = std::env::var("BG_CACHE_MAX_BYTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_BG_CACHE_MAX_BYTES);

    let Ok(entries) = std::fs::read_dir(&bg_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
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

fn get_backgrounds_dir() -> PathBuf {
    let prod_path = PathBuf::from("/var/www/recro/cache/backgrounds");
    if prod_path.parent().map(|p| p.exists()).unwrap_or(false) {
        prod_path
    } else {
        PathBuf::from("cache/backgrounds")
    }
}

fn sniff_allowed_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else {
        None
    }
}

fn sanitize_display_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("wallpaper");
    let clean: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '<' | '>' | '|'))
        .take(120)
        .collect();
    let trimmed = clean.trim().trim_matches('.');
    if trimmed.is_empty() {
        "wallpaper".to_string()
    } else {
        trimmed.to_string()
    }
}

fn is_allowed_upload_extension(filename: &str) -> bool {
    let Some((_, ext)) = filename.rsplit_once('.') else {
        return true; // Allow extension-less blobs; magic bytes are strictly enforced
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "mp4" | "webm" | "mov" | "mkv" | "avi"
    )
}

fn looks_like_allowed_video_or_gif(bytes: &[u8]) -> bool {
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return true;
    }
    // WebM / Matroska EBML header
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return true;
    }
    // MP4 / MOV ISO Base Media File Format ('ftyp' at offset 4)
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        return true;
    }
    // AVI ('RIFF....AVI ')
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"AVI " {
        return true;
    }
    false
}

pub async fn upload_background(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, (StatusCode, Json<serde_json::Value>)> {
    let claims = authenticate_request(&state.pool, &headers).await.map_err(|(code, msg)| {
        (code, Json(json!({ "error": msg })))
    })?;
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("bg_upload:{}:{}", claims.sub, client_ip),
        10,
        300,
    )
    .map_err(|code| {
        (
            code,
            Json(json!({ "error": "Too many background uploads, wait a few minutes" })),
        )
    })?;
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("bg_upload_ip:{}", client_ip),
        15,
        300,
    )
    .map_err(|code| {
        (
            code,
            Json(json!({ "error": "Too many background uploads from this IP, wait a few minutes" })),
        )
    })?;

    const MAX_BG_UPLOAD_BYTES: usize = 25 * 1024 * 1024;
    let bg_dir = get_backgrounds_dir();
    fs::create_dir_all(&bg_dir).await.map_err(|e| {
        eprintln!("[BG_UPLOAD] Failed to create dir: {}", e);
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to prepare storage directory" })),
        )
    })?;

    let mut original_name = String::from("wallpaper");
    let mut uploaded_bytes: Option<Vec<u8>> = None;
    let mut content_type = String::new();

    loop {
        let field_opt = multipart.next_field().await.map_err(|_| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Invalid multipart form data" })),
            )
        })?;
        let Some(field) = field_opt else {
            break;
        };
        if let Some(name) = field.file_name() {
            original_name = name.to_string();
        }
        if let Some(ct) = field.content_type() {
            content_type = ct.to_string();
        }
        let data = field.bytes().await.map_err(|e| {
            let status = e.status();
            let msg = if status == StatusCode::PAYLOAD_TOO_LARGE {
                "Background file exceeds 25 MB limit"
            } else {
                "Failed to read uploaded file"
            };
            (status, Json(json!({ "error": msg })))
        })?;
        if data.len() > MAX_BG_UPLOAD_BYTES {
            log_security_event("bg_upload_rejected", &client_ip, &mask_identifier(&claims.username), "too_large");
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "error": "Background file exceeds 25 MB limit" })),
            ));
        }
        uploaded_bytes = Some(data.to_vec());
        break;
    }

    let raw_data = match uploaded_bytes {
        Some(b) if !b.is_empty() => b,
        _ => {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "No file data received" })),
            ));
        }
    };

    let safe_name = sanitize_display_filename(&original_name);
    if !is_allowed_upload_extension(&safe_name) {
        log_security_event("bg_upload_rejected", &client_ip, &mask_identifier(&claims.username), "disallowed_extension");
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Unsupported file extension (allowed: jpg, png, webp, gif, mp4, webm, mov, mkv, avi)" })),
        ));
    }

    let file_id = Uuid::new_v4().to_string();
    let lower_name = safe_name.to_lowercase();
    let is_video = content_type.starts_with("video/")
        || lower_name.ends_with(".mp4")
        || lower_name.ends_with(".webm")
        || lower_name.ends_with(".mov")
        || lower_name.ends_with(".mkv")
        || lower_name.ends_with(".avi");
    let is_gif = content_type.contains("gif") || lower_name.ends_with(".gif");

    if is_video || is_gif {
        if !looks_like_allowed_video_or_gif(&raw_data) {
            log_security_event("bg_upload_rejected", &client_ip, &mask_identifier(&claims.username), "invalid_video_magic");
            return Err((
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Unsupported or invalid video/GIF file format" })),
            ));
        }

        let tmp_input = std::env::temp_dir().join(format!("raw_bg_{}", file_id));
        if let Err(e) = fs::write(&tmp_input, &raw_data).await {
            eprintln!("[BG_UPLOAD] Failed to write temp file: {}", e);
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to buffer file" })),
            ));
        }
        let _tmp_guard = TempFileGuard(tmp_input.clone());

        // Transcode and compress video or GIF into lightweight web-ready MP4 (no network protocols allowed)
        let out_filename = format!("{}.mp4", file_id);
        let out_path = bg_dir.join(&out_filename);

        let _permit = match tokio::time::timeout(
            std::time::Duration::from_secs(5),
            BG_TRANSCODE_SEM.acquire(),
        )
        .await
        {
            Ok(Ok(p)) => p,
            _ => {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({ "error": "Server is busy processing media" })),
                ));
            }
        };

        eprintln!("[BG_UPLOAD] Compressing video/gif to {}", out_path.display());
        let mut cmd = Command::new("ffmpeg");
        cmd.kill_on_drop(true);
        cmd.args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            tmp_input.to_str().unwrap_or(""),
            "-t",
            "20",
            "-r",
            "30",
            "-c:v",
            "libx264",
            "-crf",
            "26",
            "-preset",
            "fast",
            "-threads",
            "1",
            "-max_muxing_queue_size",
            "512",
            "-fs",
            "25M",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "scale=min(1920\\,iw):-2",
            "-an",
            "-movflags",
            "+faststart",
            out_path.to_str().unwrap_or(""),
        ]);
        cmd.stdout(Stdio::null());
        cmd.stderr(Stdio::null());

        let success = if let Ok(mut child) = cmd.spawn() {
            match tokio::time::timeout(std::time::Duration::from_secs(45), child.wait()).await {
                Ok(Ok(status)) => status.success(),
                _ => {
                    let _ = child.kill().await;
                    let _ = fs::remove_file(&out_path).await;
                    false
                }
            }
        } else {
            false
        };

        drop(_tmp_guard);

        if success && out_path.exists() {
            let final_size = fs::metadata(&out_path).await.map(|m| m.len()).unwrap_or(0);
            tokio::task::spawn_blocking(enforce_backgrounds_lru_limit);
            return Ok(Json(json!({
                "status": "ok",
                "url": format!("/cache/backgrounds/{}", out_filename),
                "mediaType": "video",
                "name": safe_name,
                "size": final_size
            })));
        }

        let _ = fs::remove_file(&out_path).await;
        Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": "Failed to process uploaded video or GIF" })),
        ))
    } else {
        let Some(ext) = sniff_allowed_image_ext(&raw_data) else {
            log_security_event("bg_upload_rejected", &client_ip, &mask_identifier(&claims.username), "invalid_image_magic");
            return Err((
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Unsupported image format (JPEG, PNG, WEBP, GIF only)" })),
            ));
        };
        let out_filename = format!("{}.{}", file_id, ext);
        let out_path = bg_dir.join(&out_filename);
        fs::write(&out_path, &raw_data).await.map_err(|e| {
            eprintln!("[BG_UPLOAD] Failed to write image file: {}", e);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to save background image" })),
            )
        })?;
        tokio::task::spawn_blocking(enforce_backgrounds_lru_limit);

        Ok(Json(json!({
            "status": "ok",
            "url": format!("/cache/backgrounds/{}", out_filename),
            "mediaType": "image",
            "name": safe_name,
            "size": raw_data.len()
        })))
    }
}
