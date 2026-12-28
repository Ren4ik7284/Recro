use axum::{
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

use crate::auth::authenticate_request;
use crate::security::{check_rate_limit, get_client_ip};
use crate::AppState;

use super::*;

#[derive(Debug, Deserialize)]
pub struct TrackMetaQuery {
    pub id: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct TrackMetaRecord {
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub duration: Option<f64>,
    pub bpm: Option<f64>,
    pub lyrics_offset_ms: Option<i64>,
    pub synced_lyrics: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
pub struct TrackMetaPayload {
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub duration: Option<f64>,
    pub bpm: Option<f64>,
    pub lyrics_offset_ms: Option<i64>,
    pub synced_lyrics: Option<String>,
}

fn escape_like_pattern(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub async fn get_track_meta(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<TrackMetaQuery>,
) -> Result<Json<Option<TrackMetaRecord>>, StatusCode> {
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("track_meta_get:{}", client_ip),
        120,
        60,
    )?;
    if let Some(id) = query.id.as_deref() {
        if !id.trim().is_empty() && id.len() <= 256 {
            let res = sqlx::query_as::<_, TrackMetaRecord>(
                "SELECT track_id, title, artist, duration, bpm, lyrics_offset_ms, synced_lyrics, updated_at FROM track_meta WHERE track_id = ?"
            )
            .bind(id.trim())
            .fetch_optional(&state.pool)
            .await
            .map_err(|e| {
                eprintln!("[TrackMeta] Error getting by id: {}", e);
                StatusCode::INTERNAL_SERVER_ERROR
            })?;

            if res.is_some() {
                return Ok(Json(res));
            }
        }
    }

    if let (Some(title), Some(artist)) = (query.title.as_deref(), query.artist.as_deref()) {
        let clean_t = clean_title(title);
        let clean_a = clean_artist(artist);
        if !clean_t.is_empty() && clean_t.len() <= 256 && clean_a.len() <= 256 {
            let res = sqlx::query_as::<_, TrackMetaRecord>(
                "SELECT track_id, title, artist, duration, bpm, lyrics_offset_ms, synced_lyrics, updated_at FROM track_meta WHERE title LIKE ? ESCAPE '\\' AND artist LIKE ? ESCAPE '\\' LIMIT 1"
            )
            .bind(format!("%{}%", escape_like_pattern(&clean_t)))
            .bind(format!("%{}%", escape_like_pattern(&clean_a)))
            .fetch_optional(&state.pool)
            .await
            .map_err(|e| {
                eprintln!("[TrackMeta] Error getting by title/artist: {}", e);
                StatusCode::INTERNAL_SERVER_ERROR
            })?;

            return Ok(Json(res));
        }
    }

    Ok(Json(None))
}

pub async fn save_track_meta(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<TrackMetaPayload>,
) -> Result<StatusCode, StatusCode> {
    let claims = authenticate_request(&state.pool, &headers).await.map_err(|(code, _)| code)?;
    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("track_meta:{}:{}", claims.sub, client_ip),
        60,
        60,
    )?;

    let now = chrono::Utc::now().timestamp();
    let track_id = payload.track_id.trim();
    if track_id.is_empty() || track_id.len() > 256 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let title = payload.title.trim();
    let artist = payload.artist.trim();
    if title.len() > 256 || artist.len() > 256 {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(ref lrc) = payload.synced_lyrics {
        if lrc.len() > 262_144 {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
    }
    let duration = payload.duration.unwrap_or(0.0);
    if !duration.is_finite() || duration < 0.0 || duration > 86_400.0 {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(bpm) = payload.bpm {
        if !bpm.is_finite() || !(20.0..=350.0).contains(&bpm) {
            return Err(StatusCode::BAD_REQUEST);
        }
    }

    sqlx::query(
        r#"
        INSERT INTO track_meta (track_id, title, artist, duration, bpm, lyrics_offset_ms, synced_lyrics, updated_at)
        VALUES (?, ?, ?, ?, ?, COALESCE(?, 0), ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET
            title = excluded.title,
            artist = excluded.artist,
            duration = CASE WHEN excluded.duration > 0.0 THEN excluded.duration ELSE track_meta.duration END,
            bpm = CASE WHEN excluded.bpm IS NOT NULL THEN excluded.bpm ELSE track_meta.bpm END,
            lyrics_offset_ms = CASE WHEN excluded.lyrics_offset_ms IS NOT NULL THEN excluded.lyrics_offset_ms ELSE track_meta.lyrics_offset_ms END,
            synced_lyrics = CASE WHEN excluded.synced_lyrics IS NOT NULL THEN excluded.synced_lyrics ELSE track_meta.synced_lyrics END,
            updated_at = excluded.updated_at
        "#
    )
    .bind(track_id)
    .bind(title)
    .bind(artist)
    .bind(duration)
    .bind(payload.bpm)
    .bind(payload.lyrics_offset_ms)
    .bind(&payload.synced_lyrics)
    .bind(now)
    .execute(&state.pool)
    .await
    .map_err(|e| {
        eprintln!("[TrackMeta] Error saving: {}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    crate::turso::execute_write(
        r#"
        INSERT INTO track_meta (track_id, title, artist, duration, bpm, lyrics_offset_ms, synced_lyrics, updated_at)
        VALUES (?, ?, ?, ?, ?, COALESCE(?, 0), ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET
            title = excluded.title,
            artist = excluded.artist,
            duration = CASE WHEN excluded.duration > 0.0 THEN excluded.duration ELSE track_meta.duration END,
            bpm = CASE WHEN excluded.bpm IS NOT NULL THEN excluded.bpm ELSE track_meta.bpm END,
            lyrics_offset_ms = CASE WHEN excluded.lyrics_offset_ms IS NOT NULL THEN excluded.lyrics_offset_ms ELSE track_meta.lyrics_offset_ms END,
            synced_lyrics = CASE WHEN excluded.synced_lyrics IS NOT NULL THEN excluded.synced_lyrics ELSE track_meta.synced_lyrics END,
            updated_at = excluded.updated_at
        "#,
        vec![
            crate::turso::TursoValue::text(track_id),
            crate::turso::TursoValue::text(title),
            crate::turso::TursoValue::text(artist),
            crate::turso::TursoValue::float(duration),
            crate::turso::TursoValue::text_opt(payload.bpm.map(|b| b.to_string())),
            crate::turso::TursoValue::text_opt(payload.lyrics_offset_ms.map(|o| o.to_string())),
            crate::turso::TursoValue::text_opt(payload.synced_lyrics),
            crate::turso::TursoValue::int(now),
        ],
    );

    Ok(StatusCode::OK)
}

