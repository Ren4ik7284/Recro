mod catalog;
mod discovery;
mod filters;
mod providers;
#[cfg(test)]
mod tests;

pub use catalog::{search_catalog_fts, upsert_catalog_tracks};
#[cfg(test)]
use catalog::build_fts5_query;
pub use discovery::{
    discover_wave, get_new_releases, get_recommendations, get_similar_tracks, get_top_artists,
};
pub use filters::{is_junk_track, is_russian_artist, resolve_canonical_artist_name};
use filters::is_noisy_compilation;
pub use providers::{
    execute_deezer_search, fetch_deezer_artist_radio,
    fetch_deezer_related_artists,
};
use providers::insert_search_cache;

use axum::{
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use std::collections::HashSet;
use std::net::SocketAddr;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncBufReadExt;
use tokio::process::Command;

use crate::config::{apply_yt_dlp_common_args, get_base_url, get_yt_dlp_cmd, is_cloud_env, is_frankfurt, CLOUD_FALLBACK_URL};
use crate::models::{ExtractParams, ExtractResponse, SearchParams, SearchTrack};
use crate::security::{check_rate_limit, check_url_ssrf, get_client_ip};
use crate::ytdlp::{execute_cloud_search, execute_yt_dlp_search, parse_track_json};
use crate::AppState;

pub async fn search_music(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<SearchParams>,
) -> Result<Json<Vec<SearchTrack>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("search:{}", client_ip),
        120,
        60,
    )?;

    let query = params.q.trim();
    if query.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let query_key = query.to_lowercase();
    if let Ok(guard) = state.search_cache.lock() {
        if let Some((cached_tracks, cached_at)) = guard.get(&query_key) {
            if cached_at.elapsed() < Duration::from_secs(7200) && !cached_tracks.is_empty() {
                return Ok(Json(cached_tracks.clone()));
            }
        }
    }

    // Deduplicate concurrent identical searches so 10+ users trigger only 1 upstream fan-out.
    let _search_sf_guard = match state
        .search_singleflight
        .acquire_or_wait_timeout(query_key.clone(), Duration::from_secs(8))
        .await
    {
        Some(guard) => Some(guard),
        None => {
            if let Ok(guard) = state.search_cache.lock() {
                if let Some((cached_tracks, cached_at)) = guard.get(&query_key) {
                    if cached_at.elapsed() < Duration::from_secs(7200) && !cached_tracks.is_empty() {
                        return Ok(Json(cached_tracks.clone()));
                    }
                }
            }
            None
        }
    };

    let _permit = match tokio::time::timeout(
        Duration::from_millis(2000),
        state.heavy_process_semaphore.acquire(),
    )
    .await
    {
        Ok(Ok(permit)) => permit,
        _ => return Err(StatusCode::TOO_MANY_REQUESTS),
    };

    let yt_cmd = get_yt_dlp_cmd();
    let base_url = get_base_url();
    let is_direct_url = query.starts_with("http://") || query.starts_with("https://");

    if is_direct_url {
        check_url_ssrf(query).await?;

        let mut tracks = execute_yt_dlp_search(&yt_cmd, query, 15, &base_url).await;
        if tracks.is_empty() && !is_cloud_env() && !CLOUD_FALLBACK_URL.is_empty() {
            let cloud_tracks = execute_cloud_search(query, &base_url).await;
            if !cloud_tracks.is_empty() {
                tracks = cloud_tracks;
            }
        }
        if !tracks.is_empty() {
            insert_search_cache(&state, query_key, tracks.clone());
        }
        return Ok(Json(tracks));
    }

    let catalog_hits = search_catalog_fts(&state.pool, query, 20).await;
    let now_ts = chrono::Utc::now().timestamp();
    if catalog_hits.len() >= 8 && catalog_hits.iter().any(|(_, updated_at)| now_ts - *updated_at < 86_400) {
        let tracks: Vec<SearchTrack> = catalog_hits.into_iter().map(|(t, _)| t).collect();
        insert_search_cache(&state, query_key, tracks.clone());
        return Ok(Json(tracks));
    }

    let dz_open = state.upstream_breaker.is_open("deezer").await;
    let sc_open = state.upstream_breaker.is_open("soundcloud").await;
    let (dz_res, sc_res) = tokio::join!(
        async {
            if dz_open {
                Vec::new()
            } else {
                let res = execute_deezer_search(query, 12, &base_url).await;
                if res.is_empty() {
                    state.upstream_breaker.record_failure("deezer").await;
                } else {
                    state.upstream_breaker.record_success("deezer").await;
                }
                res
            }
        },
        async {
            if sc_open {
                Vec::new()
            } else {
                let res = state.soundcloud.search_tracks(query, 15, &base_url).await;
                if res.is_empty() {
                    state.upstream_breaker.record_failure("soundcloud").await;
                } else {
                    state.upstream_breaker.record_success("soundcloud").await;
                }
                res
            }
        },
    );

    let mut combined = Vec::new();
    let mut seen_ids = HashSet::new();

    let is_valid_duration = |duration: f64| -> bool {
        duration == 0.0 || (duration >= 30.0 && duration <= 600.0)
    };

    let dz_filtered: Vec<SearchTrack> = dz_res
        .into_iter()
        .filter(|t| is_valid_duration(t.duration))
        .collect();

    let sc_filtered: Vec<SearchTrack> = sc_res
        .into_iter()
        .filter(|t| is_valid_duration(t.duration))
        .collect();

    let max_len = dz_filtered.len().max(sc_filtered.len());
    for i in 0..max_len {
        if i < dz_filtered.len() {
            let t = &dz_filtered[i];
            if seen_ids.insert(t.id.clone()) {
                combined.push(t.clone());
            }
        }
        if i < sc_filtered.len() {
            let t = &sc_filtered[i];
            if seen_ids.insert(t.id.clone()) {
                combined.push(t.clone());
            }
        }
    }

    if combined.is_empty() {
        if is_cloud_env() || is_frankfurt() {
            let yt_arg = format!("ytsearch8:{}", query);
            let yt_res = execute_yt_dlp_search(&yt_cmd, &yt_arg, 8, &base_url).await;
            for t in yt_res {
                if is_valid_duration(t.duration) && seen_ids.insert(t.id.clone()) {
                    combined.push(t);
                }
            }
        } else if !CLOUD_FALLBACK_URL.is_empty() {
            let cloud_tracks = execute_cloud_search(query, &base_url).await;
            for t in cloud_tracks {
                if seen_ids.insert(t.id.clone()) {
                    combined.push(t);
                }
            }
        }
    }

    if !combined.is_empty() {
        insert_search_cache(&state, query_key, combined.clone());
        let pool_clone = state.pool.clone();
        let catalog_batch = combined.clone();
        tokio::spawn(async move {
            upsert_catalog_tracks(&pool_clone, &catalog_batch).await;
        });
    }

    Ok(Json(combined))
}

fn is_valid_video_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 20
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn extract_video_id(url: &str) -> Option<String> {
    if let Some(idx) = url.find("v=") {
        let rest = &url[idx + 2..];
        let end = rest.find(['&', '?', '#', '/']).unwrap_or(rest.len());
        let id = &rest[..end];
        if is_valid_video_id(id) {
            return Some(id.to_string());
        }
    }
    if let Some(idx) = url.find("youtu.be/") {
        let rest = &url[idx + 9..];
        let end = rest.find(['&', '?', '#', '/']).unwrap_or(rest.len());
        let id = &rest[..end];
        if is_valid_video_id(id) {
            return Some(id.to_string());
        }
    }
    None
}

pub async fn extract_info(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<ExtractParams>,
) -> Result<Json<ExtractResponse>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("extract:{}", client_ip),
        60,
        60,
    )?;

    let url = params.url.trim();
    if url.is_empty()
        || url.starts_with('-')
        || !(url.starts_with("http://") || url.starts_with("https://"))
    {
        return Err(StatusCode::BAD_REQUEST);
    }

    check_url_ssrf(url).await?;

    let _permit = match tokio::time::timeout(
        Duration::from_millis(2000),
        state.heavy_process_semaphore.acquire(),
    )
    .await
    {
        Ok(Ok(permit)) => permit,
        _ => return Err(StatusCode::TOO_MANY_REQUESTS),
    };

    let yt_cmd = get_yt_dlp_cmd();
    let base_url = get_base_url();
    let is_radio_mix = url.contains("list=RD") || url.contains("list=UL");
    let video_id_opt = extract_video_id(url);

    let mut main_video: Option<SearchTrack> = None;
    let mut chapter_tracks: Vec<SearchTrack> = Vec::new();
    let mut has_chapters = false;

    if let Some(ref vid) = video_id_opt {
        let single_url = format!("https://www.youtube.com/watch?v={}", vid);
        let mut single_cmd = Command::new(&yt_cmd);
        apply_yt_dlp_common_args(&mut single_cmd);
        single_cmd.kill_on_drop(true);
        single_cmd.args([
            &single_url,
            "--dump-json",
            "--no-playlist",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

        if let Ok(mut child) = single_cmd.spawn() {
            let stdout_opt = child.stdout.take();
            let read_future = async {
                let mut buf = Vec::new();
                if let Some(mut stdout) = stdout_opt {
                    use tokio::io::AsyncReadExt;
                    let _ = stdout.read_to_end(&mut buf).await;
                }
                let status = child.wait().await;
                (status, buf)
            };
            let json_bytes = match tokio::time::timeout(Duration::from_secs(10), read_future).await {
                Ok((Ok(st), buf)) if st.success() => Some(buf),
                Ok(_) => None,
                Err(_) => {
                    let _ = child.kill().await;
                    None
                }
            };
            if let Some(bytes) = json_bytes {
                if let Ok(item) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                    main_video = parse_track_json(&item, &base_url);

                    if let Some(chapters) = item["chapters"].as_array() {
                        if !chapters.is_empty() {
                            for (i, ch) in chapters.iter().enumerate() {
                                let ch_title = ch["title"].as_str().unwrap_or("Без названия").trim();
                                let start_time = ch["start_time"].as_f64().unwrap_or(0.0);
                                let end_time = ch["end_time"].as_f64().unwrap_or(start_time);
                                let ch_duration = if end_time > start_time { end_time - start_time } else { 0.0 };

                                let ch_id = format!("{}_ch_{}", vid, i + 1);
                                let ch_artist = main_video.as_ref().map(|m| m.artist.clone()).unwrap_or_else(|| "Разные исполнители".to_string());
                                let ch_audio_url = format!("{}/api/stream?url={}&ss={}&title={}&artist={}", base_url, urlencoding::encode(&single_url), start_time as u64, urlencoding::encode(ch_title), urlencoding::encode(&ch_artist));
                                let ch_cover = main_video.as_ref().and_then(|m| m.cover_url.clone());

                                chapter_tracks.push(SearchTrack {
                                    id: ch_id,
                                    title: ch_title.to_string(),
                                    artist: ch_artist,
                                    duration: ch_duration,
                                    audio_url: ch_audio_url,
                                    cover_url: ch_cover,
                                    plays: None,
                                });
                            }
                            if !chapter_tracks.is_empty() {
                                has_chapters = true;
                            }
                        }
                    }
                }
            }
        }
    }

    if has_chapters && !chapter_tracks.is_empty() {
        let playlist_title = main_video.as_ref().map(|m| m.title.clone());
        return Ok(Json(ExtractResponse {
            playlist_title,
            tracks: chapter_tracks,
            main_video,
            is_radio_mix,
            has_chapters: true,
        }));
    }

    let mut tracks = Vec::new();
    let mut playlist_title = None;

    let mut cmd = Command::new(&yt_cmd);
    apply_yt_dlp_common_args(&mut cmd);
    cmd.kill_on_drop(true);
    cmd.args([
        "--dump-json",
        "--flat-playlist",
        "--playlist-end",
        "100",
        "--",
        url,
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    if let Ok(mut child) = cmd.spawn() {
        if let Some(stdout) = child.stdout.take() {
            let mut reader = tokio::io::BufReader::new(stdout).lines();
            let read_task = async {
                while let Ok(Some(line)) = reader.next_line().await {
                    if let Ok(item) = serde_json::from_str::<serde_json::Value>(&line) {
                        if playlist_title.is_none() {
                            if let Some(title) = item["playlist_title"].as_str() {
                                playlist_title = Some(title.to_string());
                            } else if let Some(title) = item["playlist"].as_str() {
                                playlist_title = Some(title.to_string());
                            }
                        }

                        if let Some(track) = parse_track_json(&item, &base_url) {
                            tracks.push(track);
                        }
                    }
                }
            };
            if tokio::time::timeout(Duration::from_secs(25), read_task).await.is_err() {
                let _ = child.kill().await;
            } else {
                let _ = child.kill().await;
            }
        } else {
            let _ = child.kill().await;
        }
    }

    if tracks.is_empty() {
        if let Some(ref mv) = main_video {
            tracks.push(mv.clone());
        }
    }

    if tracks.is_empty() && !is_cloud_env() && !CLOUD_FALLBACK_URL.is_empty() {
        let cloud_url = format!("{}/api/extract?url={}", CLOUD_FALLBACK_URL, urlencoding::encode(url));
        if let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(15)).build() {
            if let Ok(resp) = client.get(&cloud_url).send().await {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes().await {
                        if let Ok(mut ext_resp) = serde_json::from_slice::<ExtractResponse>(&bytes) {
                            for t in &mut ext_resp.tracks {
                                if let Some(stream_idx) = t.audio_url.find("/api/stream") {
                                    t.audio_url = format!("{}{}", base_url, &t.audio_url[stream_idx..]);
                                }
                            }
                            if let Some(ref mut mv) = ext_resp.main_video {
                                if let Some(stream_idx) = mv.audio_url.find("/api/stream") {
                                    mv.audio_url = format!("{}{}", base_url, &mv.audio_url[stream_idx..]);
                                }
                            }
                            return Ok(Json(ext_resp));
                        }
                    }
                }
            }
        }
    }

    if tracks.is_empty() && main_video.is_none() {
        if let Some(ref vid) = video_id_opt {
            let oembed_url = format!(
                "https://www.youtube.com/oembed?url={}&format=json",
                urlencoding::encode(&format!("https://www.youtube.com/watch?v={}", vid))
            );
            if let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(5)).build() {
                if let Ok(resp) = client.get(&oembed_url).send().await {
                    if resp.status().is_success() {
                        if let Ok(bytes) = resp.bytes().await {
                            if let Ok(oembed) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                                let raw_title = oembed["title"].as_str().unwrap_or("YouTube Track");
                                let raw_author = oembed["author_name"].as_str().unwrap_or("YouTube Artist");
                                let clean_artist = raw_author.replace(" - Topic", "");
                                let cover = oembed["thumbnail_url"].as_str().map(|u| {
                                    format!("{}/api/cover?url={}", base_url, urlencoding::encode(u))
                                });
                                let full_url = format!("https://www.youtube.com/watch?v={}", vid);
                                let audio_url = format!(
                                    "{}/api/stream?url={}&title={}&artist={}",
                                    base_url,
                                    urlencoding::encode(&full_url),
                                    urlencoding::encode(raw_title),
                                    urlencoding::encode(&clean_artist)
                                );
                                let fallback_track = SearchTrack {
                                    id: vid.clone(),
                                    title: raw_title.to_string(),
                                    artist: clean_artist,
                                    duration: 0.0,
                                    audio_url,
                                    cover_url: cover,
                                    plays: None,
                                };
                                main_video = Some(fallback_track.clone());
                                tracks.push(fallback_track);
                            }
                        }
                    }
                }
            }
        }
    }

    if main_video.is_none() && !tracks.is_empty() {
        if let Some(ref vid) = video_id_opt {
            if let Some(found) = tracks.iter().find(|t| t.id == *vid) {
                main_video = Some(found.clone());
            }
        }
        if main_video.is_none() && !url.contains("list=") {
            main_video = tracks.first().cloned();
        }
    }

    Ok(Json(ExtractResponse {
        playlist_title,
        tracks,
        main_video,
        is_radio_mix,
        has_chapters,
    }))
}

