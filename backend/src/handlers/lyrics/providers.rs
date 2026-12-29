

use super::*;

pub(super) async fn fetch_lrclib(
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
    // Deduplicate while keeping order
    let mut seen_q = std::collections::HashSet::new();
    queries.retain(|q| seen_q.insert(q.clone()));

    let mut best_synced: Option<(f64, LyricsResponse)> = None;
    let mut best_plain: Option<(f64, LyricsResponse)> = None;

    for q in &queries {
        let is_search = q.starts_with("q=");
        let url = if is_search {
            format!("https://lrclib.net/api/search?{}", q)
        } else {
            format!("https://lrclib.net/api/get?{}", q)
        };

        let req = client
            .get(&url)
            .header("User-Agent", "RecroPlayer/1.0 (https://github.com/Ren4ik7284/Recro)")
            .timeout(std::time::Duration::from_millis(2500));
        if let Ok(res) = req.send().await {
            let status = res.status();
            if status.as_u16() == 429 || status.as_u16() == 503 {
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
                            } else if score >= 45.0 && !plain.is_empty() && best_synced.is_none() {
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
                    } else if score >= 45.0 && !plain.is_empty() && best_plain.is_none() {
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

    // Final relaxed title-only search if artist-scoped queries found nothing
    if best_synced.is_none() && best_plain.is_none() && !search_artists.is_empty() && !title.is_empty() {
        let url = format!("https://lrclib.net/api/search?q={}", urlencoding::encode(title));
        if let Ok(res) = client
            .get(&url)
            .header("User-Agent", "RecroPlayer/1.0 (https://github.com/Ren4ik7284/Recro)")
            .timeout(std::time::Duration::from_millis(2200))
            .send()
            .await
        {
            if res.status().is_success() {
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
                        } else if score >= 50.0 && !plain.is_empty() && best_synced.is_none() {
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
            }
        }
    }

    best_synced.map(|(_, resp)| resp).or_else(|| best_plain.map(|(_, resp)| resp))
}

pub(super) async fn fetch_kugou(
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

pub(super) fn base64_decode(input: &str) -> Result<Vec<u8>, ()> {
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

pub(super) async fn fetch_deezer_metadata(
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

        if !norm_exp_a.is_empty() {
            let artist_matches = norm_d_a == norm_exp_a
                || norm_d_a.contains(&norm_exp_a)
                || norm_exp_a.contains(&norm_d_a)
                || check_translit_artist_match(&norm_exp_a, &norm_d_a);
            if !artist_matches {
                continue;
            }
        }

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

pub(super) async fn fetch_netease(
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

    let mut best_plain: Option<LyricsResponse> = None;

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
                    } else if raw_lrc.len() > 30 && best_plain.is_none() {
                        best_plain = Some(LyricsResponse {
                            synced: false,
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

    best_plain
}

pub(super) fn decode_html_entities(input: &str) -> String {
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

pub(super) fn extract_genius_lyrics(html_text: &str) -> Option<String> {
    let mut containers = Vec::new();
    let mut idx = 0;
    while let Some(pos) = html_text[idx..].find("data-lyrics-container=\"true\"") {
        let abs_pos = idx + pos;
        let first_gt = match html_text[abs_pos..].find('>') {
            Some(gt) => abs_pos + gt,
            None => break,
        };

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

        let br_replaced = clean_frag
            .replace("<br/>", "\n")
            .replace("<br />", "\n")
            .replace("<br>", "\n")
            .replace("<BR/>", "\n")
            .replace("<BR />", "\n")
            .replace("<BR>", "\n");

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

pub(super) async fn fetch_genius(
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
            .timeout(std::time::Duration::from_millis(2200))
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

pub(super) async fn fetch_lyrics_ovh(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
) -> Option<LyricsResponse> {
    let clean_a = extract_primary_artist(artist);
    if clean_a.is_empty() || title.is_empty() {
        return None;
    }
    let mut artists = vec![clean_a.clone()];
    for alias in get_artist_aliases(&clean_a) {
        if !artists.contains(&alias) {
            artists.push(alias);
        }
    }
    for cand_a in artists {
        let url = format!(
            "https://api.lyrics.ovh/v1/{}/{}",
            urlencoding::encode(&cand_a),
            urlencoding::encode(title)
        );
        let Ok(res) = client
            .get(&url)
            .header("User-Agent", "Mozilla/5.0")
            .timeout(std::time::Duration::from_millis(2500))
            .send()
            .await
        else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        if let Ok(json) = res.json::<serde_json::Value>().await {
            if let Some(text) = json["lyrics"].as_str().map(str::trim) {
                if text.len() > 30 {
                    return Some(LyricsResponse {
                        synced: false,
                        lyrics: text.to_string(),
                        source: "lyrics_ovh".to_string(),
                        track_name: Some(title.to_string()),
                        artist_name: Some(cand_a),
                        duration: None,
                    });
                }
            }
        }
    }
    None
}

