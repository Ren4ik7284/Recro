use axum::{
    body::Body,
    extract::{ConnectInfo, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use std::net::SocketAddr;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio::process::Command;
use tokio_util::io::ReaderStream;

use crate::config::{apply_yt_dlp_common_args, apply_yt_dlp_common_args_no_cookies, get_yt_dlp_cmd, is_cloud_env, is_frankfurt, CLOUD_FALLBACK_URL};
use crate::models::StreamParams;
use crate::security::{check_rate_limit, check_url_ssrf, get_client_ip};
use crate::AppState;

fn extract_stream_url_from_bytes(raw: &[u8]) -> Option<String> {
    let stdout = String::from_utf8_lossy(raw);
    for line in stdout.lines() {
        let trimmed = line.trim();
        if (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
            && (trimmed.contains("googlevideo.com")
                || trimmed.contains("soundcloud")
                || trimmed.contains("sndcdn")
                || trimmed.contains(".m3u8")
                || trimmed.contains(".mp3")
                || trimmed.contains(".aac"))
        {
            return Some(trimmed.to_string());
        }
    }
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            return Some(trimmed.to_string());
        }
    }
    None
}

async fn run_yt_dlp_get_url(mut cmd: Command, timeout: Duration) -> Option<String> {
    cmd.kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let stdout_opt = child.stdout.take();
    let read_future = async {
        let mut buf = Vec::with_capacity(2048);
        if let Some(mut stdout) = stdout_opt {
            let _ = stdout.read_to_end(&mut buf).await;
        }
        let _ = child.wait().await;
        buf
    };
    match tokio::time::timeout(timeout, read_future).await {
        Ok(buf) => extract_stream_url_from_bytes(&buf),
        Err(_) => {
            let _ = child.kill().await;
            None
        }
    }
}

fn clean_music_title(title: &str) -> String {
    let mut s = title.to_string();
    while let Some(open) = s.find('[') {
        if let Some(close) = s[open..].find(']') {
            s.replace_range(open..=open + close, " ");
        } else {
            break;
        }
    }
    while let Some(open) = s.find('(') {
        if let Some(close) = s[open..].find(')') {
            s.replace_range(open..=open + close, " ");
        } else {
            break;
        }
    }
    while let Some(open) = s.find('{') {
        if let Some(close) = s[open..].find('}') {
            s.replace_range(open..=open + close, " ");
        } else {
            break;
        }
    }
    if let Some(pipe) = s.find('|') {
        s.truncate(pipe);
    }
    let mut cleaned = String::with_capacity(s.len());
    for c in s.chars() {
        if c.is_alphanumeric() || c == ' ' || c == '-' {
            cleaned.push(c);
        } else {
            cleaned.push(' ');
        }
    }

    let noise_words = [
        "official music video", "official video", "official audio", "official",
        "lyric video", "lyrics", "visualizer", "audio", "clip officiel",
        "remastered", "4k", "hd", "hq", "live in", "full album", "сборник песен",
        "премьера клипа", "премьера песни", "клип", "новинки", "новинка", "хиты",
        "music video", "original mix", "extended mix", "topic",
    ];

    for word in noise_words {
        cleaned = crate::security::replace_case_insensitive(&cleaned, word, " ");
    }

    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_byte_range(range_header: &str, total_len: u64) -> Option<(u64, u64)> {
    let range_str = range_header.strip_prefix("bytes=")?;
    let mut parts = range_str.split('-');
    let start_str = parts.next()?.trim();
    let end_str = parts.next().unwrap_or("").trim();

    if start_str.is_empty() {
        let suffix_len: u64 = end_str.parse().ok()?;
        if suffix_len == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix_len);
        let end = total_len.saturating_sub(1);
        Some((start, end))
    } else {
        let start: u64 = start_str.parse().ok()?;
        let end: u64 = if end_str.is_empty() {
            total_len.saturating_sub(1)
        } else {
            end_str.parse().ok()?
        };
        if start <= end && start < total_len {
            let clamped_end = end.min(total_len.saturating_sub(1));
            Some((start, clamped_end))
        } else {
            None
        }
    }
}

fn resolve_quality_tier(quality: Option<&str>, is_lossless: bool) -> &'static str {
    if is_lossless {
        "lossless"
    } else if matches!(quality.map(|q| q.trim().to_ascii_lowercase()).as_deref(), Some("low") | Some("data_saver")) {
        "low"
    } else {
        "standard"
    }
}

fn insert_audio_quality_headers(headers: &mut HeaderMap, quality_tier: &str) {
    match quality_tier {
        "lossless" => {
            headers.insert("X-Audio-Quality", header::HeaderValue::from_static("lossless"));
            headers.insert("X-Audio-Codec", header::HeaderValue::from_static("flac"));
            headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static("1411k"));
        }
        "low" => {
            headers.insert("X-Audio-Quality", header::HeaderValue::from_static("low"));
            headers.insert("X-Audio-Codec", header::HeaderValue::from_static("mp3"));
            headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static("128k"));
        }
        _ => {
            headers.insert("X-Audio-Quality", header::HeaderValue::from_static("high"));
            headers.insert("X-Audio-Codec", header::HeaderValue::from_static("mp3"));
            headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static("320k"));
        }
    }
}

fn is_direct_mp3_url(url: &str) -> bool {
    !url.contains(".m3u8") && (url.ends_with(".mp3") || url.contains(".mp3?"))
}

fn is_direct_aac_hls_url(url: &str) -> bool {
    url.contains(".m3u8") && (url.contains("/aac_") || url.contains("aac_") || url.contains("mp4a"))
}

fn compute_canonical_stream_id(target: &str, id_param: Option<&str>) -> Option<String> {
    if let Some(raw_id) = id_param.map(str::trim) {
        if let Some(digits) = raw_id.strip_prefix("sc-") {
            if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
                return Some(format!("sc-{}", digits));
            }
        }
        if let Some(yt_id) = raw_id.strip_prefix("yt-") {
            if yt_id.len() == 11 && yt_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                return Some(format!("yt-{}", yt_id));
            }
        }
    }
    if let Some(digits) = target.strip_prefix("sc-") {
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            return Some(format!("sc-{}", digits));
        }
    }
    None
}

fn detect_aac_bitrate_header(url: &str) -> &'static str {
    if url.contains("aac_96k") {
        "96k"
    } else if url.contains("aac_160k") {
        "160k"
    } else if url.contains("aac_256k") {
        "256k"
    } else {
        "160k"
    }
}

fn insert_aac_headers(headers: &mut HeaderMap, bitrate: &'static str, quality_tier: &str) {
    let q = if quality_tier == "low" || bitrate == "96k" { "low" } else { "high" };
    headers.insert("X-Audio-Quality", header::HeaderValue::from_static(q));
    headers.insert("X-Audio-Codec", header::HeaderValue::from_static("aac"));
    headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static(bitrate));
}

async fn serve_cached_audio_file(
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

    touch_cache_file_mtime(cache_file_path.to_string());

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

const MAX_CACHE_FILE_BYTES: u64 = 35 * 1024 * 1024;

struct ActiveTranscodeGuard {
    set: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    key: String,
}

impl Drop for ActiveTranscodeGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.key);
        }
    }
}

async fn remux_aac_hls_to_faststart(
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

fn deterministic_hash_64(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

async fn proxy_direct_stream(
    client: &reqwest::Client,
    target: &str,
    is_live: bool,
    headers: &HeaderMap,
) -> Result<Response, StatusCode> {
    let mut req = client
        .get(target)
        .header(
            header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        )
        .header(header::ACCEPT, "*/*");

    if !is_live {
        if let Some(range_val) = headers.get(header::RANGE) {
            req = req.header(header::RANGE, range_val);
        }
    }

    let upstream = req.send().await.map_err(|e| {
        eprintln!("[Stream] Direct proxy connection error: {}: {}", target, e);
        StatusCode::BAD_GATEWAY
    })?;

    let status = upstream.status();
    if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
        eprintln!("[Stream] Upstream returned error status {}: {}", status, target);
        return Err(StatusCode::BAD_GATEWAY);
    }

    let upstream_ct = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_else(|| {
            if target.contains(".flac") {
                "audio/flac"
            } else if target.contains(".wav") {
                "audio/wav"
            } else if target.contains(".aac") || target.contains(".aacp") {
                "audio/aac"
            } else {
                "audio/mpeg"
            }
        })
        .to_string();

    let mut res_headers = HeaderMap::new();
    res_headers.insert(
        header::CONTENT_TYPE,
        upstream_ct.parse().unwrap_or(header::HeaderValue::from_static("audio/mpeg")),
    );
    res_headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-cache, no-store, must-revalidate"),
    );

    if !is_live {
        if let Some(cl) = upstream.headers().get(header::CONTENT_LENGTH) {
            res_headers.insert(header::CONTENT_LENGTH, cl.clone());
        }
        if let Some(ar) = upstream.headers().get(header::ACCEPT_RANGES) {
            res_headers.insert(header::ACCEPT_RANGES, ar.clone());
        }
        if let Some(cr) = upstream.headers().get(header::CONTENT_RANGE) {
            res_headers.insert(header::CONTENT_RANGE, cr.clone());
        }
    } else {
        res_headers.insert(header::ACCEPT_RANGES, header::HeaderValue::from_static("bytes"));
    }

    let body = Body::from_stream(upstream.bytes_stream());
    Ok((status, res_headers, body).into_response())
}

pub fn cleanup_orphaned_tmp_cache_files() {
    let cache_dir = std::env::var("CACHE_DIR").unwrap_or_else(|_| "/var/www/recro/cache".to_string());
    let path = std::path::Path::new(&cache_dir);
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

    // Oldest modified/accessed files first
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
    let cache_dir = std::env::var("CACHE_DIR").unwrap_or_else(|_| "/var/www/recro/cache".to_string());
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
    enforce_cache_lru_limit(&cache_dir, max_bytes);
}

fn touch_cache_file_mtime(path: String) {
    tokio::task::spawn_blocking(move || {
        if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&path) {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
    });
}

fn get_streaming_http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        crate::security::build_ssrf_safe_client(
            Duration::from_secs(30),
            5,
            Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"),
        )
    })
}

async fn try_cloud_stream(
    _http_client: &reqwest::Client,
    params: &StreamParams,
    target: &str,
    headers: &HeaderMap,
    cache_file_path: &str,
    cache_mime: &str,
    is_lossless_requested: bool,
    timeout: Duration,
    permit: Option<Arc<tokio::sync::OwnedSemaphorePermit>>,
) -> Option<Response> {
    if CLOUD_FALLBACK_URL.is_empty() {
        return None;
    }

    let mut fwd_params = Vec::new();
    if let Some(ref t) = params.title {
        fwd_params.push(format!("title={}", urlencoding::encode(t)));
    }
    if let Some(ref a) = params.artist {
        fwd_params.push(format!("artist={}", urlencoding::encode(a)));
    }
    if let Some(ref id) = params.id {
        fwd_params.push(format!("id={}", urlencoding::encode(id)));
    }
    if !target.is_empty() {
        fwd_params.push(format!("url={}", urlencoding::encode(target)));
    }
    if let Some(ss) = params.ss {
        fwd_params.push(format!("ss={}", ss));
    }
    if let Some(ref q) = params.quality {
        fwd_params.push(format!("quality={}", urlencoding::encode(q)));
    }
    if let Some(ref f) = params.format {
        fwd_params.push(format!("format={}", urlencoding::encode(f)));
    }
    if let Some(p) = params.prefetch {
        fwd_params.push(format!("prefetch={}", p));
    }

    let cloud_stream_url = format!("{}/api/stream?{}", CLOUD_FALLBACK_URL, fwd_params.join("&"));
    eprintln!("[STREAM] Querying cloud node: {}", cloud_stream_url);

    let client = get_streaming_http_client();
    let is_prefetch = params.prefetch.unwrap_or(false);
    let mut req = client.get(&cloud_stream_url);
    if let Some(range_val) = headers.get(header::RANGE) {
        if !is_prefetch {
            req = req.header(header::RANGE, range_val);
        }
    }

    let resp = match tokio::time::timeout(timeout, req.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            eprintln!("[STREAM] Cloud node request failed: {}", e);
            return None;
        }
        Err(_) => {
            eprintln!("[STREAM] Cloud node response headers timed out after {:?}", timeout);
            return None;
        }
    };

    let status = resp.status();
    if !(status.is_success() || status == StatusCode::PARTIAL_CONTENT) {
        eprintln!("[STREAM] Cloud node returned status: {}", status);
        return None;
    }

    let expected_len = resp.content_length();

    // If prefetch request and returned 200 OK, save full stream to disk cache!
    if is_prefetch {
        if status.is_success() && !cache_file_path.is_empty() {
            let tmp_path = format!("{}.tmp.{}", cache_file_path, fastrand::u64(..));
            use tokio::io::AsyncWriteExt;
            if let Ok(mut f) = tokio::fs::File::create(&tmp_path).await {
                let mut stream = resp.bytes_stream();
                use tokio_stream::StreamExt;
                let mut written = 0u64;
                let mut stream_err = false;
                while let Some(chunk_res) = stream.next().await {
                    if let Ok(chunk) = chunk_res {
                        written += chunk.len() as u64;
                        if f.write_all(&chunk).await.is_err() {
                            stream_err = true;
                            break;
                        }
                    } else {
                        stream_err = true;
                        break;
                    }
                }
                let _ = f.flush().await;
                drop(f);
                if !stream_err
                    && written > 100_000
                    && expected_len.is_none_or(|len| len == 0 || written == len)
                {
                    let _ = tokio::fs::rename(&tmp_path, cache_file_path).await;
                    eprintln!("[STREAM] Prefetched & cached to disk: {} ({} bytes)", cache_file_path, written);
                } else {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                }
            }
        }
        return Some(StatusCode::NO_CONTENT.into_response());
    }

    let mut res_headers = HeaderMap::new();
    let fwd_ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .cloned()
        .unwrap_or_else(|| cache_mime.parse().unwrap());
    res_headers.insert(header::CONTENT_TYPE, fwd_ct);
    if let Some(cl) = resp.headers().get(header::CONTENT_LENGTH) {
        res_headers.insert(header::CONTENT_LENGTH, cl.clone());
    }
    if let Some(ar) = resp.headers().get(header::ACCEPT_RANGES) {
        res_headers.insert(header::ACCEPT_RANGES, ar.clone());
    }
    if let Some(cr) = resp.headers().get(header::CONTENT_RANGE) {
        res_headers.insert(header::CONTENT_RANGE, cr.clone());
    }
    res_headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("public, max-age=604800"),
    );
    if is_lossless_requested {
        res_headers.insert("X-Audio-Quality", header::HeaderValue::from_static("lossless"));
        res_headers.insert("X-Audio-Codec", header::HeaderValue::from_static("flac"));
        res_headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static("1411k"));
    } else {
        res_headers.insert("X-Audio-Quality", header::HeaderValue::from_static("high"));
        res_headers.insert("X-Audio-Codec", header::HeaderValue::from_static("mp3"));
        res_headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static("320k"));
    }

    // Tee caching for full stream requests (200 OK without seeking)
    if status == StatusCode::OK && !cache_file_path.is_empty() && params.ss.unwrap_or(0) == 0 {
        let tmp_file_path = format!("{}.tmp.{}", cache_file_path, fastrand::u64(..));
        let file_opt = tokio::fs::File::create(&tmp_file_path).await.ok();
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(16);
        let cfp = cache_file_path.to_string();
        let tmp_fp = tmp_file_path.clone();

        tokio::spawn(async move {
            let _permit = permit;
            use tokio::io::AsyncWriteExt;
            use tokio_stream::StreamExt;

            let mut stream = resp.bytes_stream();
            let mut total_bytes = 0u64;
            let mut write_error = false;
            let mut client_disconnected = false;
            let mut stream_error = false;
            let mut file = file_opt;

            loop {
                tokio::select! {
                    _ = tx.closed() => {
                        client_disconnected = true;
                        break;
                    }
                    next_chunk = stream.next() => {
                        let Some(chunk_res) = next_chunk else {
                            break;
                        };
                        match chunk_res {
                            Ok(bytes) => {
                                total_bytes += bytes.len() as u64;
                                if let Some(ref mut f) = file {
                                    if !write_error {
                                        if f.write_all(&bytes).await.is_err() {
                                            write_error = true;
                                        }
                                    }
                                }
                                if tx.send(Ok(bytes)).await.is_err() {
                                    client_disconnected = true;
                                    break;
                                }
                            }
                            Err(e) => {
                                let io_err = std::io::Error::new(std::io::ErrorKind::Other, e.to_string());
                                let _ = tx.send(Err(io_err)).await;
                                stream_error = true;
                                break;
                            }
                        }
                    }
                }
            }

            if let Some(mut f) = file {
                let _ = f.flush().await;
                drop(f);
                if !client_disconnected
                    && !stream_error
                    && !write_error
                    && total_bytes > 200_000
                    && expected_len.is_none_or(|len| len == 0 || total_bytes == len)
                {
                    let _ = tokio::fs::rename(&tmp_fp, &cfp).await;
                    eprintln!("[STREAM] Cloud stream cached to disk: {} ({} bytes)", cfp, total_bytes);
                } else {
                    let _ = tokio::fs::remove_file(&tmp_fp).await;
                }
            }
        });

        let body = Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx));
        Some((status, res_headers, body).into_response())
    } else {
        use tokio_stream::StreamExt;
        let stream = resp.bytes_stream().map(move |item| {
            let _ = &permit;
            item
        });
        let body = Body::from_stream(stream);
        Some((status, res_headers, body).into_response())
    }
}

pub async fn stream_audio(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<StreamParams>,
) -> Result<Response, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    let is_prefetch = params.prefetch.unwrap_or(false);
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("stream:{}", client_ip),
        if is_prefetch { 900 } else { 600 },
        60,
    )?;

    let mut target = String::new();
    eprintln!("[STREAM] New request: title={:?}, artist={:?}, id={:?}, quality={:?}, format={:?}", params.title, params.artist, params.id, params.quality, params.format);

    if let Some(id) = params.id.clone() {
        let id_clean = id.trim().to_string();
        if id_clean.starts_with("sc-") {
            target = id_clean;
        } else if id_clean.starts_with("http") {
            target = id_clean;
        } else if id_clean.len() == 11 && id_clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            target = format!("https://www.youtube.com/watch?v={}", id_clean);
        }
    }

    if target.is_empty() {
        if let Some(u) = params.url.clone() {
            if !u.trim().is_empty() {
                target = u.trim().to_string();
            }
        }
    }

    if target.is_empty() {
        if let Some(id) = params.id.clone() {
            let id_clean = id.trim().to_string();
            if let Some(yt_id) = id_clean.strip_prefix("yt-") {
                if yt_id.len() == 11 && yt_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                    target = format!("https://www.youtube.com/watch?v={}", yt_id);
                }
            } else if !id_clean.starts_with("dz-") && !id_clean.starts_with("lfm-") && !id_clean.starts_with("audius-") && !id_clean.starts_with("starter-") && !id_clean.starts_with("default-") {
                target = id_clean;
            }
        }
    }

    if target.is_empty() {
        if let Some(title) = params.title.as_deref() {
            let t = title.trim();
            if !t.is_empty() {
                let artist = params.artist.as_deref().unwrap_or("").trim();
                let clean = clean_music_title(t);
                let clean_art = clean_music_title(artist);
                if !clean_art.is_empty() {
                    target = format!("search:{} {}", clean, clean_art);
                } else {
                    target = format!("search:{}", clean);
                }
            }
        }
    }

    if target.is_empty() || target.starts_with('-') {
        return Err(StatusCode::BAD_REQUEST);
    }

    if target.contains("emgsound.ru")
        || target.contains("14_dacha_64")
        || target.contains("microit.n340.com")
        || target.contains("stream2.n340.com")
        || target.contains(":8052")
        || target.contains("ep256.hostingradio.ru")
        || target.contains("europaplus256.mp3")
        || target.contains("3B5A19735277E7D7B37FACC403CC5AE7")
        || target.contains("DA5C043538839B160A74AC94A3C2DCA9")
    {
        if target.contains("14_dacha_64")
            || target.contains("microit.n340.com")
            || target.contains("stream2.n340.com")
            || target.contains("3B5A19735277E7D7B37FACC403CC5AE7")
            || target.contains("DA5C043538839B160A74AC94A3C2DCA9")
        {
            target = "https://listen2.vdfm.ru:8000/dacha".to_string();
        } else if target.contains("top") || target.contains("default-2") {
            target = "https://europaplus.hostingradio.ru:8014/ep-top256.mp3".to_string();
        } else {
            target = "https://ep128server.streamr.ru:8030/ep128".to_string();
        }
    }

    if target.starts_with("http://") || target.starts_with("https://") {
        check_url_ssrf(&target).await?;
    }

    let is_live = params.is_live.unwrap_or(false);
    let is_youtube_or_sc_cdn = crate::security::is_allowed_host(
        &target,
        &["youtube.com", "youtu.be", "soundcloud.com", "googlevideo.com", "sndcdn.com"],
    );
    let is_known_radio_host = crate::security::is_allowed_host(
        &target,
        &["hostingradio.ru", "somafm.com", "streamr.ru", "101.ru", "n340.com", "vdfm.ru"],
    );
    let is_direct_candidate = (target.starts_with("http://") || target.starts_with("https://"))
        && !is_youtube_or_sc_cdn
        && (is_live
            || is_known_radio_host
            || target.ends_with(".mp3")
            || target.ends_with(".flac")
            || target.ends_with(".wav")
            || target.ends_with(".aac")
            || target.ends_with(".aacp")
            || target.ends_with(".m3u8")
            || target.ends_with(".ogg")
            || target.contains("/stream"));

    if is_direct_candidate && params.ss.unwrap_or(0) == 0 {
        if params.prefetch.unwrap_or(false) {
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
        match proxy_direct_stream(get_streaming_http_client(), &target, is_live, &headers).await {
            Ok(resp) => return Ok(resp),
            Err(e) => {
                if is_live {
                    return Err(e);
                }
            }
        }
    }

    let is_lossless_requested = params.quality.as_deref() == Some("lossless")
        || params.format.as_deref() == Some("flac")
        || target.ends_with(".flac")
        || target.contains(".flac?");
    let quality_tier = resolve_quality_tier(params.quality.as_deref(), is_lossless_requested);

    let canonical_id = compute_canonical_stream_id(&target, params.id.as_deref());
    let cache_key = if let Some(ref cid) = canonical_id {
        format!("{}:{}", cid, quality_tier)
    } else if let (Some(t), Some(a)) = (&params.title, &params.artist) {
        format!("{}:{}:{}:{}", target, t.trim(), a.trim(), quality_tier)
    } else {
        format!("{}:{}", target, quality_tier)
    };
    let legacy_cache_key = if let (Some(t), Some(a)) = (&params.title, &params.artist) {
        format!("{}:{}:{}:{}", target, t.trim(), a.trim(), quality_tier)
    } else {
        format!("{}:{}", target, quality_tier)
    };
    let url_cache_key = canonical_id.clone().unwrap_or_else(|| cache_key.clone());

    let cache_ext = if is_lossless_requested { "flac" } else { "mp3" };
    let cache_mime = if is_lossless_requested { "audio/flac" } else { "audio/mpeg" };

    let cache_filename = format!("{:016x}.{}", deterministic_hash_64(&cache_key), cache_ext);
    let legacy_cache_filename = format!("{:016x}.{}", deterministic_hash_64(&legacy_cache_key), cache_ext);
    let aac_cache_filename = canonical_id
        .as_ref()
        .map(|cid| format!("{:016x}.m4a", deterministic_hash_64(&format!("{}:aac_copy", cid))))
        .unwrap_or_else(|| format!("{:016x}.m4a", deterministic_hash_64(&format!("{}:aac_copy", target))));

    let cache_dir = std::env::var("CACHE_DIR").unwrap_or_else(|_| "/var/www/recro/cache".to_string());
    let _ = std::fs::create_dir_all(&cache_dir);
    let cache_file_path = format!("{}/{}", cache_dir, cache_filename);
    let legacy_cache_file_path = format!("{}/{}", cache_dir, legacy_cache_filename);
    let aac_cache_file_path = format!("{}/{}", cache_dir, aac_cache_filename);

    if params.ss.unwrap_or(0) == 0 && !is_live {
        let is_any_transcoding = || {
            state
                .active_transcodes
                .lock()
                .map(|g| g.contains(&aac_cache_filename) || g.contains(&cache_filename) || g.contains(&legacy_cache_filename))
                .unwrap_or(false)
        };
        if is_any_transcoding() {
            // Stream-copy prefetch finishes in ~0.6-1.2s; wait briefly so play hits disk cache
            // instead of spawning a duplicate ffmpeg competing for CPU and upstream bandwidth.
            for _ in 0..24 {
                tokio::time::sleep(Duration::from_millis(50)).await;
                if !is_any_transcoding() {
                    break;
                }
            }
        }

        if !is_lossless_requested {
            if let Some(resp) = serve_cached_audio_file(&aac_cache_file_path, "audio/mp4", quality_tier, &headers, is_prefetch, true).await {
                return Ok(resp);
            }
        }
        if let Some(resp) = serve_cached_audio_file(&cache_file_path, cache_mime, quality_tier, &headers, is_prefetch, false).await {
            return Ok(resp);
        }
        if legacy_cache_file_path != cache_file_path {
            if let Some(resp) = serve_cached_audio_file(&legacy_cache_file_path, cache_mime, quality_tier, &headers, is_prefetch, false).await {
                return Ok(resp);
            }
        }
    }

    let mut direct_url = String::new();

    if let Ok(guard) = state.stream_cache.lock() {
        if let Some((cached_url, cached_at)) = guard.get(&url_cache_key) {
            if cached_at.elapsed() < Duration::from_secs(600) {
                direct_url = cached_url.clone();
            }
        }
    }

    let permit = Arc::new(if is_prefetch {
        match state.stream_semaphore.clone().try_acquire_owned() {
            Ok(p) => p,
            Err(_) => return Ok(StatusCode::NO_CONTENT.into_response()),
        }
    } else {
        match tokio::time::timeout(
            Duration::from_millis(12000),
            state.stream_semaphore.clone().acquire_owned(),
        )
        .await
        {
            Ok(Ok(p)) => p,
            _ => return Err(StatusCode::TOO_MANY_REQUESTS),
        }
    });

    let yt_cmd = get_yt_dlp_cmd();

    let can_use_soundcloud_direct = is_frankfurt() || (is_cloud_env() && CLOUD_FALLBACK_URL.is_empty());

    if direct_url.is_empty() {
        let is_direct_candidate = target.starts_with("http://") || target.starts_with("https://");
        if is_direct_candidate
            && (target.ends_with(".mp3")
                || target.ends_with(".aac")
                || target.ends_with(".aacp")
                || target.ends_with(".m3u8")
                || target.contains("audius.co")
                || target.contains("cidstream")
                || target.contains("archive.org")
                || target.contains("/stream")
                || target.contains(":80"))
        {
            direct_url = target.clone();
        } else if target.starts_with("sc-") {
            if can_use_soundcloud_direct {
                if let Some(u) = state.soundcloud.resolve_stream_url(&target).await {
                    direct_url = u;
                }
            }
        } else if target.contains("soundcloud.com") && !target.starts_with("scsearch") && !target.starts_with("search:") {
            if can_use_soundcloud_direct {
                if let Some(u) = state.soundcloud.resolve_stream_by_permalink(&target).await {
                    direct_url = u;
                }
            } else if !CLOUD_FALLBACK_URL.is_empty() {
                // В РФ SoundCloud заблокирован — мгновенно стримим через европейский узел без 5-секундного таймаута локального yt-dlp!
                if let Some(resp) = try_cloud_stream(
                    &state.http_client,
                    &params,
                    &target,
                    &headers,
                    &cache_file_path,
                    cache_mime,
                    is_lossless_requested,
                    Duration::from_secs(12),
                    Some(permit.clone()),
                ).await {
                    return Ok(resp);
                }
            } else {
                let mut sc_cmd = Command::new(&yt_cmd);
                apply_yt_dlp_common_args_no_cookies(&mut sc_cmd);
                sc_cmd.args(["--no-playlist", "--ignore-errors", "-g", "-f", "bestaudio/b", "--", &target]);
                if let Some(u) = run_yt_dlp_get_url(sc_cmd, Duration::from_secs(5)).await {
                    direct_url = u;
                }
            }
        }

        if direct_url.is_empty() {
            let mut resolved_title = params.title.as_deref().unwrap_or("").trim().to_string();
            let mut resolved_uploader = params.artist.as_deref().unwrap_or("").trim().to_string();

            if resolved_title.is_empty() && target.contains("soundcloud.com/") {
                if let Some(path) = target.split("soundcloud.com/").nth(1) {
                    let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
                    if parts.len() >= 2 {
                        resolved_uploader = parts[0].replace('-', " ");
                        resolved_title = parts[1].replace('-', " ");
                    } else if parts.len() == 1 {
                        resolved_title = parts[0].replace('-', " ");
                    }
                }
            }

            let is_youtube_target = target.contains("youtube.com") || target.contains("youtu.be");

            if direct_url.is_empty() && resolved_title.is_empty() && is_youtube_target {
                let oembed_url = format!(
                    "https://www.youtube.com/oembed?url={}&format=json",
                    urlencoding::encode(&target)
                );
                if let Ok(resp) = state.http_client.get(&oembed_url).timeout(Duration::from_millis(1500)).send().await {
                    if resp.status().is_success() {
                        if let Ok(bytes) = resp.bytes().await {
                            if let Ok(data) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                                if let Some(t) = data["title"].as_str() {
                                    resolved_title = t.trim().to_string();
                                }
                                if let Some(a) = data["author_name"].as_str() {
                                    resolved_uploader = a.trim().to_string();
                                }
                            }
                        }
                    }
                }
            }

            if resolved_title.is_empty() && (target.starts_with("search:") || target.starts_with("scsearch")) {
                let stripped = if let Some(s) = target.strip_prefix("search:") {
                    s
                } else if let Some(s) = target.find(':').map(|idx| &target[idx + 1..]) {
                    s
                } else {
                    &target
                };
                resolved_title = stripped.trim().to_string();
            }

            // 0. On Frankfurt/cloud node, SoundCloud resolves by track ID in ~150ms
            if can_use_soundcloud_direct && direct_url.is_empty() {
                if let Some(sc_id) = params.id.as_deref().and_then(|id| id.strip_prefix("sc-")) {
                    if sc_id.chars().all(|c| c.is_ascii_digit()) {
                        if let Ok(Some(u)) = tokio::time::timeout(Duration::from_millis(2500), state.soundcloud.resolve_stream_url(sc_id)).await {
                            eprintln!("[STREAM] SoundCloud track resolved directly by ID {}: {}", sc_id, u);
                            direct_url = u;
                        }
                    }
                }
            }

            // 1. On Frankfurt/cloud node, SoundCloud resolves text search in 150ms natively.
            // On Moscow (RU) node, SoundCloud CDN blocks Russian IP addresses with 403 Forbidden,
            // so we skip SoundCloud directly and resolve via YouTube first. If YouTube fails, Fallback 3 proxies from Frankfurt.
            if can_use_soundcloud_direct && direct_url.is_empty() && !resolved_title.is_empty() {
                let clean_title = clean_music_title(&resolved_title);
                let clean_uploader = clean_music_title(&resolved_uploader);
                let sc_query = if !clean_uploader.is_empty() && !clean_title.to_lowercase().contains(&clean_uploader.to_lowercase()) {
                    format!("{} {}", clean_title, clean_uploader)
                } else {
                    clean_title.clone()
                };

                eprintln!("[STREAM] Querying SoundCloud with sc_query={:?}", sc_query);
                if let Ok(Some(u)) = tokio::time::timeout(Duration::from_millis(3000), state.soundcloud.search_and_resolve_stream(&sc_query)).await {
                    eprintln!("[STREAM] SoundCloud stream resolved directly: {}", u);
                    direct_url = u;
                }
            }

            let has_youtube_proxy = std::env::var("YOUTUBE_PROXY").map(|p| !p.trim().is_empty()).unwrap_or(false);
            let is_frankfurt = is_frankfurt();
            let prefer_cloud_first = (!is_frankfurt || is_cloud_env()) && !has_youtube_proxy && !CLOUD_FALLBACK_URL.is_empty();

            if prefer_cloud_first && direct_url.is_empty() {
                if let Some(resp) = try_cloud_stream(
                    &state.http_client,
                    &params,
                    &target,
                    &headers,
                    &cache_file_path,
                    cache_mime,
                    is_lossless_requested,
                    Duration::from_secs(12),
                    Some(permit.clone()),
                ).await {
                    return Ok(resp);
                }
            }

            // 2. Direct YouTube extraction if target is a YouTube URL and SoundCloud didn't match
            if is_youtube_target && direct_url.is_empty() {
                let mut cmd_fast = Command::new(&yt_cmd);
                apply_yt_dlp_common_args(&mut cmd_fast);
                cmd_fast.args([
                    "--no-playlist",
                    "--ignore-errors",
                    "-g",
                    "-f", "ba[ext=m4a]/ba/b",
                    "--extractor-args", "youtube:player_client=ios,android,web",
                    "--",
                    &target,
                ]);
                if let Some(u) = run_yt_dlp_get_url(cmd_fast, Duration::from_millis(4000)).await {
                    direct_url = u;
                }
            }

            // 3. YouTube search fallback if SoundCloud had no hits
            if direct_url.is_empty() && !resolved_title.is_empty() {
                let clean_title = clean_music_title(&resolved_title);
                let clean_uploader = clean_music_title(&resolved_uploader);
                let yt_query = if !clean_uploader.is_empty() && !clean_title.to_lowercase().contains(&clean_uploader.to_lowercase()) {
                    format!("ytsearch1:{} {}", clean_title, clean_uploader)
                } else {
                    format!("ytsearch1:{}", clean_title)
                };

                let mut yt_search_cmd = Command::new(&yt_cmd);
                apply_yt_dlp_common_args(&mut yt_search_cmd);
                yt_search_cmd.args([
                    "--no-playlist",
                    "--ignore-errors",
                    "-g",
                    "-f", "ba[ext=m4a]/ba/b",
                    "--extractor-args", "youtube:player_client=ios,android,web",
                    "--",
                    &yt_query,
                ]);
                if let Some(u) = run_yt_dlp_get_url(yt_search_cmd, Duration::from_millis(4000)).await {
                    direct_url = u;
                }
            }

            // Fallback 2: Verified high-health Invidious API
            if direct_url.is_empty() {
                let vid = if let Some(idx) = target.find("v=") {
                    let rest = &target[idx + 2..];
                    let end = rest.find(['&', '?', '#', '/']).unwrap_or(rest.len());
                    Some(rest[..end].to_string())
                } else if let Some(idx) = target.find("youtu.be/") {
                    let rest = &target[idx + 9..];
                    let end = rest.find(['&', '?', '#', '/']).unwrap_or(rest.len());
                    Some(rest[..end].to_string())
                } else {
                    None
                };

                if let Some(v) = vid {
                    let instances = [
                        "https://invidious.f5.si",
                    ];
                    if let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(3)).build() {
                        for inst in instances {
                            let inv_url = format!("{}/api/v1/videos/{}", inst, v);
                            if let Ok(resp) = client.get(&inv_url).send().await {
                                if resp.status().is_success() {
                                    if let Ok(bytes) = resp.bytes().await {
                                        if let Ok(data) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                                            if let Some(formats) = data["adaptiveFormats"].as_array() {
                                                for f in formats {
                                                    if let Some(t) = f["type"].as_str() {
                                                        if t.starts_with("audio/") {
                                                            if let Some(u) = f["url"].as_str() {
                                                                if !u.is_empty() {
                                                                    direct_url = u.to_string();
                                                                    break;
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            if !direct_url.is_empty() {
                                break;
                            }
                        }
                    }
                }
            }

            // Fallback 3: Foreign Frankfurt cluster proxy when local stream resolution fails (e.g. RU blocks)
            if direct_url.is_empty() && (!is_frankfurt || is_cloud_env()) && !CLOUD_FALLBACK_URL.is_empty() {
                if let Some(resp) = try_cloud_stream(
                    &state.http_client,
                    &params,
                    &target,
                    &headers,
                    &cache_file_path,
                    cache_mime,
                    is_lossless_requested,
                    Duration::from_secs(20),
                    Some(permit.clone()),
                ).await {
                    return Ok(resp);
                }
            }
        }

        if !direct_url.is_empty() {
            if let Ok(mut guard) = state.stream_cache.lock() {
                if guard.len() > 1000 {
                    guard.retain(|_, (_, cached_at)| cached_at.elapsed() < Duration::from_secs(600));
                    if guard.len() > 1500 {
                        guard.clear();
                    }
                }
                guard.insert(url_cache_key.clone(), (direct_url.clone(), std::time::Instant::now()));
            }
        }
    }

    if direct_url.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }

    check_url_ssrf(&direct_url).await?;

    let referer = if direct_url.contains("soundcloud") || direct_url.contains("sndcdn") {
        "https://soundcloud.com/"
    } else if direct_url.contains("audius") || direct_url.contains("cidstream") {
        "https://audius.co/"
    } else {
        "https://www.youtube.com/"
    };

    let is_aac_hls_direct = !is_lossless_requested && is_direct_aac_hls_url(&direct_url);
    let active_cache_filename = if is_aac_hls_direct { &aac_cache_filename } else { &cache_filename };
    let active_cache_file_path = if is_aac_hls_direct { &aac_cache_file_path } else { &cache_file_path };
    let active_mime = if is_aac_hls_direct { "audio/mp4" } else { cache_mime };

    // Background cache warming: uses fast zero-transcode MP4 copy (+faststart) for AAC HLS streams
    // (~0.66s on Frankfurt VPS) and fast libmp3lame level 7 fallback otherwise.
    if params.prefetch.unwrap_or(false) {
        if !is_cloud_env() && params.ss.unwrap_or(0) == 0 && !is_live {
            let is_already_transcoding = {
                let mut guard = state.active_transcodes.lock().unwrap_or_else(|p| p.into_inner());
                if guard.contains(active_cache_filename) {
                    true
                } else {
                    guard.insert(active_cache_filename.clone());
                    false
                }
            };

            if !is_already_transcoding {
                let active_transcodes = state.active_transcodes.clone();
                let cfn = active_cache_filename.clone();
                let cfp = active_cache_file_path.clone();
                let d_url = direct_url.clone();
                let ref_hdr = referer.to_string();
                let q_tier = quality_tier;
                let use_aac_copy = is_aac_hls_direct;

                tokio::spawn(async move {
                    let _permit = permit;
                    let _guard = ActiveTranscodeGuard {
                        set: active_transcodes,
                        key: cfn,
                    };

                    if use_aac_copy {
                        let _ = remux_aac_hls_to_faststart(
                            &d_url,
                            &ref_hdr,
                            &cfp,
                            Duration::from_secs(180),
                        )
                        .await;
                        return;
                    }

                    let (codec_args, fmt_arg) = if is_lossless_requested {
                        (vec!["-c:a", "flac", "-compression_level", "5", "-threads", "1"], "flac")
                    } else if q_tier == "low" {
                        (vec!["-c:a", "libmp3lame", "-b:a", "128k", "-compression_level", "7", "-threads", "1"], "mp3")
                    } else if is_direct_mp3_url(&d_url) {
                        (vec!["-c:a", "copy"], "mp3")
                    } else {
                        (vec!["-c:a", "libmp3lame", "-b:a", "192k", "-compression_level", "7", "-threads", "1"], "mp3")
                    };

                    let tmp_file_path = format!("{}.tmp.{}", cfp, fastrand::u64(..));

                    let mut conv_cmd = Command::new("ffmpeg");
                    conv_cmd.kill_on_drop(true);
                    conv_cmd.args([
                        "-y",
                        "-probesize", "65536",
                        "-analyzeduration", "500000",
                        "-protocol_whitelist", "http,https,tcp,tls,crypto,hls,applehttp",
                        "-user_agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
                        "-referer", &ref_hdr,
                        "-reconnect", "1",
                        "-reconnect_streamed", "1",
                        "-reconnect_on_network_error", "1",
                        "-reconnect_delay_max", "5",
                        "-i", &d_url,
                        "-vn",
                        "-t", "1200",
                    ]);
                    conv_cmd.args(&codec_args);
                    conv_cmd.args(["-f", fmt_arg, &tmp_file_path]);
                    conv_cmd.stdout(Stdio::null());
                    conv_cmd.stderr(Stdio::null());

                    let exit_status = if let Ok(mut child) = conv_cmd.spawn() {
                        match tokio::time::timeout(Duration::from_secs(180), child.wait()).await {
                            Ok(Ok(status)) => Some(status),
                            _ => {
                                let _ = child.kill().await;
                                None
                            }
                        }
                    } else {
                        None
                    };

                    if let Some(status) = exit_status {
                        if status.success() {
                            if let Ok(meta) = std::fs::metadata(&tmp_file_path) {
                                if meta.len() > 100_000 && meta.len() <= MAX_CACHE_FILE_BYTES {
                                    let _ = std::fs::rename(&tmp_file_path, &cfp);
                                    return;
                                }
                            }
                        }
                    }
                    let _ = std::fs::remove_file(&tmp_file_path);
                });
            }
        }

        return Ok(StatusCode::NO_CONTENT.into_response());
    }

    // For SoundCloud AAC HLS cold-start plays, fast-remux into a valid +faststart MP4 (~0.6-1.0s)
    // instead of live-piping fragmented MP4 (which produced corrupt AAC frames and broke seeking).
    if is_aac_hls_direct && !is_cloud_env() && params.ss.unwrap_or(0) == 0 && !is_live {
        let should_remux = {
            let mut guard = state.active_transcodes.lock().unwrap_or_else(|p| p.into_inner());
            if guard.contains(&aac_cache_filename) {
                false
            } else {
                guard.insert(aac_cache_filename.clone());
                true
            }
        };

        if should_remux {
            let _guard = ActiveTranscodeGuard {
                set: state.active_transcodes.clone(),
                key: aac_cache_filename.clone(),
            };
            if remux_aac_hls_to_faststart(&direct_url, referer, &aac_cache_file_path, Duration::from_secs(12)).await {
                if let Some(resp) = serve_cached_audio_file(&aac_cache_file_path, "audio/mp4", quality_tier, &headers, false, true).await {
                    return Ok(resp);
                }
            }
        } else {
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_millis(50)).await;
                let busy = state
                    .active_transcodes
                    .lock()
                    .map(|g| g.contains(&aac_cache_filename))
                    .unwrap_or(false);
                if !busy {
                    break;
                }
            }
            if let Some(resp) = serve_cached_audio_file(&aac_cache_file_path, "audio/mp4", quality_tier, &headers, false, true).await {
                return Ok(resp);
            }
        }
    }

    // Direct immediate live streaming with ultra-fast startup (<50ms probe time)
    // Note: if an AAC HLS stream fell through from fast-remux above, transcode cleanly to MP3 pipe (never fMP4).
    let active_mime = if is_aac_hls_direct { "audio/mpeg" } else { active_mime };
    let mut ffmpeg_args = vec![
        "-probesize".to_string(),
        "65536".to_string(),
        "-analyzeduration".to_string(),
        "500000".to_string(),
        "-protocol_whitelist".to_string(),
        "http,https,tcp,tls,crypto,hls,applehttp".to_string(),
        "-user_agent".to_string(),
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36".to_string(),
        "-referer".to_string(),
        referer.to_string(),
        "-reconnect".to_string(),
        "1".to_string(),
        "-reconnect_streamed".to_string(),
        "1".to_string(),
        "-reconnect_on_network_error".to_string(),
        "1".to_string(),
        "-reconnect_on_http_error".to_string(),
        "4xx,5xx".to_string(),
        "-reconnect_delay_max".to_string(),
        "5".to_string(),
        "-rw_timeout".to_string(),
        "15000000".to_string(),
        "-i".to_string(),
        direct_url.clone(),
    ];

    if let Some(seek_sec) = params.ss {
        if seek_sec > 0 {
            ffmpeg_args.push("-ss".to_string());
            ffmpeg_args.push(seek_sec.to_string());
        }
    }

    let is_flac_direct = direct_url.ends_with(".flac") || direct_url.contains(".flac?");
    let is_mp3_direct = is_direct_mp3_url(&direct_url);

    if is_lossless_requested {
        if is_flac_direct && params.ss.unwrap_or(0) == 0 {
            ffmpeg_args.extend([
                "-vn".to_string(),
                "-c:a".to_string(),
                "copy".to_string(),
                "-f".to_string(),
                "flac".to_string(),
                "pipe:1".to_string(),
            ]);
        } else {
            // Encode in Bit-Perfect FLAC Lossless (16/24-bit PCM -> FLAC)
            ffmpeg_args.extend([
                "-vn".to_string(),
                "-c:a".to_string(),
                "flac".to_string(),
                "-compression_level".to_string(),
                "5".to_string(),
                "-f".to_string(),
                "flac".to_string(),
                "pipe:1".to_string(),
            ]);
        }
    } else if is_mp3_direct && quality_tier != "low" && params.ss.unwrap_or(0) == 0 {
        ffmpeg_args.extend([
            "-vn".to_string(),
            "-c:a".to_string(),
            "copy".to_string(),
            "-f".to_string(),
            "mp3".to_string(),
            "-flush_packets".to_string(),
            "1".to_string(),
            "pipe:1".to_string(),
        ]);
    } else {
        let bitrate = if quality_tier == "low" { "128k" } else { "192k" };
        ffmpeg_args.extend([
            "-vn".to_string(),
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
    }

    eprintln!("[STREAM] Spawning ffmpeg for direct_url: {}", direct_url);
    let mut ffmpeg_cmd = Command::new("ffmpeg");
    ffmpeg_cmd.kill_on_drop(true);
    let mut ffmpeg_child = match ffmpeg_cmd
        .args(&ffmpeg_args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => {
            eprintln!("[STREAM] ffmpeg spawned successfully!");
            c
        },
        Err(e) => {
            eprintln!("[STREAM] ffmpeg spawn failed: {}", e);
            return Err(StatusCode::INTERNAL_SERVER_ERROR);
        }
    };

    let mut stdout = match ffmpeg_child.stdout.take() {
        Some(s) => s,
        None => {
            let _ = ffmpeg_child.kill().await;
            return Err(StatusCode::INTERNAL_SERVER_ERROR);
        }
    };

    // Wait for the first non-empty chunk before committing HTTP 200 OK so empty/failed spawns return 502 cleanly
    let mut first_buf = vec![0u8; 64 * 1024];
    let first_n = match tokio::time::timeout(Duration::from_secs(12), stdout.read(&mut first_buf)).await {
        Ok(Ok(n)) if n > 0 => n,
        Ok(Ok(_)) => {
            eprintln!("[STREAM] ffmpeg exited immediately with 0 bytes for {}", direct_url);
            let _ = ffmpeg_child.kill().await;
            let _ = ffmpeg_child.wait().await;
            return Err(StatusCode::BAD_GATEWAY);
        }
        Ok(Err(e)) => {
            eprintln!("[STREAM] ffmpeg stdout read error on startup: {}", e);
            let _ = ffmpeg_child.kill().await;
            let _ = ffmpeg_child.wait().await;
            return Err(StatusCode::BAD_GATEWAY);
        }
        Err(_) => {
            eprintln!("[STREAM] ffmpeg first audio chunk timed out after 12s for {}", direct_url);
            let _ = ffmpeg_child.kill().await;
            let _ = ffmpeg_child.wait().await;
            return Err(StatusCode::GATEWAY_TIMEOUT);
        }
    };
    let first_chunk = axum::body::Bytes::copy_from_slice(&first_buf[..first_n]);

    let live_cache_file_path = if is_aac_hls_direct { &cache_file_path } else { active_cache_file_path };
    let tmp_file_path = format!("{}.tmp.{}", live_cache_file_path, fastrand::u64(..));
    let file_opt = if !is_cloud_env() && params.ss.unwrap_or(0) == 0 && !is_live {
        tokio::fs::File::create(&tmp_file_path).await.ok()
    } else {
        None
    };

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(16);
    let cfp = live_cache_file_path.clone();
    let tmp_fp = tmp_file_path.clone();

    tokio::spawn(async move {
        let _permit = permit;
        use tokio::io::AsyncWriteExt;
        use tokio_stream::StreamExt;

        let mut reader_stream = ReaderStream::with_capacity(stdout, 64 * 1024);
        let mut total_bytes = 0u64;
        let mut write_error = false;
        let mut client_disconnected = false;
        let mut timed_out = false;
        let mut stream_read_error = false;
        let mut file = file_opt;

        if let Some(ref mut f) = file {
            if f.write_all(&first_chunk).await.is_err() {
                write_error = true;
            } else {
                total_bytes += first_chunk.len() as u64;
            }
        }
        if tx.send(Ok(first_chunk)).await.is_err() {
            client_disconnected = true;
        }

        let deadline = tokio::time::sleep(Duration::from_secs(360));
        tokio::pin!(deadline);

        while !client_disconnected {
            tokio::select! {
                _ = &mut deadline => {
                    timed_out = true;
                    break;
                }
                _ = tx.closed() => {
                    client_disconnected = true;
                    break;
                }
                next_chunk = reader_stream.next() => {
                    let Some(chunk_res) = next_chunk else {
                        break;
                    };
                    match chunk_res {
                        Ok(bytes) => {
                            if let Some(ref mut f) = file {
                                if !write_error {
                                    if f.write_all(&bytes).await.is_err() {
                                        write_error = true;
                                    } else {
                                        total_bytes += bytes.len() as u64;
                                    }
                                }
                            }
                            if tx.send(Ok(bytes)).await.is_err() {
                                // Client stopped listening or skipped track — DO NOT cache truncated file!
                                client_disconnected = true;
                                break;
                            }
                        }
                        Err(e) => {
                            let _ = tx.send(Err(e)).await;
                            stream_read_error = true;
                            break;
                        }
                    }
                }
            }
        }

        let clean_exit = if client_disconnected || timed_out || stream_read_error {
            let _ = ffmpeg_child.kill().await;
            let _ = ffmpeg_child.wait().await;
            false
        } else {
            matches!(
                tokio::time::timeout(Duration::from_secs(5), ffmpeg_child.wait()).await,
                Ok(Ok(status)) if status.success()
            )
        };

        if let Some(mut f) = file {
            let _ = f.flush().await;
            drop(f);
            if clean_exit && !client_disconnected && !timed_out && !write_error && total_bytes > 200_000 && total_bytes <= MAX_CACHE_FILE_BYTES {
                let _ = tokio::fs::rename(&tmp_fp, &cfp).await;
                eprintln!("[STREAM] Track fully streamed and safely cached to disk: {} ({} bytes)", cfp, total_bytes);
            } else {
                let _ = tokio::fs::remove_file(&tmp_fp).await;
            }
        }
    });

    let body = Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx));

    let mut res_headers = HeaderMap::new();
    res_headers.insert(header::CONTENT_TYPE, active_mime.parse().unwrap());
    res_headers.insert(header::CACHE_CONTROL, "no-cache, no-store, must-revalidate".parse().unwrap());
    res_headers.insert(header::ACCEPT_RANGES, header::HeaderValue::from_static("bytes"));
    insert_audio_quality_headers(&mut res_headers, quality_tier);

    Ok((StatusCode::OK, res_headers, body).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_quality_tier() {
        assert_eq!(resolve_quality_tier(None, true), "lossless");
        assert_eq!(resolve_quality_tier(Some("low"), false), "low");
        assert_eq!(resolve_quality_tier(Some("data_saver"), false), "low");
        assert_eq!(resolve_quality_tier(Some("high"), false), "standard");
        assert_eq!(resolve_quality_tier(None, false), "standard");
    }

    #[test]
    fn test_canonical_stream_id_and_aac_hls_detection() {
        assert_eq!(
            compute_canonical_stream_id("https://soundcloud.com/a/b", Some("sc-2449690176")).as_deref(),
            Some("sc-2449690176")
        );
        assert_eq!(
            compute_canonical_stream_id("sc-2316627203", None).as_deref(),
            Some("sc-2316627203")
        );
        assert_eq!(
            compute_canonical_stream_id("search:foo", Some("yt-dQw4w9WgXcQ")).as_deref(),
            Some("yt-dQw4w9WgXcQ")
        );
        assert_eq!(compute_canonical_stream_id("https://example.com/a.mp3", Some("dz-123")), None);

        assert!(is_direct_aac_hls_url("https://playback.media-streaming.soundcloud.cloud/x/aac_160k/y/playlist.m3u8?exp=1"));
        assert!(is_direct_aac_hls_url("https://playback.media-streaming.soundcloud.cloud/x/aac_96k/y/playlist.m3u8"));
        assert!(!is_direct_aac_hls_url("https://example.com/audio.mp3"));
        assert!(!is_direct_aac_hls_url("https://playback.media-streaming.soundcloud.cloud/x/mp3/playlist.m3u8"));
        assert_eq!(detect_aac_bitrate_header("https://x/aac_96k/playlist.m3u8"), "96k");
        assert_eq!(detect_aac_bitrate_header("https://x/aac_160k/playlist.m3u8"), "160k");
    }

    #[test]
    fn test_enforce_cache_lru_limit_evicts_oldest() {
        let tmp_dir = std::env::temp_dir().join(format!("recro_lru_test_{}", fastrand::u64(..)));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let old_file = tmp_dir.join("old.mp3");
        let mid_file = tmp_dir.join("mid.mp3");
        let new_file = tmp_dir.join("new.mp3");
        let tmp_in_progress = tmp_dir.join("wip.mp3.tmp.123");

        std::fs::write(&old_file, vec![1u8; 1000]).unwrap();
        std::fs::write(&mid_file, vec![2u8; 1000]).unwrap();
        std::fs::write(&new_file, vec![3u8; 1000]).unwrap();
        std::fs::write(&tmp_in_progress, vec![4u8; 5000]).unwrap();

        let now = std::time::SystemTime::now();
        let f_old = std::fs::OpenOptions::new().write(true).open(&old_file).unwrap();
        let _ = f_old.set_modified(now - Duration::from_secs(300));
        let f_mid = std::fs::OpenOptions::new().write(true).open(&mid_file).unwrap();
        let _ = f_mid.set_modified(now - Duration::from_secs(100));
        let f_new = std::fs::OpenOptions::new().write(true).open(&new_file).unwrap();
        let _ = f_new.set_modified(now);

        let (removed, freed) = enforce_cache_lru_limit(tmp_dir.to_str().unwrap(), 2100);
        assert_eq!(removed, 1);
        assert_eq!(freed, 1000);
        assert!(!old_file.exists());
        assert!(mid_file.exists());
        assert!(new_file.exists());
        assert!(tmp_in_progress.exists());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
