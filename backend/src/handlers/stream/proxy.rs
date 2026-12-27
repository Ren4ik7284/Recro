use axum::{
    body::Body,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use std::sync::Arc;
use std::time::Duration;

use crate::config::CLOUD_FALLBACK_URL;
use crate::models::StreamParams;


pub(super) async fn proxy_direct_stream(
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
        res_headers.insert(header::ACCEPT_RANGES, header::HeaderValue::from_static("none"));
    }

    let body = Body::from_stream(upstream.bytes_stream());
    Ok((status, res_headers, body).into_response())
}


pub(super) fn get_streaming_http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        crate::security::build_ssrf_safe_client(
            Duration::from_secs(30),
            5,
            Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"),
        )
    })
}

pub(super) async fn try_cloud_stream(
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

