use axum::{
    body::Body,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use std::process::Stdio;
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio::process::Command;
use tokio_util::io::ReaderStream;

use super::helpers::*;

const MTIME_TOUCH_INTERVAL: Duration = Duration::from_secs(3600);

static CACHE_DIR_PATH: LazyLock<String> = LazyLock::new(|| {
    let dir = std::env::var("CACHE_DIR").unwrap_or_else(|_| "/var/www/recro/cache".to_string());
    let _ = std::fs::create_dir_all(&dir);
    dir
});

pub(super) fn get_cache_dir() -> &'static str {
    CACHE_DIR_PATH.as_str()
}

pub(super) async fn serve_cached_audio_file(
    cache_file_path: &str,
    cache_mime: &str,
    quality_tier: &str,
    headers: &HeaderMap,
    is_prefetch: bool,
    is_aac: bool,
) -> Option<Response> {
    let mut file = tokio::fs::File::open(cache_file_path).await.ok()?;
    let meta = file.metadata().await.ok()?;
    let total_size = meta.len();
    if total_size <= 100_000 {
        return None;
    }

    if is_prefetch {
        return Some(StatusCode::NO_CONTENT.into_response());
    }

    let should_touch = meta
        .modified()
        .ok()
        .and_then(|m| std::time::SystemTime::now().duration_since(m).ok())
        .map(|age| age >= MTIME_TOUCH_INTERVAL)
        .unwrap_or(false);
    if should_touch {
        touch_cache_file_mtime(cache_file_path.to_string());
    }

    let mut res_headers = HeaderMap::new();
    res_headers.insert(header::CONTENT_TYPE, cache_mime.parse().unwrap());
    res_headers.insert(header::ACCEPT_RANGES, header::HeaderValue::from_static("bytes"));
    res_headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("public, max-age=604800, immutable"));
    if is_aac {
        insert_aac_headers(&mut res_headers, "160k", quality_tier);
    } else {
        insert_audio_quality_headers(&mut res_headers, quality_tier);
    }

    if let Some(range_header) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_byte_range(range_header, total_size) {
            if file.seek(SeekFrom::Start(start)).await.is_ok() {
                let length_to_read = end - start + 1;
                let limited_reader = file.take(length_to_read);
                let stream = tokio_util::io::ReaderStream::new(limited_reader);
                let body = Body::from_stream(stream);

                res_headers.insert(header::CONTENT_LENGTH, length_to_read.to_string().parse().unwrap());
                res_headers.insert(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, end, total_size).parse().unwrap());

                return Some((StatusCode::PARTIAL_CONTENT, res_headers, body).into_response());
            }
        } else {
            let mut err_headers = HeaderMap::new();
            err_headers.insert(header::CONTENT_RANGE, format!("bytes */{}", total_size).parse().unwrap());
            return Some((StatusCode::RANGE_NOT_SATISFIABLE, err_headers, Body::empty()).into_response());
        }
    }

    let stream = tokio_util::io::ReaderStream::new(file);
    let body = Body::from_stream(stream);
    res_headers.insert(header::CONTENT_LENGTH, total_size.to_string().parse().unwrap());
    Some((StatusCode::OK, res_headers, body).into_response())
}

pub(super) async fn serve_cached_audio_seek(
    cache_file_path: &str,
    seek_sec: u64,
    is_copy: bool,
    is_lossless: bool,
    quality_tier: &str,
) -> Option<Response> {
    let meta = tokio::fs::metadata(cache_file_path).await.ok()?;
    if meta.len() <= 100_000 {
        return None;
    }

    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-ss".to_string(),
        seek_sec.to_string(),
        "-i".to_string(),
        cache_file_path.to_string(),
        "-vn".to_string(),
    ];

    let mime = if is_lossless {
        args.extend([
            "-c:a".to_string(),
            "flac".to_string(),
            "-f".to_string(),
            "flac".to_string(),
            "pipe:1".to_string(),
        ]);
        "audio/flac"
    } else if is_copy {
        args.extend([
            "-c:a".to_string(),
            "copy".to_string(),
            "-f".to_string(),
            "mp3".to_string(),
            "-flush_packets".to_string(),
            "1".to_string(),
            "pipe:1".to_string(),
        ]);
        "audio/mpeg"
    } else {
        let bitrate = if quality_tier == "low" { "128k" } else { "192k" };
        args.extend([
            "-c:a".to_string(),
            "libmp3lame".to_string(),
            "-b:a".to_string(),
            bitrate.to_string(),
            "-compression_level".to_string(),
            "7".to_string(),
            "-threads".to_string(),
            "1".to_string(),
            "-f".to_string(),
            "mp3".to_string(),
            "-flush_packets".to_string(),
            "1".to_string(),
            "pipe:1".to_string(),
        ]);
        "audio/mpeg"
    };

    let mut cmd = Command::new("ffmpeg");
    cmd.kill_on_drop(true)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;

    let mut first_buf = vec![0u8; 32 * 1024];
    let first_n = match tokio::time::timeout(Duration::from_secs(5), stdout.read(&mut first_buf)).await {
        Ok(Ok(n)) if n > 0 => n,
        _ => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return None;
        }
    };
    let first_chunk = axum::body::Bytes::copy_from_slice(&first_buf[..first_n]);

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(16);
    tokio::spawn(async move {
        use tokio_stream::StreamExt;
        let mut disconnected = false;
        if tx.send(Ok(first_chunk)).await.is_err() {
            disconnected = true;
        } else {
            let mut reader_stream = ReaderStream::with_capacity(stdout, 64 * 1024);
            while let Some(chunk_res) = reader_stream.next().await {
                match chunk_res {
                    Ok(bytes) => {
                        if tx.send(Ok(bytes)).await.is_err() {
                            disconnected = true;
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        disconnected = true;
                        break;
                    }
                }
            }
        }
        if disconnected {
            let _ = child.kill().await;
        }
        let _ = child.wait().await;
    });

    let mut res_headers = HeaderMap::new();
    res_headers.insert(header::CONTENT_TYPE, mime.parse().unwrap());
    res_headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-cache, no-store, must-revalidate"),
    );
    res_headers.insert(header::ACCEPT_RANGES, header::HeaderValue::from_static("none"));
    insert_audio_quality_headers(&mut res_headers, quality_tier);
    Some((
        StatusCode::OK,
        res_headers,
        Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx)),
    )
        .into_response())
}

pub(super) const MAX_CACHE_FILE_BYTES: u64 = 35 * 1024 * 1024;

pub(super) struct ActiveTranscodeGuard {
    pub(super) set: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    pub(super) key: String,
}

impl Drop for ActiveTranscodeGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.key);
        }
    }
}

pub(super) async fn remux_aac_hls_to_faststart(
    direct_url: &str,
    referer: &str,
    cache_file_path: &str,
    timeout: Duration,
) -> bool {
    let tmp_file_path = format!("{}.tmp.{}", cache_file_path, fastrand::u64(..));
    let mut conv_cmd = Command::new("ffmpeg");
    conv_cmd.kill_on_drop(true);
    conv_cmd.args([
        "-y",
        "-probesize", "65536",
        "-analyzeduration", "500000",
        "-protocol_whitelist", "http,https,tcp,tls,crypto,hls,applehttp",
        "-user_agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        "-referer", referer,
        "-reconnect", "1",
        "-reconnect_streamed", "1",
        "-reconnect_on_network_error", "1",
        "-reconnect_delay_max", "5",
        "-rw_timeout", "10000000",
        "-i", direct_url,
        "-vn",
        "-t", "1200",
        "-c:a", "copy",
        "-bsf:a", "aac_adtstoasc",
        "-movflags", "+faststart",
        "-f", "mp4",
        &tmp_file_path,
    ]);
    conv_cmd.stdout(Stdio::null());
    conv_cmd.stderr(Stdio::null());

    let exit_status = if let Ok(mut child) = conv_cmd.spawn() {
        match tokio::time::timeout(timeout, child.wait()).await {
            Ok(Ok(status)) => Some(status),
            _ => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                None
            }
        }
    } else {
        None
    };

    if let Some(status) = exit_status {
        if status.success() {
            if let Ok(meta) = std::fs::metadata(&tmp_file_path) {
                let len = meta.len();
                if len > 100_000 && len <= MAX_CACHE_FILE_BYTES {
                    if std::fs::rename(&tmp_file_path, cache_file_path).is_ok() {
                        return true;
                    }
                }
            }
        }
    }
    let _ = std::fs::remove_file(&tmp_file_path);
    false
}

pub fn cleanup_orphaned_tmp_cache_files() {
    let cache_dir = get_cache_dir();
    let path = std::path::Path::new(cache_dir);
    if !path.exists() || !path.is_dir() {
        return;
    }

    let entries = match std::fs::read_dir(path) {
        Ok(e) => e,
        Err(_) => return,
    };

    let now = std::time::SystemTime::now();
    let max_age = Duration::from_secs(1800); // 30 minutes
    let mut cleaned = 0;

    for entry in entries.flatten() {
        let entry_path = entry.path();
        if let Some(file_name) = entry_path.file_name().and_then(|n| n.to_str()) {
            if file_name.contains(".tmp.") {
                let is_old = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .map(|mod_time| now.duration_since(mod_time).map(|d| d > max_age).unwrap_or(false))
                    .unwrap_or(true);

                if is_old {
                    if std::fs::remove_file(&entry_path).is_ok() {
                        cleaned += 1;
                    }
                }
            }
        }
    }
    if cleaned > 0 {
        eprintln!("[CACHE_GC] Cleaned {} orphaned tmp file(s)", cleaned);
    }
}

pub fn enforce_cache_lru_limit(cache_dir: &str, max_bytes: u64) -> (usize, u64) {
    let path = std::path::Path::new(cache_dir);
    if !path.exists() || !path.is_dir() {
        return (0, 0);
    }

    let entries = match std::fs::read_dir(path) {
        Ok(e) => e,
        Err(_) => return (0, 0),
    };

    let mut files: Vec<(std::path::PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in entries.flatten() {
        let entry_path = entry.path();
        let Some(file_name) = entry_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if file_name.contains(".tmp.") {
            continue;
        }
        let is_audio = file_name.ends_with(".mp3")
            || file_name.ends_with(".m4a")
            || file_name.ends_with(".flac")
            || file_name.ends_with(".aac")
            || file_name.ends_with(".ogg");
        if !is_audio {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                let len = meta.len();
                let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                total_bytes = total_bytes.saturating_add(len);
                files.push((entry_path, len, mtime));
            }
        }
    }

    if total_bytes <= max_bytes {
        return (0, 0);
    }

    files.sort_by_key(|(_, _, mtime)| *mtime);

    let mut removed = 0usize;
    let mut freed = 0u64;
    for (file_path, len, _) in files {
        if total_bytes <= max_bytes {
            break;
        }
        if std::fs::remove_file(&file_path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
            freed = freed.saturating_add(len);
            removed += 1;
        }
    }

    if removed > 0 {
        eprintln!(
            "[CACHE_LRU] Evicted {} file(s) ({:.2} MB) to stay under {:.2} MB limit",
            removed,
            freed as f64 / (1024.0 * 1024.0),
            max_bytes as f64 / (1024.0 * 1024.0)
        );
    }

    (removed, freed)
}

pub fn run_cache_lru_maintenance() {
    let cache_dir = get_cache_dir();
    let max_bytes = std::env::var("CACHE_MAX_BYTES")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or_else(|| {
            let max_gb = std::env::var("CACHE_MAX_GB")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(12);
            max_gb.saturating_mul(1024 * 1024 * 1024)
        });
    enforce_cache_lru_limit(cache_dir, max_bytes);
}

pub(super) fn touch_cache_file_mtime(path: String) {
    tokio::task::spawn_blocking(move || {
        if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&path) {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
    });
}

