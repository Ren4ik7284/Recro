
use crate::security::{replace_case_insensitive, truncate_before_case_insensitive};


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

pub(super) fn normalize_for_comparison(s: &str) -> String {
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

