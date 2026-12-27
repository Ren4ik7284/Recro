mod queries;
mod sync;

pub use queries::{
    query_session_by_token, query_user_by_google_or_email, query_user_by_id,
    query_user_for_login, query_user_id_by_email, query_user_id_by_username,
};
pub use sync::{sync_catalog_tracks, sync_down_on_boot, sync_down_user};

use sqlx::Row;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;


pub(super) static TURSO_CONFIG: OnceLock<TursoConfig> = OnceLock::new();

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
pub(super) struct Stmt {
    pub(super) sql: String,
    pub(super) args: Vec<TursoValue>,
}

#[derive(Serialize)]
pub(super) struct RequestItem {
    #[serde(rename = "type")]
    pub(super) req_type: &'static str,
    pub(super) stmt: Stmt,
}

#[derive(Serialize)]
pub(super) struct PipelineBody {
    pub(super) requests: Vec<RequestItem>,
}

#[derive(Deserialize)]
pub(super) struct RawCell {
    #[serde(rename = "type")]
    pub(super) val_type: String,
    pub(super) value: Option<serde_json::Value>,
}

#[derive(Deserialize)]
pub(super) struct RawQueryResult {
    pub(super) rows: Option<Vec<Vec<RawCell>>>,
}

#[derive(Deserialize)]
#[allow(dead_code)]
pub(super) struct RawResponseWrapper {
    #[serde(rename = "type")]
    pub(super) resp_type: String,
    pub(super) result: Option<RawQueryResult>,
}

#[derive(Deserialize)]
#[allow(dead_code)]
pub(super) struct PipelineResultItem {
    #[serde(rename = "type")]
    pub(super) status: String,
    pub(super) response: Option<RawResponseWrapper>,
}

#[derive(Deserialize)]
pub(super) struct PipelineResponseBody {
    pub(super) results: Option<Vec<PipelineResultItem>>,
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

