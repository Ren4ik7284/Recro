use axum::{
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fmt;
use std::net::SocketAddr;
use std::sync::LazyLock;
use std::time::Duration;
use zeroize::Zeroize;

use crate::auth::authenticate_request;
use crate::security::{check_rate_limit, get_client_ip, log_security_event, mask_identifier};
use crate::AppState;

const MAX_FAVORITES: usize = 1000;
const MAX_PLAYLISTS: usize = 30;
const MAX_TRACKS_PER_PLAYLIST: usize = 250;

static IMPORT_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(12))
        .pool_idle_timeout(Duration::from_secs(60))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default()
});

#[derive(Deserialize)]
pub struct YandexImportRequest {
    pub token: String,
}

impl fmt::Debug for YandexImportRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("YandexImportRequest")
            .field("token", &"[REDACTED]")
            .finish()
    }
}

impl Drop for YandexImportRequest {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}

#[derive(Debug, Deserialize)]
pub struct LinkImportRequest {
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportedTrack {
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    pub duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportedPlaylist {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    pub tracks: Vec<ImportedTrack>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportStats {
    pub total_tracks: usize,
    pub total_favorites: usize,
    pub total_playlists: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportResponse {
    pub source: String,
    pub favorites: Vec<ImportedTrack>,
    pub playlists: Vec<ImportedPlaylist>,
    pub stats: ImportStats,
}

#[derive(Debug, PartialEq)]
enum ParsedLink {
    YandexPlaylist { user: String, kind: String },
    DeezerPlaylist { id: String },
    SpotifyPlaylist { id: String },
}

fn is_safe_segment(s: &str, max_len: usize) -> bool {
    !s.is_empty()
        && s.len() <= max_len
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

fn parse_supported_playlist_url(raw: &str) -> Result<ParsedLink, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return Err("Введите корректную ссылку на плейлист");
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Некорректный формат ссылки")?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Поддерживаются только http/https ссылки");
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|it| it.filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();

    if matches!(
        host.as_str(),
        "music.yandex.ru"
            | "music.yandex.by"
            | "music.yandex.kz"
            | "music.yandex.com"
            | "www.music.yandex.ru"
    ) {
        if let Some(users_pos) = segments.iter().position(|s| *s == "users") {
            if segments.len() > users_pos + 3 && segments[users_pos + 2] == "playlists" {
                let user = segments[users_pos + 1];
                let kind = segments[users_pos + 3];
                if is_safe_segment(user, 80) && is_safe_segment(kind, 32) {
                    return Ok(ParsedLink::YandexPlaylist {
                        user: user.to_string(),
                        kind: kind.to_string(),
                    });
                }
            }
        }
        return Err("Укажите ссылку вида music.yandex.ru/users/.../playlists/...");
    }

    if host == "deezer.com" || host == "www.deezer.com" {
        if let Some(pos) = segments.iter().position(|s| *s == "playlist") {
            if let Some(id) = segments.get(pos + 1) {
                if !id.is_empty() && id.len() <= 24 && id.bytes().all(|b| b.is_ascii_digit()) {
                    return Ok(ParsedLink::DeezerPlaylist { id: (*id).to_string() });
                }
            }
        }
        return Err("Укажите ссылку вида deezer.com/playlist/...");
    }

    if host == "open.spotify.com" {
        if let Some(pos) = segments.iter().position(|s| *s == "playlist") {
            if let Some(id) = segments.get(pos + 1) {
                if !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return Ok(ParsedLink::SpotifyPlaylist { id: (*id).to_string() });
                }
            }
        }
        return Err("Укажите ссылку вида open.spotify.com/playlist/...");
    }

    Err("Поддерживаются публичные плейлисты Яндекс.Музыки, Spotify и Deezer")
}

fn parse_yandex_track_value(tr: &Value) -> Option<ImportedTrack> {
    let title = tr.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
    if title.is_empty() {
        return None;
    }
    let artist = tr
        .get("artists")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a.get("name").and_then(|n| n.as_str()).map(str::trim))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    if artist.is_empty() {
        return None;
    }
    let album = tr
        .get("albums")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|a| a.get("title"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let duration = tr
        .get("durationMs")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0)
        / 1000.0;
    let raw_cover = tr
        .get("coverUri")
        .and_then(|v| v.as_str())
        .or_else(|| {
            tr.get("albums")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|a| a.get("coverUri"))
                .and_then(|v| v.as_str())
        })
        .unwrap_or("");
    let cover_url = if !raw_cover.is_empty() {
        Some(format!("https://{}", raw_cover.replace("%%", "400x400")))
    } else {
        None
    };

    Some(ImportedTrack {
        title: title.to_string(),
        artist,
        album,
        duration,
        cover_url,
    })
}

fn parse_yandex_playlist_response(json: &Value) -> Result<ImportedPlaylist, &'static str> {
    let result = json.get("result").ok_or("Плейлист не найден или скрыт")?;
    let title = result
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Яндекс.Музыка")
        .trim()
        .to_string();
    let description = result
        .get("description")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let raw_cover = result
        .get("cover")
        .and_then(|c| c.get("uri"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let cover_url = if !raw_cover.is_empty() {
        Some(format!("https://{}", raw_cover.replace("%%", "400x400")))
    } else {
        None
    };

    let mut tracks = Vec::new();
    if let Some(items) = result.get("tracks").and_then(|v| v.as_array()) {
        for item in items.iter().take(MAX_TRACKS_PER_PLAYLIST) {
            let tr_val = item.get("track").unwrap_or(item);
            if let Some(tr) = parse_yandex_track_value(tr_val) {
                tracks.push(tr);
            }
        }
    }

    if tracks.is_empty() {
        return Err("В плейлисте нет доступных треков");
    }

    Ok(ImportedPlaylist {
        title,
        description,
        cover_url,
        tracks,
    })
}

fn extract_spotify_embed_playlist(html: &str) -> Result<ImportedPlaylist, &'static str> {
    let marker = "<script id=\"__NEXT_DATA__\" type=\"application/json\">";
    let start = html
        .find(marker)
        .ok_or("Не удалось прочитать плейлист Spotify")?
        + marker.len();
    let rest = &html[start..];
    let end = rest
        .find("</script>")
        .ok_or("Не удалось прочитать плейлист Spotify")?;
    let json: Value = serde_json::from_str(&rest[..end])
        .map_err(|_| "Не удалось разобрать данные Spotify")?;

    let entity = &json["props"]["pageProps"]["state"]["data"]["entity"];
    if entity.is_null() {
        return Err("Плейлист Spotify приватный или не найден");
    }
    let title = entity
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Spotify Playlist")
        .trim()
        .to_string();
    let cover_url = entity
        .get("visualIdentity")
        .and_then(|v| v.get("image"))
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|v| v.get("url"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut tracks = Vec::new();
    if let Some(list) = entity.get("trackList").and_then(|v| v.as_array()) {
        for item in list.iter().take(MAX_TRACKS_PER_PLAYLIST) {
            let t = item.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            let a = item
                .get("subtitle")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .replace('\u{00A0}', " ");
            if t.is_empty() || a.is_empty() {
                continue;
            }
            let duration = item
                .get("duration")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                / 1000.0;
            tracks.push(ImportedTrack {
                title: t.to_string(),
                artist: a,
                album: None,
                duration,
                cover_url: None,
            });
        }
    }

    if tracks.is_empty() {
        return Err("В плейлисте Spotify нет треков");
    }

    Ok(ImportedPlaylist {
        title,
        description: None,
        cover_url,
        tracks,
    })
}

fn build_response(
    source: &str,
    favorites: Vec<ImportedTrack>,
    playlists: Vec<ImportedPlaylist>,
) -> ImportResponse {
    let total_favorites = favorites.len();
    let total_playlists = playlists.len();
    let playlist_tracks: usize = playlists.iter().map(|p| p.tracks.len()).sum();
    ImportResponse {
        source: source.to_string(),
        favorites,
        playlists,
        stats: ImportStats {
            total_tracks: total_favorites + playlist_tracks,
            total_favorites,
            total_playlists,
        },
    }
}

pub async fn import_from_link(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<LinkImportRequest>,
) -> Result<Json<ImportResponse>, (StatusCode, Json<Value>)> {
    let claims = authenticate_request(&state.pool, &headers)
        .await
        .map_err(|(code, msg)| (code, Json(json!({ "error": msg }))))?;
    let ip = get_client_ip(&headers, Some(addr));

    if check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("import_link:{}", claims.sub),
        12,
        60,
    )
    .is_err()
    {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Слишком много запросов импорта. Подождите минуту." })),
        ));
    }

    let link = parse_supported_playlist_url(&payload.url)
        .map_err(|e| (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))))?;
    let client = &*IMPORT_HTTP_CLIENT;

    let (source, playlist) = match link {
        ParsedLink::YandexPlaylist { user, kind } => {
            let api_url = format!(
                "https://api.music.yandex.net/users/{}/playlists/{}",
                urlencoding::encode(&user),
                urlencoding::encode(&kind)
            );
            let resp = client.get(&api_url).send().await.map_err(|_| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "Яндекс.Музыка временно недоступна" })),
                )
            })?;
            if !resp.status().is_success() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "Плейлист Яндекс.Музыки не найден или скрыт" })),
                ));
            }
            let json: Value = resp.json().await.map_err(|_| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "Ошибка ответа Яндекс.Музыки" })),
                )
            })?;
            let pl = parse_yandex_playlist_response(&json)
                .map_err(|e| (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))))?;
            ("yandex", pl)
        }
        ParsedLink::DeezerPlaylist { id } => {
            let api_url = format!("https://api.deezer.com/playlist/{}", id);
            let resp = client.get(&api_url).send().await.map_err(|_| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "Deezer временно недоступен" })),
                )
            })?;
            if !resp.status().is_success() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "Плейлист Deezer не найден" })),
                ));
            }
            let json: Value = resp.json().await.map_err(|_| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "Ошибка ответа Deezer" })),
                )
            })?;
            if json.get("error").is_some() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "Плейлист Deezer приватный или не найден" })),
                ));
            }
            let title = json
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Deezer Playlist")
                .trim()
                .to_string();
            let description = json
                .get("description")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let cover_url = json
                .get("picture_big")
                .and_then(|v| v.as_str())
                .or_else(|| json.get("picture_medium").and_then(|v| v.as_str()))
                .map(|s| s.to_string());
            let mut tracks = Vec::new();
            if let Some(arr) = json["tracks"]["data"].as_array() {
                for item in arr.iter().take(MAX_TRACKS_PER_PLAYLIST) {
                    let t = item["title"].as_str().unwrap_or("").trim();
                    let a = item["artist"]["name"].as_str().unwrap_or("").trim();
                    if t.is_empty() || a.is_empty() {
                        continue;
                    }
                    let cover = item["album"]["cover_big"]
                        .as_str()
                        .or_else(|| item["album"]["cover_medium"].as_str())
                        .map(|s| s.to_string());
                    let album = item["album"]["title"]
                        .as_str()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    tracks.push(ImportedTrack {
                        title: t.to_string(),
                        artist: a.to_string(),
                        album,
                        duration: item["duration"].as_f64().unwrap_or(0.0),
                        cover_url: cover,
                    });
                }
            }
            if tracks.is_empty() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "В плейлисте Deezer нет треков" })),
                ));
            }
            (
                "deezer",
                ImportedPlaylist {
                    title,
                    description,
                    cover_url,
                    tracks,
                },
            )
        }
        ParsedLink::SpotifyPlaylist { id } => {
            let embed_url = format!("https://open.spotify.com/embed/playlist/{}", id);
            let resp = client.get(&embed_url).send().await.map_err(|_| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "Spotify временно недоступен" })),
                )
            })?;
            if !resp.status().is_success() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "Плейлист Spotify приватный или не найден" })),
                ));
            }
            let html = resp.text().await.map_err(|_| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "Ошибка чтения ответа Spotify" })),
                )
            })?;
            let pl = extract_spotify_embed_playlist(&html)
                .map_err(|e| (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))))?;
            ("spotify", pl)
        }
    };

    log_security_event(
        "library_import_link",
        &ip,
        &mask_identifier(&claims.username),
        source,
    );

    Ok(Json(build_response(source, Vec::new(), vec![playlist])))
}

pub async fn import_yandex_library(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<YandexImportRequest>,
) -> Result<Json<ImportResponse>, (StatusCode, Json<Value>)> {
    let claims = authenticate_request(&state.pool, &headers)
        .await
        .map_err(|(code, msg)| (code, Json(json!({ "error": msg }))))?;
    let ip = get_client_ip(&headers, Some(addr));

    if check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("import_yandex:{}", claims.sub),
        6,
        60,
    )
    .is_err()
    {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Слишком много попыток импорта. Подождите минуту." })),
        ));
    }

    let raw_token = payload.token.trim();
    if raw_token.len() < 20 || raw_token.len() > 256 || raw_token.chars().any(char::is_whitespace) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Некорректный формат OAuth-токена Яндекс.Музыки" })),
        ));
    }
    let auth_header = format!("OAuth {}", raw_token);
    let client = &*IMPORT_HTTP_CLIENT;

    let status_resp = client
        .get("https://api.music.yandex.net/account/status")
        .header("Authorization", &auth_header)
        .send()
        .await
        .map_err(|_| {
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "Не удалось связаться с Яндекс.Музыкой" })),
            )
        })?;

    if status_resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || status_resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Токен Яндекс.Музыки недействителен или истёк" })),
        ));
    }
    if !status_resp.status().is_success() {
        return Err((
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "Ошибка получения профиля Яндекс.Музыки" })),
        ));
    }

    let status_json: Value = status_resp.json().await.map_err(|_| {
        (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "Некорректный ответ профиля Яндекс.Музыки" })),
        )
    })?;

    let uid = status_json["result"]["account"]["uid"]
        .as_u64()
        .map(|u| u.to_string())
        .or_else(|| {
            status_json["result"]["account"]["uid"]
                .as_str()
                .map(|s| s.to_string())
        })
        .ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Не удалось определить аккаунт Яндекс.Музыки" })),
            )
        })?;

    let mut favorites = Vec::new();
    let likes_url = format!("https://api.music.yandex.net/users/{}/likes/tracks", uid);
    if let Ok(resp) = client
        .get(&likes_url)
        .header("Authorization", &auth_header)
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<Value>().await {
                let ids: Vec<String> = json["result"]["library"]["tracks"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .take(MAX_FAVORITES)
                            .filter_map(|item| {
                                let tid = item
                                    .get("id")
                                    .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())))?;
                                Some(tid)
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                for chunk in ids.chunks(100) {
                    let body = format!("track-ids={}", urlencoding::encode(&chunk.join(",")));
                    if let Ok(tr_resp) = client
                        .post("https://api.music.yandex.net/tracks")
                        .header("Authorization", &auth_header)
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .body(body)
                        .send()
                        .await
                    {
                        if tr_resp.status().is_success() {
                            if let Ok(tr_json) = tr_resp.json::<Value>().await {
                                if let Some(arr) = tr_json["result"].as_array() {
                                    for tr in arr {
                                        if let Some(parsed) = parse_yandex_track_value(tr) {
                                            favorites.push(parsed);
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

    let mut playlists = Vec::new();
    let pl_list_url = format!("https://api.music.yandex.net/users/{}/playlists/list", uid);
    if let Ok(resp) = client
        .get(&pl_list_url)
        .header("Authorization", &auth_header)
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<Value>().await {
                let kinds: Vec<String> = json["result"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .take(MAX_PLAYLISTS)
                            .filter_map(|p| {
                                p.get("kind")
                                    .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(str::to_string)))
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                for kind in kinds {
                    let pl_url = format!(
                        "https://api.music.yandex.net/users/{}/playlists/{}",
                        uid, kind
                    );
                    if let Ok(pl_resp) = client
                        .get(&pl_url)
                        .header("Authorization", &auth_header)
                        .send()
                        .await
                    {
                        if pl_resp.status().is_success() {
                            if let Ok(pl_json) = pl_resp.json::<Value>().await {
                                if let Ok(pl) = parse_yandex_playlist_response(&pl_json) {
                                    playlists.push(pl);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    log_security_event(
        "library_import_yandex",
        &ip,
        &mask_identifier(&claims.username),
        &format!("fav={} pl={}", favorites.len(), playlists.len()),
    );

    Ok(Json(build_response("yandex", favorites, playlists)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_supported_playlist_urls() {
        assert_eq!(
            parse_supported_playlist_url("https://music.yandex.ru/users/testuser/playlists/1005"),
            Ok(ParsedLink::YandexPlaylist {
                user: "testuser".to_string(),
                kind: "1005".to_string(),
            })
        );
        assert_eq!(
            parse_supported_playlist_url("https://www.deezer.com/ru/playlist/6951615084"),
            Ok(ParsedLink::DeezerPlaylist {
                id: "6951615084".to_string(),
            })
        );
        assert_eq!(
            parse_supported_playlist_url("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc"),
            Ok(ParsedLink::SpotifyPlaylist {
                id: "37i9dQZF1DXcBWIGoYBM5M".to_string(),
            })
        );
    }

    #[test]
    fn test_rejects_ssrf_and_unknown_urls() {
        assert!(parse_supported_playlist_url("http://127.0.0.1:8085/api/health").is_err());
        assert!(parse_supported_playlist_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(parse_supported_playlist_url("https://evil.example.com/playlist/123").is_err());
        assert!(parse_supported_playlist_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn test_yandex_token_debug_is_redacted() {
        let req = YandexImportRequest {
            token: "y0_SUPER_SECRET_TOKEN_VALUE_123456".to_string(),
        };
        let dbg = format!("{:?}", req);
        assert!(!dbg.contains("SUPER_SECRET"));
        assert!(dbg.contains("[REDACTED]"));
    }

    #[test]
    fn test_extract_spotify_embed_tracks() {
        let html = r#"<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{"data":{"entity":{"name":"My Mix","trackList":[{"title":"Track One","subtitle":"Artist A","duration":185000},{"title":"Track Two","subtitle":"Artist B","duration":210000}]}}}}}}</script></html>"#;
        let pl = extract_spotify_embed_playlist(html).unwrap();
        assert_eq!(pl.title, "My Mix");
        assert_eq!(pl.tracks.len(), 2);
        assert_eq!(pl.tracks[0].title, "Track One");
        assert_eq!(pl.tracks[0].artist, "Artist A");
        assert!((pl.tracks[0].duration - 185.0).abs() < 0.01);
    }
}
