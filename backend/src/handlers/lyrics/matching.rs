
use crate::security::truncate_before_case_insensitive;

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '\'' || c == '’'
}

/// Remove a phrase only when it appears on word boundaries (never inside words like "Alive", "Birthday", "Архитектор").
fn remove_phrase_word_boundary(s: &str, phrase: &str) -> String {
    let phrase_lower = phrase.to_lowercase();
    if phrase_lower.is_empty() {
        return s.to_string();
    }
    let lower_s: String = s.to_lowercase();
    let mut out = String::with_capacity(s.len());
    let mut byte_cursor = 0usize;

    while byte_cursor < s.len() {
        let Some(rel_idx) = lower_s[byte_cursor..].find(&phrase_lower) else {
            out.push_str(&s[byte_cursor..]);
            break;
        };
        let match_start = byte_cursor + rel_idx;
        let match_end = match_start + phrase_lower.len();

        // Ensure match aligns to valid UTF-8 char boundaries in original string
        if !s.is_char_boundary(match_start) || !s.is_char_boundary(match_end) {
            let next_char_len = s[byte_cursor..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
            out.push_str(&s[byte_cursor..byte_cursor + next_char_len]);
            byte_cursor += next_char_len;
            continue;
        }

        let prev_char = s[..match_start].chars().next_back();
        let next_char = s[match_end..].chars().next();
        let left_ok = prev_char.map_or(true, |c| !is_word_char(c));
        let right_ok = next_char.map_or(true, |c| !is_word_char(c));

        if left_ok && right_ok {
            out.push_str(&s[byte_cursor..match_start]);
            out.push(' ');
            byte_cursor = match_end;
        } else {
            out.push_str(&s[byte_cursor..match_end]);
            byte_cursor = match_end;
        }
    }
    out
}

pub fn is_generic_artist(artist: &str) -> bool {
    let norm = normalize_for_comparison(artist);
    if norm.is_empty() {
        return true;
    }
    matches!(
        norm.as_str(),
        "unknown"
            | "unknown artist"
            | "неизвестный"
            | "неизвестный исполнитель"
            | "разные"
            | "разные исполнители"
            | "various"
            | "various artists"
            | "youtube"
            | "soundcloud"
            | "topic"
            | "vevo"
            | "music"
            | "official"
            | "audio"
    )
}

pub fn is_version_suffix(part: &str) -> bool {
    let lower = normalize_for_comparison(part);
    if lower.is_empty() {
        return true;
    }
    let markers = [
        "remix", "remaster", "remastered", "slowed", "reverb", "speed up", "sped up",
        "nightcore", "acoustic", "live", "edit", "radio edit", "club mix", "extended",
        "instrumental", "karaoke", "demo", "version", "vip", "flip", "bootleg",
        "bass boosted", "cover", "original mix", "explicit", "clean", "deluxe",
        "bonus", "bonus track", "official", "official video", "official audio",
        "lyric video", "lyrics", "visualizer", "audio", "video", "clip", "клип",
        "премьера", "текст", "минус", "акустика", "лайв", "ремикс", "замедлен", "ускорен",
        "prod", "part", "pt", "ost",
    ];
    markers.iter().any(|m| lower == *m || lower.starts_with(&format!("{} ", m)) || lower.ends_with(&format!(" {}", m)))
}

/// Safely split "Artist - Title" strings without breaking "Title - Slowed" / "Title - Remix".
pub fn split_artist_title(raw_title: &str, raw_artist: &str) -> (String, String) {
    let title = raw_title.trim();
    let artist = raw_artist.trim();
    let separators = [" - ", " – ", " — ", " | ", " // "];

    for sep in separators {
        if let Some((left, right)) = title.split_once(sep) {
            let left = left.trim();
            let right = right.trim();
            if left.is_empty() || right.is_empty() {
                continue;
            }
            if is_version_suffix(right) {
                return (left.to_string(), artist.to_string());
            }
            if is_generic_artist(artist) {
                return (right.to_string(), left.to_string());
            }
            let norm_left = normalize_for_comparison(left);
            let norm_artist = normalize_for_comparison(artist);
            if !norm_left.is_empty()
                && !norm_artist.is_empty()
                && (norm_left == norm_artist
                    || norm_left.contains(&norm_artist)
                    || norm_artist.contains(&norm_left)
                    || check_translit_artist_match(&norm_artist, &norm_left))
            {
                return (right.to_string(), artist.to_string());
            }
            // If separator is " | " or " // ", right side is usually channel/album noise
            if sep == " | " || sep == " // " {
                return (left.to_string(), artist.to_string());
            }
            // Fallback: preserve original artist and title when unsure
            return (title.to_string(), artist.to_string());
        }
    }

    (title.to_string(), artist.to_string())
}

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

    // Truncate inline feat./prod. suffixes that weren't wrapped in brackets
    let inline_cut_markers = [
        " feat. ", " feat ", " ft. ", " ft ", " featuring ",
        " prod. ", " prod by ", " produced by ", " при уч. ", " при уч ", " с участием ",
    ];
    s = truncate_before_case_insensitive(&s, &inline_cut_markers);

    let noise = [
        "official music video", "official video", "official audio", "music video",
        "lyric video", "lyrics", "visualizer", "clip officiel", "full album",
        "премьера клипа", "премьера песни", "премьера трека", "официальный клип",
        "текст песни", "slowed + reverb", "slowed & reverb", "slowed reverb",
        "speed up", "sped up", "bass boosted", "nightcore", "remastered", "remaster",
        "official", "audio", "4k", "hd", "hq", "live", "клип", "новинка", "хит",
    ];
    for word in noise {
        s = remove_phrase_word_boundary(&s, word);
    }
    s = s
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '«' | '»' | '“' | '”' | '-' | '–' | '—' | ':' | ' '))
        .to_string();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn clean_artist(artist: &str) -> String {
    let mut s = artist.to_string();
    let noise = ["topic", "vevo", "records", "music", "official", "channel", "label"];
    for word in noise {
        s = remove_phrase_word_boundary(&s, word);
    }
    let cleaned = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        artist.trim().to_string()
    } else {
        cleaned
    }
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

pub(super) fn normalize_for_comparison(s: &str) -> String {
    s.to_lowercase()
        .replace('ё', "е")
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Deterministic Cyrillic -> Latin transliteration for fuzzy cross-script matching & queries.
pub(super) fn cyrillic_to_latin(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for c in input.to_lowercase().chars() {
        match c {
            'а' => out.push('a'),
            'б' => out.push('b'),
            'в' => out.push('v'),
            'г' => out.push('g'),
            'д' => out.push('d'),
            'е' | 'ё' | 'э' => out.push('e'),
            'ж' => out.push_str("zh"),
            'з' => out.push('z'),
            'и' | 'ы' => out.push('i'),
            'й' => out.push('y'),
            'к' => out.push('k'),
            'л' => out.push('l'),
            'м' => out.push('m'),
            'н' => out.push('n'),
            'о' => out.push('o'),
            'п' => out.push('p'),
            'р' => out.push('r'),
            'с' => out.push('s'),
            'т' => out.push('t'),
            'у' => out.push('u'),
            'ф' => out.push('f'),
            'х' => out.push_str("kh"),
            'ц' => out.push_str("ts"),
            'ч' => out.push_str("ch"),
            'ш' => out.push_str("sh"),
            'щ' => out.push_str("sch"),
            'ю' => out.push_str("yu"),
            'я' => out.push_str("ya"),
            'ъ' | 'ь' => {}
            _ => out.push(c),
        }
    }
    out
}

pub(super) fn has_cyrillic(s: &str) -> bool {
    s.chars().any(|c| matches!(c, '\u{0400}'..='\u{04FF}'))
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
    if has_cyrillic(&norm) {
        let translit = cyrillic_to_latin(&norm);
        if !translit.is_empty() && translit != norm && !aliases.contains(&translit) {
            aliases.push(translit);
        }
    }
    aliases
}

pub(super) fn check_translit_artist_match(exp: &str, cand: &str) -> bool {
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
    if has_cyrillic(exp) != has_cyrillic(cand) {
        let e = if has_cyrillic(exp) { cyrillic_to_latin(exp) } else { exp.to_string() };
        let c = if has_cyrillic(cand) { cyrillic_to_latin(cand) } else { cand.to_string() };
        if !e.is_empty() && !c.is_empty() && (e == c || e.contains(&c) || c.contains(&e)) {
            return true;
        }
    }
    false
}

pub(super) fn is_noise_word(w: &str) -> bool {
    matches!(
        w,
        "official" | "video" | "audio" | "remastered" | "remaster" | "hd" | "4k"
        | "visualizer" | "clip" | "slowed" | "reverb" | "speed" | "up" | "sped"
        | "live" | "edit" | "version" | "acoustic" | "cover" | "instrumental"
        | "prod" | "feat" | "ft" | "lyrics" | "lyric" | "mix" | "original" | "extended"
        | "клип" | "новинка" | "песня" | "трек" | "хит"
    )
}

pub(super) fn calc_match_score(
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
        if exp_words.len() <= 1 {
            return 0.0;
        }
        if title_ratio >= 0.70 {
            artist_score = 10.0;
        } else {
            return 0.0;
        }
    }

    let synced_bonus = if has_synced { 20.0 } else { 0.0 };

    (artist_score + title_score + synced_bonus + dur_bonus - dur_penalty).max(0.0)
}

