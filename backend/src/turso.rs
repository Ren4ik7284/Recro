use crate::db::DbPool;
use sqlx::Row;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

static TURSO_CONFIG: OnceLock<TursoConfig> = OnceLock::new();

pub struct TursoConfig {
    pub url: String,
    pub token: String,
    pub client: reqwest::Client,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum TursoValue {
    #[serde(rename = "null")]
    Null,
    #[serde(rename = "integer")]
    Integer { value: String },
    #[serde(rename = "float")]
    Float { value: f64 },
    #[serde(rename = "text")]
    Text { value: String },
}

impl TursoValue {
    pub fn text<S: Into<String>>(s: S) -> Self {
        TursoValue::Text { value: s.into() }
    }

    pub fn text_opt(s: Option<String>) -> Self {
        match s {
            Some(v) => TursoValue::Text { value: v },
            None => TursoValue::Null,
        }
    }

    pub fn int(i: i64) -> Self {
        TursoValue::Integer {
            value: i.to_string(),
        }
    }

    pub fn float(f: f64) -> Self {
        TursoValue::Float { value: f }
    }

    pub fn null() -> Self {
        TursoValue::Null
    }
}

pub fn init_turso() {
    let url = std::env::var("TURSO_DATABASE_URL").unwrap_or_default();
    let token = std::env::var("TURSO_AUTH_TOKEN").unwrap_or_default();

    if url.is_empty() || token.is_empty() {
        println!("[Turso] Cloud replication disabled (TURSO_DATABASE_URL or TURSO_AUTH_TOKEN not set).");
        return;
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_default();

    println!("[Turso] Cloud replication enabled for: {}", url);
    let _ = TURSO_CONFIG.set(TursoConfig { url, token, client });
}

#[derive(Serialize)]
struct Stmt {
    sql: String,
    args: Vec<TursoValue>,
}

#[derive(Serialize)]
struct RequestItem {
    #[serde(rename = "type")]
    req_type: &'static str,
    stmt: Stmt,
}

#[derive(Serialize)]
struct PipelineBody {
    requests: Vec<RequestItem>,
}

#[derive(Deserialize)]
struct RawCell {
    #[serde(rename = "type")]
    val_type: String,
    value: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct RawQueryResult {
    rows: Option<Vec<Vec<RawCell>>>,
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct RawResponseWrapper {
    #[serde(rename = "type")]
    resp_type: String,
    result: Option<RawQueryResult>,
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct PipelineResultItem {
    #[serde(rename = "type")]
    status: String,
    response: Option<RawResponseWrapper>,
}

#[derive(Deserialize)]
struct PipelineResponseBody {
    results: Option<Vec<PipelineResultItem>>,
}

pub fn execute_write(sql: &str, args: Vec<TursoValue>) {
    let sql = sql.to_string();
    tokio::spawn(async move {
        if let Some(cfg) = TURSO_CONFIG.get() {
            let body = PipelineBody {
                requests: vec![RequestItem {
                    req_type: "execute",
                    stmt: Stmt {
                        sql: sql.clone(),
                        args,
                    },
                }],
            };

            let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
            let res = cfg
                .client
                .post(&endpoint)
                .header("Authorization", format!("Bearer {}", cfg.token))
                .header("Content-Type", "application/json")
                .json(&body)
                .send()
                .await;

            match res {
                Ok(resp) if !resp.status().is_success() => {
                    let status = resp.status();
                    let text = resp.text().await.unwrap_or_default();
                    eprintln!("[Turso] Cloud write HTTP {}: {}", status, text);
                }
                Err(e) => {
                    eprintln!("[Turso] Cloud write failed: {}", e);
                }
                _ => {}
            }
        }
    });
}

pub fn execute_batch_writes(stmts: Vec<(String, Vec<TursoValue>)>) {
    if stmts.is_empty() {
        return;
    }
    tokio::spawn(async move {
        if let Some(cfg) = TURSO_CONFIG.get() {
            let chunks: Vec<_> = stmts.chunks(50).map(|c| c.to_vec()).collect();
            for chunk in chunks {
                let requests: Vec<RequestItem> = chunk
                    .into_iter()
                    .map(|(sql, args)| RequestItem {
                        req_type: "execute",
                        stmt: Stmt { sql, args },
                    })
                    .collect();

                let body = PipelineBody { requests };
                let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
                let res = cfg
                    .client
                    .post(&endpoint)
                    .header("Authorization", format!("Bearer {}", cfg.token))
                    .header("Content-Type", "application/json")
                    .json(&body)
                    .send()
                    .await;

                if let Err(e) = res {
                    eprintln!("[Turso] Batch write failed: {}", e);
                }
            }
        }
    });
}

fn cell_as_str(cell: &RawCell) -> Option<String> {
    if cell.val_type == "null" {
        return None;
    }
    match &cell.value {
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        Some(v) => Some(v.to_string()),
        None => None,
    }
}

fn cell_as_i64(cell: &RawCell) -> Option<i64> {
    if cell.val_type == "null" {
        return None;
    }
    match &cell.value {
        Some(serde_json::Value::Number(n)) => n.as_i64(),
        Some(serde_json::Value::String(s)) => s.parse::<i64>().ok(),
        _ => None,
    }
}

fn cell_as_f64(cell: &RawCell) -> Option<f64> {
    if cell.val_type == "null" {
        return None;
    }
    match &cell.value {
        Some(serde_json::Value::Number(n)) => n.as_f64(),
        Some(serde_json::Value::String(s)) => s.parse::<f64>().ok(),
        _ => None,
    }
}

pub async fn query_user_by_id(user_id: &str) -> Option<(String, String, Option<String>, bool, Option<String>, Option<String>, Option<String>)> {
    let cfg = match TURSO_CONFIG.get() {
        Some(c) => c,
        None => return None,
    };

    let body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT id, username, email, email_verified, avatar_url, banner_url, profile_tags FROM users WHERE id = ?".to_string(),
                args: vec![TursoValue::text(user_id)],
            },
        }],
    };

    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = cfg
        .client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .ok()?;

    let parsed: PipelineResponseBody = resp.json().await.ok()?;
    let results = parsed.results?;
    let item = results.get(0)?;
    let response = item.response.as_ref()?;
    let raw_result = response.result.as_ref()?;
    let rows = raw_result.rows.as_ref()?;
    let r = rows.get(0)?;
    if r.len() >= 7 {
        let id = cell_as_str(&r[0])?;
        let username = cell_as_str(&r[1])?;
        let email = cell_as_str(&r[2]);
        let email_verified = cell_as_i64(&r[3]).unwrap_or(0) != 0;
        let avatar_url = cell_as_str(&r[4]);
        let banner_url = cell_as_str(&r[5]);
        let profile_tags = cell_as_str(&r[6]);
        return Some((id, username, email, email_verified, avatar_url, banner_url, profile_tags));
    }
    None
}

pub async fn query_user_for_login(login: &str) -> Option<(String, String, String, Option<String>, bool, Option<String>, Option<String>, Option<String>)> {
    let cfg = match TURSO_CONFIG.get() {
        Some(c) => c,
        None => return None,
    };

    let body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT id, username, password_hash, email, email_verified, avatar_url, banner_url, profile_tags FROM users WHERE LOWER(username) = LOWER(?) OR (email IS NOT NULL AND LOWER(email) = LOWER(?)) LIMIT 1".to_string(),
                args: vec![TursoValue::text(login), TursoValue::text(login)],
            },
        }],
    };

    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = cfg
        .client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .ok()?;

    let parsed: PipelineResponseBody = resp.json().await.ok()?;
    let results = parsed.results?;
    let item = results.get(0)?;
    let response = item.response.as_ref()?;
    let raw_result = response.result.as_ref()?;
    let rows = raw_result.rows.as_ref()?;
    let r = rows.get(0)?;
    if r.len() >= 8 {
        let id = cell_as_str(&r[0])?;
        let username = cell_as_str(&r[1])?;
        let password_hash = cell_as_str(&r[2])?;
        let email = cell_as_str(&r[3]);
        let email_verified = cell_as_i64(&r[4]).unwrap_or(0) != 0;
        let avatar_url = cell_as_str(&r[5]);
        let banner_url = cell_as_str(&r[6]);
        let profile_tags = cell_as_str(&r[7]);
        return Some((id, username, password_hash, email, email_verified, avatar_url, banner_url, profile_tags));
    }
    None
}

pub async fn query_user_id_by_email(email: &str) -> Option<String> {
    let cfg = TURSO_CONFIG.get()?;
    let body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT id FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?) LIMIT 1".to_string(),
                args: vec![TursoValue::text(email)],
            },
        }],
    };
    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = tokio::time::timeout(
        std::time::Duration::from_millis(2500),
        cfg.client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {}", cfg.token))
            .header("Content-Type", "application/json")
            .json(&body)
            .send(),
    )
    .await
    .ok()?
    .ok()?;
    let parsed: PipelineResponseBody = resp.json().await.ok()?;
    let results = parsed.results?;
    let rows = results.get(0)?.response.as_ref()?.result.as_ref()?.rows.as_ref()?;
    cell_as_str(&rows.get(0)?[0])
}

pub async fn query_user_id_by_username(username: &str) -> Option<String> {
    let cfg = TURSO_CONFIG.get()?;
    let body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1".to_string(),
                args: vec![TursoValue::text(username)],
            },
        }],
    };
    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = tokio::time::timeout(
        std::time::Duration::from_millis(2500),
        cfg.client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {}", cfg.token))
            .header("Content-Type", "application/json")
            .json(&body)
            .send(),
    )
    .await
    .ok()?
    .ok()?;
    let parsed: PipelineResponseBody = resp.json().await.ok()?;
    let results = parsed.results?;
    let rows = results.get(0)?.response.as_ref()?.result.as_ref()?.rows.as_ref()?;
    cell_as_str(&rows.get(0)?[0])
}

pub async fn query_session_by_token(token: &str) -> Option<(String, String, i64)> {
    let cfg = TURSO_CONFIG.get()?;
    let now = chrono::Utc::now().timestamp();

    let body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT user_id, username, expires_at FROM user_sessions WHERE token = ? AND expires_at > ? LIMIT 1".to_string(),
                args: vec![TursoValue::text(token), TursoValue::int(now)],
            },
        }],
    };

    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = tokio::time::timeout(
        std::time::Duration::from_millis(2500),
        cfg.client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {}", cfg.token))
            .header("Content-Type", "application/json")
            .json(&body)
            .send(),
    )
    .await
    .ok()?
    .ok()?;

    let parsed: PipelineResponseBody = resp.json().await.ok()?;
    let results = parsed.results?;
    let item = results.get(0)?;
    let response = item.response.as_ref()?;
    let raw_result = response.result.as_ref()?;
    let rows = raw_result.rows.as_ref()?;
    let r = rows.get(0)?;
    if r.len() >= 3 {
        let user_id = cell_as_str(&r[0])?;
        let username = cell_as_str(&r[1])?;
        let expires_at = cell_as_i64(&r[2])?;
        return Some((user_id, username, expires_at));
    }
    None
}

pub async fn query_user_by_google_or_email(
    google_id: &str,
    email: Option<&str>,
) -> Option<(String, String, Option<String>, bool, Option<String>, Option<String>)> {
    let cfg = TURSO_CONFIG.get()?;
    let (sql, args) = if let Some(em) = email {
        (
            "SELECT id, username, email, email_verified, avatar_url, google_id FROM users WHERE google_id = ? OR (email IS NOT NULL AND LOWER(email) = LOWER(?)) LIMIT 1".to_string(),
            vec![TursoValue::text(google_id), TursoValue::text(em)],
        )
    } else {
        (
            "SELECT id, username, email, email_verified, avatar_url, google_id FROM users WHERE google_id = ? LIMIT 1".to_string(),
            vec![TursoValue::text(google_id)],
        )
    };

    let body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt { sql, args },
        }],
    };

    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = tokio::time::timeout(
        std::time::Duration::from_millis(2500),
        cfg.client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {}", cfg.token))
            .header("Content-Type", "application/json")
            .json(&body)
            .send(),
    )
    .await
    .ok()?
    .ok()?;

    let parsed: PipelineResponseBody = resp.json().await.ok()?;
    let results = parsed.results?;
    let item = results.get(0)?;
    let response = item.response.as_ref()?;
    let raw_result = response.result.as_ref()?;
    let rows = raw_result.rows.as_ref()?;
    let r = rows.get(0)?;
    if r.len() >= 6 {
        let id = cell_as_str(&r[0])?;
        let username = cell_as_str(&r[1])?;
        let em = cell_as_str(&r[2]);
        let email_verified = cell_as_i64(&r[3]).unwrap_or(0) != 0;
        let avatar_url = cell_as_str(&r[4]);
        let gid = cell_as_str(&r[5]);
        return Some((id, username, em, email_verified, avatar_url, gid));
    }
    None
}

pub async fn sync_down_user(pool: &DbPool, user_id: &str) {
    let cfg = match TURSO_CONFIG.get() {
        Some(c) => c,
        None => return,
    };

    let check_body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT updated_at FROM user_sync_meta WHERE user_id = ?".to_string(),
                args: vec![TursoValue::text(user_id)],
            },
        }],
    };

    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let check_send = cfg
        .client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/json")
        .json(&check_body)
        .send();

    let resp = match tokio::time::timeout(std::time::Duration::from_millis(2500), check_send).await {
        Ok(Ok(r)) => r,
        _ => return,
    };

    let parsed: PipelineResponseBody = match resp.json().await {
        Ok(p) => p,
        Err(_) => return,
    };

    let results = match parsed.results {
        Some(r) => r,
        None => return,
    };

    let turso_updated_at = results
        .get(0)
        .and_then(|it| it.response.as_ref())
        .and_then(|r| r.result.as_ref())
        .and_then(|res| res.rows.as_ref())
        .and_then(|rows| rows.get(0))
        .and_then(|row| row.get(0))
        .and_then(cell_as_i64);

    let turso_ts = match turso_updated_at {
        Some(ts) => ts,
        None => return,
    };

    let local_meta_row = sqlx::query("SELECT updated_at FROM user_sync_meta WHERE user_id = ?")
        .bind(user_id)
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

    let local_ts: i64 = local_meta_row
        .as_ref()
        .and_then(|r| r.try_get("updated_at").ok())
        .unwrap_or(0);

    if local_ts >= turso_ts {
        return;
    }

    let fetch_body = PipelineBody {
        requests: vec![
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT user_id, updated_at, mix_settings, disliked_tracks FROM user_sync_meta WHERE user_id = ?".to_string(),
                    args: vec![TursoValue::text(user_id)],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, user_id, title, artist, album, duration, audio_url, cover_url, genre, format, bitrate, plays, is_favorite, is_live_stream, is_local_upload, is_offline, playlist_only, added_at FROM tracks WHERE user_id = ?".to_string(),
                    args: vec![TursoValue::text(user_id)],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, user_id, title, description, cover_text, cover_url, track_ids, created_at FROM playlists WHERE user_id = ?".to_string(),
                    args: vec![TursoValue::text(user_id)],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, user_id, name, stream_url, genre, country, bitrate, favicon, is_custom FROM radio_stations WHERE user_id = ?".to_string(),
                    args: vec![TursoValue::text(user_id)],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, avatar_url, banner_url, profile_tags FROM users WHERE id = ?".to_string(),
                    args: vec![TursoValue::text(user_id)],
                },
            },
        ],
    };

    let fetch_send = cfg
        .client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/json")
        .json(&fetch_body)
        .send();

    let resp = match tokio::time::timeout(std::time::Duration::from_millis(5000), fetch_send).await {
        Ok(Ok(r)) => r,
        _ => return,
    };

    let parsed: PipelineResponseBody = match resp.json().await {
        Ok(p) => p,
        Err(_) => return,
    };

    let results = match parsed.results {
        Some(r) => r,
        None => return,
    };

    let Ok(mut tx) = pool.begin().await else {
        eprintln!("[Turso] Failed to start SQLite transaction for user {}", user_id);
        return;
    };

    // Apply relational rows first (tracks, playlists, radio_stations, profile) before bumping sync timestamp
    // 1: tracks
    if let Some(item) = results.get(1) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            if let Err(e) = sqlx::query("DELETE FROM tracks WHERE user_id = ?")
                .bind(user_id)
                .execute(&mut *tx)
                .await
            {
                eprintln!("[Turso] Failed clearing tracks in sync_down_user: {}", e);
                return;
            }

            for r in rows {
                if r.len() >= 18 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let uid = cell_as_str(&r[1]).unwrap_or_default();
                    let title = cell_as_str(&r[2]).unwrap_or_default();
                    let artist = cell_as_str(&r[3]).unwrap_or_default();
                    let album = cell_as_str(&r[4]);
                    let duration = cell_as_f64(&r[5]).unwrap_or(0.0);
                    let audio_url = cell_as_str(&r[6]).unwrap_or_default();
                    let cover_url = cell_as_str(&r[7]);
                    let genre = cell_as_str(&r[8]);
                    let format = cell_as_str(&r[9]);
                    let bitrate = cell_as_str(&r[10]);
                    let plays = cell_as_i64(&r[11]).unwrap_or(0);
                    let is_favorite = cell_as_i64(&r[12]).unwrap_or(0);
                    let is_live_stream = cell_as_i64(&r[13]).unwrap_or(0);
                    let is_local_upload = cell_as_i64(&r[14]).unwrap_or(0);
                    let is_offline = cell_as_i64(&r[15]).unwrap_or(0);
                    let playlist_only = cell_as_i64(&r[16]).unwrap_or(0);
                    let added_at = cell_as_str(&r[17]);

                    if let Err(e) = sqlx::query(
                        r#"
                        INSERT OR REPLACE INTO tracks (
                            id, user_id, title, artist, album, duration, audio_url, cover_url,
                            genre, format, bitrate, plays, is_favorite, is_live_stream,
                            is_local_upload, is_offline, playlist_only, added_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        "#,
                    )
                    .bind(id)
                    .bind(uid)
                    .bind(title)
                    .bind(artist)
                    .bind(album)
                    .bind(duration)
                    .bind(audio_url)
                    .bind(cover_url)
                    .bind(genre)
                    .bind(format)
                    .bind(bitrate)
                    .bind(plays)
                    .bind(is_favorite)
                    .bind(is_live_stream)
                    .bind(is_local_upload)
                    .bind(is_offline)
                    .bind(playlist_only)
                    .bind(added_at)
                    .execute(&mut *tx)
                    .await
                    {
                        eprintln!("[Turso] Failed inserting track in sync_down_user: {}", e);
                        return;
                    }
                }
            }
        }
    }

    // 2: playlists
    if let Some(item) = results.get(2) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            if let Err(e) = sqlx::query("DELETE FROM playlists WHERE user_id = ?")
                .bind(user_id)
                .execute(&mut *tx)
                .await
            {
                eprintln!("[Turso] Failed clearing playlists in sync_down_user: {}", e);
                return;
            }

            for r in rows {
                if r.len() >= 8 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let uid = cell_as_str(&r[1]).unwrap_or_default();
                    let title = cell_as_str(&r[2]).unwrap_or_default();
                    let description = cell_as_str(&r[3]).unwrap_or_default();
                    let cover_text = cell_as_str(&r[4]).unwrap_or_else(|| "PL".to_string());
                    let cover_url = cell_as_str(&r[5]);
                    let track_ids = cell_as_str(&r[6]).unwrap_or_else(|| "[]".to_string());
                    let created_at = cell_as_i64(&r[7]).unwrap_or(0);

                    if let Err(e) = sqlx::query(
                        r#"
                        INSERT OR REPLACE INTO playlists (id, user_id, title, description, cover_text, cover_url, track_ids, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        "#,
                    )
                    .bind(id)
                    .bind(uid)
                    .bind(title)
                    .bind(description)
                    .bind(cover_text)
                    .bind(cover_url)
                    .bind(track_ids)
                    .bind(created_at)
                    .execute(&mut *tx)
                    .await
                    {
                        eprintln!("[Turso] Failed inserting playlist in sync_down_user: {}", e);
                        return;
                    }
                }
            }
        }
    }

    // 3: radio_stations
    if let Some(item) = results.get(3) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            if let Err(e) = sqlx::query("DELETE FROM radio_stations WHERE user_id = ?")
                .bind(user_id)
                .execute(&mut *tx)
                .await
            {
                eprintln!("[Turso] Failed clearing radio_stations in sync_down_user: {}", e);
                return;
            }

            for r in rows {
                if r.len() >= 9 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let uid = cell_as_str(&r[1]).unwrap_or_default();
                    let name = cell_as_str(&r[2]).unwrap_or_default();
                    let stream_url = cell_as_str(&r[3]).unwrap_or_default();
                    let genre = cell_as_str(&r[4]);
                    let country = cell_as_str(&r[5]);
                    let bitrate = cell_as_str(&r[6]);
                    let favicon = cell_as_str(&r[7]);
                    let is_custom = cell_as_i64(&r[8]).unwrap_or(0);

                    if let Err(e) = sqlx::query(
                        r#"
                        INSERT OR REPLACE INTO radio_stations (id, user_id, name, stream_url, genre, country, bitrate, favicon, is_custom)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        "#,
                    )
                    .bind(id)
                    .bind(uid)
                    .bind(name)
                    .bind(stream_url)
                    .bind(genre)
                    .bind(country)
                    .bind(bitrate)
                    .bind(favicon)
                    .bind(is_custom)
                    .execute(&mut *tx)
                    .await
                    {
                        eprintln!("[Turso] Failed inserting station in sync_down_user: {}", e);
                        return;
                    }
                }
            }
        }
    }

    // 4: users profile sync
    if let Some(item) = results.get(4) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            if let Some(r) = rows.get(0) {
                if r.len() >= 4 {
                    let uid = cell_as_str(&r[0]).unwrap_or_default();
                    let avatar = cell_as_str(&r[1]);
                    let banner = cell_as_str(&r[2]);
                    let profile_tags = cell_as_str(&r[3]);

                    if let Err(e) = sqlx::query(
                        r#"
                        UPDATE users SET
                            avatar_url = COALESCE(?, avatar_url),
                            banner_url = COALESCE(?, banner_url),
                            profile_tags = COALESCE(?, profile_tags)
                        WHERE id = ?
                        "#,
                    )
                    .bind(avatar)
                    .bind(banner)
                    .bind(profile_tags)
                    .bind(uid)
                    .execute(&mut *tx)
                    .await
                    {
                        eprintln!("[Turso] Failed updating profile in sync_down_user: {}", e);
                        return;
                    }
                }
            }
        }
    }

    // 0: user_sync_meta (updated LAST inside transaction so partial failures rollback cleanly)
    if let Some(item) = results.get(0) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            if let Some(r) = rows.get(0) {
                if r.len() >= 4 {
                    let uid = cell_as_str(&r[0]).unwrap_or_default();
                    let updated_at = cell_as_i64(&r[1]).unwrap_or(0);
                    let mix_settings = cell_as_str(&r[2]);
                    let disliked_tracks = cell_as_str(&r[3]);

                    if let Err(e) = sqlx::query(
                        r#"
                        INSERT INTO user_sync_meta (user_id, updated_at, mix_settings, disliked_tracks)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(user_id) DO UPDATE SET
                            updated_at = excluded.updated_at,
                            mix_settings = COALESCE(excluded.mix_settings, user_sync_meta.mix_settings),
                            disliked_tracks = COALESCE(excluded.disliked_tracks, user_sync_meta.disliked_tracks)
                        "#,
                    )
                    .bind(uid)
                    .bind(updated_at)
                    .bind(mix_settings)
                    .bind(disliked_tracks)
                    .execute(&mut *tx)
                    .await
                    {
                        eprintln!("[Turso] Failed writing user_sync_meta in sync_down_user: {}", e);
                        return;
                    }
                }
            }
        }
    }

    if let Err(e) = tx.commit().await {
        eprintln!("[Turso] Failed committing sync_down_user transaction: {}", e);
    }
}

pub async fn sync_down_on_boot(pool: &DbPool) {
    let cfg = match TURSO_CONFIG.get() {
        Some(c) => c,
        None => return,
    };

    println!("[Turso] Checking cloud database snapshot...");

    let now_ts = chrono::Utc::now().timestamp();
    let ensure_sessions_body = PipelineBody {
        requests: vec![
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "UPDATE users SET email_verified = 1 WHERE google_id IS NOT NULL AND email IS NOT NULL AND email_verified = 0".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique_lower ON users(LOWER(email)) WHERE email IS NOT NULL AND TRIM(email) != ''".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "CREATE TABLE IF NOT EXISTS user_sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "CREATE TABLE IF NOT EXISTS catalog_tracks (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, duration REAL NOT NULL DEFAULT 0, audio_url TEXT NOT NULL, cover_url TEXT, plays INTEGER DEFAULT 0, updated_at INTEGER NOT NULL)".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "CREATE INDEX IF NOT EXISTS idx_catalog_tracks_updated ON catalog_tracks(updated_at DESC)".to_string(),
                    args: vec![],
                },
            },
        ],
    };
    let endpoint_init = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let _ = cfg
        .client
        .post(&endpoint_init)
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/json")
        .json(&ensure_sessions_body)
        .send()
        .await;

    let body = PipelineBody {
        requests: vec![
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, username, password_hash, google_id, email, email_verified, avatar_url, banner_url, profile_tags, created_at FROM users".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT user_id, updated_at, mix_settings, disliked_tracks FROM user_sync_meta".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, user_id, title, artist, album, duration, audio_url, cover_url, genre, format, bitrate, plays, is_favorite, is_live_stream, is_local_upload, is_offline, playlist_only, added_at FROM tracks".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, user_id, title, description, cover_text, cover_url, track_ids, created_at FROM playlists".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT id, user_id, name, stream_url, genre, country, bitrate, favicon, is_custom FROM radio_stations".to_string(),
                    args: vec![],
                },
            },
            RequestItem {
                req_type: "execute",
                stmt: Stmt {
                    sql: "SELECT token, user_id, username, created_at, expires_at FROM user_sessions WHERE expires_at > ?".to_string(),
                    args: vec![TursoValue::int(now_ts)],
                },
            },
        ],
    };

    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let resp = match cfg
        .client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[Turso] Could not connect to Turso cloud on boot: {}", e);
            return;
        }
    };

    let parsed: PipelineResponseBody = match resp.json().await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[Turso] Failed to parse Turso cloud response: {}", e);
            return;
        }
    };

    let results = match parsed.results {
        Some(r) => r,
        None => return,
    };

    // 0: users
    if let Some(item) = results.get(0) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            let count = rows.len();
            for r in rows {
                if r.len() >= 10 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let username = cell_as_str(&r[1]).unwrap_or_default();
                    let password_hash = cell_as_str(&r[2]).unwrap_or_default();
                    let google_id = cell_as_str(&r[3]);
                    let email = cell_as_str(&r[4]);
                    let email_verified = cell_as_i64(&r[5]).unwrap_or(0);
                    let avatar_url = cell_as_str(&r[6]);
                    let banner_url = cell_as_str(&r[7]);
                    let profile_tags = cell_as_str(&r[8]);
                    let created_at = cell_as_i64(&r[9]).unwrap_or(0);

                    let _ = sqlx::query(
                        r#"
                        INSERT INTO users (id, username, password_hash, google_id, email, email_verified, avatar_url, banner_url, profile_tags, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            username = excluded.username,
                            password_hash = CASE WHEN excluded.password_hash != '' THEN excluded.password_hash ELSE users.password_hash END,
                            google_id = COALESCE(excluded.google_id, users.google_id),
                            email = COALESCE(excluded.email, users.email),
                            email_verified = CASE WHEN excluded.email_verified != 0 THEN 1 ELSE users.email_verified END,
                            avatar_url = COALESCE(excluded.avatar_url, users.avatar_url),
                            banner_url = COALESCE(excluded.banner_url, users.banner_url),
                            profile_tags = COALESCE(excluded.profile_tags, users.profile_tags)
                        "#,
                    )
                    .bind(&id)
                    .bind(&username)
                    .bind(password_hash)
                    .bind(google_id)
                    .bind(email)
                    .bind(email_verified)
                    .bind(avatar_url)
                    .bind(banner_url)
                    .bind(profile_tags)
                    .bind(created_at)
                    .execute(pool)
                    .await;
                    println!("[Turso] Restored user '{}' (id: {}) from cloud database.", username, id);
                }
            }
            if count > 0 {
                println!("[Turso] Total restored users from cloud: {}", count);
            }
        }
    }

    // 1: user_sync_meta
    if let Some(item) = results.get(1) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            for r in rows {
                if r.len() >= 4 {
                    let user_id = cell_as_str(&r[0]).unwrap_or_default();
                    let updated_at = cell_as_i64(&r[1]).unwrap_or(0);
                    let mix_settings = cell_as_str(&r[2]);
                    let disliked_tracks = cell_as_str(&r[3]);

                    let _ = sqlx::query(
                        r#"
                        INSERT INTO user_sync_meta (user_id, updated_at, mix_settings, disliked_tracks)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(user_id) DO UPDATE SET
                            updated_at = excluded.updated_at,
                            mix_settings = COALESCE(excluded.mix_settings, user_sync_meta.mix_settings),
                            disliked_tracks = COALESCE(excluded.disliked_tracks, user_sync_meta.disliked_tracks)
                        "#,
                    )
                    .bind(user_id)
                    .bind(updated_at)
                    .bind(mix_settings)
                    .bind(disliked_tracks)
                    .execute(pool)
                    .await;
                }
            }
        }
    }

    // 2: tracks
    if let Some(item) = results.get(2) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            let count = rows.len();
            for r in rows {
                if r.len() >= 18 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let user_id = cell_as_str(&r[1]).unwrap_or_default();
                    let title = cell_as_str(&r[2]).unwrap_or_default();
                    let artist = cell_as_str(&r[3]).unwrap_or_default();
                    let album = cell_as_str(&r[4]);
                    let duration = cell_as_f64(&r[5]).unwrap_or(0.0);
                    let audio_url = cell_as_str(&r[6]).unwrap_or_default();
                    let cover_url = cell_as_str(&r[7]);
                    let genre = cell_as_str(&r[8]);
                    let format = cell_as_str(&r[9]);
                    let bitrate = cell_as_str(&r[10]);
                    let plays = cell_as_i64(&r[11]).unwrap_or(0);
                    let is_favorite = cell_as_i64(&r[12]).unwrap_or(0);
                    let is_live_stream = cell_as_i64(&r[13]).unwrap_or(0);
                    let is_local_upload = cell_as_i64(&r[14]).unwrap_or(0);
                    let is_offline = cell_as_i64(&r[15]).unwrap_or(0);
                    let playlist_only = cell_as_i64(&r[16]).unwrap_or(0);
                    let added_at = cell_as_str(&r[17]);

                    let _ = sqlx::query(
                        r#"
                        INSERT OR REPLACE INTO tracks (
                            id, user_id, title, artist, album, duration, audio_url, cover_url,
                            genre, format, bitrate, plays, is_favorite, is_live_stream,
                            is_local_upload, is_offline, playlist_only, added_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        "#,
                    )
                    .bind(id)
                    .bind(user_id)
                    .bind(title)
                    .bind(artist)
                    .bind(album)
                    .bind(duration)
                    .bind(audio_url)
                    .bind(cover_url)
                    .bind(genre)
                    .bind(format)
                    .bind(bitrate)
                    .bind(plays)
                    .bind(is_favorite)
                    .bind(is_live_stream)
                    .bind(is_local_upload)
                    .bind(is_offline)
                    .bind(playlist_only)
                    .bind(added_at)
                    .execute(pool)
                    .await;
                }
            }
            if count > 0 {
                println!("[Turso] Restored {} cloud track(s).", count);
            }
        }
    }

    // 3: playlists
    if let Some(item) = results.get(3) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            let count = rows.len();
            for r in rows {
                if r.len() >= 8 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let user_id = cell_as_str(&r[1]).unwrap_or_default();
                    let title = cell_as_str(&r[2]).unwrap_or_default();
                    let description = cell_as_str(&r[3]);
                    let cover_text = cell_as_str(&r[4]);
                    let cover_url = cell_as_str(&r[5]);
                    let track_ids = cell_as_str(&r[6]).unwrap_or_else(|| "[]".to_string());
                    let created_at = cell_as_i64(&r[7]).unwrap_or(0);

                    let _ = sqlx::query(
                        r#"
                        INSERT OR REPLACE INTO playlists (id, user_id, title, description, cover_text, cover_url, track_ids, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        "#,
                    )
                    .bind(id)
                    .bind(user_id)
                    .bind(title)
                    .bind(description)
                    .bind(cover_text)
                    .bind(cover_url)
                    .bind(track_ids)
                    .bind(created_at)
                    .execute(pool)
                    .await;
                }
            }
            if count > 0 {
                println!("[Turso] Restored {} cloud playlist(s).", count);
            }
        }
    }

    // 4: radio_stations
    if let Some(item) = results.get(4) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            for r in rows {
                if r.len() >= 9 {
                    let id = cell_as_str(&r[0]).unwrap_or_default();
                    let user_id = cell_as_str(&r[1]).unwrap_or_default();
                    let name = cell_as_str(&r[2]).unwrap_or_default();
                    let stream_url = cell_as_str(&r[3]).unwrap_or_default();
                    let genre = cell_as_str(&r[4]);
                    let country = cell_as_str(&r[5]);
                    let bitrate = cell_as_str(&r[6]);
                    let favicon = cell_as_str(&r[7]);
                    let is_custom = cell_as_i64(&r[8]).unwrap_or(1);

                    let _ = sqlx::query(
                        r#"
                        INSERT OR REPLACE INTO radio_stations (id, user_id, name, stream_url, genre, country, bitrate, favicon, is_custom)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        "#,
                    )
                    .bind(id)
                    .bind(user_id)
                    .bind(name)
                    .bind(stream_url)
                    .bind(genre)
                    .bind(country)
                    .bind(bitrate)
                    .bind(favicon)
                    .bind(is_custom)
                    .execute(pool)
                    .await;
                }
            }
        }
    }

    // 5: user_sessions
    if let Some(item) = results.get(5) {
        if let Some(rows) = item.response.as_ref().and_then(|r| r.result.as_ref()).and_then(|res| res.rows.as_ref()) {
            let count = rows.len();
            for r in rows {
                if r.len() >= 5 {
                    let token = cell_as_str(&r[0]).unwrap_or_default();
                    let user_id = cell_as_str(&r[1]).unwrap_or_default();
                    let username = cell_as_str(&r[2]).unwrap_or_default();
                    let created_at = cell_as_i64(&r[3]).unwrap_or(0);
                    let expires_at = cell_as_i64(&r[4]).unwrap_or(0);

                    if !token.is_empty() && !user_id.is_empty() {
                        let _ = sqlx::query(
                            r#"
                            INSERT OR REPLACE INTO user_sessions (token, user_id, username, created_at, expires_at)
                            VALUES (?, ?, ?, ?, ?)
                            "#,
                        )
                        .bind(token)
                        .bind(user_id)
                        .bind(username)
                        .bind(created_at)
                        .bind(expires_at)
                        .execute(pool)
                        .await;
                    }
                }
            }
            if count > 0 {
                println!("[Turso] Restored {} active user session(s).", count);
            }
        }
    }

    println!("[Turso] Cloud synchronization complete.");

    // Sync down recent shared catalog tracks (best-effort)
    let catalog_body = PipelineBody {
        requests: vec![RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "SELECT id, title, artist, duration, audio_url, cover_url, plays, updated_at FROM catalog_tracks ORDER BY updated_at DESC LIMIT 2000".to_string(),
                args: vec![],
            },
        }],
    };
    if let Ok(resp) = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        cfg.client
            .post(&endpoint_init)
            .header("Authorization", format!("Bearer {}", cfg.token))
            .header("Content-Type", "application/json")
            .json(&catalog_body)
            .send(),
    )
    .await
    {
        if let Ok(resp) = resp {
            if let Ok(parsed) = resp.json::<PipelineResponseBody>().await {
                if let Some(rows) = parsed
                    .results
                    .and_then(|r| r.into_iter().next())
                    .and_then(|item| item.response)
                    .and_then(|res| res.result)
                    .and_then(|q| q.rows)
                {
                    let count = rows.len();
                    for r in rows {
                        if r.len() >= 8 {
                            let id = cell_as_str(&r[0]).unwrap_or_default();
                            let title = cell_as_str(&r[1]).unwrap_or_default();
                            let artist = cell_as_str(&r[2]).unwrap_or_default();
                            let duration = cell_as_f64(&r[3]).unwrap_or(0.0);
                            let audio_url = cell_as_str(&r[4]).unwrap_or_default();
                            let cover_url = cell_as_str(&r[5]);
                            let plays = cell_as_i64(&r[6]).unwrap_or(0);
                            let updated_at = cell_as_i64(&r[7]).unwrap_or(0);
                            if !id.is_empty() && !title.is_empty() {
                                let _ = sqlx::query(
                                    "INSERT OR REPLACE INTO catalog_tracks (id, title, artist, duration, audio_url, cover_url, plays, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                                )
                                .bind(&id)
                                .bind(&title)
                                .bind(&artist)
                                .bind(duration)
                                .bind(&audio_url)
                                .bind(&cover_url)
                                .bind(plays)
                                .bind(updated_at)
                                .execute(pool)
                                .await;
                                let _ = sqlx::query("DELETE FROM catalog_tracks_fts WHERE id = ?")
                                    .bind(&id)
                                    .execute(pool)
                                    .await;
                                let _ = sqlx::query("INSERT INTO catalog_tracks_fts (id, title, artist) VALUES (?, ?, ?)")
                                    .bind(&id)
                                    .bind(&title)
                                    .bind(&artist)
                                    .execute(pool)
                                    .await;
                            }
                        }
                    }
                    if count > 0 {
                        println!("[Turso] Restored {} shared catalog track(s).", count);
                    }
                }
            }
        }
    }
}

pub fn sync_catalog_tracks(tracks: Vec<crate::models::SearchTrack>) {
    let Some(cfg) = TURSO_CONFIG.get() else {
        return;
    };
    if tracks.is_empty() {
        return;
    }
    let now_ts = chrono::Utc::now().timestamp();
    let mut requests = Vec::with_capacity(tracks.len().min(25));
    for t in tracks.into_iter().take(25) {
        if t.id.is_empty() || t.title.is_empty() {
            continue;
        }
        requests.push(RequestItem {
            req_type: "execute",
            stmt: Stmt {
                sql: "INSERT OR REPLACE INTO catalog_tracks (id, title, artist, duration, audio_url, cover_url, plays, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)".to_string(),
                args: vec![
                    TursoValue::text(t.id),
                    TursoValue::text(t.title),
                    TursoValue::text(t.artist),
                    TursoValue::float(t.duration),
                    TursoValue::text(t.audio_url),
                    TursoValue::text_opt(t.cover_url),
                    TursoValue::int(t.plays.unwrap_or(0)),
                    TursoValue::int(now_ts),
                ],
            },
        });
    }
    if requests.is_empty() {
        return;
    }
    let endpoint = format!("{}/v2/pipeline", cfg.url.trim_end_matches('/'));
    let body = PipelineBody { requests };
    tokio::spawn(async move {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(6),
            cfg.client
                .post(&endpoint)
                .header("Authorization", format!("Bearer {}", cfg.token))
                .header("Content-Type", "application/json")
                .json(&body)
                .send(),
        )
        .await;
    });
}
