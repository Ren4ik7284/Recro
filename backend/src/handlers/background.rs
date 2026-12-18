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
use crate::security::{check_rate_limit, get_client_ip};
use crate::AppState;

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

    let file_id = Uuid::new_v4().to_string();
    let lower_name = original_name.to_lowercase();
    let is_video = content_type.starts_with("video/")
        || lower_name.ends_with(".mp4")
        || lower_name.ends_with(".webm")
        || lower_name.ends_with(".mov")
        || lower_name.ends_with(".mkv");
    let is_gif = content_type.contains("gif") || lower_name.ends_with(".gif");

    if is_video || is_gif {
        if !looks_like_allowed_video_or_gif(&raw_data) {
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

        // Transcode and compress video or GIF into lightweight web-ready MP4 (no network protocols allowed)
        let out_filename = format!("{}.mp4", file_id);
        let out_path = bg_dir.join(&out_filename);

        let _permit = match tokio::time::timeout(
            std::time::Duration::from_secs(5),
            state.heavy_process_semaphore.acquire(),
        )
        .await
        {
            Ok(Ok(p)) => p,
            _ => {
                let _ = fs::remove_file(&tmp_input).await;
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
            "-y",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            tmp_input.to_str().unwrap_or(""),
            "-c:v",
            "libx264",
            "-crf",
            "26",
            "-preset",
            "fast",
            "-threads",
            "1",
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
            match tokio::time::timeout(std::time::Duration::from_secs(120), child.wait()).await {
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

        let _ = fs::remove_file(&tmp_input).await;

        if success && out_path.exists() {
            let final_size = fs::metadata(&out_path).await.map(|m| m.len()).unwrap_or(0);
            return Ok(Json(json!({
                "status": "ok",
                "url": format!("/cache/backgrounds/{}", out_filename),
                "mediaType": "video",
                "name": original_name,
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

        Ok(Json(json!({
            "status": "ok",
            "url": format!("/cache/backgrounds/{}", out_filename),
            "mediaType": "image",
            "name": original_name,
            "size": raw_data.len()
        })))
    }
}
