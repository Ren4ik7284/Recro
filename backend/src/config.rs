use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

pub const CLOUD_FALLBACK_URL: &str = "";

pub fn is_frankfurt() -> bool {
    std::fs::read_to_string("/etc/hostname")
        .map(|h| h.contains("recroz") || h.contains("Recroz") || h.contains("play2go"))
        .unwrap_or(false)
        || std::env::var("IS_FRANKFURT").map(|v| v == "1" || v == "true").unwrap_or(false)
}

pub fn is_cloud_env() -> bool {
    std::env::var("RAILWAY_PUBLIC_DOMAIN").is_ok()
        || std::env::var("RAILWAY_STATIC_URL").is_ok()
        || std::env::var("RAILWAY_ENVIRONMENT").is_ok()
        || std::env::var("RAILWAY_SERVICE_ID").is_ok()
        || std::env::var("RENDER").is_ok()
        || std::env::var("RENDER_SERVICE_ID").is_ok()
        || std::env::var("IS_RENDER").is_ok()
}

pub fn get_yt_dlp_cmd() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let local_path = format!("{}/.local/bin/yt-dlp", home);
    if Path::new(&local_path).exists() {
        local_path
    } else {
        "yt-dlp".to_string()
    }
}

pub fn init_cookies_from_env() {
    if let Ok(content) = std::env::var("YT_COOKIES") {
        let trimmed = content.trim();
        if !trimmed.is_empty() {
            let target = if Path::new("/data").exists() {
                "/data/cookies.txt"
            } else if Path::new("/app").exists() {
                "/app/cookies.txt"
            } else if Path::new("backend").exists() {
                "backend/cookies.txt"
            } else {
                "cookies.txt"
            };
            use std::io::Write;
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            if let Ok(mut file) = opts.open(target) {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(target, std::fs::Permissions::from_mode(0o600));
                }
                let _ = file.write_all(trimmed.as_bytes());
            }
        }
    }
}

pub fn get_cookies_path() -> Option<String> {
    if let Ok(env_path) = std::env::var("YT_COOKIES_PATH") {
        if Path::new(&env_path).exists() {
            return Some(env_path);
        }
    }
    if Path::new("/data/cookies.txt").exists() {
        return Some("/data/cookies.txt".to_string());
    }
    if Path::new("/app/cookies.txt").exists() {
        return Some("/app/cookies.txt".to_string());
    }
    if Path::new("cookies.txt").exists() {
        return Some("cookies.txt".to_string());
    }
    if Path::new("backend/cookies.txt").exists() {
        return Some("backend/cookies.txt".to_string());
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let candidates = [
        format!("{}/music-player/backend/cookies.txt", home),
        format!("{}/.config/yt-dlp/cookies.txt", home),
    ];
    for c in candidates {
        if Path::new(&c).exists() {
            return Some(c);
        }
    }
    None
}

pub fn has_chromium_profile() -> bool {
    let home = std::env::var("HOME").unwrap_or_default();
    Path::new(&format!("{}/.config/chromium", home)).exists()
        || Path::new(&format!("{}/.config/google-chrome", home)).exists()
}

pub fn apply_yt_dlp_common_args(cmd: &mut Command) {
    cmd.stdin(Stdio::null());
    cmd.stderr(Stdio::inherit());
    cmd.args([
        "--no-warnings",
    ]);
    if let Ok(proxy) = std::env::var("YOUTUBE_PROXY") {
        let p = proxy.trim();
        if !p.is_empty() {
            cmd.arg("--proxy").arg(p);
        }
    }
    if let Ok(env_cookies) = std::env::var("YT_COOKIES_PATH") {
        if Path::new(&env_cookies).exists() {
            cmd.arg("--cookies").arg(env_cookies);
            return;
        }
    }
    if let Some(cookies) = get_cookies_path() {
        cmd.arg("--cookies").arg(cookies);
    }
}

pub fn apply_yt_dlp_common_args_no_cookies(cmd: &mut Command) {
    cmd.stdin(Stdio::null());
    cmd.stderr(Stdio::inherit());
    cmd.args([
        "--no-warnings",
    ]);
    if let Ok(proxy) = std::env::var("YOUTUBE_PROXY") {
        let p = proxy.trim();
        if !p.is_empty() {
            cmd.arg("--proxy").arg(p);
        }
    }
}

pub async fn ensure_cookies_on_start() {
    if is_cloud_env() || !has_chromium_profile() {
        return;
    }
    if let Ok(env_cookies) = std::env::var("YT_COOKIES_PATH") {
        if let Ok(meta) = std::fs::metadata(env_cookies.trim()) {
            if meta.len() > 100 {
                return;
            }
        } else {
            // Explicit nonexistent/disabled cookie path configured — do not probe local browser
            return;
        }
    }
    if let Some(existing_path) = get_cookies_path() {
        if let Ok(meta) = std::fs::metadata(&existing_path) {
            if meta.len() > 100 {
                if let Ok(modified) = meta.modified() {
                    if modified.elapsed().map(|d| d.as_secs() < 86400).unwrap_or(false) {
                        return;
                    }
                }
            }
        }
    }

    let yt_cmd = get_yt_dlp_cmd();
    let cookies_path = get_cookies_path().unwrap_or_else(|| {
        let home = std::env::var("HOME").unwrap_or_default();
        format!("{}/music-player/backend/cookies.txt", home)
    });
    let mut cmd = Command::new(&yt_cmd);
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "--cookies",
            &cookies_path,
            "--cookies-from-browser",
            "chromium",
            "--playlist-items",
            "0",
            "--skip-download",
            "https://www.youtube.com/watch?v=3YZ5yuDByQg",
        ]);
    if let Ok(mut child) = cmd.spawn() {
        if tokio::time::timeout(std::time::Duration::from_secs(12), child.wait())
            .await
            .is_err()
        {
            let _ = child.kill().await;
        }
    }
}

pub fn get_base_url() -> String {
    if let Ok(url) = std::env::var("BASE_URL") {
        let trimmed = url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(url) = std::env::var("RENDER_EXTERNAL_URL") {
        let trimmed = url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(domain) = std::env::var("RAILWAY_PUBLIC_DOMAIN") {
        let trimmed = domain.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return format!("https://{}", trimmed);
        }
    }
    "".to_string()
}
