use axum::http::{header, HeaderMap};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;



pub(super) fn extract_stream_url_from_bytes(raw: &[u8]) -> Option<String> {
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

pub(super) async fn run_yt_dlp_get_url(mut cmd: Command, timeout: Duration) -> Option<String> {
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

pub(super) fn clean_music_title(title: &str) -> String {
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

pub(super) fn parse_byte_range(range_header: &str, total_len: u64) -> Option<(u64, u64)> {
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

pub(super) fn resolve_quality_tier(quality: Option<&str>, is_lossless: bool) -> &'static str {
    if is_lossless {
        "lossless"
    } else if matches!(quality.map(|q| q.trim().to_ascii_lowercase()).as_deref(), Some("low") | Some("data_saver")) {
        "low"
    } else {
        "standard"
    }
}

pub(super) fn insert_audio_quality_headers(headers: &mut HeaderMap, quality_tier: &str) {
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

pub(super) fn is_direct_mp3_url(url: &str) -> bool {
    !url.contains(".m3u8") && (url.ends_with(".mp3") || url.contains(".mp3?"))
}

pub(super) fn is_direct_aac_hls_url(url: &str) -> bool {
    url.contains(".m3u8") && (url.contains("/aac_") || url.contains("aac_") || url.contains("mp4a"))
}

pub(super) fn compute_canonical_stream_id(target: &str, id_param: Option<&str>) -> Option<String> {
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

pub(super) fn detect_aac_bitrate_header(url: &str) -> &'static str {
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

pub(super) fn insert_aac_headers(headers: &mut HeaderMap, bitrate: &'static str, quality_tier: &str) {
    let q = if quality_tier == "low" || bitrate == "96k" { "low" } else { "high" };
    headers.insert("X-Audio-Quality", header::HeaderValue::from_static(q));
    headers.insert("X-Audio-Codec", header::HeaderValue::from_static("aac"));
    headers.insert("X-Audio-Bitrate", header::HeaderValue::from_static(bitrate));
}


pub(super) fn deterministic_hash_64(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

