use super::*;

    #[test]
    fn test_calc_match_score_rejects_wrong_artist() {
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

    #[test]
    fn test_clean_title_preserves_words_containing_noise_substrings() {
        assert_eq!(clean_title("Alive"), "Alive");
        assert_eq!(clean_title("Birthday"), "Birthday");
        assert_eq!(clean_title("Архитектор"), "Архитектор");
        assert_eq!(clean_title("Эклипс (Official Video)"), "Эклипс");
        assert_eq!(clean_title("Дым feat. Баста"), "Дым");
    }

    #[test]
    fn test_split_artist_title_keeps_version_suffix_out_of_artist() {
        let (t, a) = split_artist_title("Sunset - Slowed", "M83");
        assert_eq!(t, "Sunset");
        assert_eq!(a, "M83");

        let (t2, a2) = split_artist_title("Nightcall - Remix", "Kavinsky");
        assert_eq!(t2, "Nightcall");
        assert_eq!(a2, "Kavinsky");

        let (t3, a3) = split_artist_title("Miyagi - Captain", "Unknown Artist");
        assert_eq!(t3, "Captain");
        assert_eq!(a3, "Miyagi");
    }

    #[test]
    fn test_normalize_and_translit_matching() {
        assert_eq!(
            normalize_for_comparison("Алёна Швец - Слёзы"),
            normalize_for_comparison("Алена Швец - Слезы")
        );
        assert!(check_translit_artist_match("комета", "kometa"));
    }
