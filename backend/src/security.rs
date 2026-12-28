use axum::http::{HeaderMap, StatusCode};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy as RedirectPolicy;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_RATE_LIMIT_ENTRIES: usize = 10_000;

fn sanitize_log_field(raw: &str, max_len: usize) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(max_len)
        .collect::<String>()
}

/// Masks email addresses (`a***@g***.com`) or usernames (`al***`) for safe security logging.
pub fn mask_identifier(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "anonymous".to_string();
    }
    let clean = sanitize_log_field(trimmed, 128);
    if let Some((local, domain)) = clean.split_once('@') {
        let local_prefix: String = local.chars().take(1).collect();
        let masked_domain = if let Some((name, tld)) = domain.rsplit_once('.') {
            let dom_prefix: String = name.chars().take(1).collect();
            format!("{}***.{}", dom_prefix, sanitize_log_field(tld, 16))
        } else {
            "***".to_string()
        };
        format!("{}***@{}", local_prefix, masked_domain)
    } else {
        let prefix: String = clean.chars().take(2).collect();
        format!("{}***", prefix)
    }
}

/// Emits a structured single-line security event to stderr without exposing secrets or raw tokens.
pub fn log_security_event(event: &str, ip: &str, actor: &str, details: &str) {
    let ts = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let payload = serde_json::json!({
        "ts": ts,
        "level": "SECURITY",
        "event": sanitize_log_field(event, 64),
        "ip": sanitize_log_field(ip, 64),
        "actor": sanitize_log_field(actor, 64),
        "details": sanitize_log_field(details, 256),
    });
    eprintln!("[SECURITY] {}", payload);
}

/// Validates that a user-supplied URL uses a safe scheme (`https://`, `http://`, single-slash relative path,
/// or optionally raster base64 `data:image/*` — strictly rejecting `javascript:`, `vbscript:`, SVG data URIs,
/// protocol-relative `//`, whitespace, and control characters).
pub fn is_safe_media_url(raw: &str, allow_data_image: bool) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return false;
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return reqwest::Url::parse(trimmed).is_ok();
    }
    if lower.starts_with('/') && !lower.starts_with("//") && !lower.starts_with("/\\") {
        return true;
    }
    if allow_data_image {
        return lower.starts_with("data:image/png;base64,")
            || lower.starts_with("data:image/jpeg;base64,")
            || lower.starts_with("data:image/jpg;base64,")
            || lower.starts_with("data:image/webp;base64,")
            || lower.starts_with("data:image/gif;base64,");
    }
    false
}

pub fn is_private_or_restricted_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_restricted_ipv4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_restricted_ipv4(v4);
            }
            let seg = v6.segments();
            // Deprecated IPv4-compatible ::/96, ::, ::1
            if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0 {
                return true;
            }
            // NAT64 well-known prefix 64:ff9b::/96
            if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0 {
                let v4 = Ipv4Addr::new(
                    (seg[6] >> 8) as u8,
                    (seg[6] & 0xff) as u8,
                    (seg[7] >> 8) as u8,
                    (seg[7] & 0xff) as u8,
                );
                return is_restricted_ipv4(v4);
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || ((seg[0] & 0xfe00) == 0xfc00) // ULA fc00::/7
                || ((seg[0] & 0xffc0) == 0xfe80) // Link-local fe80::/10
                || (seg[0] == 0x2001 && seg[1] == 0x0db8) // Documentation 2001:db8::/32
        }
    }
}

fn is_restricted_ipv4(v4: Ipv4Addr) -> bool {
    let octets = v4.octets();
    let is_this_network = octets[0] == 0; // 0.0.0.0/8
    let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64; // 100.64.0.0/10
    let is_protocol_assign = octets[0] == 192 && octets[1] == 0 && octets[2] == 0; // 192.0.0.0/24
    let is_benchmark = octets[0] == 198 && (octets[1] & 0xfe) == 18; // 198.18.0.0/15
    let is_reserved = octets[0] >= 240; // 240.0.0.0/4 + broadcast

    v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
        || is_this_network
        || is_cgnat
        || is_protocol_assign
        || is_benchmark
        || is_reserved
}

fn is_blocked_hostname(host: &str) -> bool {
    let clean = host.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if clean.is_empty() {
        return true;
    }
    if clean == "localhost"
        || clean.ends_with(".localhost")
        || clean.ends_with(".local")
        || clean.ends_with(".internal")
        || clean.ends_with(".lan")
        || clean.ends_with(".home.arpa")
    {
        return true;
    }
    if let Ok(ip) = clean.parse::<IpAddr>() {
        return is_private_or_restricted_ip(ip);
    }
    false
}

/// Validates that a URL is HTTP(S) and resolves strictly to public IP addresses.
pub async fn check_url_ssrf(url_str: &str) -> Result<(), StatusCode> {
    let parsed_url = reqwest::Url::parse(url_str).map_err(|_| StatusCode::BAD_REQUEST)?;
    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !parsed_url.username().is_empty() || parsed_url.password().is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }

    let host = parsed_url.host_str().ok_or(StatusCode::BAD_REQUEST)?;
    if is_blocked_hostname(host) {
        log_security_event("ssrf_blocked_host", "internal", "outbound", &sanitize_log_field(host, 64));
        return Err(StatusCode::FORBIDDEN);
    }

    let clean_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        return if is_private_or_restricted_ip(ip) {
            log_security_event("ssrf_blocked_ip", "internal", "outbound", &ip.to_string());
            Err(StatusCode::FORBIDDEN)
        } else {
            Ok(())
        };
    }

    let port = parsed_url.port_or_known_default().unwrap_or(80);
    let lookup_addr = format!("{}:{}", clean_host, port);
    let addrs = tokio::net::lookup_host(&lookup_addr)
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;

    let mut resolved = false;
    for addr in addrs {
        resolved = true;
        if is_private_or_restricted_ip(addr.ip()) {
            log_security_event("ssrf_blocked_resolved_ip", "internal", "outbound", &addr.ip().to_string());
            return Err(StatusCode::FORBIDDEN);
        }
    }

    if !resolved {
        return Err(StatusCode::BAD_REQUEST);
    }

    Ok(())
}

/// Checks whether a URL's parsed host strictly matches or is a subdomain of one of the allowed domains.
pub fn is_allowed_host(url_str: &str, allowed_domains: &[&str]) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url_str) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    allowed_domains.iter().any(|&domain| {
        let d = domain.to_ascii_lowercase();
        host_lower == d || host_lower.ends_with(&format!(".{}", d))
    })
}

/// Custom DNS resolver that prevents DNS rebinding / redirect SSRF to private IPs at connect time.
#[derive(Debug, Default)]
pub struct SsrfSafeDnsResolver;

impl Resolve for SsrfSafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let host = name.as_str().to_string();
            if is_blocked_hostname(&host) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    format!("SSRF blocked host: {}", host),
                )) as Box<dyn std::error::Error + Send + Sync>);
            }

            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .collect();

            if addrs.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::AddrNotAvailable,
                    "No DNS addresses resolved",
                )) as Box<dyn std::error::Error + Send + Sync>);
            }

            for addr in &addrs {
                if is_private_or_restricted_ip(addr.ip()) {
                    return Err(Box::new(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        format!("SSRF blocked private/restricted IP: {}", addr.ip()),
                    )) as Box<dyn std::error::Error + Send + Sync>);
                }
            }

            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

/// Builds a redirect policy that rejects redirects to non-HTTP(S) schemes, userinfo URLs, or blocked hostnames.
pub fn ssrf_safe_redirect_policy(max_hops: usize) -> RedirectPolicy {
    RedirectPolicy::custom(move |attempt| {
        if attempt.previous().len() >= max_hops {
            return attempt.error("Too many redirects");
        }
        let url = attempt.url();
        if url.scheme() != "http" && url.scheme() != "https" {
            return attempt.error("Blocked redirect scheme");
        }
        if !url.username().is_empty() || url.password().is_some() {
            return attempt.error("Blocked redirect userinfo");
        }
        if let Some(host) = url.host_str() {
            if is_blocked_hostname(host) {
                return attempt.error("Blocked redirect target");
            }
        } else {
            return attempt.error("Missing redirect host");
        }
        attempt.follow()
    })
}

/// Convenience builder returning a reqwest Client with SSRF DNS enforcement and safe redirect policy.
pub fn build_ssrf_safe_client(timeout: Duration, max_redirects: usize, user_agent: Option<&str>) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .timeout(timeout)
        .dns_resolver(Arc::new(SsrfSafeDnsResolver))
        .redirect(ssrf_safe_redirect_policy(max_redirects));
    if let Some(ua) = user_agent {
        builder = builder.user_agent(ua);
    }
    builder.build().unwrap_or_else(|_| reqwest::Client::new())
}

pub fn get_client_ip(
    headers: &HeaderMap,
    socket_addr: Option<SocketAddr>,
) -> String {
    let trust_proxy = std::env::var("TRUST_PROXY")
        .map(|v| v == "true" || v == "1")
        .unwrap_or_else(|_| crate::config::is_cloud_env());

    if trust_proxy {
        // Parse X-Forwarded-For right-to-left: trusted proxies append on the right, attacker controls the left.
        let mut fallback_private_ip: Option<IpAddr> = None;
        if let Some(forwarded) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            let parsed_ips: Vec<IpAddr> = forwarded
                .split(',')
                .filter_map(|part| part.trim().parse::<IpAddr>().ok())
                .collect();
            if let Some(public_ip) = parsed_ips
                .iter()
                .rev()
                .find(|ip| !is_private_or_restricted_ip(**ip))
            {
                return public_ip.to_string();
            }
            fallback_private_ip = parsed_ips.last().copied();
        }
        // If X-Forwarded-For contained only loopback/private proxy hops (e.g. cloudflared -> Caddy),
        // prefer a public IP from X-Real-IP / CF-Connecting-IP before falling back to loopback.
        for hdr in ["x-real-ip", "cf-connecting-ip"] {
            if let Some(val) = headers.get(hdr).and_then(|v| v.to_str().ok()) {
                if let Ok(ip) = val.trim().parse::<IpAddr>() {
                    if !is_private_or_restricted_ip(ip) {
                        return ip.to_string();
                    }
                    if fallback_private_ip.is_none() {
                        fallback_private_ip = Some(ip);
                    }
                }
            }
        }
        if let Some(ip) = fallback_private_ip {
            return ip.to_string();
        }
    }

    if let Some(sa) = socket_addr {
        return sa.ip().to_string();
    }

    "127.0.0.1".to_string()
}

pub fn prune_rate_limit_map(
    map: &mut HashMap<String, (u32, Instant)>,
    now: Instant,
    window: Duration,
    max_entries: usize,
) {
    let sweep_threshold = (max_entries / 2).max(1);
    if map.len() >= sweep_threshold {
        map.retain(|_, (_, start)| now.duration_since(*start) <= window);
    }
    if map.len() >= max_entries {
        let mut oldest: Vec<(String, Instant)> = map
            .iter()
            .map(|(k, (_, start))| (k.clone(), *start))
            .collect();
        let remove_count = ((map.len() - max_entries) + (max_entries / 5).max(1)).min(oldest.len());
        if remove_count > 0 {
            let nth = remove_count - 1;
            oldest.select_nth_unstable_by_key(nth, |(_, start)| *start);
            for (k, _) in oldest.into_iter().take(remove_count) {
                map.remove(&k);
            }
        }
    }
}

pub fn check_rate_limit(
    rate_limits: &Arc<Mutex<HashMap<String, (u32, Instant)>>>,
    key: &str,
    max_requests: u32,
    window_secs: u64,
) -> Result<(), StatusCode> {
    let mut map = rate_limits.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    let window = Duration::from_secs(window_secs);

    if !map.contains_key(key) {
        prune_rate_limit_map(&mut map, now, window, MAX_RATE_LIMIT_ENTRIES);
    }

    let entry = map.entry(key.to_string()).or_insert((0, now));
    if now.duration_since(entry.1) > window {
        *entry = (1, now);
        Ok(())
    } else {
        entry.0 += 1;
        if entry.0 > max_requests {
            Err(StatusCode::TOO_MANY_REQUESTS)
        } else {
            Ok(())
        }
    }
}

/// Finds the byte range `(start, end)` in `haystack` matching `needle_lower` case-insensitively.
/// Byte offsets are derived strictly from `haystack.char_indices()` so multi-byte / Unicode
/// case-folding expansion (e.g. `İ` -> `i\u{307}`, `ß` -> `ss`) never mismatches byte slices.
pub fn find_case_insensitive_range(haystack: &str, needle_lower: &str) -> Option<(usize, usize)> {
    if needle_lower.is_empty() {
        return Some((0, 0));
    }
    for (start_byte, _) in haystack.char_indices() {
        let mut h_chars = haystack[start_byte..].char_indices();
        let mut n_iter = needle_lower.chars().peekable();
        let mut matched_end = None;
        let mut ok = true;

        while let Some(nc) = n_iter.next() {
            let Some((rel_idx, hc)) = h_chars.next() else {
                ok = false;
                break;
            };
            let mut hc_lower = hc.to_lowercase();
            let Some(first_lc) = hc_lower.next() else {
                ok = false;
                break;
            };
            if first_lc != nc {
                ok = false;
                break;
            }
            for extra_lc in hc_lower {
                if n_iter.peek() != Some(&extra_lc) {
                    ok = false;
                    break;
                }
                n_iter.next();
            }
            if !ok {
                break;
            }
            matched_end = Some(start_byte + rel_idx + hc.len_utf8());
        }

        if ok {
            if let Some(end_byte) = matched_end {
                if n_iter.peek().is_none() {
                    return Some((start_byte, end_byte));
                }
            }
        }
    }
    None
}

pub fn replace_case_insensitive(s: &str, needle_lower: &str, replacement: &str) -> String {
    let mut out = s.to_string();
    let mut search_from = 0usize;
    while search_from < out.len() {
        let Some((rel_start, rel_end)) = find_case_insensitive_range(&out[search_from..], needle_lower) else {
            break;
        };
        let abs_start = search_from + rel_start;
        let abs_end = search_from + rel_end;
        out.replace_range(abs_start..abs_end, replacement);
        search_from = abs_start + replacement.len();
    }
    out
}

pub fn truncate_before_case_insensitive(s: &str, markers_lower: &[&str]) -> String {
    let mut cut_at = s.len();
    for marker in markers_lower {
        if let Some((idx, _)) = find_case_insensitive_range(s, marker) {
            if idx < cut_at {
                cut_at = idx;
                break;
            }
        }
    }
    s[..cut_at].to_string()
}
