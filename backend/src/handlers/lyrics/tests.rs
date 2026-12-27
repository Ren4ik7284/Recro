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
