use tokio::io::AsyncBufReadExt;

use crate::models::SearchTrack;



pub(super) fn build_fts5_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(8)
        .map(|s| format!("\"{}\"*", s.replace('"', "")))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

pub async fn upsert_catalog_tracks(pool: &crate::db::DbPool, tracks: &[SearchTrack]) {
    if tracks.is_empty() {
        return;
    }
    let now_ts = chrono::Utc::now().timestamp();
    for t in tracks.iter().take(25) {
        if t.id.is_empty() || t.title.is_empty() {
            continue;
        }
        let _ = sqlx::query(
            "INSERT OR REPLACE INTO catalog_tracks (id, title, artist, duration, audio_url, cover_url, plays, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&t.id)
        .bind(&t.title)
        .bind(&t.artist)
        .bind(t.duration)
        .bind(&t.audio_url)
        .bind(&t.cover_url)
        .bind(t.plays.unwrap_or(0))
        .bind(now_ts)
        .execute(pool)
        .await;

        let _ = sqlx::query("DELETE FROM catalog_tracks_fts WHERE id = ?")
            .bind(&t.id)
            .execute(pool)
            .await;
        let _ = sqlx::query("INSERT INTO catalog_tracks_fts (id, title, artist) VALUES (?, ?, ?)")
            .bind(&t.id)
            .bind(&t.title)
            .bind(&t.artist)
            .execute(pool)
            .await;
    }
    crate::turso::sync_catalog_tracks(tracks.to_vec());
}

pub async fn search_catalog_fts(
    pool: &crate::db::DbPool,
    query: &str,
    limit: usize,
) -> Vec<(SearchTrack, i64)> {
    use sqlx::Row;

    let Some(fts_query) = build_fts5_query(query) else {
        return Vec::new();
    };

    let rows_res = sqlx::query(
        r#"
        SELECT c.id, c.title, c.artist, c.duration, c.audio_url, c.cover_url, c.plays, c.updated_at
        FROM catalog_tracks_fts f
        JOIN catalog_tracks c ON c.id = f.id
        WHERE catalog_tracks_fts MATCH ?
        ORDER BY bm25(catalog_tracks_fts), c.plays DESC
        LIMIT ?
        "#,
    )
    .bind(&fts_query)
    .bind(limit as i64)
    .fetch_all(pool)
    .await;

    if let Ok(rows) = rows_res {
        return rows
            .into_iter()
            .filter_map(|r| {
                let id: String = r.try_get("id").ok()?;
                let title: String = r.try_get("title").ok()?;
                let artist: String = r.try_get("artist").ok()?;
                let duration: f64 = r.try_get("duration").unwrap_or(0.0);
                let audio_url: String = r.try_get("audio_url").ok()?;
                let cover_url: Option<String> = r.try_get("cover_url").ok();
                let plays: Option<i64> = r.try_get("plays").ok();
                let updated_at: i64 = r.try_get("updated_at").unwrap_or(0);
                Some((
                    SearchTrack {
                        id,
                        title,
                        artist,
                        duration,
                        audio_url,
                        cover_url,
                        plays,
                    },
                    updated_at,
                ))
            })
            .collect();
    }

    Vec::new()
}

