



pub fn resolve_canonical_artist_name(name: &str) -> &str {
    let lower = name.trim().to_lowercase();
    match lower.as_str() {
        "madkid" | "мадкид" | "мадкидд" => "madk1d",
        "капсайз" | "ккапсайз" => "cupsize",
        "жанулька" => "zhanulka",
        "унки" => "unki",
        "кай ангел" => "kai angel",
        "найн майс" | "9 майс" => "9mice",
        "вайпер" | "вайперр" => "viperr",
        "бушидо жо" | "бушидожо" => "bushido zho",
        "херонвотер" | "херон вотер" => "heronwater",
        "токсис" => "toxi$",
        "тейп" | "биг бейби тейп" | "биг бэби тэйп" => "big baby tape",
        "кизару" => "kizaru",
        "ог буда" => "og buda",
        "скалли милано" => "scally milano",
        "аглистефан" => "uglystephan",
        "платина" => "platina",
        "майот" => "mayot",
        "сода лав" => "soda luv",
        "серега пират" | "серёга пират" => "serega pirat",
        "виллиан" | "вильян" | "v!ll!an" => "villian",
        "фортуна 812" => "fortuna 812",
        "темный принц" | "тёмный принц" => "тёмный принц",
        "аквакей" => "aquakey",
        _ => name,
    }
}

pub fn is_russian_artist(name: &str) -> bool {
    let lower = name.trim().to_lowercase();
    if lower.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c)) {
        return true;
    }
    const KNOWN: &[&str] = &[
        "madkid", "madk1d", "cupsize", "zhanulka", "unki", "dakook", "13karat",
        "kai angel", "9mice", "viperr", "toxi$", "toxis", "shadowraze", "zxcursed",
        "hikikomori kai", "dvrst", "kizaru", "big baby tape", "og buda", "mayot",
        "soda luv", "163onmyneck", "scally milano", "uglystephan", "bushido zho",
        "heronwater", "alblak 52", "friendly thug", "friendly thug 52 ngg",
        "aarne", "lovv66", "seemee", "yungway", "pinq", "lil krystalll", "white punk",
        "yanix", "rocket", "t-fest", "kostromin", "saluki", "boulevard depo",
        "jeembo", "pharaoh", "scriptonite", "skryptonite", "loqiemean", "noize mc",
        "face", "gone fludd", "flesh", "lizer", "thrill pill", "platina", "macan",
        "markul", "obladaet", "oxxxymiron", "slava marlow", "instasamka", "sqwoz bab",
        "dead blonde", "gspd", "cmh", "dk", "mzlff", "tri dnya dozhdya", "dzhizus",
        "mukka", "playingtheangel", "zivert", "serega пират", "midix", "polmateri",
        "fallen777angel", "fortuna 812", "doxxxelll", "kristiee", "bond s knopkoy",
        "villian", "v!ll!an", "aquakey", "whole lotta swag", "4jaycard",
        "onda andar", "ivycraft", "kudokushi", "odasu", "sh0tty",
        "mapt0v", "volhey", "автоспорт", "перемотка", "буерак", "дурной вкус",
        "увула", "ssshhhiiittt", "ssshhhiiittt!", "щенки", "свидетельство о смерти",
        "конец солнечных дней", "горемыка", "петля пристрастия", "дарья виардо",
        "электрофорез", "дайте танк", "дайте танк (!)", "пасош", "плохо", "союз",
    ];
    for &k in KNOWN {
        if lower == k || lower.starts_with(&format!("{} ", k)) || lower.ends_with(&format!(" {}", k)) || lower.contains(&format!(" {} ", k)) {
            return true;
        }
    }
    false
}


pub fn is_junk_track(title: &str, artist: &str, query_is_russian: bool) -> bool {
    let lower_title = title.to_lowercase();
    let lower_artist = artist.to_lowercase();
    let combined = format!("{} {}", lower_title, lower_artist);

    let noise_words = [
        "type beat", "beat prod", "instrumental", "karaoke", "караоке",
        "минус", "minus", "slowed", "reverb", "8d audio", "bass boosted",
        "nightcore", "sped up", "speed up", "remake", "guitar cover",
        "кавер", "cover", "1 hour", "10 hours", "hour mix", "compilation",
        "сборник", "плейлист", "playlist", "full album", "альбом целиком",
        "snip", "snippet", "leak", "unreleased",
    ];
    for w in noise_words {
        if combined.contains(w) {
            return true;
        }
    }

    let regional_markers = [
        "punjabi", "hindi", "bollywood", "desi", "bhangra", "sidhu", "haryanvi", "tamil", "telugu",
    ];
    for m in regional_markers {
        if combined.contains(m) {
            return true;
        }
    }
    if combined.chars().any(|c| ('\u{0900}'..='\u{097F}').contains(&c)) {
        return true;
    }

    if query_is_russian {
        let ua_markers = ["українськ", "ukrainian", "зсу", "слава україні"];
        for m in ua_markers {
            if combined.contains(m) {
                return true;
            }
        }
        let ua_chars = ['і', 'ї', 'є', 'ґ', 'І', 'Ї', 'Є', 'Ґ'];
        if combined.chars().any(|c| ua_chars.contains(&c)) {
            return true;
        }

        let foreign_markers = [
            "deutschrap", "german rap", "der ", "die ", "das ", "und ", "nicht ",
            "macht rap", "berlin", "auf deutsch", "feiern", "french rap", "rap francais",
            "c'est", "pour toi", "reggaeton", "funk rj", "funk bh", "rap brasileiro",
            "para ti", "persian", "türkçe", "rap việt", "viet rap", "arabic", "rap marocain",
            "angelina jolie",
        ];
        for f in foreign_markers {
            if combined.contains(f) {
                return true;
            }
        }
    }

    false
}

pub(super) fn is_noisy_compilation(title: &str) -> bool {
    let lower = title.to_lowercase();
    lower.contains("playlist")
        || lower.contains("плейлист")
        || lower.contains("full album")
        || lower.contains("альбом целиком")
        || lower.contains("сборник")
        || lower.contains("1 hour")
        || lower.contains("10 hours")
        || lower.contains("hour mix")
        || lower.contains("compilation")
        || lower.contains("type beat")
}

