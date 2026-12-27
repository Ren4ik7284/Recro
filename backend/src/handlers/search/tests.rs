use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::str::FromStr;

    #[test]
    fn test_build_fts5_query_sanitizes_tokens() {
        assert_eq!(
            build_fts5_query("The Weeknd - Blinding Lights!"),
            Some("\"The\"* \"Weeknd\"* \"Blinding\"* \"Lights\"*".to_string())
        );
        assert_eq!(build_fts5_query("   ---   "), None);
    }

    #[tokio::test]
    async fn test_catalog_fts5_upsert_and_search() {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:").unwrap();
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await.unwrap();

        sqlx::query(
            "CREATE TABLE catalog_tracks (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, duration REAL NOT NULL DEFAULT 0, audio_url TEXT NOT NULL, cover_url TEXT, plays INTEGER DEFAULT 0, updated_at INTEGER NOT NULL)",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE VIRTUAL TABLE catalog_tracks_fts USING fts5(id UNINDEXED, title, artist, tokenize = 'unicode61 remove_diacritics 2')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let sample = vec![
            SearchTrack {
                id: "dz-1".to_string(),
                title: "Blinding Lights".to_string(),
                artist: "The Weeknd".to_string(),
                duration: 200.0,
                audio_url: "/api/stream?id=dz-1".to_string(),
                cover_url: None,
                plays: Some(1000),
            },
            SearchTrack {
                id: "dz-2".to_string(),
                title: "Starboy".to_string(),
                artist: "The Weeknd".to_string(),
                duration: 230.0,
                audio_url: "/api/stream?id=dz-2".to_string(),
                cover_url: None,
                plays: Some(900),
            },
        ];

        upsert_catalog_tracks(&pool, &sample).await;
        let hits = search_catalog_fts(&pool, "blinding weeknd", 10).await;
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].0.id, "dz-1");
    }
