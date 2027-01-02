mod auth;
mod config;
mod db;
mod email;
mod resilience;
mod handlers;
mod models;
mod security;
mod soundcloud;
pub mod spotify_charts;
pub mod turso;
mod ytdlp;

use axum::routing::{get, post};
use axum::Router;
use soundcloud::SoundCloudClient;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tower_http::cors::CorsLayer;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::services::{ServeDir, ServeFile};

use config::{ensure_cookies_on_start, init_cookies_from_env};
use db::{init_db, DbPool};
use handlers::auth::{
    forgot_password, get_auth_config, get_me, google_login, login, logout, register,
    reset_password, send_email_verification_code, update_profile, verify_email_code,
};
use handlers::cover::{health_check, proxy_cover};
use handlers::history::{clear_history, get_history, record_play};
use handlers::library::{get_library, save_library};
use handlers::search::{extract_info, get_recommendations, get_similar_tracks, get_top_artists, search_music};
use handlers::lyrics::{get_lyrics, get_track_meta, save_track_meta, LyricsCache};
use handlers::stats::get_wrapped;
use handlers::stream::stream_audio;

pub type LoginAttempts = Arc<Mutex<HashMap<String, (u32, Instant)>>>;
pub type EndpointRateLimits = Arc<Mutex<HashMap<String, (u32, Instant)>>>;
pub type StreamCache = Arc<Mutex<HashMap<String, (String, Instant)>>>;
pub type ActiveTranscodes = Arc<Mutex<std::collections::HashSet<String>>>;
pub type SearchCache = Arc<Mutex<HashMap<String, (Vec<crate::models::SearchTrack>, Instant)>>>;
pub type CoverCache = Arc<Mutex<HashMap<String, (axum::body::Bytes, axum::http::HeaderValue, Instant)>>>;

pub type SyncChannel = tokio::sync::broadcast::Sender<String>;

#[derive(Clone)]
pub struct AppState {
    pub pool: DbPool,
    pub login_attempts: LoginAttempts,
    pub endpoint_rate_limits: EndpointRateLimits,
    pub heavy_process_semaphore: Arc<tokio::sync::Semaphore>,
    pub stream_semaphore: Arc<tokio::sync::Semaphore>,
    pub stream_cache: StreamCache,
    pub active_transcodes: ActiveTranscodes,
    pub lyrics_cache: LyricsCache,
    pub search_cache: SearchCache,
    pub cover_cache: CoverCache,
    pub soundcloud: Arc<SoundCloudClient>,
    pub sync_channel: SyncChannel,
    pub http_client: reqwest::Client,
    pub search_singleflight: resilience::Singleflight<String>,
    pub stream_singleflight: resilience::Singleflight<String>,
    pub upstream_breaker: resilience::CircuitBreaker,
}

#[tokio::main]
async fn main() {
    init_cookies_from_env();
    turso::init_turso();
    tokio::spawn(ensure_cookies_on_start());
    tokio::spawn(spotify_charts::start_spotify_charts_worker());
    tokio::spawn(async {
        handlers::stream::cleanup_orphaned_tmp_cache_files();
        handlers::stream::run_cache_lru_maintenance();
        handlers::background::cleanup_orphaned_bg_temp_files();
        handlers::background::enforce_backgrounds_lru_limit();
        handlers::cover::enforce_covers_lru_limit();
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            interval.tick().await;
            handlers::stream::cleanup_orphaned_tmp_cache_files();
            handlers::stream::run_cache_lru_maintenance();
            handlers::background::cleanup_orphaned_bg_temp_files();
            handlers::background::enforce_backgrounds_lru_limit();
            handlers::cover::enforce_covers_lru_limit();
        }
    });

    let soundcloud = SoundCloudClient::new();
    let (sync_channel, _) = tokio::sync::broadcast::channel::<String>(512);

    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .connect_timeout(std::time::Duration::from_secs(5))
        .pool_idle_timeout(std::time::Duration::from_secs(90))
        .pool_max_idle_per_host(20)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default();

    let pool = match init_db().await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("Failed to initialize database: {}", e);
            return;
        }
    };

    turso::sync_down_on_boot(&pool).await;

    let state = AppState {
        pool,
        login_attempts: Arc::new(Mutex::new(HashMap::new())),
        endpoint_rate_limits: Arc::new(Mutex::new(HashMap::new())),
        heavy_process_semaphore: Arc::new(tokio::sync::Semaphore::new(4)),
        stream_semaphore: Arc::new(tokio::sync::Semaphore::new(6)),
        stream_cache: Arc::new(Mutex::new(HashMap::new())),
        active_transcodes: Arc::new(Mutex::new(std::collections::HashSet::new())),
        lyrics_cache: Arc::new(Mutex::new(HashMap::new())),
        search_cache: Arc::new(Mutex::new(HashMap::new())),
        cover_cache: Arc::new(Mutex::new(HashMap::new())),
        soundcloud,
        sync_channel,
        http_client,
        search_singleflight: resilience::Singleflight::new(),
        stream_singleflight: resilience::Singleflight::new(),
        upstream_breaker: resilience::CircuitBreaker::new(4, std::time::Duration::from_secs(45)),
    };

    {
        let cleanup_state = state.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(900));
            loop {
                interval.tick().await;
                let now = Instant::now();
                if let Ok(mut g) = cleanup_state.stream_cache.lock() {
                    g.retain(|_, (_, at)| now.duration_since(*at) < std::time::Duration::from_secs(600));
                }
                if let Ok(mut g) = cleanup_state.search_cache.lock() {
                    g.retain(|_, (_, at)| now.duration_since(*at) < std::time::Duration::from_secs(3600));
                }
                if let Ok(mut g) = cleanup_state.cover_cache.lock() {
                    g.retain(|_, (_, _, at)| now.duration_since(*at) < std::time::Duration::from_secs(86400));
                }
                if let Ok(mut g) = cleanup_state.lyrics_cache.lock() {
                    g.retain(|_, (_, at)| now.duration_since(*at) < std::time::Duration::from_secs(86400));
                }
                if let Ok(mut g) = cleanup_state.login_attempts.lock() {
                    g.retain(|_, (_, at)| now.duration_since(*at) < std::time::Duration::from_secs(900));
                }
                if let Ok(mut g) = cleanup_state.endpoint_rate_limits.lock() {
                    g.retain(|_, (_, at)| now.duration_since(*at) < std::time::Duration::from_secs(900));
                }
            }
        });
    }

    let exposed_headers = [
        axum::http::header::CONTENT_LENGTH,
        axum::http::header::ACCEPT_RANGES,
        axum::http::header::CONTENT_RANGE,
        axum::http::HeaderName::from_static("x-audio-codec"),
        axum::http::HeaderName::from_static("x-audio-bitrate"),
        axum::http::HeaderName::from_static("x-audio-quality"),
    ];

    let allowed_methods = [
        axum::http::Method::GET,
        axum::http::Method::POST,
        axum::http::Method::PUT,
        axum::http::Method::DELETE,
        axum::http::Method::OPTIONS,
        axum::http::Method::HEAD,
        axum::http::Method::PATCH,
    ];

    let allowed_headers = [
        axum::http::header::AUTHORIZATION,
        axum::http::header::CONTENT_TYPE,
        axum::http::header::ACCEPT,
        axum::http::header::RANGE,
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderName::from_static("x-requested-with"),
    ];

    let env_origins: Option<Vec<axum::http::HeaderValue>> = std::env::var("ALLOWED_ORIGINS")
        .ok()
        .map(|s| {
            s.split(',')
                .filter_map(|v| v.trim().parse().ok())
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty());

    let cors = if let Some(allowed) = env_origins {
        CorsLayer::new()
            .allow_origin(allowed)
            .allow_credentials(true)
            .allow_methods(allowed_methods)
            .allow_headers(allowed_headers)
            .expose_headers(exposed_headers)
    } else {
        CorsLayer::new()
            .allow_origin(tower_http::cors::AllowOrigin::predicate(|origin, _| {
                let Ok(s) = origin.to_str() else {
                    return false;
                };
                let lower = s.trim_end_matches('/').to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "https://recro-player.ru"
                        | "https://www.recro-player.ru"
                        | "https://recro.site"
                        | "https://www.recro.site"
                        | "https://recro-player.vercel.app"
                        | "https://recro.onrender.com"
                        | "https://recro.80.87.202.157.sslip.io"
                        | "https://node-home.80.87.202.157.sslip.io"
                        | "https://80-87-202-157.sslip.io"
                        | "http://localhost:4200"
                        | "http://127.0.0.1:4200"
                        | "http://localhost:8085"
                        | "http://127.0.0.1:8085"
                        | "http://localhost"
                        | "https://localhost"
                        | "capacitor://localhost"
                ) {
                    return true;
                }
                lower.starts_with("https://recro-player-") && lower.ends_with(".vercel.app")
            }))
            .allow_credentials(true)
            .allow_methods(allowed_methods)
            .allow_headers(allowed_headers)
            .expose_headers(exposed_headers)
    };

    let static_dir_path = std::env::var("STATIC_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| {
            if std::path::Path::new("dist_frontend").exists() {
                std::path::PathBuf::from("dist_frontend")
            } else if std::path::Path::new("../dist_frontend").exists() {
                std::path::PathBuf::from("../dist_frontend")
            } else {
                std::path::PathBuf::from("/home/ren4ik7284/music-player/dist_frontend")
            }
        });

    let upload_routes = Router::new()
        .route("/api/background/upload", post(handlers::background::upload_background))
        .layer(RequestBodyLimitLayer::new(25 * 1024 * 1024));

    let api_routes = Router::new()
        .route("/api/health", get(health_check))
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(get_me))
        .route("/api/auth/profile", post(update_profile))
        .route("/api/auth/config", get(get_auth_config))
        .route("/api/auth/email/send-code", post(send_email_verification_code))
        .route("/api/auth/email/verify-code", post(verify_email_code))
        .route("/api/auth/password/forgot", post(forgot_password))
        .route("/api/auth/password/reset", post(reset_password))
        .route("/api/auth/google", post(google_login))
        .route("/api/sync", get(get_library).post(save_library))
        .route("/api/sync/events", get(handlers::library::sync_events))
        .route("/api/history", get(get_history).post(record_play).delete(clear_history))
        .route("/api/stats/wrapped", get(get_wrapped))
        .route("/api/cover", get(proxy_cover))
        .route("/api/resolve-media", get(handlers::cover::resolve_media))
        .route("/api/home", get(handlers::charts::get_home_explore))
        .route("/api/charts", get(handlers::charts::list_charts))
        .route("/api/charts/{id}", get(handlers::charts::get_chart_by_id))
        .route("/api/search", get(search_music))
        .route("/api/top-artists", get(get_top_artists))
        .route("/api/new-releases", get(handlers::search::get_new_releases))
        .route("/api/recommendations", get(get_recommendations))
        .route("/api/similar-tracks", get(get_similar_tracks))
        .route("/api/wave/discover", post(handlers::search::discover_wave))
        .route("/api/import/link", post(handlers::import::import_from_link))
        .route("/api/import/yandex", post(handlers::import::import_yandex_library))
        .route("/api/extract", get(extract_info))
        .route("/api/stream", get(stream_audio))
        .route("/api/lyrics", get(get_lyrics))
        .route("/api/track/meta", get(get_track_meta).post(save_track_meta))
        .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024));

    let mut app = api_routes
        .merge(upload_routes)
        .layer(axum::middleware::from_fn(security_headers_middleware))
        .layer(cors)
        .with_state(state);

    if static_dir_path.exists() {
        let index_file = static_dir_path.join("index.html");
        if index_file.exists() {
            println!("Serving static frontend from {}", static_dir_path.display());
            app = app.fallback_service(
                ServeDir::new(&static_dir_path).not_found_service(ServeFile::new(index_file)),
            );
        }
    }

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8085);

    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let ip: std::net::IpAddr = host.parse().unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED));
    let addr = SocketAddr::from((ip, port));
    println!("Server running on http://{}:{}", ip, port);

    handlers::charts::spawn_charts_background_refresher();

    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Failed to bind port {}: {}", port, e);
            return;
        }
    };

    if let Err(e) = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await {
        eprintln!("Server error: {}", e);
    }
}

async fn security_headers_middleware(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let is_https = request
        .headers()
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            v.split(',')
                .next()
                .map(|p| p.trim().eq_ignore_ascii_case("https"))
                .unwrap_or(false)
        })
        .unwrap_or_else(|| crate::config::is_cloud_env());
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        axum::http::header::HeaderName::from_static("x-content-type-options"),
        axum::http::HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        axum::http::header::HeaderName::from_static("x-frame-options"),
        axum::http::HeaderValue::from_static("DENY"),
    );
    headers.insert(
        axum::http::header::HeaderName::from_static("referrer-policy"),
        axum::http::HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        axum::http::header::HeaderName::from_static("permissions-policy"),
        axum::http::HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    headers.insert(
        axum::http::header::HeaderName::from_static("x-permitted-cross-domain-policies"),
        axum::http::HeaderValue::from_static("none"),
    );
    if !headers.contains_key(axum::http::header::CONTENT_SECURITY_POLICY) {
        let csp = if is_https {
            "default-src 'self'; script-src 'self' 'unsafe-inline' blob: https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; connect-src 'self' https: wss:; frame-src https://accounts.google.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests"
        } else {
            "default-src 'self'; script-src 'self' 'unsafe-inline' blob: https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https: http:; media-src 'self' blob: data: https: http:; connect-src 'self' https: http: ws: wss:; frame-src https://accounts.google.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
        };
        headers.insert(
            axum::http::header::CONTENT_SECURITY_POLICY,
            axum::http::HeaderValue::from_static(csp),
        );
    }
    if is_https {
        headers.insert(
            axum::http::header::STRICT_TRANSPORT_SECURITY,
            axum::http::HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
    response
}
