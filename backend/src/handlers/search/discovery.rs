use axum::{
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use std::collections::HashSet;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::io::AsyncBufReadExt;

use crate::config::get_base_url;
use crate::models::{ChartArtist, SearchTrack};
use crate::security::{check_rate_limit, get_client_ip};
use crate::AppState;

use super::*;
use super::providers::fetch_lastfm_similar_tracks;

#[derive(Debug, serde::Deserialize)]
pub struct RecommendParams {
    pub track_id: Option<String>,
    pub artist: Option<String>,
    pub genre: Option<String>,
    pub chart: Option<String>,
    pub limit: Option<usize>,
}

pub async fn get_recommendations(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<RecommendParams>,
) -> Result<Json<Vec<SearchTrack>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("rec:{}", client_ip), 60, 60)?;
    get_recommendations_inner(state, params).await
}

async fn get_recommendations_inner(
    state: AppState,
    params: RecommendParams,
) -> Result<Json<Vec<SearchTrack>>, StatusCode> {
    let track_id = params.track_id.as_deref().unwrap_or("").trim();
    let artist = params.artist.as_deref().unwrap_or("").trim();
    let genre = params.genre.as_deref().unwrap_or("").trim().to_lowercase();
    let chart = params.chart.as_deref().unwrap_or("").trim().to_lowercase();

    if track_id.is_empty() && artist.is_empty() && chart.is_empty() && genre.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let limit = params.limit.unwrap_or(10).min(30);
    let base_url = get_base_url();

    let cache_key = if !track_id.is_empty() {
        format!("rec:tid:{}", track_id)
    } else if !chart.is_empty() {
        format!("rec:chart:{}:{}", chart, genre)
    } else if !artist.is_empty() {
        format!("rec:art:{}:{}", artist.to_lowercase(), genre)
    } else {
        format!("rec:gen:{}", genre)
    };

    if let Ok(guard) = state.search_cache.lock() {
        if let Some((cached_tracks, cached_at)) = guard.get(&cache_key) {
            if cached_at.elapsed() < Duration::from_secs(300) && !cached_tracks.is_empty() {
                let mut out = cached_tracks.clone();
                if out.len() > limit {
                    fastrand::shuffle(&mut out);
                    out.truncate(limit);
                }
                return Ok(Json(out));
            }
        }
    }

    let mut tracks = Vec::new();
    let mut seen_ids = HashSet::new();

    if !artist.is_empty() {
        let is_russian = is_russian_artist(artist);
        let feat_query = format!("{} feat", artist);

        let (dz_tracks, dz_feats, sc_res) = tokio::join!(
            fetch_deezer_artist_radio(artist, limit * 2, &base_url),
            execute_deezer_search(&feat_query, 6, &base_url),
            state.soundcloud.search_tracks(artist, limit * 2, &base_url)
        );

        for t in dz_tracks {
            if seen_ids.insert(t.id.clone()) {
                tracks.push(t);
            }
        }
        for t in dz_feats {
            if seen_ids.insert(t.id.clone()) {
                tracks.push(t);
            }
        }

        let mut first_sc_id: Option<String> = None;
        for t in sc_res {
            if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                && !is_noisy_compilation(&t.title)
                && !is_junk_track(&t.title, &t.artist, is_russian)
            {
                if first_sc_id.is_none() {
                    first_sc_id = Some(t.id.clone());
                }
                if seen_ids.insert(t.id.clone()) {
                    tracks.push(t);
                }
            }
        }

        if tracks.len() < limit * 2 {
            let rel_names = fetch_deezer_related_artists(artist).await;
            if !rel_names.is_empty() {
                let base_clone = base_url.clone();
                let futures = rel_names.into_iter().take(3).map(|rel_name| {
                    let b = base_clone.clone();
                    async move {
                        fetch_deezer_artist_radio(&rel_name, 5, &b).await
                    }
                });
                let rel_results = futures_util::future::join_all(futures).await;
                for rel_tracks in rel_results {
                    for t in rel_tracks {
                        if seen_ids.insert(t.id.clone()) {
                            tracks.push(t);
                        }
                    }
                }
            }
        }

        if tracks.len() < limit {
            if let Some(sc_id) = first_sc_id {
                let sc_related = state.soundcloud.get_related_tracks(&sc_id, limit, &base_url).await;
                for t in sc_related {
                    if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                        && !is_noisy_compilation(&t.title)
                        && !is_junk_track(&t.title, &t.artist, is_russian)
                        && seen_ids.insert(t.id.clone())
                    {
                        tracks.push(t);
                    }
                }
            }
        }
        fastrand::shuffle(&mut tracks);
    }

    if tracks.is_empty() && !artist.is_empty() {
        let is_russian = is_russian_artist(artist);
        let sc_res = state.soundcloud.search_tracks(artist, limit * 2, &base_url).await;
        let mut first_sc_id: Option<String> = None;
        for t in sc_res {
            if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                && !is_noisy_compilation(&t.title)
                && !is_junk_track(&t.title, &t.artist, is_russian)
            {
                if first_sc_id.is_none() {
                    first_sc_id = Some(t.id.clone());
                }
                if seen_ids.insert(t.id.clone()) {
                    tracks.push(t);
                }
            }
        }
        if let Some(sc_id) = first_sc_id {
            let sc_related = state.soundcloud.get_related_tracks(&sc_id, limit, &base_url).await;
            for t in sc_related {
                if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                    && !is_noisy_compilation(&t.title)
                    && !is_junk_track(&t.title, &t.artist, is_russian)
                    && seen_ids.insert(t.id.clone())
                {
                    tracks.push(t);
                }
            }
        }
        fastrand::shuffle(&mut tracks);
    } else if tracks.is_empty() && !genre.is_empty() {
        let is_russian = genre.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c)) || chart.contains("ru");
        let search_query = if is_russian {
            match genre.as_str() {
                "rap" | "hiphop" | "hip-hop" => "русский хип-хоп",
                "rock" => "русский инди рок",
                "phonk" => "drift phonk",
                "pop" => "инди поп",
                _ => &genre,
            }
        } else {
            &genre
        };
        let sc_res = state.soundcloud.search_tracks(search_query, limit * 2, &base_url).await;
        for t in sc_res {
            if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                && !is_noisy_compilation(&t.title)
                && !is_junk_track(&t.title, &t.artist, is_russian)
                && t.plays.unwrap_or(0) >= 1000
                && seen_ids.insert(t.id.clone())
            {
                tracks.push(t);
            }
        }
        fastrand::shuffle(&mut tracks);
    }

    if !tracks.is_empty() {
        insert_search_cache(&state, cache_key, tracks.clone());
    }

    tracks.truncate(limit);
    Ok(Json(tracks))
}

#[derive(Debug, serde::Deserialize)]
pub struct SimilarTracksParams {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub limit: Option<usize>,
}

pub async fn get_similar_tracks(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<SimilarTracksParams>,
) -> Result<Json<Vec<SearchTrack>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("similar:{}", client_ip), 60, 60)?;
    get_similar_tracks_inner(state, params).await
}

async fn get_similar_tracks_inner(
    state: AppState,
    params: SimilarTracksParams,
) -> Result<Json<Vec<SearchTrack>>, StatusCode> {
    let title = params.title.as_deref().unwrap_or("").trim();
    let artist = params.artist.as_deref().unwrap_or("").trim();

    if title.is_empty() && artist.is_empty() {
        return Ok(Json(Vec::new()));
    }

    let limit = params.limit.unwrap_or(10).min(30);
    let base_url = get_base_url();

    let cache_key = format!("similar:{}:{}", artist.to_lowercase(), title.to_lowercase());

    if let Ok(guard) = state.search_cache.lock() {
        if let Some((cached_tracks, cached_at)) = guard.get(&cache_key) {
            if cached_at.elapsed() < Duration::from_secs(600) && !cached_tracks.is_empty() {
                let mut out = cached_tracks.clone();
                if out.len() > limit {
                    fastrand::shuffle(&mut out);
                    out.truncate(limit);
                }
                return Ok(Json(out));
            }
        }
    }

    let mut tracks: Vec<SearchTrack> = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut seen_artists = HashSet::new();

    if !artist.is_empty() {
        let is_russian = is_russian_artist(artist);
        let feat_query = format!("{} feat", artist);

        let (dz_tracks, dz_feats, sc_res) = tokio::join!(
            fetch_deezer_artist_radio(artist, limit * 2, &base_url),
            execute_deezer_search(&feat_query, 6, &base_url),
            state.soundcloud.search_tracks(artist, limit * 2, &base_url)
        );

        for t in dz_tracks {
            let norm_art = t.artist.to_lowercase();
            if seen_artists.contains(&norm_art) {
                continue;
            }
            if seen_ids.insert(t.id.clone()) {
                seen_artists.insert(norm_art);
                tracks.push(t);
            }
        }

        for t in dz_feats {
            let norm_art = t.artist.to_lowercase();
            if seen_ids.insert(t.id.clone()) {
                seen_artists.insert(norm_art);
                tracks.push(t);
            }
        }

        let mut first_sc_id: Option<String> = None;
        for t in sc_res {
            if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                && !is_noisy_compilation(&t.title)
                && !is_junk_track(&t.title, &t.artist, is_russian)
            {
                if first_sc_id.is_none() {
                    first_sc_id = Some(t.id.clone());
                }
                let norm_art = t.artist.to_lowercase();
                if seen_artists.insert(norm_art) && seen_ids.insert(t.id.clone()) {
                    tracks.push(t);
                }
            }
        }

        if tracks.len() < limit * 2 {
            let rel_names = fetch_deezer_related_artists(artist).await;
            if !rel_names.is_empty() {
                let base_clone = base_url.clone();
                let futures = rel_names.into_iter().take(4).map(|rel_name| {
                    let b = base_clone.clone();
                    async move {
                        fetch_deezer_artist_radio(&rel_name, 5, &b).await
                    }
                });
                let rel_results = futures_util::future::join_all(futures).await;
                for rel_tracks in rel_results {
                    for t in rel_tracks {
                        let norm_art = t.artist.to_lowercase();
                        if seen_artists.contains(&norm_art) {
                            continue;
                        }
                        if seen_ids.insert(t.id.clone()) {
                            seen_artists.insert(norm_art);
                            tracks.push(t);
                        }
                    }
                }
            }
        }

        // Always query SoundCloud's behavioral related-tracks graph when we have a match,
        // instead of skipping it whenever Deezer radio already filled the list.
        if let Some(sc_id) = first_sc_id {
            let sc_related = state.soundcloud.get_related_tracks(&sc_id, limit, &base_url).await;
            for t in sc_related {
                if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                    && !is_noisy_compilation(&t.title)
                    && !is_junk_track(&t.title, &t.artist, is_russian)
                {
                    let norm_art = t.artist.to_lowercase();
                    if seen_artists.insert(norm_art) && seen_ids.insert(t.id.clone()) {
                        tracks.push(t);
                    }
                }
            }
        }

        // Optional Last.fm track.getSimilar co-listening graph when LASTFM_API_KEY is configured.
        if let Ok(lfm_key) = std::env::var("LASTFM_API_KEY") {
            if !lfm_key.trim().is_empty() && !title.is_empty() {
                let lfm_pairs = fetch_lastfm_similar_tracks(artist, title, &lfm_key, 8).await;
                if !lfm_pairs.is_empty() {
                    let b = base_url.clone();
                    let dz_futs = lfm_pairs.into_iter().take(6).map(|(a, t)| {
                        let base = b.clone();
                        async move {
                            let q = format!("{} {}", a, t);
                            execute_deezer_search(&q, 1, &base).await
                        }
                    });
                    for res in futures_util::future::join_all(dz_futs).await {
                        for t in res {
                            if (t.duration == 0.0 || (t.duration >= 50.0 && t.duration <= 500.0))
                                && !is_noisy_compilation(&t.title)
                                && !is_junk_track(&t.title, &t.artist, is_russian)
                            {
                                let norm_art = t.artist.to_lowercase();
                                if seen_artists.insert(norm_art) && seen_ids.insert(t.id.clone()) {
                                    tracks.insert(0, t);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if tracks.is_empty() {
        let query = if !title.is_empty() && !artist.is_empty() {
            format!("{} {}", artist, title)
        } else if !artist.is_empty() {
            artist.to_string()
        } else {
            title.to_string()
        };
        let dz_search = execute_deezer_search(&query, limit * 2, &base_url).await;
        for t in dz_search {
            if seen_ids.insert(t.id.clone()) {
                tracks.push(t);
            }
        }
        if tracks.len() < limit {
            let sc_search = state.soundcloud.search_tracks(&query, limit, &base_url).await;
            for t in sc_search {
                if !is_noisy_compilation(&t.title) && seen_ids.insert(t.id.clone()) {
                    tracks.push(t);
                }
            }
        }
    }

    fastrand::shuffle(&mut tracks);

    if !tracks.is_empty() {
        insert_search_cache(&state, cache_key, tracks.clone());
    }

    fastrand::shuffle(&mut tracks);
    tracks.truncate(limit);
    Ok(Json(tracks))
}

#[derive(Debug, serde::Deserialize, Default)]
pub struct WaveSeedSample {
    pub title: String,
    pub artist: String,
}

#[derive(Debug, serde::Deserialize, Default)]
pub struct WaveDiscoverRequest {
    pub seed_title: Option<String>,
    pub seed_artist: Option<String>,
    #[serde(default)]
    pub artists: Vec<String>,
    #[serde(default)]
    pub favorite_samples: Vec<WaveSeedSample>,
    pub genre: Option<String>,
    pub language: Option<String>,
    #[serde(default)]
    pub exclude_ids: Vec<String>,
    #[serde(default)]
    pub disliked_artists: Vec<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct WaveTrack {
    #[serde(flatten)]
    pub track: SearchTrack,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub momentum: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consensus_hits: Option<usize>,
}

/// Pure, consensus-first ranker for wave discovery.
///
/// Instead of blindly injecting unrelated global chart tracks or sorting mostly by
/// random noise, this scores candidates by how many independent seed tasks returned
/// the same normalized track or artist, adds a small momentum tie-breaker only for
/// tracks already inside the similarity graph, and keeps diversity via a per-artist
/// cap and mild jitter.
pub fn rank_wave_candidates(
    batches: Vec<Vec<SearchTrack>>,
    momentum_map: &std::collections::HashMap<String, f32>,
    exclude_ids: &HashSet<String>,
    disliked_artists: &[String],
    lang: &str,
    limit: usize,
    jitter_fn: impl Fn() -> f32,
) -> Vec<WaveTrack> {
    let disliked_lower: Vec<String> = disliked_artists
        .iter()
        .map(|a| a.trim().to_lowercase())
        .filter(|a| !a.is_empty())
        .collect();

    let mut track_seed_hits: std::collections::HashMap<String, HashSet<usize>> = std::collections::HashMap::new();
    let mut artist_seed_hits: std::collections::HashMap<String, HashSet<usize>> = std::collections::HashMap::new();
    let mut candidates: Vec<(usize, usize, SearchTrack)> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    for (batch_idx, batch) in batches.into_iter().enumerate() {
        for (pos, track) in batch.into_iter().enumerate() {
            if track.id.is_empty() || track.audio_url.trim().is_empty() {
                continue;
            }
            if exclude_ids.contains(&track.id) {
                continue;
            }
            if track.duration > 0.0 && (track.duration < 50.0 || track.duration > 500.0) {
                continue;
            }
            let lower_art = track.artist.trim().to_lowercase();
            if disliked_lower.iter().any(|d| lower_art.contains(d)) {
                continue;
            }
            let is_ru = is_russian_artist(&track.artist)
                || track.title.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c));
            if lang == "ru" && !is_ru {
                continue;
            }
            if lang == "en" && is_ru {
                continue;
            }
            if is_noisy_compilation(&track.title) || is_junk_track(&track.title, &track.artist, is_ru) {
                continue;
            }

            let norm_key = crate::handlers::charts::track_norm_key(&track.title, &track.artist);
            track_seed_hits.entry(norm_key).or_default().insert(batch_idx);
            artist_seed_hits.entry(lower_art).or_default().insert(batch_idx);

            if seen_ids.insert(track.id.clone()) {
                candidates.push((batch_idx, pos, track));
            }
        }
    }

    let mut scored: Vec<(f32, WaveTrack)> = candidates
        .into_iter()
        .map(|(_batch_idx, pos, track)| {
            let norm_key = crate::handlers::charts::track_norm_key(&track.title, &track.artist);
            let lower_art = track.artist.trim().to_lowercase();
            let t_hits = track_seed_hits.get(&norm_key).map(|s| s.len()).unwrap_or(1);
            let a_hits = artist_seed_hits.get(&lower_art).map(|s| s.len()).unwrap_or(1);
            let momentum = momentum_map.get(&norm_key).copied();

            // Multi-seed track consensus is the strongest signal, followed by artist
            // consensus, rank position inside its source list, mild momentum tie-break,
            // and small jitter for freshness without drowning relevant matches.
            let track_consensus_score = ((t_hits.saturating_sub(1)) as f32) * 0.45;
            let artist_consensus_score = ((a_hits.saturating_sub(1)).min(3) as f32) * 0.14;
            let position_score = 1.0 / (1.0 + (pos as f32) * 0.12);
            let momentum_bonus = momentum.unwrap_or(0.0).clamp(0.0, 1.0) * 0.12;
            let jitter = (jitter_fn() - 0.5) * 0.12;

            let total_score =
                position_score * 0.45 + track_consensus_score + artist_consensus_score + momentum_bonus + jitter;

            (
                total_score,
                WaveTrack {
                    track,
                    momentum,
                    consensus_hits: if t_hits > 1 { Some(t_hits) } else { None },
                },
            )
        })
        .collect();

    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut artist_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut final_list: Vec<WaveTrack> = Vec::with_capacity(limit);
    for (_, wt) in scored {
        let lower_art = wt.track.artist.trim().to_lowercase();
        let count = artist_counts.entry(lower_art).or_insert(0);
        if *count >= 2 {
            continue;
        }
        *count += 1;
        final_list.push(wt);
        if final_list.len() >= limit {
            break;
        }
    }

    final_list
}

/// Aggregates wave discovery candidates server-side in one request so the browser
/// does not issue 8-12 parallel discovery HTTP calls on startup or mix replenishment.
pub async fn discover_wave(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<WaveDiscoverRequest>,
) -> Result<Json<Vec<WaveTrack>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("wave_discover:{}", client_ip),
        60,
        60,
    )?;

    let limit = req.limit.unwrap_or(28).clamp(4, 60);
    let lang = req.language.as_deref().unwrap_or("all").trim().to_ascii_lowercase();
    let genre = req.genre.clone().filter(|g| !g.trim().is_empty());

    enum WaveTask {
        Similar { title: String, artist: String, limit: usize },
        Recommend { artist: String, genre: Option<String>, limit: usize },
    }

    let mut planned = Vec::new();
    if let Some(seed_art) = req.seed_artist.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(seed_tit) = req.seed_title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            planned.push(WaveTask::Similar {
                title: seed_tit.to_string(),
                artist: seed_art.to_string(),
                limit: 15,
            });
        }
        planned.push(WaveTask::Recommend {
            artist: seed_art.to_string(),
            genre: genre.clone(),
            limit: 15,
        });
    }

    for art in req.artists.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).take(3) {
        planned.push(WaveTask::Recommend {
            artist: art.to_string(),
            genre: genre.clone(),
            limit: 12,
        });
    }

    for fav in req.favorite_samples.iter().take(2) {
        let t = fav.title.trim();
        let a = fav.artist.trim();
        if !t.is_empty() && !a.is_empty() {
            planned.push(WaveTask::Similar {
                title: t.to_string(),
                artist: a.to_string(),
                limit: 12,
            });
        }
    }

    if planned.is_empty() {
        let fallback_genre = genre.clone().unwrap_or_else(|| "pop".to_string());
        planned.push(WaveTask::Recommend {
            artist: String::new(),
            genre: Some(fallback_genre),
            limit: 20,
        });
    }

    planned.truncate(7);

    let futures = planned.into_iter().map(|task| {
        let st = state.clone();
        async move {
            match task {
                WaveTask::Similar { title, artist, limit } => get_similar_tracks_inner(
                    st,
                    SimilarTracksParams {
                        title: Some(title),
                        artist: Some(artist),
                        limit: Some(limit),
                    },
                )
                .await
                .map(|Json(v)| v)
                .unwrap_or_default(),
                WaveTask::Recommend { artist, genre, limit } => get_recommendations_inner(
                    st,
                    RecommendParams {
                        track_id: None,
                        artist: if artist.is_empty() { None } else { Some(artist) },
                        genre,
                        chart: None,
                        limit: Some(limit),
                    },
                )
                .await
                .map(|Json(v)| v)
                .unwrap_or_default(),
            }
        }
    });

    // Only compute momentum map as a soft tie-breaker for tracks already in the
    // similarity graph; do NOT inject unrelated global chart tracks blindly.
    let (batches, momentum_map) = tokio::join!(
        futures_util::future::join_all(futures),
        crate::handlers::charts::compute_combined_momentum_map(&state.pool),
    );
    let exclude_set: HashSet<String> = req.exclude_ids.into_iter().collect();

    let final_list = rank_wave_candidates(
        batches,
        &momentum_map,
        &exclude_set,
        &req.disliked_artists,
        &lang,
        limit,
        fastrand::f32,
    );
    Ok(Json(final_list))
}

#[derive(Debug, serde::Deserialize, Default)]
pub struct TopArtistsQuery {
    #[serde(default)]
    pub force: Option<bool>,
    #[serde(default)]
    pub limit: Option<usize>,
}

pub async fn get_top_artists(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<TopArtistsQuery>,
) -> Result<Json<Vec<ChartArtist>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("top_artists:{}", client_ip), 60, 60)?;
    let mut force = query.force.unwrap_or(false);
    if force && check_rate_limit(&state.endpoint_rate_limits, "top_artists_force_global", 2, 60).is_err() {
        force = false;
    }
    let mut artists = crate::spotify_charts::get_cached_spotify_top_artists(force).await;
    if let Some(limit) = query.limit {
        if limit > 0 && limit < artists.len() {
            artists.truncate(limit);
        }
    }
    Ok(Json(artists))
}

#[derive(Debug, serde::Deserialize, Default)]
pub struct NewReleasesQuery {
    #[serde(default)]
    pub artists: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ReleaseItem {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub track_count: Option<u32>,
    pub release_date: Option<String>,
    pub is_playlist: bool,
}

pub(super) async fn fetch_artist_latest_albums(client: &reqwest::Client, artist_name: &str) -> Vec<ReleaseItem> {
    let mut albums = Vec::new();
    let encoded = urlencoding::encode(artist_name);

    let search_url = format!("https://api.deezer.com/search/artist?q={}&limit=1", encoded);
    if let Ok(resp) = client.get(&search_url).header("User-Agent", "Mozilla/5.0").send().await {
        if let Ok(json) = resp.json::<serde_json::Value>().await {
            if let Some(first_artist) = json["data"].as_array().and_then(|arr| arr.first()) {
                if let Some(artist_id) = first_artist["id"].as_i64() {
                    let canon_name = first_artist["name"].as_str().unwrap_or(artist_name).trim().to_string();
                    let discog_url = format!("https://api.deezer.com/artist/{}/albums?limit=8", artist_id);
                    if let Ok(discog_resp) = client.get(&discog_url).header("User-Agent", "Mozilla/5.0").send().await {
                        if let Ok(discog_json) = discog_resp.json::<serde_json::Value>().await {
                            if let Some(arr) = discog_json["data"].as_array() {
                                for item in arr {
                                    let title = item["title"].as_str().unwrap_or("").trim().to_string();
                                    if title.is_empty() {
                                        continue;
                                    }
                                    let cover = item["cover_xl"].as_str()
                                        .or_else(|| item["cover_big"].as_str())
                                        .or_else(|| item["cover_medium"].as_str())
                                        .map(|s| s.to_string());
                                    let id = item["id"].to_string();
                                    let track_count = item["nb_tracks"].as_u64().map(|n| n as u32);
                                    let rel_date = item["release_date"].as_str().map(|s| s.to_string());

                                    albums.push(ReleaseItem {
                                        id,
                                        title,
                                        artist: canon_name.clone(),
                                        cover_url: cover,
                                        track_count,
                                        release_date: rel_date,
                                        is_playlist: false,
                                    });

                                    if albums.len() >= 2 {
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

    if albums.is_empty() {
        let itunes_url = format!("https://itunes.apple.com/search?term={}&entity=album&attribute=artistTerm&limit=6", encoded);
        if let Ok(resp) = client.get(&itunes_url).header("User-Agent", "Mozilla/5.0").send().await {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(results) = json["results"].as_array() {
                    for item in results {
                        let title = item["collectionName"].as_str().unwrap_or("").trim().to_string();
                        let art = item["artistName"].as_str().unwrap_or(artist_name).trim().to_string();
                        if title.is_empty() {
                            continue;
                        }
                        let cover = item["artworkUrl100"].as_str().map(|s| {
                            s.replace("100x100bb.jpg", "600x600bb.jpg")
                        });
                        let id = item["collectionId"].to_string();
                        let track_count = item["trackCount"].as_u64().map(|n| n as u32);
                        let rel_date = item["releaseDate"].as_str().map(|s| {
                            s.split('T').next().unwrap_or(s).to_string()
                        });

                        albums.push(ReleaseItem {
                            id,
                            title,
                            artist: art,
                            cover_url: cover,
                            track_count,
                            release_date: rel_date,
                            is_playlist: false,
                        });

                        if albums.len() >= 2 {
                            break;
                        }
                    }
                }
            }
        }
    }

    albums
}

pub async fn get_new_releases(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<NewReleasesQuery>,
) -> Result<Json<Vec<ReleaseItem>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("new_releases:{}", client_ip), 30, 60)?;
    let client = state.http_client.clone();

    let artists_raw = query.artists.unwrap_or_default();
    let mut artist_list: Vec<String> = artists_raw
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(8)
        .collect();

    if artist_list.is_empty() {
        artist_list = vec![
            "CUPSIZE".to_string(),
            "MACAN".to_string(),
            "The Weeknd".to_string(),
            "Travis Scott".to_string(),
            "VILLIAN & madk1d".to_string(),
            "Taylor Swift".to_string(),
        ];
    }

    let mut fetch_tasks = Vec::new();
    for artist in &artist_list {
        let c = client.clone();
        let art = artist.clone();
        fetch_tasks.push(async move {
            fetch_artist_latest_albums(&c, &art).await
        });
    }

    let results = futures_util::future::join_all(fetch_tasks).await;

    let mut releases = Vec::new();
    let mut seen_keys = HashSet::new();

    for artist_albums in results {
        for album in artist_albums {
            let key = format!("{}::{}", album.artist.to_lowercase(), album.title.to_lowercase());
            if seen_keys.insert(key) {
                releases.push(album);
            }
        }
    }

    if releases.is_empty() {
        let defaults = vec!["CUPSIZE", "MACAN", "The Weeknd", "Travis Scott"];
        for def_art in defaults {
            let albums = fetch_artist_latest_albums(&client, def_art).await;
            for album in albums {
                let key = format!("{}::{}", album.artist.to_lowercase(), album.title.to_lowercase());
                if seen_keys.insert(key) {
                    releases.push(album);
                }
            }
        }
    }

    Ok(Json(releases))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_track(id: &str, title: &str, artist: &str, duration: f64) -> SearchTrack {
        SearchTrack {
            id: id.to_string(),
            title: title.to_string(),
            artist: artist.to_string(),
            duration,
            audio_url: format!("https://example.com/audio/{}.mp3", id),
            cover_url: None,
            plays: None,
        }
    }

    #[test]
    fn consensus_track_ranks_above_single_seed_and_momentum_only() {
        let mut momentum = std::collections::HashMap::new();
        momentum.insert(crate::handlers::charts::track_norm_key("Viral Song", "Pop Star"), 1.0);

        let b1 = vec![
            mk_track("1", "Viral Song", "Pop Star", 180.0),
            mk_track("2", "Shared Vibe", "Indie Band", 200.0),
        ];
        let b2 = vec![
            mk_track("3", "Other Track", "Solo Artist", 190.0),
            mk_track("4", "Shared Vibe", "Indie Band", 200.0),
        ];

        let ranked = rank_wave_candidates(
            vec![b1, b2],
            &momentum,
            &HashSet::new(),
            &[],
            "en",
            10,
            || 0.5,
        );

        assert!(!ranked.is_empty());
        assert_eq!(ranked[0].track.title, "Shared Vibe");
        assert_eq!(ranked[0].consensus_hits, Some(2));
    }

    #[test]
    fn rank_wave_filters_excluded_disliked_and_caps_per_artist() {
        let momentum = std::collections::HashMap::new();
        let mut exclude = HashSet::new();
        exclude.insert("ex".to_string());

        let batch = vec![
            mk_track("ex", "Excluded", "Good Artist", 180.0),
            mk_track("d1", "Bad Track", "Disliked Artist", 180.0),
            mk_track("a1", "Track 1", "Same Artist", 180.0),
            mk_track("a2", "Track 2", "Same Artist", 180.0),
            mk_track("a3", "Track 3", "Same Artist", 180.0),
        ];

        let ranked = rank_wave_candidates(
            vec![batch],
            &momentum,
            &exclude,
            &["disliked artist".to_string()],
            "en",
            10,
            || 0.5,
        );

        let ids: Vec<&str> = ranked.iter().map(|w| w.track.id.as_str()).collect();
        assert!(!ids.contains(&"ex"));
        assert!(!ids.contains(&"d1"));
        assert_eq!(ranked.iter().filter(|w| w.track.artist == "Same Artist").count(), 2);
    }

    #[test]
    fn rank_wave_respects_language_filter() {
        let momentum = std::collections::HashMap::new();
        let batch = vec![
            mk_track("ru1", "Ночной город", "Сироткин", 210.0),
            mk_track("en1", "Night City", "Some Band", 210.0),
        ];

        let ru_only = rank_wave_candidates(vec![batch.clone()], &momentum, &HashSet::new(), &[], "ru", 10, || 0.5);
        assert_eq!(ru_only.len(), 1);
        assert_eq!(ru_only[0].track.id, "ru1");

        let en_only = rank_wave_candidates(vec![batch], &momentum, &HashSet::new(), &[], "en", 10, || 0.5);
        assert_eq!(en_only.len(), 1);
        assert_eq!(en_only[0].track.id, "en1");
    }
}
