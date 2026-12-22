use axum::{
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use crate::auth::authenticate_request;
use crate::security::{check_rate_limit, get_client_ip, replace_case_insensitive, truncate_before_case_insensitive};
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct LyricsQuery {
    pub title: String,
    pub artist: Option<String>,
    #[allow(dead_code)]
    pub duration: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricsResponse {
    pub synced: bool,
    pub lyrics: String,
    pub source: String,
    pub track_name: Option<String>,
    pub artist_name: Option<String>,
    pub duration: Option<f64>,
}

pub type LyricsCache = Arc<Mutex<HashMap<String, (LyricsResponse, Instant)>>>;

pub fn clean_title(title: &str) -> String {
    let mut s = title.to_string();
    while let Some(open) = s.find('[') {
        if let Some(close) = s[open..].find(']') {
            s.replace_range(open..=open + close, " ");
        } else {
            break;
        }
    }
    while let Some(open) = s.find('(') {
        if let Some(close) = s[open..].find(')') {
            s.replace_range(open..=open + close, " ");
        } else {
            break;
        }
    }
    while let Some(open) = s.find('{') {
        if let Some(close) = s[open..].find('}') {
            s.replace_range(open..=open + close, " ");
        } else {
            break;
        }
    }
    if let Some(pipe) = s.find('|') {
        s.truncate(pipe);
    }
    let noise = [
        "official music video", "official video", "official audio", "official",
        "lyric video", "lyrics", "visualizer", "audio", "clip officiel",
        "remastered", "4k", "hd", "hq", "live", "full album", "премьера клипа",
        "премьера песни", "клип", "новинка", "хит", "slowed + reverb", "slowed & reverb",
        "slowed reverb", "slowed", "reverb", "speed up", "sped up", "bass boosted",
    ];
    for word in noise {
        s = replace_case_insensitive(&s, word, " ");
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn clean_artist(artist: &str) -> String {
    let mut s = artist.to_string();
    let noise = ["topic", "vevo", "records", "music", "official", "channel", "label"];
    for word in noise {
        s = replace_case_insensitive(&s, word, " ");
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn extract_primary_artist(artist: &str) -> String {
    let feat_markers = [
        " feat. ", " feat ", " ft. ", " ft ", " featuring ",
        " with ", " при уч. ", " при уч ", " с участием ",
        " & ", " and ", " x ", " х ", " / ", ", ", ",",
    ];
    let s = truncate_before_case_insensitive(artist, &feat_markers);
    clean_artist(&s)
}

fn normalize_for_comparison(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn get_artist_aliases(artist: &str) -> Vec<String> {
    let lower = artist.to_lowercase();
    let norm = normalize_for_comparison(&lower);
    let mut aliases = Vec::new();
    let pairs = [
        ("капсайз", "cupsize"),
        ("мадкид", "madk1d"),
        ("лилкидд", "lil kidd"),
        ("лилкид", "lil kid"),
        ("лил кидд", "lil kidd"),
        ("лил кид", "lil kid"),
        ("бугши", "boogshi"),
        ("сквор", "sqwore"),
        ("айвикрафт", "ivycraft"),
        ("унки", "unki"),
        ("виллиан", "villian"),
        ("травма", "travma"),
        ("майот", "mayot"),
        ("сода лав", "soda luv"),
        ("платина", "platina"),
        ("оджи буда", "og buda"),
        ("буда", "og buda"),
        ("бульвар депо", "boulevard depo"),
        ("маркул", "markul"),
        ("салуки", "saluki"),
        ("джизус", "jizus"),
        ("дора", "dora"),
        ("инстасамка", "instasamka"),
        ("три дня дождя", "tri dnya dozhdya"),
        ("три дня дождя", "three days of rain"),
        ("полматери", "polmateri"),
        ("дайте танк", "dayte tank"),
        ("дайте танк", "daite tank"),
        ("пошлая молли", "poshlaya molly"),
        ("кишлак", "kishlak"),
        ("алена швец", "alyona shvets"),
        ("алёна швец", "alyona shvets"),
        ("слава кпсс", "slava kpss"),
        ("серебро", "serebro"),
        ("федук", "feduk"),
        ("тима белорусских", "tima belorusskih"),
        ("монеточка", "monetochka"),
        ("гречка", "grechka"),
        ("эндшпиль", "endspiel"),
        ("эндшпиль", "andy panda"),
        ("скриптонит", "scriptonite"),
        ("баста", "basta"),
        ("кино", "kino"),
        ("оксимирон", "oxxxymiron"),
        ("макс корж", "max korzh"),
        ("моргенштерн", "morgenshtern"),
        ("лсп", "lsp"),
        ("хаски", "husky"),
        ("би 2", "bi 2"),
        ("би-2", "bi-2"),
        ("король и шут", "korol i shut"),
        ("земфира", "zemfira"),
        ("миджи", "miyagi"),
        ("мияги", "miyagi"),
        ("автоспорт", "avtosport"),
        ("кудокуши", "kudokushi"),
        ("цынипал", "cynipal"),
        ("цинипал", "cynipal"),
        ("нексюша", "nexyusha"),
        ("серега пират", "serega pirat"),
        ("шарлот", "sharlot"),
    ];

    for (ru, en) in pairs {
        if (norm.contains(ru) || norm == ru) && !norm.contains(en) {
            aliases.push(en.to_string());
        } else if (norm.contains(en) || norm == en) && !norm.contains(ru) {
            aliases.push(ru.to_string());
        }
    }
    aliases
}

fn check_translit_artist_match(exp: &str, cand: &str) -> bool {
    let pairs = [
        ("эндшпиль", "endspiel"),
        ("эндшпиль", "andy panda"),
        ("скриптонит", "scriptonite"),
        ("баста", "basta"),
        ("кино", "kino"),
        ("оксимирон", "oxxxymiron"),
        ("макс корж", "max korzh"),
        ("моргенштерн", "morgenshtern"),
        ("лсп", "lsp"),
        ("хаски", "husky"),
        ("би 2", "bi 2"),
        ("би-2", "bi-2"),
        ("король и шут", "korol i shut"),
        ("земфира", "zemfira"),
        ("миджи", "miyagi"),
        ("мияги", "miyagi"),
        ("капсайз", "cupsize"),
        ("мадкид", "madk1d"),
        ("лилкидд", "lil kidd"),
        ("лилкид", "lil kid"),
        ("лил кидд", "lil kidd"),
        ("лил кид", "lil kid"),
        ("бугши", "boogshi"),
        ("сквор", "sqwore"),
        ("айвикрафт", "ivycraft"),
        ("унки", "unki"),
        ("виллиан", "villian"),
        ("травма", "travma"),
        ("майот", "mayot"),
        ("сода лав", "soda luv"),
        ("платина", "platina"),
        ("оджи буда", "og buda"),
        ("буда", "og buda"),
        ("бульвар депо", "boulevard depo"),
        ("маркул", "markul"),
        ("салуки", "saluki"),
        ("джизус", "jizus"),
        ("дора", "dora"),
        ("инстасамка", "instasamka"),
        ("три дня дождя", "tri dnya dozhdya"),
        ("три дня дождя", "three days of rain"),
        ("полматери", "polmateri"),
        ("дайте танк", "dayte tank"),
        ("дайте танк", "daite tank"),
        ("пошлая молли", "poshlaya molly"),
        ("кишлак", "kishlak"),
        ("алена швец", "alyona shvets"),
        ("алёна швец", "alyona shvets"),
        ("слава кпсс", "slava kpss"),
        ("серебро", "serebro"),
        ("федук", "feduk"),
        ("тима белорусских", "tima belorusskih"),
        ("монеточка", "monetochka"),
        ("гречка", "grechka"),
        ("автоспорт", "avtosport"),
        ("кудокуши", "kudokushi"),
        ("цынипал", "cynipal"),
        ("цинипал", "cynipal"),
        ("нексюша", "nexyusha"),
        ("серега пират", "serega pirat"),
        ("шарлот", "sharlot"),
    ];
    for (ru, en) in pairs {
        if (exp.contains(ru) && cand.contains(en)) || (exp.contains(en) && cand.contains(ru)) {
            return true;
        }
    }
    false
}

fn is_noise_word(w: &str) -> bool {
    matches!(
        w,
        "official" | "video" | "audio" | "remastered" | "remaster" | "hd" | "4k"
        | "visualizer" | "clip" | "slowed" | "reverb" | "speed" | "up" | "sped"
        | "live" | "edit" | "version" | "acoustic" | "cover" | "instrumental"
        | "prod" | "feat" | "ft" | "lyrics" | "lyric" | "mix" | "original" | "extended"
        | "клип" | "новинка" | "песня" | "трек" | "хит"
    )
}

fn calc_match_score(
    exp_title: &str,
    exp_artist: &str,
    exp_dur: Option<f64>,
    cand_title: &str,
    cand_artist: &str,
    cand_dur: Option<f64>,
    has_synced: bool,
) -> f64 {
    let exp_t = normalize_for_comparison(exp_title);
    let exp_a = normalize_for_comparison(exp_artist);
    let cand_t = normalize_for_comparison(cand_title);
    let cand_a = normalize_for_comparison(cand_artist);

    if exp_t.is_empty() || cand_t.is_empty() {
        return 0.0;
    }

    // 1. Duration check: generous tolerance with progressive penalty, bonus for close match
    let mut dur_penalty = 0.0;
    let mut dur_bonus = 0.0;
    if let (Some(ed), Some(cd)) = (exp_dur, cand_dur) {
        if ed > 20.0 && cd > 20.0 {
            let diff = (ed - cd).abs();
            if diff <= 2.5 {
                dur_bonus = 25.0; // Near-identical audio cut / mastering
            } else if diff <= 6.0 {
                dur_bonus = 15.0;
            } else if diff <= 12.0 {
                dur_bonus = 5.0;
            }
            if diff > 60.0 {
                dur_penalty = (diff - 60.0) * 1.5;
            } else if diff > 15.0 {
                dur_penalty = (diff - 15.0) * 0.8;
            }
        }
    }

    // 2. Title matching
    let is_swapped = (!exp_a.is_empty() && (cand_t.contains(&exp_a) || exp_a.contains(&cand_t)))
        && (cand_a.contains(&exp_t) || exp_t.contains(&cand_a));

    let exp_words: Vec<&str> = exp_t.split_whitespace().filter(|w| w.len() >= 2).collect();
    let cand_words: Vec<&str> = cand_t.split_whitespace().filter(|w| w.len() >= 2).collect();
    let exp_a_words: Vec<&str> = exp_a.split_whitespace().filter(|w| w.len() >= 2).collect();

    let title_ratio: f64;
    let title_score = if exp_t == cand_t || is_swapped {
        title_ratio = 1.0;
        50.0
    } else if exp_words.len() == 1 {
        let target_word = exp_words[0];
        let contains_target = cand_words.iter().any(|cw| *cw == target_word || cw.contains(target_word) || target_word.contains(*cw));
        if contains_target {
            let extra_non_noise = cand_words.iter().filter(|w| **w != target_word && !is_noise_word(w) && !exp_a_words.contains(w)).count();
            title_ratio = 1.0 / (1.0 + extra_non_noise as f64 * 0.25);
            (45.0 - extra_non_noise as f64 * 4.0).max(25.0)
        } else {
            return 0.0;
        }
    } else {
        let mut matched_words = 0;
        for ew in &exp_words {
            if cand_words.iter().any(|cw| cw == ew || cw.contains(ew) || ew.contains(cw)) {
                matched_words += 1;
            }
        }
        title_ratio = matched_words as f64 / exp_words.len().max(1) as f64;
        if title_ratio < 0.40 {
            return 0.0;
        }
        title_ratio * 45.0
    };

    // 3. Artist matching
    let mut artist_matched = false;
    let mut artist_score = 0.0;

    if is_swapped {
        artist_matched = true;
        artist_score = 30.0;
    } else if !exp_a.is_empty() && !cand_a.is_empty() {
        if exp_a == cand_a || cand_a.contains(&exp_a) || exp_a.contains(&cand_a) {
            artist_matched = true;
            artist_score = 30.0;
        } else if check_translit_artist_match(&exp_a, &cand_a) {
            artist_matched = true;
            artist_score = 30.0;
        } else {
            let cand_a_words: Vec<&str> = cand_a.split_whitespace().filter(|w| w.len() >= 2).collect();
            let mut matched_a = 0;
            for ew in &exp_a_words {
                if cand_a_words.iter().any(|cw| cw.contains(ew) || ew.contains(cw)) {
                    matched_a += 1;
                }
            }
            if matched_a > 0 {
                artist_matched = true;
                artist_score = 25.0 * (matched_a as f64 / exp_a_words.len().max(1) as f64);
            }
        }
    } else if exp_a.is_empty() {
        artist_matched = true;
        artist_score = 15.0;
    }

    if !artist_matched {
        // If 1-word title, artist match is strictly required to avoid mixing up distinct songs
        if exp_words.len() <= 1 {
            return 0.0;
        }
        // If multi-word title has high match (>= 70% or exact), allow candidate with lower artist score
        // (e.g. YouTube uploader channel name often differs from actual metadata artist)
        if title_ratio >= 0.70 {
            artist_score = 10.0;
        } else {
            return 0.0;
        }
    }

    let synced_bonus = if has_synced { 20.0 } else { 0.0 };

    (artist_score + title_score + synced_bonus + dur_bonus - dur_penalty).max(0.0)
}

async fn fetch_lrclib(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
    duration: Option<f64>,
) -> Option<LyricsResponse> {
    let primary_a = extract_primary_artist(artist);
    let mut search_artists = Vec::new();
    if !primary_a.is_empty() {
        search_artists.push(primary_a.clone());
        for alias in get_artist_aliases(&primary_a) {
            if !search_artists.contains(&alias) {
                search_artists.push(alias);
            }
        }
    }
    if !artist.is_empty() && !search_artists.contains(&artist.to_string()) {
        search_artists.push(artist.to_string());
        for alias in get_artist_aliases(artist) {
            if !search_artists.contains(&alias) {
                search_artists.push(alias);
            }
        }
    }

    let mut queries = Vec::new();
    for sa in &search_artists {
        if let Some(dur) = duration {
            if dur > 20.0 {
                queries.push(format!("track_name={}&artist_name={}&duration={}", urlencoding::encode(title), urlencoding::encode(sa), dur.round() as u64));
            }
        }
        queries.push(format!("track_name={}&artist_name={}", urlencoding::encode(title), urlencoding::encode(sa)));
        queries.push(format!("q={}", urlencoding::encode(&format!("{} {}", sa, title))));
    }
    if search_artists.is_empty() {
        queries.push(format!("q={}", urlencoding::encode(title)));
    }

    let mut best_synced: Option<(f64, LyricsResponse)> = None;
    let mut best_plain: Option<(f64, LyricsResponse)> = None;

    for q in queries {
        let is_search = q.starts_with("q=");
        let url = if is_search {
            format!("https://lrclib.net/api/search?{}", q)
        } else {
            format!("https://lrclib.net/api/get?{}", q)
        };

        let req = client
            .get(&url)
            .header("User-Agent", "RecroPlayer/1.0 (https://github.com/Ren4ik7284/Recro)")
            .timeout(std::time::Duration::from_millis(3000));
        if let Ok(res) = req.send().await {
            let status = res.status();
            if status.as_u16() == 429 || status.as_u16() == 503 {
                // Rate limited / overloaded by Cloudflare: break early to fall back to NetEase/Kugou
                break;
            }
            if status.is_success() {
                if is_search {
                    if let Ok(items) = res.json::<Vec<serde_json::Value>>().await {
                        for it in items {
                            let cand_title = it["trackName"].as_str().unwrap_or("");
                            let cand_artist = it["artistName"].as_str().unwrap_or("");
                            let cand_dur = it["duration"].as_f64();
                            let synced = it["syncedLyrics"].as_str().unwrap_or("").trim();
                            let plain = it["plainLyrics"].as_str().unwrap_or("").trim();
                            let has_synced = !synced.is_empty();

                            let score = calc_match_score(title, artist, duration, cand_title, cand_artist, cand_dur, has_synced);
                            if score >= 55.0 && has_synced {
                                if best_synced.as_ref().map_or(true, |(best_s, _)| score > *best_s) {
                                    best_synced = Some((
                                        score,
                                        LyricsResponse {
                                            synced: true,
                                            lyrics: synced.to_string(),
                                            source: "lrclib".to_string(),
                                            track_name: Some(cand_title.to_string()),
                                            artist_name: Some(cand_artist.to_string()),
                                            duration: cand_dur,
                                        },
                                    ));
                                }
                            } else if score >= 55.0 && !plain.is_empty() && best_synced.is_none() {
                                if best_plain.as_ref().map_or(true, |(best_s, _)| score > *best_s) {
                                    best_plain = Some((
                                        score,
                                        LyricsResponse {
                                            synced: false,
                                            lyrics: plain.to_string(),
                                            source: "lrclib".to_string(),
                                            track_name: Some(cand_title.to_string()),
                                            artist_name: Some(cand_artist.to_string()),
                                            duration: cand_dur,
                                        },
                                    ));
                                }
                            }
                        }
                    }
                } else if let Ok(it) = res.json::<serde_json::Value>().await {
                    let cand_title = it["trackName"].as_str().unwrap_or("");
                    let cand_artist = it["artistName"].as_str().unwrap_or("");
                    let cand_dur = it["duration"].as_f64();
                    let synced = it["syncedLyrics"].as_str().unwrap_or("").trim();
                    let plain = it["plainLyrics"].as_str().unwrap_or("").trim();
                    let has_synced = !synced.is_empty();

                    let score = calc_match_score(title, artist, duration, cand_title, cand_artist, cand_dur, has_synced);
                    if score >= 55.0 && has_synced {
                        return Some(LyricsResponse {
                            synced: true,
                            lyrics: synced.to_string(),
                            source: "lrclib".to_string(),
                            track_name: Some(cand_title.to_string()),
                            artist_name: Some(cand_artist.to_string()),
                            duration: cand_dur,
                        });
                    } else if score >= 55.0 && !plain.is_empty() && best_plain.is_none() {
                        best_plain = Some((
                            score,
                            LyricsResponse {
                                synced: false,
                                lyrics: plain.to_string(),
                                source: "lrclib".to_string(),
                                track_name: Some(cand_title.to_string()),
                                artist_name: Some(cand_artist.to_string()),
                                duration: cand_dur,
                            },
                        ));
                    }
                }
            }
        }
        if let Some((score, resp)) = &best_synced {
            if *score >= 65.0 {
                return Some(resp.clone());
            }
        }
    }

    best_synced.map(|(_, resp)| resp).or_else(|| best_plain.map(|(_, resp)| resp))
}

async fn fetch_kugou(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
    duration: Option<f64>,
) -> Option<LyricsResponse> {
    let primary_a = extract_primary_artist(artist);
    let mut search_artists = Vec::new();
    if !primary_a.is_empty() {
        search_artists.push(primary_a.clone());
        for alias in get_artist_aliases(&primary_a) {
            if !search_artists.contains(&alias) {
                search_artists.push(alias);
            }
        }
    }
    if !artist.is_empty() && !search_artists.contains(&artist.to_string()) {
        search_artists.push(artist.to_string());
    }

    let mut queries = Vec::new();
    for sa in &search_artists {
        queries.push(format!("{} {}", sa, title));
    }
    if search_artists.is_empty() {
        queries.push(title.to_string());
    }

    for query in queries {
        let search_url = format!(
            "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword={}&page=1&pagesize=5",
            urlencoding::encode(&query)
        );

        let res = match client
            .get(&search_url)
            .header("User-Agent", "Mozilla/5.0")
            .timeout(std::time::Duration::from_millis(3000))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => continue,
        };

        let json: serde_json::Value = match res.json().await {
            Ok(j) => j,
            Err(_) => continue,
        };
        let songs = match json["data"]["info"].as_array() {
            Some(s) if !s.is_empty() => s,
            _ => continue,
        };

        for song in songs {
            let cand_title = song["songname"].as_str().unwrap_or("");
            let cand_artist = song["singername"].as_str().unwrap_or("");
            let cand_dur = song["duration"].as_f64();

            let score = calc_match_score(title, artist, duration, cand_title, cand_artist, cand_dur, true);
            if score < 50.0 {
                continue;
            }

            let hash = match song["hash"].as_str() {
                Some(h) if !h.is_empty() => h,
                _ => continue,
            };

            let lrc_search = format!(
                "http://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash={}",
                hash
            );
            let cand_res = match client
                .get(&lrc_search)
                .timeout(std::time::Duration::from_millis(2500))
                .send()
                .await
            {
                Ok(r) => r,
                Err(_) => continue,
            };

            let cand_json: serde_json::Value = match cand_res.json().await {
                Ok(j) => j,
                Err(_) => continue,
            };
            let candidates = match cand_json["candidates"].as_array() {
                Some(c) if !c.is_empty() => c,
                _ => continue,
            };

            for cand in candidates {
                let id = match cand["id"].as_str() {
                    Some(i) => i.to_string(),
                    None => match cand["id"].as_i64() {
                        Some(num) => num.to_string(),
                        None => continue,
                    },
                };
                let accesskey = match cand["accesskey"].as_str() {
                    Some(k) if k.len() >= 20 => k,
                    _ => continue,
                };

                let dl_url = format!(
                    "http://lyrics.kugou.com/download?ver=1&client=pc&id={}&accesskey={}&fmt=lrc&charset=utf8",
                    id, accesskey
                );

                let dl_res = client
                    .get(&dl_url)
                    .timeout(std::time::Duration::from_millis(2500))
                    .send()
                    .await
                    .ok();

                if let Some(dl) = dl_res {
                    if let Ok(dl_json) = dl.json::<serde_json::Value>().await {
                        if let Some(b64) = dl_json["content"].as_str() {
                            if let Ok(bytes) = base64_decode(b64) {
                                if let Ok(text) = String::from_utf8(bytes) {
                                    if text.contains('[') && text.contains(']') {
                                        return Some(LyricsResponse {
                                            synced: true,
                                            lyrics: text,
                                            source: "kugou".to_string(),
                                            track_name: Some(cand_title.to_string()),
                                            artist_name: Some(cand_artist.to_string()),
                                            duration: cand_dur,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

fn base64_decode(input: &str) -> Result<Vec<u8>, ()> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut map = [255u8; 256];
    for (i, &b) in TABLE.iter().enumerate() {
        map[b as usize] = i as u8;
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0;
    for &b in bytes {
        if b == b'=' || b == b'\r' || b == b'\n' || b == b' ' {
            continue;
        }
        let val = map[b as usize];
        if val == 255 {
            continue;
        }
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

async fn fetch_deezer_metadata(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Option<(String, String, f64)> {
    let query = if !artist.is_empty() {
        format!("{} {}", artist, title)
    } else {
        title.to_string()
    };

    let url = format!(
        "https://api.deezer.com/search?q={}&limit=5",
        urlencoding::encode(&query)
    );

    let res = client
        .get(&url)
        .header("User-Agent", "Mozilla/5.0")
        .timeout(std::time::Duration::from_millis(2500))
        .send()
        .await
        .ok()?;

    let json: serde_json::Value = res.json().await.ok()?;
    let items = json["data"].as_array()?;

    let norm_exp_a = normalize_for_comparison(artist);
    let norm_exp_t = normalize_for_comparison(title);

    for item in items {
        let d_title = item["title"].as_str().unwrap_or("").trim();
        let d_artist = item["artist"]["name"].as_str().unwrap_or("").trim();
        let d_dur = item["duration"].as_f64().unwrap_or(0.0);

        if d_title.is_empty() || d_artist.is_empty() {
            continue;
        }

        let norm_d_a = normalize_for_comparison(d_artist);
        let norm_d_t = normalize_for_comparison(d_title);

        // Строгая проверка артиста, если он был задан
        if !norm_exp_a.is_empty() {
            let artist_matches = norm_d_a == norm_exp_a
                || norm_d_a.contains(&norm_exp_a)
                || norm_exp_a.contains(&norm_d_a)
                || check_translit_artist_match(&norm_exp_a, &norm_d_a);
            if !artist_matches {
                continue;
            }
        }

        // Проверка однословного названия: не брать коллаборации и ремиксы чужих артистов
        let exp_words: Vec<&str> = norm_exp_t.split_whitespace().collect();
        let d_words: Vec<&str> = norm_d_t.split_whitespace().collect();
        if exp_words.len() == 1 {
            let target_word = exp_words[0];
            let contains_target = d_words.iter().any(|w| *w == target_word || w.contains(target_word) || target_word.contains(*w));
            if !contains_target {
                continue;
            }
        }

        return Some((d_title.to_string(), d_artist.to_string(), d_dur));
    }

    None
}

async fn fetch_netease(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
    duration: Option<f64>,
) -> Option<LyricsResponse> {
    let primary_a = extract_primary_artist(artist);
    let mut search_artists = Vec::new();
    if !primary_a.is_empty() {
        search_artists.push(primary_a.clone());
        for alias in get_artist_aliases(&primary_a) {
            if !search_artists.contains(&alias) {
                search_artists.push(alias);
            }
        }
    }
    if !artist.is_empty() && !search_artists.contains(&artist.to_string()) {
        search_artists.push(artist.to_string());
    }

    let mut queries = Vec::new();
    for sa in &search_artists {
        queries.push(format!("{} {}", sa, title));
    }
    if search_artists.is_empty() {
        queries.push(title.to_string());
    }

    for query in queries {
        let search_url = format!(
            "https://music.163.com/api/search/get?s={}&type=1&limit=5",
            urlencoding::encode(&query)
        );

        let res = client
            .get(&search_url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
            .header("Referer", "https://music.163.com")
            .timeout(std::time::Duration::from_millis(2500))
            .send()
            .await
            .ok();

        let res = match res {
            Some(r) => r,
            None => continue,
        };

        let json: serde_json::Value = match res.json().await {
            Ok(j) => j,
            Err(_) => continue,
        };
        let songs = match json["result"]["songs"].as_array() {
            Some(s) if !s.is_empty() => s,
            _ => continue,
        };

        for song in songs {
            let cand_id = match song["id"].as_i64() {
                Some(id) => id,
                None => continue,
            };
            let cand_title = song["name"].as_str().unwrap_or("");
            let cand_artists_vec: Vec<&str> = song["artists"]
                .as_array()
                .map(|arr| arr.iter().filter_map(|a| a["name"].as_str()).collect())
                .unwrap_or_default();
            let cand_artists_joined = cand_artists_vec.join(" / ");
            let cand_artist = if !cand_artists_joined.is_empty() {
                &cand_artists_joined
            } else {
                song["artists"]
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|a| a["name"].as_str())
                    .unwrap_or("")
            };
            let cand_dur = song["duration"].as_f64().map(|ms| ms / 1000.0);

            let score = calc_match_score(title, artist, duration, cand_title, cand_artist, cand_dur, true);
            if score < 45.0 {
                continue;
            }

            let lrc_url = format!(
                "https://music.163.com/api/song/lyric?os=pc&id={}&lv=-1&kv=-1&tv=-1",
                cand_id
            );
            let lrc_res = client
                .get(&lrc_url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
                .header("Referer", "https://music.163.com")
                .timeout(std::time::Duration::from_millis(2500))
                .send()
                .await
                .ok();

            if let Some(resp) = lrc_res {
                if let Ok(lrc_json) = resp.json::<serde_json::Value>().await {
                    let raw_lrc = lrc_json["lrc"]["lyric"].as_str().unwrap_or("").trim();

                    if raw_lrc.contains('[') && raw_lrc.contains(']') && raw_lrc.len() > 30 {
                        return Some(LyricsResponse {
                            synced: true,
                            lyrics: raw_lrc.to_string(),
                            source: "netease".to_string(),
                            track_name: Some(cand_title.to_string()),
                            artist_name: Some(cand_artist.to_string()),
                            duration: cand_dur,
                        });
                    }
                }
            }
        }
    }

    None
}

fn decode_html_entities(input: &str) -> String {
    let s = input
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#x27;", "'")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&");

    let mut res = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' && chars.peek() == Some(&'#') {
            chars.next(); // consume '#'
            let is_hex = chars.peek() == Some(&'x') || chars.peek() == Some(&'X');
            if is_hex {
                chars.next();
            }
            let mut num_str = String::new();
            while let Some(&nc) = chars.peek() {
                if (is_hex && nc.is_ascii_hexdigit()) || (!is_hex && nc.is_ascii_digit()) {
                    num_str.push(nc);
                    chars.next();
                } else {
                    break;
                }
            }
            if chars.peek() == Some(&';') {
                chars.next();
            }
            let parsed_char = if is_hex {
                u32::from_str_radix(&num_str, 16).ok().and_then(char::from_u32)
            } else {
                num_str.parse::<u32>().ok().and_then(char::from_u32)
            };
            if let Some(ch) = parsed_char {
                res.push(ch);
            } else {
                res.push('&');
                res.push('#');
                if is_hex {
                    res.push('x');
                }
                res.push_str(&num_str);
                res.push(';');
            }
        } else {
            res.push(c);
        }
    }
    res
}

fn extract_genius_lyrics(html_text: &str) -> Option<String> {
    let mut containers = Vec::new();
    let mut idx = 0;
    while let Some(pos) = html_text[idx..].find("data-lyrics-container=\"true\"") {
        let abs_pos = idx + pos;
        let first_gt = match html_text[abs_pos..].find('>') {
            Some(gt) => abs_pos + gt,
            None => break,
        };

        // Track div depth to correctly find matching </div>
        let mut depth = 1;
        let mut curr = first_gt + 1;
        while curr < html_text.len() && depth > 0 {
            let next_lt = match html_text[curr..].find('<') {
                Some(lt) => curr + lt,
                None => break,
            };
            let tag_end = match html_text[next_lt..].find('>') {
                Some(gt) => next_lt + gt,
                None => break,
            };
            let tag_str = &html_text[next_lt..=tag_end];
            if !tag_str.starts_with("<!--") {
                let trimmed = tag_str.trim_start_matches('<').trim_end_matches('>').trim();
                let is_close = trimmed.starts_with('/');
                let tag_name = trimmed.trim_start_matches('/').split_whitespace().next().unwrap_or("").to_lowercase();
                if tag_name == "div" {
                    if is_close {
                        depth -= 1;
                    } else {
                        depth += 1;
                    }
                }
            }
            curr = tag_end + 1;
        }

        let container_html = &html_text[first_gt + 1..curr];

        // Strip data-exclude-from-selection containers
        let mut clean_frag = String::with_capacity(container_html.len());
        let mut sub_idx = 0;
        while let Some(ex_pos) = container_html[sub_idx..].find("data-exclude-from-selection=\"true\"") {
            let abs_ex = sub_idx + ex_pos;
            let open_div = container_html[..abs_ex].rfind("<div").unwrap_or(abs_ex);
            clean_frag.push_str(&container_html[sub_idx..open_div]);
            let close_div = container_html[abs_ex..].find("</div>").map(|c| abs_ex + c + 6).unwrap_or(container_html.len());
            sub_idx = close_div;
        }
        clean_frag.push_str(&container_html[sub_idx..]);

        // Replace <br...> with \n
        let br_replaced = clean_frag
            .replace("<br/>", "\n")
            .replace("<br />", "\n")
            .replace("<br>", "\n")
            .replace("<BR/>", "\n")
            .replace("<BR />", "\n")
            .replace("<BR>", "\n");

        // Strip HTML tags
        let mut text = String::with_capacity(br_replaced.len());
        let mut in_tag = false;
        for c in br_replaced.chars() {
            if c == '<' {
                in_tag = true;
            } else if c == '>' {
                in_tag = false;
            } else if !in_tag {
                text.push(c);
            }
        }

        let decoded = decode_html_entities(&text);
        let trimmed = decoded.trim();

        let mut cleaned_text = trimmed.to_string();
        if let Some(lyrics_idx) = cleaned_text.find("Lyrics") {
            if lyrics_idx < 120 {
                let rest = &cleaned_text[lyrics_idx + 6..];
                let after_header = if rest.starts_with('[') && rest.contains(']') {
                    let close_b = rest.find(']').unwrap_or(0);
                    let inside = &rest[1..close_b];
                    if inside.to_lowercase().contains("текст песни") || inside.to_lowercase().contains("lyrics") {
                        &rest[close_b + 1..]
                    } else {
                        rest
                    }
                } else {
                    rest
                };
                cleaned_text = after_header.trim().to_string();
            }
        }

        if !cleaned_text.is_empty() {
            containers.push(cleaned_text);
        }
        idx = curr;
    }

    if containers.is_empty() {
        None
    } else {
        Some(containers.join("\n\n").trim().to_string())
    }
}

async fn fetch_genius(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Option<LyricsResponse> {
    let primary_a = extract_primary_artist(artist);
    let mut queries = Vec::new();
    if !primary_a.is_empty() {
        queries.push(format!("{} {}", primary_a, title));
        queries.push(format!("{} {}", title, primary_a));
    }
    if !artist.is_empty() && artist != primary_a {
        queries.push(format!("{} {}", artist, title));
    }
    queries.push(title.to_string());

    for query in queries {
        let search_url = format!("https://genius.com/api/search/multi?q={}", urlencoding::encode(&query));
        let res = match client
            .get(&search_url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
            .timeout(std::time::Duration::from_millis(3500))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => continue,
        };

        if !res.status().is_success() {
            continue;
        }

        let json = match res.json::<serde_json::Value>().await {
            Ok(j) => j,
            Err(_) => continue,
        };

        let sections = match json["response"]["sections"].as_array() {
            Some(s) => s,
            None => continue,
        };

        let mut song_candidates = Vec::new();
        for sec in sections {
            if let Some(hits) = sec["hits"].as_array() {
                for hit in hits {
                    let hit_type = hit["type"].as_str().unwrap_or("");
                    if hit_type == "song" || hit["result"]["_type"].as_str() == Some("song") {
                        let cand_title = hit["result"]["title"].as_str().unwrap_or("");
                        let cand_artist = hit["result"]["artist_names"].as_str().unwrap_or("");
                        let url = hit["result"]["url"].as_str().unwrap_or("");
                        if !url.is_empty() {
                            let score = calc_match_score(title, artist, None, cand_title, cand_artist, None, false);
                            if score >= 35.0 {
                                song_candidates.push((score, url.to_string(), cand_title.to_string(), cand_artist.to_string()));
                            }
                        }
                    }
                }
            }
        }

        song_candidates.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

        for (_score, url, cand_title, cand_artist) in song_candidates.into_iter().take(3) {
            let page_res = client
                .get(&url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
                .timeout(std::time::Duration::from_millis(3500))
                .send()
                .await
                .ok();

            if let Some(resp) = page_res {
                if resp.status().is_success() {
                    let html = resp.text().await.unwrap_or_default();
                    if let Some(lyrics) = extract_genius_lyrics(&html) {
                        if lyrics.len() > 30 {
                            return Some(LyricsResponse {
                                synced: false,
                                lyrics,
                                source: "genius".to_string(),
                                track_name: Some(cand_title),
                                artist_name: Some(cand_artist),
                                duration: None,
                            });
                        }
                    }
                }
            }
        }
    }

    None
}

async fn fetch_lyrics_ovh(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Option<LyricsResponse> {
    let clean_a = extract_primary_artist(artist);
    if clean_a.is_empty() || title.is_empty() {
        return None;
    }
    let url = format!(
        "https://api.lyrics.ovh/v1/{}/{}",
        urlencoding::encode(&clean_a),
        urlencoding::encode(title)
    );
    let res = client
        .get(&url)
        .header("User-Agent", "Mozilla/5.0")
        .timeout(std::time::Duration::from_millis(3000))
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let json: serde_json::Value = res.json().await.ok()?;
    let text = json["lyrics"].as_str()?.trim();
    if text.len() > 30 {
        return Some(LyricsResponse {
            synced: false,
            lyrics: text.to_string(),
            source: "lyrics_ovh".to_string(),
            track_name: Some(title.to_string()),
            artist_name: Some(clean_a),
            duration: None,
        });
    }
    None
}

fn insert_lyrics_cache(state: &AppState, key: String, resp: LyricsResponse) {
    if let Ok(mut cache) = state.lyrics_cache.lock() {
        let now = Instant::now();
        let max_age = std::time::Duration::from_secs(86400);
        if cache.len() >= 300 {
            cache.retain(|_, (_, cached_at)| now.duration_since(*cached_at) < max_age);
        }
        while cache.len() >= 300 {
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_key);
            } else {
                break;
            }
        }
        cache.insert(key, (resp, now));
    }
}

pub async fn get_lyrics(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<LyricsQuery>,
) -> Result<Json<LyricsResponse>, StatusCode> {
    let mut raw_title = params.title.trim().to_string();
    let mut raw_artist = params.artist.unwrap_or_default().trim().to_string();

    let separators = [" - ", " – ", " — ", " | ", " // "];
    for sep in separators {
        if raw_title.contains(sep) {
            let parts: Vec<&str> = raw_title.split(sep).collect();
            if parts.len() >= 2 {
                raw_artist = parts[0].trim().to_string();
                raw_title = parts[1..].join(sep).trim().to_string();
                break;
            }
        }
    }

    let mut clean_t = clean_title(&raw_title);
    let mut clean_a = clean_artist(&raw_artist);
    let mut target_duration = params.duration;

    let cache_key = format!("{}:{}", clean_a.to_lowercase(), clean_t.to_lowercase());
    if let Ok(cache) = state.lyrics_cache.lock() {
        if let Some((resp, _)) = cache.get(&cache_key) {
            return Ok(Json(resp.clone()));
        }
    }

    let client_ip = get_client_ip(&headers, Some(addr));
    check_rate_limit(
        &state.endpoint_rate_limits,
        &format!("lyrics_miss:{}", client_ip),
        120,
        60,
    )?;

    let client = state.http_client.clone();

    // Быстрая студийная нормализация метаданных через Deezer API (чистые названия, студийный хрон)
    if let Some((d_title, d_artist, d_dur)) = fetch_deezer_metadata(&client, &clean_t, &clean_a).await {
        if clean_t.is_empty() || clean_t.len() > 60 {
            clean_t = d_title;
        }
        if clean_a.is_empty() {
            clean_a = d_artist;
        }
        if target_duration.is_none() || target_duration == Some(0.0) {
            target_duration = Some(d_dur);
        }
    }

    // 1. Try LRCLIB (Clean studio metadata)
    if let Some(resp) = fetch_lrclib(&client, &clean_t, &clean_a, target_duration).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 2. Try NetEase Cloud Music (гигантская база караоке: русский рэп, поп, инди, мировые хиты)
    if let Some(resp) = fetch_netease(&client, &clean_t, &clean_a, target_duration).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 3. Try Kugou
    if let Some(resp) = fetch_kugou(&client, &clean_t, &clean_a, target_duration).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 4. Try Genius (Massive database: Russian rap/indie, Onda Andar, underground, world hits)
    if let Some(resp) = fetch_genius(&client, &clean_t, &clean_a).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    // 5. Try Lyrics.ovh (Plain text fallback)
    if let Some(resp) = fetch_lyrics_ovh(&client, &clean_t, &clean_a).await {
        insert_lyrics_cache(&state, cache_key, resp.clone());
        return Ok(Json(resp));
    }

    Err(StatusCode::NOT_FOUND)
}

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

pub async fn get_track_meta(
    State(state): State<AppState>,
    Query(query): Query<TrackMetaQuery>,
) -> Result<Json<Option<TrackMetaRecord>>, StatusCode> {
    if let Some(id) = query.id.as_deref() {
        if !id.trim().is_empty() {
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
        if !clean_t.is_empty() {
            let res = sqlx::query_as::<_, TrackMetaRecord>(
                "SELECT track_id, title, artist, duration, bpm, lyrics_offset_ms, synced_lyrics, updated_at FROM track_meta WHERE title LIKE ? AND artist LIKE ? LIMIT 1"
            )
            .bind(format!("%{}%", clean_t))
            .bind(format!("%{}%", clean_a))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_calc_match_score_rejects_wrong_artist() {
        // "Cold" by "BoyWithUke" vs "Cold Water" by "Major Lazer"
        let score = calc_match_score(
            "Cold",
            "BoyWithUke",
            Some(180.0),
            "Cold Water",
            "Major Lazer",
            Some(185.0),
            true,
        );
        assert_eq!(score, 0.0, "Must reject different artist!");
    }

    #[test]
    fn test_calc_match_score_accepts_correct_track() {
        let score = calc_match_score(
            "Without Me",
            "Eminem",
            Some(290.0),
            "Without Me",
            "Eminem",
            Some(290.0),
            true,
        );
        assert!(score >= 80.0, "Score should be >= 80, got {}", score);
    }

    #[test]
    fn test_calc_match_score_rejects_huge_duration_diff() {
        let score = calc_match_score(
            "Without Me",
            "Eminem",
            Some(290.0),
            "Without Me",
            "Eminem",
            Some(120.0),
            true,
        );
        assert_eq!(score, 0.0, "Must reject > 45s duration diff!");
    }

    #[test]
    fn test_calc_match_score_accepts_multiword_title_with_uploader_channel() {
        // Track: "люблю москву но снится london"
        // Expected artist: "wastedheart" (YouTube channel)
        // Candidate artist: "vers1zee" (Real artist on LRCLIB)
        let score = calc_match_score(
            "люблю москву но снится london",
            "wastedheart",
            Some(140.0),
            "люблю москву но снится london",
            "vers1zee",
            Some(140.0),
            true,
        );
        assert!(score >= 60.0, "Multi-word exact title match must be accepted, score: {}", score);
    }
}
