use axum::{
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::SocketAddr;
use std::path::{Path as StdPath, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

use crate::config::get_base_url;
use crate::models::SearchTrack;
use crate::security::{check_rate_limit, get_client_ip};
use crate::AppState;

const CACHE_TTL_SECS: u64 = 4 * 3600; // 4 hours

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartSummary {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub cover_url: Option<String>,
    pub track_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartDetail {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub cover_url: Option<String>,
    pub updated_at: String,
    pub tracks: Vec<SearchTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseItem {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub track_count: Option<u32>,
    pub release_date: Option<String>,
    pub is_playlist: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeExploreData {
    pub popular_tracks: Vec<SearchTrack>,
    pub popular_artists: Vec<crate::models::ChartArtist>,
    pub popular_albums: Vec<ReleaseItem>,
    pub charts: Vec<ChartSummary>,
}

static CHARTS_CACHE: LazyLock<RwLock<HashMap<String, (ChartDetail, Instant)>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));
static POPULAR_ALBUMS_CACHE: LazyLock<RwLock<Option<(Vec<ReleaseItem>, Instant)>>> =
    LazyLock::new(|| RwLock::new(None));
static IN_FLIGHT_CHARTS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
static IS_REFRESHING_ALBUMS: AtomicBool = AtomicBool::new(false);

static CHARTS_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(10)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default()
});

static SC_CHART_CLIENT: LazyLock<std::sync::Arc<crate::soundcloud::SoundCloudClient>> =
    LazyLock::new(|| crate::soundcloud::SoundCloudClient::new());

fn get_charts_cache_dir() -> PathBuf {
    let base = if StdPath::new("/data").exists() {
        PathBuf::from("/data/charts_cache")
    } else {
        PathBuf::from("charts_cache")
    };
    let _ = fs::create_dir_all(&base);
    base
}

fn is_valid_chart_id(chart_id: &str) -> bool {
    !chart_id.is_empty()
        && chart_id.len() <= 64
        && chart_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn load_chart_from_disk(chart_id: &str) -> Option<ChartDetail> {
    if !is_valid_chart_id(chart_id) {
        return None;
    }
    let path = get_charts_cache_dir().join(format!("{}.json", chart_id));
    if path.exists() {
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(detail) = serde_json::from_str::<ChartDetail>(&content) {
                if !detail.tracks.is_empty() {
                    return Some(detail);
                }
            }
        }
    }
    None
}

fn save_chart_to_disk(detail: &ChartDetail) {
    if !is_valid_chart_id(&detail.id) {
        return;
    }
    let path = get_charts_cache_dir().join(format!("{}.json", detail.id));
    if let Ok(json) = serde_json::to_string(detail) {
        let _ = fs::write(path, json);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ChartRankSnapshot {
    ts: i64,
    charts: HashMap<String, HashMap<String, usize>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct RankHistoryStore {
    snapshots: Vec<ChartRankSnapshot>,
}

const RANK_HISTORY_MAX_SNAPSHOTS: usize = 48;
const RANK_SNAPSHOT_MIN_INTERVAL_SECS: i64 = 20 * 60;
const RANK_LOOKBACK_WINDOW_SECS: i64 = 72 * 3600;

static RANK_HISTORY_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

pub fn track_norm_key(title: &str, artist: &str) -> String {
    format!(
        "{}::{}",
        artist.trim().to_lowercase(),
        title.trim().to_lowercase()
    )
}

fn get_rank_history_path() -> PathBuf {
    get_charts_cache_dir().join("rank_history.json")
}

fn load_rank_history() -> RankHistoryStore {
    let path = get_rank_history_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(store) = serde_json::from_str::<RankHistoryStore>(&content) {
            return store;
        }
    }
    RankHistoryStore::default()
}

fn save_rank_history(store: &RankHistoryStore) {
    let path = get_rank_history_path();
    if let Ok(json) = serde_json::to_string(store) {
        let _ = fs::write(path, json);
    }
}

fn record_rank_snapshot_from_details(details: &[ChartDetail]) {
    if details.is_empty() {
        return;
    }
    let _guard = RANK_HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let now = chrono::Utc::now().timestamp();
    let mut store = load_rank_history();

    if let Some(last) = store.snapshots.last() {
        if now - last.ts < RANK_SNAPSHOT_MIN_INTERVAL_SECS {
            return;
        }
    }

    let mut charts_map: HashMap<String, HashMap<String, usize>> = HashMap::new();
    for detail in details {
        let mut ranks: HashMap<String, usize> = HashMap::new();
        for (idx, tr) in detail.tracks.iter().enumerate() {
            let key = track_norm_key(&tr.title, &tr.artist);
            let rank = idx + 1;
            ranks
                .entry(key)
                .and_modify(|existing| {
                    if rank < *existing {
                        *existing = rank;
                    }
                })
                .or_insert(rank);
        }
        if !ranks.is_empty() {
            charts_map.insert(detail.id.clone(), ranks);
        }
    }

    if charts_map.is_empty() {
        return;
    }

    store.snapshots.push(ChartRankSnapshot {
        ts: now,
        charts: charts_map,
    });
    if store.snapshots.len() > RANK_HISTORY_MAX_SNAPSHOTS {
        let drain_count = store.snapshots.len() - RANK_HISTORY_MAX_SNAPSHOTS;
        store.snapshots.drain(0..drain_count);
    }
    save_rank_history(&store);
}

/// Pure momentum computation across historical chart rank snapshots.
/// Rewards:
/// - New chart entries (especially top-30)
/// - Steep upward rank jumps vs earlier snapshot in the 6-72h window
/// - Cross-chart overlap (2+ or 3+ charts)
/// - Presence in `viral-trends` (TikTok global + RU viral playlists)
fn compute_momentum_from_snapshots(store: &RankHistoryStore, now_ts: i64) -> HashMap<String, f32> {
    let mut scores: HashMap<String, f32> = HashMap::new();
    let Some(latest) = store.snapshots.last() else {
        return scores;
    };

    // Pick baseline snapshot: prefer one from 6..72h ago, otherwise oldest available before latest.
    let baseline = store
        .snapshots
        .iter()
        .rev()
        .skip(1)
        .find(|s| {
            let age = now_ts - s.ts;
            age >= 6 * 3600 && age <= RANK_LOOKBACK_WINDOW_SECS
        })
        .or_else(|| {
            if store.snapshots.len() >= 2 {
                store.snapshots.first()
            } else {
                None
            }
        });

    let mut chart_presence: HashMap<String, usize> = HashMap::new();

    for (chart_id, ranks) in &latest.charts {
        let prev_ranks = baseline.and_then(|b| b.charts.get(chart_id));
        for (key, &cur_rank) in ranks {
            *chart_presence.entry(key.clone()).or_insert(0) += 1;
            let entry = scores.entry(key.clone()).or_insert(0.0);

            if chart_id == "viral-trends" {
                *entry += if cur_rank <= 25 { 0.36 } else { 0.24 };
            }

            if let Some(prev_map) = prev_ranks {
                match prev_map.get(key) {
                    None => {
                        // Brand-new entry into chart top-100.
                        *entry += if cur_rank <= 30 {
                            0.55
                        } else if cur_rank <= 60 {
                            0.42
                        } else {
                            0.30
                        };
                    }
                    Some(&prev_rank) if prev_rank > cur_rank => {
                        let jump = (prev_rank - cur_rank) as f32;
                        *entry += (jump / 40.0).min(0.48);
                    }
                    Some(_) => {}
                }
            }
        }
    }

    for (key, count) in chart_presence {
        let entry = scores.entry(key).or_insert(0.0);
        if count >= 3 {
            *entry += 0.32;
        } else if count == 2 {
            *entry += 0.18;
        }
    }

    for val in scores.values_mut() {
        *val = val.clamp(0.0, 1.0);
    }
    scores.retain(|_, v| *v >= 0.10);
    scores
}

/// Computes combined momentum map from chart velocity + internal Recro listening acceleration.
pub async fn compute_combined_momentum_map(pool: &sqlx::SqlitePool) -> HashMap<String, f32> {
    let mut scores = {
        let _guard = RANK_HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let store = load_rank_history();
        compute_momentum_from_snapshots(&store, chrono::Utc::now().timestamp())
    };

    // Internal Recro play acceleration: last 24h vs previous 6 days daily average.
    let now = chrono::Utc::now().timestamp();
    let day_ago = now - 86_400;
    let week_ago = now - 7 * 86_400;
    if let Ok(rows) = sqlx::query(
        r#"
        SELECT LOWER(TRIM(track_artist)) || '::' || LOWER(TRIM(track_title)) AS k,
               SUM(CASE WHEN played_at >= ? THEN 1 ELSE 0 END) AS p24,
               SUM(CASE WHEN played_at < ? THEN 1 ELSE 0 END) AS p_prev
        FROM listening_history
        WHERE played_at >= ?
        GROUP BY k
        HAVING p24 >= 2
        LIMIT 200
        "#,
    )
    .bind(day_ago)
    .bind(day_ago)
    .bind(week_ago)
    .fetch_all(pool)
    .await
    {
        for r in rows {
            let key: String = sqlx::Row::try_get(&r, "k").unwrap_or_default();
            let p24: i64 = sqlx::Row::try_get(&r, "p24").unwrap_or(0);
            let p_prev: i64 = sqlx::Row::try_get(&r, "p_prev").unwrap_or(0);
            if key.is_empty() || p24 < 2 {
                continue;
            }
            let daily_prev = (p_prev as f32) / 6.0;
            let accel = (p24 as f32) / (daily_prev.max(0.5));
            if accel >= 1.5 {
                let boost = ((accel - 1.0) * 0.12).clamp(0.12, 0.38);
                let entry = scores.entry(key).or_insert(0.0);
                *entry = (*entry + boost).clamp(0.0, 1.0);
            }
        }
    }

    scores
}

/// Returns top breakout/momentum tracks from cached charts matching the requested language.
pub async fn get_momentum_candidates(
    pool: &sqlx::SqlitePool,
    lang: &str,
    limit: usize,
) -> Vec<(SearchTrack, f32)> {
    let momentum_map = compute_combined_momentum_map(pool).await;
    if momentum_map.is_empty() {
        return Vec::new();
    }

    let chart_ids = [
        "viral-trends",
        "ru-top",
        "global-top",
        "world-hits",
        "global-editors",
        "soundcloud-top",
    ];
    let mut best_by_key: HashMap<String, (SearchTrack, f32)> = HashMap::new();

    {
        let guard = CHARTS_CACHE.read().await;
        for cid in chart_ids {
            let detail_opt = guard
                .get(cid)
                .map(|(d, _)| d.clone())
                .or_else(|| load_chart_from_disk(cid));
            let Some(detail) = detail_opt else { continue };
            for tr in detail.tracks {
                let key = track_norm_key(&tr.title, &tr.artist);
                let Some(&score) = momentum_map.get(&key) else {
                    continue;
                };
                if score < 0.20 {
                    continue;
                }
                let is_ru = tr.title.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c))
                    || tr.artist.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c));
                if lang == "ru" && !is_ru {
                    continue;
                }
                if lang == "en" && is_ru {
                    continue;
                }
                best_by_key.entry(key).or_insert((tr, score));
            }
        }
    }

    let mut ranked: Vec<(SearchTrack, f32)> = best_by_key.into_values().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked.truncate(limit);
    ranked
}

async fn fetch_apple_music_rss(country: &str, limit: usize, base_url: &str) -> Result<Vec<SearchTrack>, String> {
    let url = format!(
        "https://rss.applemarketingtools.com/api/v2/{}/music/most-played/{}/songs.json",
        country, limit
    );
    let client = &*CHARTS_HTTP_CLIENT;

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bad status: {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let results = json["feed"]["results"]
        .as_array()
        .ok_or_else(|| "No results array".to_string())?;

    let mut tracks = Vec::new();
    for (idx, item) in results.iter().enumerate() {
        let name = item["name"].as_str().unwrap_or("").trim();
        let artist = item["artistName"].as_str().unwrap_or("").trim();
        if name.is_empty() || artist.is_empty() {
            continue;
        }

        let raw_artwork = item["artworkUrl100"].as_str().unwrap_or("");
        let cover_url = if !raw_artwork.is_empty() {
            let hd = raw_artwork.replace("100x100bb.jpg", "600x600bb.jpg");
            Some(format!("{}/api/cover?url={}", base_url, urlencoding::encode(&hd)))
        } else {
            None
        };

        let track_id = item["id"].as_str().unwrap_or("");
        let id = if !track_id.is_empty() {
            format!("chart-{}-{}", country, track_id)
        } else {
            format!("chart-{}-{}", country, idx + 1)
        };

        let encoded_title = urlencoding::encode(name);
        let encoded_artist = urlencoding::encode(artist);
        let audio_url = format!(
            "{}/api/stream?title={}&artist={}&duration=0&id={}",
            base_url, encoded_title, encoded_artist, id
        );

        tracks.push(SearchTrack {
            id,
            title: name.to_string(),
            artist: artist.to_string(),
            duration: 0.0,
            audio_url,
            cover_url,
            plays: Some((results.len() - idx) as i64 * 1000),
        });
    }

    Ok(tracks)
}

async fn fetch_soundcloud_chart(limit: usize, base_url: &str) -> Result<Vec<SearchTrack>, String> {
    let sc = &*SC_CHART_CLIENT;
    let count = (limit / 2).max(15);
    let mut tracks = sc.search_tracks("phonk drift 2026", count, base_url).await;
    let viral = sc.search_tracks("electronic viral remix", count, base_url).await;
    tracks.extend(viral);

    if !tracks.is_empty() {
        tracks.truncate(limit);
        return Ok(tracks);
    }
    Err("SoundCloud unavailable".to_string())
}

async fn fetch_tiktok_viral_chart(limit: usize, base_url: &str) -> Result<Vec<SearchTrack>, String> {
    let client = &*CHARTS_HTTP_CLIENT;

    let mut global_items = Vec::new();
    let mut ru_items = Vec::new();

    // 1. Fetch TikTok Songs - Viral Hits Chart (Topsify / Deezer playlist 6951615084)
    let global_url = "https://api.deezer.com/playlist/6951615084";
    if let Ok(resp) = client.get(global_url).send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = json["tracks"]["data"].as_array() {
                    for item in arr {
                        let title = item["title"].as_str().unwrap_or("").trim().to_string();
                        let artist = item["artist"]["name"].as_str().unwrap_or("").trim().to_string();
                        if !title.is_empty() && !artist.is_empty() {
                            let cover = item["album"]["cover_xl"].as_str()
                                .or_else(|| item["album"]["cover_big"].as_str())
                                .or_else(|| item["album"]["cover_medium"].as_str())
                                .map(|s| s.to_string());
                            let duration = item["duration"].as_f64().unwrap_or(0.0);
                            let id = item["id"].to_string();
                            global_items.push((id, title, artist, duration, cover));
                        }
                    }
                }
            }
        }
    }

    // 2. Fetch Russian TikTok Trends (Deezer playlist 8791706602)
    let ru_url = "https://api.deezer.com/playlist/8791706602";
    if let Ok(resp) = client.get(ru_url).send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = json["tracks"]["data"].as_array() {
                    for item in arr {
                        let title = item["title"].as_str().unwrap_or("").trim().to_string();
                        let artist = item["artist"]["name"].as_str().unwrap_or("").trim().to_string();
                        if !title.is_empty() && !artist.is_empty() {
                            let cover = item["album"]["cover_xl"].as_str()
                                .or_else(|| item["album"]["cover_big"].as_str())
                                .or_else(|| item["album"]["cover_medium"].as_str())
                                .map(|s| s.to_string());
                            let duration = item["duration"].as_f64().unwrap_or(0.0);
                            let id = item["id"].to_string();
                            ru_items.push((id, title, artist, duration, cover));
                        }
                    }
                }
            }
        }
    }

    let mut tracks = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let max_len = global_items.len().max(ru_items.len());

    for i in 0..max_len {
        if i < global_items.len() {
            let (tid, title, artist, duration, cover) = &global_items[i];
            let key = format!("{}::{}", artist.to_lowercase(), title.to_lowercase());
            if seen.insert(key) {
                let id = format!("tiktok-{}", tid);
                let encoded_title = urlencoding::encode(title);
                let encoded_artist = urlencoding::encode(artist);
                let audio_url = format!(
                    "{}/api/stream?title={}&artist={}&duration={}&id={}",
                    base_url, encoded_title, encoded_artist, *duration as u32, id
                );
                tracks.push(SearchTrack {
                    id,
                    title: title.clone(),
                    artist: artist.clone(),
                    duration: *duration,
                    audio_url,
                    cover_url: cover.clone(),
                    plays: Some((1000 - tracks.len() as i64) * 5000),
                });
            }
        }

        if i < ru_items.len() {
            let (tid, title, artist, duration, cover) = &ru_items[i];
            let key = format!("{}::{}", artist.to_lowercase(), title.to_lowercase());
            if seen.insert(key) {
                let id = format!("tiktok-ru-{}", tid);
                let encoded_title = urlencoding::encode(title);
                let encoded_artist = urlencoding::encode(artist);
                let audio_url = format!(
                    "{}/api/stream?title={}&artist={}&duration={}&id={}",
                    base_url, encoded_title, encoded_artist, *duration as u32, id
                );
                tracks.push(SearchTrack {
                    id,
                    title: title.clone(),
                    artist: artist.clone(),
                    duration: *duration,
                    audio_url,
                    cover_url: cover.clone(),
                    plays: Some((1000 - tracks.len() as i64) * 4500),
                });
            }
        }

        if tracks.len() >= limit {
            break;
        }
    }

    if tracks.is_empty() {
        return fetch_apple_music_rss("gb", limit, base_url).await;
    }

    Ok(tracks)
}

async fn fetch_yandex_chart(region: &str, limit: usize, base_url: &str) -> Result<Vec<SearchTrack>, String> {
    let url = format!("https://api.music.yandex.net/landing3/chart/{}", region);
    let client = &*CHARTS_HTTP_CLIENT;

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bad status: {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let items = json["result"]["chart"]["tracks"]
        .as_array()
        .ok_or_else(|| "No tracks array".to_string())?;

    let mut tracks = Vec::new();
    for (idx, item) in items.iter().take(limit).enumerate() {
        let tr = &item["track"];
        let title = tr["title"].as_str().unwrap_or("").trim();
        if title.is_empty() {
            continue;
        }
        let artist = tr["artists"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a["name"].as_str().map(|s| s.trim()))
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        if artist.is_empty() {
            continue;
        }

        let raw_cover = tr["coverUri"]
            .as_str()
            .or_else(|| tr["albums"][0]["coverUri"].as_str())
            .unwrap_or("");
        let cover_url = if !raw_cover.is_empty() {
            let full = format!("https://{}", raw_cover.replace("%%", "600x600"));
            Some(format!("{}/api/cover?url={}", base_url, urlencoding::encode(&full)))
        } else {
            None
        };

        let duration = tr["durationMs"].as_f64().unwrap_or(0.0) / 1000.0;
        let tid = tr["id"].as_str().map(|s| s.to_string()).unwrap_or_else(|| tr["id"].to_string());
        let id = format!("chart-ym-{}-{}", region, tid);
        let encoded_title = urlencoding::encode(title);
        let encoded_artist = urlencoding::encode(&artist);
        let audio_url = format!(
            "{}/api/stream?title={}&artist={}&duration={}&id={}",
            base_url, encoded_title, encoded_artist, duration as u32, id
        );

        tracks.push(SearchTrack {
            id,
            title: title.to_string(),
            artist,
            duration,
            audio_url,
            cover_url,
            plays: Some((items.len().saturating_sub(idx)) as i64 * 1500),
        });
    }

    if tracks.is_empty() {
        return Err("Empty chart".to_string());
    }
    Ok(tracks)
}

async fn fetch_deezer_global_chart(limit: usize, base_url: &str) -> Result<Vec<SearchTrack>, String> {
    let url = format!("https://api.deezer.com/chart/0/tracks?limit={}", limit.min(100));
    let client = &*CHARTS_HTTP_CLIENT;

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bad status: {}", resp.status()));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let items = json["data"]
        .as_array()
        .ok_or_else(|| "No data array".to_string())?;

    let mut tracks = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let title = item["title"].as_str().unwrap_or("").trim();
        let artist = item["artist"]["name"].as_str().unwrap_or("").trim();
        if title.is_empty() || artist.is_empty() {
            continue;
        }
        let raw_cover = item["album"]["cover_xl"]
            .as_str()
            .or_else(|| item["album"]["cover_big"].as_str())
            .or_else(|| item["album"]["cover_medium"].as_str())
            .unwrap_or("");
        let cover_url = if !raw_cover.is_empty() {
            Some(format!("{}/api/cover?url={}", base_url, urlencoding::encode(raw_cover)))
        } else {
            None
        };
        let duration = item["duration"].as_f64().unwrap_or(0.0);
        let tid = item["id"].to_string();
        let id = format!("chart-dz-{}", tid);
        let encoded_title = urlencoding::encode(title);
        let encoded_artist = urlencoding::encode(artist);
        let audio_url = format!(
            "{}/api/stream?title={}&artist={}&duration={}&id={}",
            base_url, encoded_title, encoded_artist, duration as u32, id
        );

        tracks.push(SearchTrack {
            id,
            title: title.to_string(),
            artist: artist.to_string(),
            duration,
            audio_url,
            cover_url,
            plays: Some((items.len().saturating_sub(idx)) as i64 * 1200),
        });
    }

    if tracks.is_empty() {
        return Err("Empty chart".to_string());
    }
    Ok(tracks)
}

async fn fetch_chart_tracks(chart_id: &str, base_url: &str) -> Result<Vec<SearchTrack>, String> {
    match chart_id {
        "global-top" => fetch_apple_music_rss("us", 100, base_url).await,
        "ru-top" => match fetch_yandex_chart("russia", 100, base_url).await {
            Ok(t) if !t.is_empty() => Ok(t),
            _ => fetch_apple_music_rss("ru", 100, base_url).await,
        },
        "world-hits" => match fetch_yandex_chart("world", 100, base_url).await {
            Ok(t) if !t.is_empty() => Ok(t),
            _ => fetch_deezer_global_chart(50, base_url).await,
        },
        "global-editors" => match fetch_deezer_global_chart(50, base_url).await {
            Ok(t) if !t.is_empty() => Ok(t),
            _ => fetch_apple_music_rss("gb", 50, base_url).await,
        },
        "soundcloud-top" => fetch_soundcloud_chart(50, base_url).await,
        "viral-trends" => fetch_tiktok_viral_chart(50, base_url).await,
        _ => Err("Unknown chart id".to_string()),
    }
}

pub async fn get_or_update_chart(chart_id: &str) -> Option<ChartDetail> {
    if !is_valid_chart_id(chart_id) {
        return None;
    }
    let base_url = get_base_url();

    // 1. Check in-memory cache
    {
        let guard = CHARTS_CACHE.read().await;
        if let Some((detail, cached_at)) = guard.get(chart_id) {
            if cached_at.elapsed() < Duration::from_secs(CACHE_TTL_SECS) && !detail.tracks.is_empty() {
                return Some(detail.clone());
            }
        }
    }

    // 2. Check disk cache
    let disk_detail = load_chart_from_disk(chart_id);

    // If disk cache exists, we can return it immediately and spawn background refresh if expired
    if let Some(ref detail) = disk_detail {
        let is_recent = {
            let guard = CHARTS_CACHE.read().await;
            guard.get(chart_id).map(|(_, t)| t.elapsed() < Duration::from_secs(CACHE_TTL_SECS)).unwrap_or(false)
        };

        if !is_recent {
            // Update in-memory with disk version so subsequent calls don't hit disk
            {
                let mut guard = CHARTS_CACHE.write().await;
                guard.insert(chart_id.to_string(), (detail.clone(), Instant::now()));
            }

            // Spawn background refresh task (Stale-While-Revalidate) with deduplication
            let should_spawn = IN_FLIGHT_CHARTS
                .lock()
                .map(|mut s| s.insert(chart_id.to_string()))
                .unwrap_or(false);
            if should_spawn {
                let cid = chart_id.to_string();
                let b_url = base_url.clone();
                tokio::spawn(async move {
                    if let Ok(tracks) = fetch_chart_tracks(&cid, &b_url).await {
                        if !tracks.is_empty() {
                            let updated_detail = build_chart_detail(&cid, tracks);
                            save_chart_to_disk(&updated_detail);
                            let mut guard = CHARTS_CACHE.write().await;
                            guard.insert(cid.clone(), (updated_detail, Instant::now()));
                        }
                    }
                    if let Ok(mut s) = IN_FLIGHT_CHARTS.lock() {
                        s.remove(&cid);
                    }
                });
            }
        }

        return Some(detail.clone());
    }

    // 3. No cache at all: fetch online directly
    if let Ok(tracks) = fetch_chart_tracks(chart_id, &base_url).await {
        if !tracks.is_empty() {
            let detail = build_chart_detail(chart_id, tracks);
            save_chart_to_disk(&detail);
            let mut guard = CHARTS_CACHE.write().await;
            guard.insert(chart_id.to_string(), (detail.clone(), Instant::now()));
            return Some(detail);
        }
    }

    disk_detail
}

fn build_chart_detail(chart_id: &str, tracks: Vec<SearchTrack>) -> ChartDetail {
    let (title, subtitle) = match chart_id {
        "global-top" => ("Мировой топ-100", "Главные мировые хиты прямо сейчас"),
        "ru-top" => ("Топ-100: Россия и СНГ", "Самые прослушиваемые треки региона"),
        "world-hits" => ("Глобальный чарт", "Популярные треки со всего мира"),
        "global-editors" => ("Выбор редакции", "Актуальные хиты и свежие релизы"),
        "soundcloud-top" => ("Фонк и ремиксы", "Энергичные ремиксы, фонк и электроника"),
        "viral-trends" => ("Вирусные хиты", "Треки, которые сейчас на репите"),
        _ => ("Чарт", "Популярные треки"),
    };

    let cover_url = tracks.first().and_then(|t| t.cover_url.clone());

    ChartDetail {
        id: chart_id.to_string(),
        title: title.to_string(),
        subtitle: subtitle.to_string(),
        cover_url,
        updated_at: "Ежедневно".to_string(),
        tracks,
    }
}

pub async fn list_charts(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<Vec<ChartSummary>>, StatusCode> {
    let ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("charts:{}", ip), 120, 60)?;
    let chart_ids = ["ru-top", "global-top", "world-hits", "global-editors", "viral-trends", "soundcloud-top"];
    let mut summaries = Vec::new();

    for cid in chart_ids {
        if let Some(detail) = get_or_update_chart(cid).await {
            summaries.push(ChartSummary {
                id: detail.id,
                title: detail.title,
                subtitle: detail.subtitle,
                cover_url: detail.cover_url,
                track_count: detail.tracks.len(),
                updated_at: detail.updated_at,
            });
        } else {
            let (title, subtitle) = match cid {
                "global-top" => ("Мировой топ-100", "Главные мировые хиты прямо сейчас"),
                "ru-top" => ("Топ-100: Россия и СНГ", "Самые прослушиваемые треки региона"),
                "world-hits" => ("Глобальный чарт", "Популярные треки со всего мира"),
                "global-editors" => ("Выбор редакции", "Актуальные хиты и свежие релизы"),
                "soundcloud-top" => ("Фонк и ремиксы", "Энергичные ремиксы, фонк и электроника"),
                "viral-trends" => ("Вирусные хиты", "Треки, которые сейчас на репите"),
                _ => ("Чарт", "Популярные треки"),
            };
            summaries.push(ChartSummary {
                id: cid.to_string(),
                title: title.to_string(),
                subtitle: subtitle.to_string(),
                cover_url: None,
                track_count: 50,
                updated_at: "Ежедневно".to_string(),
            });
        }
    }

    Ok(Json(summaries))
}

pub async fn get_chart_by_id(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(chart_id): Path<String>,
) -> Result<Json<ChartDetail>, StatusCode> {
    let ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("charts:{}", ip), 120, 60)?;
    if !is_valid_chart_id(&chart_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(detail) = get_or_update_chart(&chart_id).await {
        Ok(Json(detail))
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

async fn fetch_popular_albums_online(base_url: &str) -> Vec<ReleaseItem> {
    let client = &*CHARTS_HTTP_CLIENT;
    let mut all_albums = Vec::new();

    // 1. Global / Spotify Top Albums (80% - up to 16 albums)
    let us_url = "https://rss.applemarketingtools.com/api/v2/us/music/most-played/25/albums.json";
    if let Ok(resp) = client.get(us_url).send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(results) = json["feed"]["results"].as_array() {
                    for a in results.iter().take(16) {
                        let name = a["name"].as_str().unwrap_or("").trim();
                        let artist = a["artistName"].as_str().unwrap_or("").trim();
                        if name.is_empty() || artist.is_empty() {
                            continue;
                        }
                        let raw_art = a["artworkUrl100"].as_str().unwrap_or("");
                        let cover_url = if !raw_art.is_empty() {
                            let hd = raw_art.replace("100x100bb.jpg", "600x600bb.jpg");
                            Some(format!("{}/api/cover?url={}", base_url, urlencoding::encode(&hd)))
                        } else {
                            None
                        };
                        let id = a["id"].as_str().unwrap_or("").to_string();
                        let release_date = a["releaseDate"].as_str().map(|s| s.to_string());
                        all_albums.push(ReleaseItem {
                            id,
                            title: name.to_string(),
                            artist: artist.to_string(),
                            cover_url,
                            track_count: None,
                            release_date,
                            is_playlist: false,
                        });
                    }
                }
            }
        }
    }

    // 2. Russian Top Albums (20% - up to 6 albums)
    let ru_url = "https://rss.applemarketingtools.com/api/v2/ru/music/most-played/20/albums.json";
    if let Ok(resp) = client.get(ru_url).send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                if let Some(results) = json["feed"]["results"].as_array() {
                    for a in results.iter().take(6) {
                        let name = a["name"].as_str().unwrap_or("").trim();
                        let artist = a["artistName"].as_str().unwrap_or("").trim();
                        if name.is_empty() || artist.is_empty() {
                            continue;
                        }
                        if all_albums.iter().any(|existing| existing.title == name && existing.artist == artist) {
                            continue;
                        }
                        let raw_art = a["artworkUrl100"].as_str().unwrap_or("");
                        let cover_url = if !raw_art.is_empty() {
                            let hd = raw_art.replace("100x100bb.jpg", "600x600bb.jpg");
                            Some(format!("{}/api/cover?url={}", base_url, urlencoding::encode(&hd)))
                        } else {
                            None
                        };
                        let id = a["id"].as_str().unwrap_or("").to_string();
                        let release_date = a["releaseDate"].as_str().map(|s| s.to_string());
                        all_albums.push(ReleaseItem {
                            id,
                            title: name.to_string(),
                            artist: artist.to_string(),
                            cover_url,
                            track_count: None,
                            release_date,
                            is_playlist: false,
                        });
                    }
                }
            }
        }
    }

    all_albums
}

pub async fn get_or_update_popular_albums(base_url: &str) -> Vec<ReleaseItem> {
    // 1. In-memory cache
    {
        let guard = POPULAR_ALBUMS_CACHE.read().await;
        if let Some((ref albums, cached_at)) = *guard {
            if cached_at.elapsed() < Duration::from_secs(CACHE_TTL_SECS) && !albums.is_empty() {
                return albums.clone();
            }
        }
    }

    // 2. Disk cache
    let path = get_charts_cache_dir().join("popular_albums.json");
    if path.exists() {
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(albums) = serde_json::from_str::<Vec<ReleaseItem>>(&content) {
                if !albums.is_empty() {
                    let mut guard = POPULAR_ALBUMS_CACHE.write().await;
                    *guard = Some((albums.clone(), Instant::now()));

                    // Background refresh if expired (deduplicated)
                    if IS_REFRESHING_ALBUMS
                        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                        .is_ok()
                    {
                        let b_url = base_url.to_string();
                        tokio::spawn(async move {
                            let fresh = fetch_popular_albums_online(&b_url).await;
                            if !fresh.is_empty() {
                                let p = get_charts_cache_dir().join("popular_albums.json");
                                if let Ok(json) = serde_json::to_string(&fresh) {
                                    let _ = fs::write(p, json);
                                }
                                let mut g = POPULAR_ALBUMS_CACHE.write().await;
                                *g = Some((fresh, Instant::now()));
                            }
                            IS_REFRESHING_ALBUMS.store(false, Ordering::SeqCst);
                        });
                    }

                    return albums;
                }
            }
        }
    }

    // 3. Fetch online
    let fresh = fetch_popular_albums_online(base_url).await;
    if !fresh.is_empty() {
        let path = get_charts_cache_dir().join("popular_albums.json");
        if let Ok(json) = serde_json::to_string(&fresh) {
            let _ = fs::write(path, json);
        }
        let mut guard = POPULAR_ALBUMS_CACHE.write().await;
        *guard = Some((fresh.clone(), Instant::now()));
        return fresh;
    }

    Vec::new()
}

pub async fn get_home_explore(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<HomeExploreData>, StatusCode> {
    let ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(&state.endpoint_rate_limits, &format!("home:{}", ip), 120, 60)?;
    let base_url = get_base_url();

    // Fetch all explore sections concurrently with a bounded deadline so blocked upstream
    // sources never stall cold-start responses past the browser timeout
    let (ru_res, global_res, world_res, editors_res, sc_res, viral_res, albums_res, artists_res) = tokio::time::timeout(
        Duration::from_secs(6),
        async {
            tokio::join!(
                get_or_update_chart("ru-top"),
                get_or_update_chart("global-top"),
                get_or_update_chart("world-hits"),
                get_or_update_chart("global-editors"),
                get_or_update_chart("soundcloud-top"),
                get_or_update_chart("viral-trends"),
                get_or_update_popular_albums(&base_url),
                crate::spotify_charts::get_cached_spotify_top_artists(false)
            )
        },
    )
    .await
    .unwrap_or_else(|_| (None, None, None, None, None, None, Vec::new(), Vec::new()));

    let mut popular_tracks = Vec::new();
    if let Some(ref c) = ru_res {
        popular_tracks.extend(c.tracks.iter().take(10).cloned());
    }
    if let Some(ref c) = global_res {
        popular_tracks.extend(c.tracks.iter().take(10).cloned());
    }
    if let Some(ref c) = world_res {
        popular_tracks.extend(c.tracks.iter().take(6).cloned());
    }
    if let Some(ref c) = editors_res {
        popular_tracks.extend(c.tracks.iter().take(6).cloned());
    }
    if let Some(ref c) = sc_res {
        popular_tracks.extend(c.tracks.iter().take(4).cloned());
    }

    let mut popular_artists = artists_res;
    popular_artists.truncate(12);

    let mut charts = Vec::new();
    for detail_opt in [ru_res, global_res, world_res, editors_res, viral_res, sc_res] {
        if let Some(detail) = detail_opt {
            charts.push(ChartSummary {
                id: detail.id,
                title: detail.title,
                subtitle: detail.subtitle,
                cover_url: detail.cover_url,
                track_count: detail.tracks.len(),
                updated_at: detail.updated_at,
            });
        }
    }

    Ok(Json(HomeExploreData {
        popular_tracks,
        popular_artists,
        popular_albums: albums_res,
        charts,
    }))
}

pub fn spawn_charts_background_refresher() {
    tokio::spawn(async move {
        // Initial warmup delay: 4 seconds after startup
        tokio::time::sleep(Duration::from_secs(4)).await;

        loop {
            let base_url = get_base_url();
            let chart_ids = ["ru-top", "global-top", "world-hits", "global-editors", "viral-trends", "soundcloud-top"];
            let mut refreshed_details = Vec::with_capacity(chart_ids.len());

            for cid in chart_ids {
                if let Ok(tracks) = fetch_chart_tracks(cid, &base_url).await {
                    if !tracks.is_empty() {
                        let updated_detail = build_chart_detail(cid, tracks);
                        save_chart_to_disk(&updated_detail);
                        refreshed_details.push(updated_detail.clone());
                        let mut guard = CHARTS_CACHE.write().await;
                        guard.insert(cid.to_string(), (updated_detail, Instant::now()));
                    }
                }
                tokio::time::sleep(Duration::from_millis(600)).await;
            }

            // Record hourly snapshot for breakout / rising velocity scoring
            record_rank_snapshot_from_details(&refreshed_details);

            // Also refresh popular albums
            let albums = fetch_popular_albums_online(&base_url).await;
            if !albums.is_empty() {
                let path = get_charts_cache_dir().join("popular_albums.json");
                if let Ok(json) = serde_json::to_string(&albums) {
                    let _ = fs::write(path, json);
                }
                let mut guard = POPULAR_ALBUMS_CACHE.write().await;
                *guard = Some((albums, Instant::now()));
            }

            // Also check Spotify top artists cache without duplicate force-scraping
            let _ = crate::spotify_charts::get_cached_spotify_top_artists(false).await;

            // Automatically refresh every 1 hour in real-time
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_chart_detail() {
        let dummy_tracks = vec![SearchTrack {
            id: "t1".to_string(),
            title: "Track 1".to_string(),
            artist: "Artist 1".to_string(),
            duration: 180.0,
            audio_url: "https://example.com/audio".to_string(),
            cover_url: Some("https://example.com/cover.jpg".to_string()),
            plays: Some(5000),
        }];

        let detail = build_chart_detail("ru-top", dummy_tracks);
        assert_eq!(detail.id, "ru-top");
        assert_eq!(detail.title, "Топ-100: Россия и СНГ");
        assert_eq!(detail.cover_url, Some("https://example.com/cover.jpg".to_string()));
        assert_eq!(detail.tracks.len(), 1);
    }

    #[test]
    fn test_momentum_detects_new_entry_and_rank_jump() {
        let mut prev_ru = HashMap::new();
        prev_ru.insert(track_norm_key("Steady Hit", "Artist A"), 10);
        prev_ru.insert(track_norm_key("Climber", "Artist B"), 75);

        let mut latest_ru = HashMap::new();
        latest_ru.insert(track_norm_key("Steady Hit", "Artist A"), 10);
        latest_ru.insert(track_norm_key("Climber", "Artist B"), 15);
        latest_ru.insert(track_norm_key("Breakout", "Artist C"), 12);

        let mut latest_viral = HashMap::new();
        latest_viral.insert(track_norm_key("Breakout", "Artist C"), 5);

        let now = 100_000;
        let store = RankHistoryStore {
            snapshots: vec![
                ChartRankSnapshot {
                    ts: now - 12 * 3600,
                    charts: HashMap::from([("ru-top".to_string(), prev_ru)]),
                },
                ChartRankSnapshot {
                    ts: now,
                    charts: HashMap::from([
                        ("ru-top".to_string(), latest_ru),
                        ("viral-trends".to_string(), latest_viral),
                    ]),
                },
            ],
        };

        let map = compute_momentum_from_snapshots(&store, now);
        let steady = map.get(&track_norm_key("Steady Hit", "Artist A")).copied().unwrap_or(0.0);
        let climber = map.get(&track_norm_key("Climber", "Artist B")).copied().unwrap_or(0.0);
        let breakout = map.get(&track_norm_key("Breakout", "Artist C")).copied().unwrap_or(0.0);

        assert_eq!(steady, 0.0);
        assert!(climber >= 0.40, "expected strong jump boost, got {}", climber);
        assert!(breakout >= 0.90, "expected breakout+viral+cross-chart boost, got {}", breakout);
    }
}
