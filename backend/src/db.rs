use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Pool, Sqlite};
use std::str::FromStr;

pub type DbPool = Pool<Sqlite>;

pub async fn init_db() -> Result<DbPool, sqlx::Error> {
    let env_url = std::env::var("DATABASE_URL").unwrap_or_default();
    let db_url = if env_url.starts_with("sqlite:") {
        env_url
    } else if std::path::Path::new("/data").exists() {
        "sqlite:///data/signal.db?mode=rwc".to_string()
    } else {
        "sqlite://signal.db?mode=rwc".to_string()
    };

    println!("Database URL: {}", db_url);

    let connection_options = SqliteConnectOptions::from_str(&db_url)?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .pragma("busy_timeout", "5000")
        .pragma("synchronous", "NORMAL")
        .pragma("foreign_keys", "ON")
        .pragma("temp_store", "MEMORY")
        .pragma("cache_size", "-4000")
        .pragma("mmap_size", "33554432");

    let pool = SqlitePoolOptions::new()
        .max_connections(6)
        .connect_with(connection_options)
        .await?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Some(raw_path) = db_url.strip_prefix("sqlite://") {
            let file_path = raw_path.split('?').next().unwrap_or(raw_path);
            if !file_path.is_empty() && file_path != ":memory:" {
                let _ = std::fs::set_permissions(file_path, std::fs::Permissions::from_mode(0o600));
            }
        }
    }

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            google_id TEXT UNIQUE,
            email TEXT,
            email_verified INTEGER NOT NULL DEFAULT 0,
            avatar_url TEXT,
            created_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query("ALTER TABLE users ADD COLUMN google_id TEXT").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN email TEXT").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN avatar_url TEXT").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN banner_url TEXT").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN profile_tags TEXT").execute(&pool).await;
    let _ = sqlx::query("UPDATE users SET email = NULL WHERE email IS NOT NULL AND TRIM(email) = ''").execute(&pool).await;
    let _ = sqlx::query("UPDATE users SET email_verified = 1 WHERE google_id IS NOT NULL AND email IS NOT NULL AND email_verified = 0").execute(&pool).await;
    let _ = sqlx::query("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL").execute(&pool).await;
    let _ = sqlx::query("DROP INDEX IF EXISTS idx_users_email").execute(&pool).await;
    if let Err(e) = sqlx::query(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique_lower ON users(LOWER(email)) WHERE email IS NOT NULL AND TRIM(email) != ''",
    )
    .execute(&pool)
    .await
    {
        eprintln!("[DB] Warning: could not create unique email index (resolve duplicate emails first): {}", e);
        let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_users_email ON users(LOWER(email))").execute(&pool).await;
    }
    let _ = sqlx::query("CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))").execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS tracks (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            artist TEXT NOT NULL,
            album TEXT,
            duration REAL NOT NULL,
            audio_url TEXT NOT NULL,
            cover_url TEXT,
            genre TEXT,
            format TEXT,
            bitrate TEXT,
            plays INTEGER DEFAULT 0,
            is_favorite INTEGER DEFAULT 0,
            is_live_stream INTEGER DEFAULT 0,
            is_local_upload INTEGER DEFAULT 0,
            is_offline INTEGER DEFAULT 0,
            playlist_only INTEGER DEFAULT 0,
            added_at TEXT,
            PRIMARY KEY (user_id, id)
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query("ALTER TABLE tracks ADD COLUMN is_offline INTEGER DEFAULT 0").execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS playlists (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT,
            cover_text TEXT,
            track_ids TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS radio_stations (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            stream_url TEXT NOT NULL,
            genre TEXT,
            country TEXT,
            bitrate TEXT,
            favicon TEXT,
            is_custom INTEGER DEFAULT 1,
            PRIMARY KEY (user_id, id)
        );
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS listening_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            track_id TEXT NOT NULL,
            track_title TEXT NOT NULL,
            track_artist TEXT NOT NULL,
            track_genre TEXT,
            cover_url TEXT,
            duration REAL,
            played_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS user_sync_meta (
            user_id TEXT PRIMARY KEY,
            updated_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query("ALTER TABLE user_sync_meta ADD COLUMN mix_settings TEXT").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE user_sync_meta ADD COLUMN disliked_tracks TEXT").execute(&pool).await;
    let _ = sqlx::query("ALTER TABLE playlists ADD COLUMN cover_url TEXT").execute(&pool).await;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_history_user_played ON listening_history(user_id, played_at DESC)"
    ).execute(&pool).await;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_tracks_user ON tracks(user_id)"
    ).execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS track_meta (
            track_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT NOT NULL,
            duration REAL DEFAULT 0,
            bpm REAL,
            lyrics_offset_ms INTEGER DEFAULT 0,
            synced_lyrics TEXT,
            updated_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_track_meta_title_artist ON track_meta(title, artist)"
    ).execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS user_sessions (
            token TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)"
    ).execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS email_verification_codes (
            user_id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            code_hash TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_sent_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_email_verification_expires ON email_verification_codes(expires_at)"
    ).execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            email TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            used_at INTEGER,
            created_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id)"
    ).execute(&pool).await;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens(expires_at)"
    ).execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS password_reset_codes (
            user_id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            code_hash TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_sent_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_password_reset_codes_expires ON password_reset_codes(expires_at)"
    ).execute(&pool).await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS catalog_tracks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT NOT NULL,
            duration REAL NOT NULL DEFAULT 0,
            audio_url TEXT NOT NULL,
            cover_url TEXT,
            plays INTEGER DEFAULT 0,
            updated_at INTEGER NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    let _ = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_catalog_tracks_updated ON catalog_tracks(updated_at DESC)"
    ).execute(&pool).await;

    let _ = sqlx::query(
        r#"
        CREATE VIRTUAL TABLE IF NOT EXISTS catalog_tracks_fts USING fts5(
            id UNINDEXED,
            title,
            artist,
            tokenize = 'unicode61 remove_diacritics 2'
        );
        "#,
    )
    .execute(&pool)
    .await;

    Ok(pool)
}
