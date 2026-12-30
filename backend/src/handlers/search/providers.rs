use std::time::Duration;
use tokio::io::AsyncBufReadExt;

use crate::models::SearchTrack;

use super::*;

#[allow(dead_code)]
pub async fn execute_audius_search(query: &str, limit: usize, base_url: &str) -> Vec<SearchTrack> {
    let url = format!(
        "https://discoveryprovider.audius.co/v1/tracks/search?query={}&app_name=RECRO_MUSIC&limit={}",
        urlencoding::encode(query),
        limit
    );
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(2200))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let resp = match client.get(&url).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let data: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let mut tracks = Vec::new();
    if let Some(items) = data["data"].as_array() {
        for item in items {
            let id = match item["id"].as_str() {
                Some(s) if !s.is_empty() => s.to_string(),
                _ => continue,
            };
            let title = item["title"].as_str().unwrap_or("Untitled").trim().to_string();
            let artist = item["user"]["name"].as_str()
                .or_else(|| item["user"]["handle"].as_str())
                .unwrap_or("Audius Artist").trim().to_string();
            let duration = item["duration"].as_f64().unwrap_or(0.0);

            if duration > 600.0 || (duration > 0.0 && duration < 30.0) {
                continue;
            }

            let cover_url = item["artwork"]["480x480"].as_str()
                .or_else(|| item["artwork"]["150x150"].as_str())
                .map(|u| u.to_string());

            let direct_stream_url = format!("https://discoveryprovider.audius.co/v1/tracks/{}/stream?app_name=RECRO_MUSIC", id);
            let encoded_url = urlencoding::encode(&direct_stream_url);
            let encoded_title = urlencoding::encode(&title);
            let encoded_artist = urlencoding::encode(&artist);
            let audio_url = format!("{}/api/stream?url={}&title={}&artist={}", base_url, encoded_url, encoded_title, encoded_artist);

            tracks.push(SearchTrack {
                id: format!("audius-{}", id),
                title,
                artist,
                duration,
                audio_url,
                cover_url,
                plays: None,
            });
        }
    }
    tracks
}

pub(super) static DEEZER_CLIENT: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(3500))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(20)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default()
});

pub(super) fn insert_search_cache(
    state: &crate::AppState,
    key: String,
    tracks: Vec<SearchTrack>,
) {
    if let Ok(mut guard) = state.search_cache.lock() {
        let now = std::time::Instant::now();
        if guard.len() >= 250 {
            guard.retain(|_, (_, cached_at)| now.duration_since(*cached_at) < Duration::from_secs(3600));
        }
        while guard.len() >= 250 {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            } else {
                break;
            }
        }
        guard.insert(key, (tracks, now));
    }
}

pub async fn execute_deezer_search(query: &str, limit: usize, base_url: &str) -> Vec<SearchTrack> {
    let url = format!(
        "https://api.deezer.com/search?q={}&limit={}",
        urlencoding::encode(query),
        limit
    );

    let resp = match DEEZER_CLIENT.get(&url).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let data: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    let mut tracks = Vec::new();
    if let Some(items) = data["data"].as_array() {
        for item in items {
            let id_num = match item["id"].as_i64() {
                Some(n) => n,
                None => continue,
            };
            let id = format!("dz-{}", id_num);
            let raw_title = item["title_short"].as_str()
                .or_else(|| item["title"].as_str())
                .unwrap_or("Без названия")
                .trim();
            let raw_artist = item["artist"]["name"].as_str()
                .unwrap_or("Неизвестный исполнитель")
                .trim();
            let duration = item["duration"].as_f64().unwrap_or(0.0);

            if duration > 720.0 || (duration > 0.0 && duration < 30.0) {
                continue;
            }

            let cover_url = item["album"]["cover_xl"].as_str()
                .or_else(|| item["album"]["cover_big"].as_str())
                .or_else(|| item["album"]["cover_medium"].as_str())
                .map(|u| u.to_string());

            let encoded_title = urlencoding::encode(raw_title);
            let encoded_artist = urlencoding::encode(raw_artist);
            let audio_url = format!(
                "{}/api/stream?title={}&artist={}&duration={}&id={}",
                base_url, encoded_title, encoded_artist, duration as u64, id
            );

            tracks.push(SearchTrack {
                id,
                title: raw_title.to_string(),
                artist: raw_artist.to_string(),
                duration,
                audio_url,
                cover_url,
                plays: item["rank"].as_i64(),
            });
        }
    }

    tracks
}

#[allow(dead_code)]
pub async fn fetch_lastfm_related_artists(artist_name: &str, api_key: &str) -> Vec<String> {
    let clean = artist_name
        .split("feat")
        .next()
        .unwrap_or(artist_name)
        .split("ft.")
        .next()
        .unwrap_or(artist_name)
        .split('&')
        .next()
        .unwrap_or(artist_name)
        .trim();

    if clean.is_empty() {
        return Vec::new();
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(3000))
        .user_agent("Mozilla/5.0")
        .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let url = format!(
        "https://ws.audioscrobbler.com/2.0/?method=artist.getSimilar&artist={}&api_key={}&format=json&limit=15",
        urlencoding::encode(clean),
        api_key
    );

    match client.get(&url).send().await {
        Ok(r) if r.status().is_success() => {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                if let Some(arr) = data["similarartists"]["artist"].as_array() {
                    return arr
                        .iter()
                        .filter_map(|a| a["name"].as_str().map(|s| s.to_string()))
                        .collect();
                }
            }
            Vec::new()
        }
        _ => Vec::new(),
    }
}

pub async fn fetch_lastfm_similar_tracks(
    artist_name: &str,
    title: &str,
    api_key: &str,
    limit: usize,
) -> Vec<(String, String)> {
    let clean_art = artist_name
        .split("feat")
        .next()
        .unwrap_or(artist_name)
        .split("ft.")
        .next()
        .unwrap_or(artist_name)
        .split('&')
        .next()
        .unwrap_or(artist_name)
        .trim();
    let clean_title = title.trim();

    if clean_art.is_empty() || clean_title.is_empty() || api_key.trim().is_empty() {
        return Vec::new();
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(3000))
        .user_agent("Mozilla/5.0")
        .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let url = format!(
        "https://ws.audioscrobbler.com/2.0/?method=track.getSimilar&artist={}&track={}&api_key={}&format=json&limit={}",
        urlencoding::encode(clean_art),
        urlencoding::encode(clean_title),
        api_key.trim(),
        limit.clamp(1, 30)
    );

    match client.get(&url).send().await {
        Ok(r) if r.status().is_success() => {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                if let Some(arr) = data["similartracks"]["track"].as_array() {
                    return arr
                        .iter()
                        .filter_map(|item| {
                            let t = item["name"].as_str()?.trim();
                            let a = item["artist"]["name"].as_str()?.trim();
                            if t.is_empty() || a.is_empty() {
                                None
                            } else {
                                Some((a.to_string(), t.to_string()))
                            }
                        })
                        .collect();
                }
            }
            Vec::new()
        }
        _ => Vec::new(),
    }
}

pub async fn fetch_deezer_related_artists(artist_name: &str) -> Vec<String> {
    let clean = artist_name
        .split("feat")
        .next()
        .unwrap_or(artist_name)
        .split("ft.")
        .next()
        .unwrap_or(artist_name)
        .split('&')
        .next()
        .unwrap_or(artist_name)
        .trim();

    if clean.is_empty() {
        return Vec::new();
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(2000))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let canonical = resolve_canonical_artist_name(clean);
    let search_url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=5",
        urlencoding::encode(canonical)
    );
    let artist_id = match client.get(&search_url).send().await {
        Ok(r) if r.status().is_success() => {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                data["data"].as_array().and_then(|arr| {
                    arr.iter()
                        .find(|a| a["name"].as_str().map(|n| n.trim().eq_ignore_ascii_case(canonical)).unwrap_or(false))
                        .and_then(|a| a["id"].as_i64())
                        .or_else(|| arr.first().and_then(|a| a["id"].as_i64()))
                })
            } else {
                None
            }
        }
        _ => None,
    };

    let artist_id = match artist_id {
        Some(id) => id,
        None => return Vec::new(),
    };

    let rel_url = format!("https://api.deezer.com/artist/{}/related?limit=15", artist_id);
    match client.get(&rel_url).send().await {
        Ok(r) if r.status().is_success() => {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                data["data"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|a| a["name"].as_str().map(|s| s.to_string()))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            }
        }
        _ => Vec::new(),
    }
}

pub async fn fetch_deezer_artist_radio(artist_name: &str, limit: usize, base_url: &str) -> Vec<SearchTrack> {
    let clean = artist_name
        .split("feat")
        .next()
        .unwrap_or(artist_name)
        .split("ft.")
        .next()
        .unwrap_or(artist_name)
        .split('&')
        .next()
        .unwrap_or(artist_name)
        .trim();

    if clean.is_empty() {
        return Vec::new();
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(2000))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .build()
    {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let canonical = resolve_canonical_artist_name(clean);
    let search_url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=5",
        urlencoding::encode(canonical)
    );
    let artist_id = match client.get(&search_url).send().await {
        Ok(r) if r.status().is_success() => {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                if let Some(arr) = data["data"].as_array() {
                    arr.iter()
                        .find(|a| {
                            a["name"].as_str().map(|n| n.trim().eq_ignore_ascii_case(canonical)).unwrap_or(false)
                        })
                        .and_then(|a| a["id"].as_i64())
                        .or_else(|| {
                            arr.iter()
                                .find(|a| {
                                    a["name"].as_str().map(|n| {
                                        let ln = n.trim().to_lowercase();
                                        let lc = canonical.to_lowercase();
                                        ln.starts_with(&lc) || lc.starts_with(&ln)
                                    }).unwrap_or(false)
                                })
                                .and_then(|a| a["id"].as_i64())
                        })
                        .or_else(|| {
                            arr.iter()
                                .filter(|a| a["radio"].as_bool() == Some(true))
                                .max_by_key(|a| a["nb_fan"].as_i64().unwrap_or(0))
                                .and_then(|a| a["id"].as_i64())
                        })
                        .or_else(|| arr.first().and_then(|a| a["id"].as_i64()))
                } else {
                    None
                }
            } else {
                None
            }
        }
        _ => None,
    };

    let artist_id = match artist_id {
        Some(id) => id,
        None => return Vec::new(),
    };

    let radio_url = format!(
        "https://api.deezer.com/artist/{}/radio?limit={}",
        artist_id,
        (limit * 2).max(25).min(50)
    );

    let mut tracks = Vec::new();
    if let Ok(r) = client.get(&radio_url).send().await {
        if r.status().is_success() {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                if let Some(items) = data["data"].as_array() {
                    let is_russian = is_russian_artist(artist_name);
                    for item in items {
                        let id_num = match item["id"].as_i64() {
                            Some(n) => n,
                            None => continue,
                        };
                        let raw_title = item["title"]
                            .as_str()
                            .or_else(|| item["title_short"].as_str())
                            .unwrap_or("")
                            .trim();
                        let raw_artist = item["artist"]["name"].as_str().unwrap_or("").trim();
                        let duration = item["duration"].as_f64().unwrap_or(0.0);
                        if raw_title.is_empty() || raw_artist.is_empty() {
                            continue;
                        }
                        if duration > 600.0 || (duration > 0.0 && duration < 30.0) {
                            continue;
                        }
                        if is_noisy_compilation(raw_title) || is_junk_track(raw_title, raw_artist, is_russian) {
                            continue;
                        }

                        let cover_url = item["album"]["cover_xl"]
                            .as_str()
                            .or_else(|| item["album"]["cover_big"].as_str())
                            .map(|u| u.to_string());

                        let id = format!("dz-{}", id_num);
                        let encoded_title = urlencoding::encode(raw_title);
                        let encoded_artist = urlencoding::encode(raw_artist);
                        let audio_url = format!(
                            "{}/api/stream?title={}&artist={}&duration={}&id={}",
                            base_url, encoded_title, encoded_artist, duration as u64, id
                        );

                        tracks.push(SearchTrack {
                            id,
                            title: raw_title.to_string(),
                            artist: raw_artist.to_string(),
                            duration,
                            audio_url,
                            cover_url,
                            plays: item["rank"].as_i64(),
                        });
                    }
                }
            }
        }
    }

    tracks
}

