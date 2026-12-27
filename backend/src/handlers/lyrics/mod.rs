mod matching;
mod meta;
mod providers;
#[cfg(test)]
mod tests;

pub use matching::{clean_artist, clean_title, extract_primary_artist, get_artist_aliases};
use matching::{calc_match_score, check_translit_artist_match, normalize_for_comparison};
pub use meta::{get_track_meta, save_track_meta};
use providers::*;

use axum::{
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use crate::security::{check_rate_limit, get_client_ip};
use crate::AppState;


#[derive(Debug, Deserialize)]
pub struct LyricsQuery {
    pub title: String,
    pub artist: Option<String>,
    #[allow(dead_code)]
    pub duration: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricsResponse {
    pub synced: bool,
    pub lyrics: String,
    pub source: String,
    pub track_name: Option<String>,
    pub artist_name: Option<String>,
    pub duration: Option<f64>,
}

pub type LyricsCache = Arc<Mutex<HashMap<String, (LyricsResponse, Instant)>>>;


fn insert_lyrics_cache(state: &AppState, key: String, resp: LyricsResponse) {
    if let Ok(mut cache) = state.lyrics_cache.lock() {
        let now = Instant::now();
        let max_age = std::time::Duration::from_secs(86400);
        if cache.len() >= 300 {
            cache.retain(|_, (_, cached_at)| now.duration_since(*cached_at) < max_age);
        }
        while cache.len() >= 300 {
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_key);
            } else {
                break;
            }
        }
        cache.insert(key, (resp, now));
    }
}

pub async fn get_lyrics(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<LyricsQuery>,
) -> Result<Json<LyricsResponse>, StatusCode> {
    let mut raw_title = params.title.trim().to_string();
    let mut raw_artist = params.artist.unwrap_or_default().trim().to_string();

    let separators = [" - ", " – ", " — ", " | ", " // "];
    for sep in separators {
        if raw_title.contains(sep) {
            let parts: Vec<&str> = raw_title.split(sep).collect();
            if parts.len() >= 2 {
                raw_artist = parts[0].trim().to_string();
                raw_title = parts[1..].join(sep).trim().to_string();
                break;
            }
        }
    }

    let mut clean_t = clean_title(&raw_title);
    let mut clean_a = clean_artist(&raw_artist);
    let mut target_duration = params.duration;

    let cache_key = format!("{}:{}", clean_a.to_lowercase(), clean_t.to_lowercase());
    if let Ok(cache) = state.lyrics_cache.lock() {
        if let Some((resp, _)) = cache.get(&cache_key) {
            return Ok(Json(resp.clone()));
        }
    }

    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("lyrics_miss:{}", client_ip),
        120,
        60,
    )?;

    let client = state.http_client.clone();

    // Быстрая студийная нормализация метаданных через Deezer API (чистые названия, студийный хрон)
    if let Some((d_title, d_artist, d_dur)) = fetch_deezer_metadata(&client, &clean_t, &clean_a).await {
        if clean_t.is_empty() || clean_t.len() > 60 {
            clean_t = d_title;
        }
        if clean_a.is_empty() {
            clean_a = d_artist;
        }
        if target_duration.is_none() || target_duration == Some(0.0) {
            target_duration = Some(d_dur);
        }
    }

    // 1. Try LRCLIB (Clean studio metadata)
    if let Some(resp) = fetch_lrclib(&client, &clean_t, &clean_a, target_duration).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 2. Try NetEase Cloud Music (гигантская база караоке: русский рэп, поп, инди, мировые хиты)
    if let Some(resp) = fetch_netease(&client, &clean_t, &clean_a, target_duration).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 3. Try Kugou
    if let Some(resp) = fetch_kugou(&client, &clean_t, &clean_a, target_duration).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 4. Try Genius (Massive database: Russian rap/indie, Onda Andar, underground, world hits)
    if let Some(resp) = fetch_genius(&client, &clean_t, &clean_a).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 5. Try Lyrics.ovh (Plain text fallback)
    if let Some(resp) = fetch_lyrics_ovh(&client, &clean_t, &clean_a).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    Err(StatusCode::NOT_FOUND)
}

