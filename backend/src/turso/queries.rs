use sqlx::Row;

use super::*;

pub(super) fn cell_as_str(cell: &RawCell) -> Option<String> {
    if cell.val_type == "null" {
        return None;
    }
    match &cell.value {
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        Some(v) => Some(v.to_string()),
        None => None,
    }
}

pub(super) fn cell_as_i64(cell: &RawCell) -> Option<i64> {
    if cell.val_type == "null" {
        return None;
    }
    match &cell.value {
        Some(serde_json::Value::Number(n)) => n.as_i64(),
        Some(serde_json::Value::String(s)) => s.parse::<i64>().ok(),
        _ => None,
    }
}

pub(super) fn cell_as_f64(cell: &RawCell) -> Option<f64> {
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

