    use super::*;

    #[test]
    fn test_resolve_quality_tier() {
        assert_eq!(resolve_quality_tier(None, true), "lossless");
        assert_eq!(resolve_quality_tier(Some("low"), false), "low");
        assert_eq!(resolve_quality_tier(Some("data_saver"), false), "low");
        assert_eq!(resolve_quality_tier(Some("high"), false), "standard");
        assert_eq!(resolve_quality_tier(None, false), "standard");
    }

    #[tokio::test]
    async fn test_serve_cached_audio_seek_returns_none_for_missing_or_tiny_file() {
        assert!(serve_cached_audio_seek("/tmp/recro_nonexistent_seek_file.mp3", 10, true, false, "standard").await.is_none());
        let tiny_path = std::env::temp_dir().join(format!("recro_tiny_seek_{}.mp3", fastrand::u64(..)));
        std::fs::write(&tiny_path, vec![0u8; 1024]).unwrap();
        assert!(serve_cached_audio_seek(tiny_path.to_str().unwrap(), 10, true, false, "standard").await.is_none());
        let _ = std::fs::remove_file(&tiny_path);
    }

    #[test]
    fn test_canonical_stream_id_and_aac_hls_detection() {
        assert_eq!(
            compute_canonical_stream_id("https://soundcloud.com/a/b", Some("sc-2449690176")).as_deref(),
            Some("sc-2449690176")
        );
        assert_eq!(
            compute_canonical_stream_id("sc-2316627203", None).as_deref(),
            Some("sc-2316627203")
        );
        assert_eq!(
            compute_canonical_stream_id("search:foo", Some("yt-dQw4w9WgXcQ")).as_deref(),
            Some("yt-dQw4w9WgXcQ")
        );
        assert_eq!(compute_canonical_stream_id("https://example.com/a.mp3", Some("dz-123")), None);

        assert!(is_direct_aac_hls_url("https://playback.media-streaming.soundcloud.cloud/x/aac_160k/y/playlist.m3u8?exp=1"));
        assert!(is_direct_aac_hls_url("https://playback.media-streaming.soundcloud.cloud/x/aac_96k/y/playlist.m3u8"));
        assert!(!is_direct_aac_hls_url("https://example.com/audio.mp3"));
        assert!(!is_direct_aac_hls_url("https://playback.media-streaming.soundcloud.cloud/x/mp3/playlist.m3u8"));
        assert_eq!(detect_aac_bitrate_header("https://x/aac_96k/playlist.m3u8"), "96k");
        assert_eq!(detect_aac_bitrate_header("https://x/aac_160k/playlist.m3u8"), "160k");
    }

    #[test]
    fn test_enforce_cache_lru_limit_evicts_oldest() {
        let tmp_dir = std::env::temp_dir().join(format!("recro_lru_test_{}", fastrand::u64(..)));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let old_file = tmp_dir.join("old.mp3");
        let mid_file = tmp_dir.join("mid.mp3");
        let new_file = tmp_dir.join("new.mp3");
        let tmp_in_progress = tmp_dir.join("wip.mp3.tmp.123");

        std::fs::write(&old_file, vec![1u8; 1000]).unwrap();
        std::fs::write(&mid_file, vec![2u8; 1000]).unwrap();
        std::fs::write(&new_file, vec![3u8; 1000]).unwrap();
        std::fs::write(&tmp_in_progress, vec![4u8; 5000]).unwrap();

        let now = std::time::SystemTime::now();
        let f_old = std::fs::OpenOptions::new().write(true).open(&old_file).unwrap();
        let _ = f_old.set_modified(now - Duration::from_secs(300));
        let f_mid = std::fs::OpenOptions::new().write(true).open(&mid_file).unwrap();
        let _ = f_mid.set_modified(now - Duration::from_secs(100));
        let f_new = std::fs::OpenOptions::new().write(true).open(&new_file).unwrap();
        let _ = f_new.set_modified(now);

        let (removed, freed) = enforce_cache_lru_limit(tmp_dir.to_str().unwrap(), 2100);
        assert_eq!(removed, 1);
        assert_eq!(freed, 1000);
        assert!(!old_file.exists());
        assert!(mid_file.exists());
        assert!(new_file.exists());
        assert!(tmp_in_progress.exists());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
