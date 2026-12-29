mod matching;
mod meta;
mod providers;
#[cfg(test)]
mod tests;

pub use matching::{clean_artist, clean_title, extract_primary_artist, get_artist_aliases, split_artist_title};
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
    let raw_title_in = params.title.trim();
    let raw_artist_in = params.artist.unwrap_or_default();
    let (raw_title, raw_artist) = split_artist_title(raw_title_in, raw_artist_in.trim());

    let mut clean_t = clean_title(&raw_title);
    let mut clean_a = clean_artist(&raw_artist);
    let mut target_duration = params.duration;

    let cache_key = format!(
        "{}:{}",
        normalize_for_comparison(&clean_a),
        normalize_for_comparison(&clean_t)
    );
    if let Ok(cache) = state.lyrics_cache.lock() {
        if let Some((resp, cached_at)) = cache.get(&cache_key) {
            if cached_at.elapsed() < std::time::Duration::from_secs(86400) {
                return Ok(Json(resp.clone()));
            }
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

    let mut alt_title: Option<String> = None;
    let mut alt_artist: Option<String> = None;
    if let Some((d_title, d_artist, d_dur)) = fetch_deezer_metadata(&client, &clean_t, &clean_a).await {
        let d_clean_t = clean_title(&d_title);
        let d_clean_a = clean_artist(&d_artist);
        if clean_t.is_empty() || clean_t.len() > 60 {
            clean_t = d_clean_t.clone();
        } else if !d_clean_t.is_empty() && normalize_for_comparison(&d_clean_t) != normalize_for_comparison(&clean_t) {
            alt_title = Some(d_clean_t);
        }
        if clean_a.is_empty() {
            clean_a = d_clean_a.clone();
        } else if !d_clean_a.is_empty() && normalize_for_comparison(&d_clean_a) != normalize_for_comparison(&clean_a) {
            alt_artist = Some(d_clean_a);
        }
        if target_duration.is_none() || target_duration == Some(0.0) {
            target_duration = Some(d_dur);
        }
    }

    // Fan out across all lyrics providers concurrently so a slow/blocked provider never blocks results.
    let (lrclib_res, netease_res, kugou_res, genius_res, ovh_res) = tokio::join!(
        fetch_lrclib(&client, &clean_t, &clean_a, target_duration),
        fetch_netease(&client, &clean_t, &clean_a, target_duration),
        fetch_kugou(&client, &clean_t, &clean_a, target_duration),
        fetch_genius(&client, &clean_t, &clean_a),
        fetch_lyrics_ovh(&client, &clean_t, &clean_a),
    );

    let best_synced = [&lrclib_res, &netease_res, &kugou_res]
        .into_iter()
        .find_map(|opt| opt.as_ref().filter(|r| r.synced).cloned());

    let mut chosen = best_synced.or_else(|| {
        [lrclib_res, netease_res, genius_res, ovh_res]
            .into_iter()
            .find_map(|opt| opt)
    });

    // If Deezer returned a different canonical title/artist and primary lookup missed synced (or missed entirely), retry LRCLIB + lyrics.ovh once.
    if chosen.as_ref().map_or(true, |r| !r.synced) && (alt_title.is_some() || alt_artist.is_some()) {
        let qt = alt_title.as_deref().unwrap_or(&clean_t);
        let qa = alt_artist.as_deref().unwrap_or(&clean_a);
        let (alt_lrc, alt_ovh) = tokio::join!(
            fetch_lrclib(&client, qt, qa, target_duration),
            fetch_lyrics_ovh(&client, qt, qa),
        );
        if let Some(r) = alt_lrc.filter(|r| r.synced) {
            chosen = Some(r);
        } else if chosen.is_none() {
            chosen = alt_ovh;
        }
    }

    if let Some(resp) = chosen {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    Err(StatusCode::NOT_FOUND)
}

