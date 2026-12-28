import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { RecommendationService, normalizeArtist, normalizeTitle, isTrackLanguageMatch, isRussianArtist, extractAllArtists, isCollaborationTrack } from './recommendation.service';
import { LibraryService } from './library.service';
import { Track } from '../models/track.model';
import { signal } from '@angular/core';

describe('RecommendationService & Mix Anti-Repetition', () => {
  let service: RecommendationService;
  let mockLibraryService: any;

  beforeEach(() => {
    localStorage.clear();

    mockLibraryService = {
      mixConfig: signal({
        mood: 'all',
        source: 'discovery_heavy',
        language: 'all',
      }),
      dislikedTrackIds: signal(new Set<string>()),
      tracks: signal<Track[]>([]),
      playlists: signal([]),
      getStorageUserId: () => 'test_user',
      isDisliked: (id: string) => false,
      isArtistDisliked: vi.fn().mockReturnValue(false),
      isTrackFavorite: vi.fn().mockImplementation((t: any) => !!t?.isFavorite),
      setMixConfig: vi.fn(),
      getHistory: vi.fn().mockResolvedValue([]),
      searchOnline: vi.fn().mockResolvedValue([]),
      getSimilarTracks: vi.fn().mockResolvedValue([]),
      getRecommendations: vi.fn().mockResolvedValue([]),
    };

    TestBed.configureTestingModule({
      providers: [
        RecommendationService,
        { provide: LibraryService, useValue: mockLibraryService },
      ],
    });

    service = TestBed.inject(RecommendationService);
  });

  describe('Artist and Title normalization', () => {
    it('should extract primary artist correctly', () => {
      expect(normalizeArtist('Miyagi & Эндшпиль')).toBe('miyagi');
      expect(normalizeArtist('OG Buda feat. MAYOT')).toBe('og buda');
      expect(normalizeArtist('Skrillex, Fred again.. & Flowdan')).toBe('skrillex');
      expect(normalizeArtist('The Weeknd')).toBe('the weeknd');
      expect(normalizeArtist('Big Baby Tape / Kizaru')).toBe('big baby tape');
    });

    it('should clean title and strip brackets/features', () => {
      expect(normalizeTitle('Gimme The Loot (Official Video)')).toBe('gimme the loot');
      expect(normalizeTitle('Cadillac [feat. MORGENSHTERN]')).toBe('cadillac');
      expect(normalizeTitle('Captain (Slowed + Reverb)')).toBe('captain');
    });
  });

  describe('Fatigue and Cooldown tracking', () => {
    it('should record track start and persist to recentPlays', () => {
      const track: Track = {
        id: 'track-1',
        title: 'Song One',
        artist: 'Artist A',
        duration: 180,
        audioUrl: 'http://example.com/1.mp3',
        genre: 'Hip-Hop',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      service.recordTrackStarted(track);
      expect(service.isRecentlyPlayed(track, 30)).toBe(true);
      expect(service.isRecentlyPlayed('track-1', 30)).toBe(true);
    });

    it('should apply strong cooldown penalty to tracks played recently', () => {
      const track: Track = {
        id: 'track-recent',
        title: 'Fresh Song',
        artist: 'Artist A',
        duration: 200,
        audioUrl: 'http://example.com/2.mp3',
        genre: 'Rap',
        format: 'mp3',
        plays: 5,
        isFavorite: true,
        addedAt: '2026-01-01',
      };

      const targetVec = service.getTargetVectorForMood('all');
      const norm = service.computeVectorNorm(targetVec);

      const freshScore = service.scoreTrack(track, 'all', targetVec, norm, null);

      // Now record as recently started
      service.recordTrackStarted(track);

      const penaltyScore = service.scoreTrack(track, 'all', targetVec, norm, null);
      // Fresh vs cooldown: cooldown penalty should be at least -200 points
      expect(freshScore - penaltyScore).toBeGreaterThanOrEqual(200);
    });

    it('should apply heavy frequency penalty if track was played multiple times in 24 hours', () => {
      const track: Track = {
        id: 'track-frequent',
        title: 'Overplayed Song',
        artist: 'Artist B',
        duration: 190,
        audioUrl: 'http://example.com/3.mp3',
        genre: 'Pop',
        format: 'mp3',
        plays: 15,
        isFavorite: true,
        addedAt: '2026-01-01',
      };

      const targetVec = service.getTargetVectorForMood('all');
      const norm = service.computeVectorNorm(targetVec);

      // Record 3 plays today
      service.recordTrackStarted(track);
      service.recordTrackStarted(track);
      service.recordTrackStarted(track);

      const score = service.scoreTrack(track, 'all', targetVec, norm, null);
      // 3 plays today should receive a crippling penalty (< -100)
      expect(score).toBeLessThan(-100);
    });
  });

  describe('Artist Diversity & Anti-Clustering', () => {
    it('should penalize back-to-back same artist', () => {
      const track1: Track = {
        id: 't1',
        title: 'Song 1',
        artist: 'Miyagi & Эндшпиль',
        duration: 180,
        audioUrl: '1',
        genre: 'Rap',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      const track2: Track = {
        id: 't2',
        title: 'Song 2',
        artist: 'Miyagi',
        duration: 190,
        audioUrl: '2',
        genre: 'Rap',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      const targetVec = service.getTargetVectorForMood('all');
      const norm = service.computeVectorNorm(targetVec);

      // When current track has primary artist "miyagi"
      const scoreSame = service.scoreTrack(track2, 'all', targetVec, norm, track1);
      const scoreDiff = service.scoreTrack(track2, 'all', targetVec, norm, null);

      expect(scoreDiff - scoreSame).toBeGreaterThanOrEqual(100);
    });

    it('should pick diverse artists in pickNextTracks', () => {
      const candidates: Track[] = [
        { id: '1', title: 'A1', artist: 'Artist A', duration: 180, audioUrl: '1', genre: 'Rap', format: 'mp3', plays: 1, isFavorite: false, addedAt: '2026-01-01' },
        { id: '2', title: 'A2', artist: 'Artist A', duration: 180, audioUrl: '2', genre: 'Rap', format: 'mp3', plays: 1, isFavorite: false, addedAt: '2026-01-01' },
        { id: '3', title: 'A3', artist: 'Artist A', duration: 180, audioUrl: '3', genre: 'Rap', format: 'mp3', plays: 1, isFavorite: false, addedAt: '2026-01-01' },
        { id: '4', title: 'B1', artist: 'Artist B', duration: 180, audioUrl: '4', genre: 'Rap', format: 'mp3', plays: 1, isFavorite: false, addedAt: '2026-01-01' },
        { id: '5', title: 'C1', artist: 'Artist C', duration: 180, audioUrl: '5', genre: 'Rap', format: 'mp3', plays: 1, isFavorite: false, addedAt: '2026-01-01' },
        { id: '6', title: 'D1', artist: 'Artist D', duration: 180, audioUrl: '6', genre: 'Rap', format: 'mp3', plays: 1, isFavorite: false, addedAt: '2026-01-01' },
      ];

      mockLibraryService.tracks.set(candidates);

      const picked = service.pickNextTracks(3, new Set());
      expect(picked.length).toBe(3);

      const artists = picked.map((t) => normalizeArtist(t.artist));
      const uniqueArtists = new Set(artists);
      // All 3 picked tracks must be from different artists
      expect(uniqueArtists.size).toBe(3);
    });

    it('fetchOnlineDiscoveryTracks should guarantee unique artists across returned tracks', async () => {
      const mockTracks = [
        { id: 'yt-1', title: 'Track 1', artist: 'OG Buda', duration: 180, audioUrl: 'u1' },
        { id: 'yt-2', title: 'Track 2', artist: 'OG Buda', duration: 190, audioUrl: 'u2' },
        { id: 'yt-3', title: 'Track 3', artist: 'OG Buda feat. Mayot', duration: 170, audioUrl: 'u3' },
        { id: 'yt-4', title: 'Track 4', artist: 'Miyagi', duration: 200, audioUrl: 'u4' },
        { id: 'yt-5', title: 'Track 5', artist: 'Saluki', duration: 210, audioUrl: 'u5' },
        { id: 'yt-6', title: 'Track 6', artist: 'Toxi$', duration: 160, audioUrl: 'u6' },
      ];
      mockLibraryService.searchOnline.mockResolvedValue(mockTracks);
      mockLibraryService.getRecommendations.mockResolvedValue(mockTracks);

      const discovery = await service.fetchOnlineDiscoveryTracks(3);
      expect(discovery.length).toBe(3);

      const artists = discovery.map((t) => normalizeArtist(t.artist));
      const uniqueArtists = new Set(artists);
      // NEVER allow 3 or 4 tracks from OG Buda in a row!
      expect(uniqueArtists.size).toBe(3);
      expect(artists.filter((a) => a === 'og buda').length).toBeLessThanOrEqual(1);
    });

    it('isLibraryTrack should identify library tracks by ID or normalized artist/title', () => {
      mockLibraryService.tracks.set([
        { id: 'lib-1', title: 'Believer', artist: 'Imagine Dragons', duration: 200, audioUrl: 'u', genre: 'Rock', format: 'mp3', plays: 1, isFavorite: true, addedAt: '2026-01-01' },
      ]);

      expect(service.isLibraryTrack({ id: 'lib-1', title: 'Believer', artist: 'Imagine Dragons', duration: 200, audioUrl: 'u', genre: 'Rock', format: 'mp3', plays: 0, isFavorite: false, addedAt: '2026-01-01' })).toBe(true);
      expect(service.isLibraryTrack({ id: 'yt-diff-id', title: 'Believer (Official Video)', artist: 'Imagine Dragons', duration: 200, audioUrl: 'u', genre: 'Rock', format: 'mp3', plays: 0, isFavorite: false, addedAt: '2026-01-01' })).toBe(true);
      expect(service.isLibraryTrack({ id: 'other', title: 'Thunder', artist: 'Imagine Dragons', duration: 200, audioUrl: 'u', genre: 'Rock', format: 'mp3', plays: 0, isFavorite: false, addedAt: '2026-01-01' })).toBe(false);
    });

    it('fetchOnlineDiscoveryTracks should strictly exclude any tracks that are present in user library', async () => {
      // User has Track 1 in their library
      mockLibraryService.tracks.set([
        { id: 'yt-1', title: 'Track 1', artist: 'OG Buda', duration: 180, audioUrl: 'u1', genre: 'Rap', format: 'mp3', plays: 5, isFavorite: true, addedAt: '2026-01-01' },
      ]);

      const mockCandidates = [
        { id: 'yt-1', title: 'Track 1', artist: 'OG Buda', duration: 180, audioUrl: 'u1' }, // IN LIBRARY -> MUST BE SKIPPED
        { id: 'yt-4', title: 'Track 4', artist: 'Miyagi', duration: 200, audioUrl: 'u4' },
        { id: 'yt-5', title: 'Track 5', artist: 'Saluki', duration: 210, audioUrl: 'u5' },
      ];
      mockLibraryService.searchOnline.mockResolvedValue(mockCandidates);
      mockLibraryService.getRecommendations.mockResolvedValue(mockCandidates);

      const discovery = await service.fetchOnlineDiscoveryTracks(2);
      expect(discovery.length).toBe(2);
      // Track 1 must NOT appear in the discovery results
      expect(discovery.some((t) => t.id === 'yt-1')).toBe(false);
      expect(discovery.map((t) => t.id).sort()).toEqual(['yt-4', 'yt-5']);
    });

    it('isTrackLanguageMatch should strictly separate Russian and foreign tracks', () => {
      // Russian tracks (Cyrillic title/artist or Russian artists in Latin)
      const ru1 = { title: 'Кукла колдуна', artist: 'Король и Шут', genre: 'Rock' };
      const ru2 = { title: 'Minor', artist: 'Miyagi & Andy Panda', genre: 'Hip-Hop' };
      const ru3 = { title: '99 Problems', artist: 'Big Baby Tape, Kizaru', genre: 'Rap' };
      const ru4 = { title: 'Close Eyes', artist: 'DVRST', genre: 'Drift Phonk' };

      expect(isTrackLanguageMatch(ru1, 'ru')).toBe(true);
      expect(isTrackLanguageMatch(ru2, 'ru')).toBe(true);
      expect(isTrackLanguageMatch(ru3, 'ru')).toBe(true);
      expect(isTrackLanguageMatch(ru4, 'ru')).toBe(true);

      expect(isTrackLanguageMatch(ru1, 'en')).toBe(false);
      expect(isTrackLanguageMatch(ru2, 'en')).toBe(false);
      expect(isTrackLanguageMatch(ru3, 'en')).toBe(false);
      expect(isTrackLanguageMatch(ru4, 'en')).toBe(false);

      // Foreign tracks (even if genre is localized like 'Рок' or video has Russian tags)
      const en1 = { title: 'In The End', artist: 'Linkin Park', genre: 'Рок' };
      const en2 = { title: 'Mockingbird (Русский перевод)', artist: 'Eminem', genre: 'Хип-хоп' };
      const en3 = { title: 'Do I Wanna Know?', artist: 'Arctic Monkeys', genre: 'Indie Rock' };
      const en4 = { title: 'Murder In My Mind', artist: 'Kordhell', genre: 'Drift Phonk' };

      expect(isTrackLanguageMatch(en1, 'en')).toBe(true);
      expect(isTrackLanguageMatch(en2, 'en')).toBe(true);
      expect(isTrackLanguageMatch(en3, 'en')).toBe(true);
      expect(isTrackLanguageMatch(en4, 'en')).toBe(true);

      expect(isTrackLanguageMatch(en1, 'ru')).toBe(false);
      expect(isTrackLanguageMatch(en2, 'ru')).toBe(false);
      expect(isTrackLanguageMatch(en3, 'ru')).toBe(false);
      expect(isTrackLanguageMatch(en4, 'ru')).toBe(false);

      // 'all' language accepts everything
      expect(isTrackLanguageMatch(ru1, 'all')).toBe(true);
      expect(isTrackLanguageMatch(en1, 'all')).toBe(true);
    });

    it('getStarterCandidates should strictly filter by requested language', () => {
      const ruStarters = service.getStarterCandidates('all', 10, 'ru');
      expect(ruStarters.length).toBeGreaterThan(0);
      for (const t of ruStarters) {
        expect(isTrackLanguageMatch(t, 'ru')).toBe(true);
        expect(isTrackLanguageMatch(t, 'en')).toBe(false);
      }

      const enStarters = service.getStarterCandidates('all', 10, 'en');
      expect(enStarters.length).toBeGreaterThan(0);
      for (const t of enStarters) {
        expect(isTrackLanguageMatch(t, 'en')).toBe(true);
        expect(isTrackLanguageMatch(t, 'ru')).toBe(false);
      }
    });
  });

  describe('Collaborations (feats) and Style-based matching', () => {
    it('should normalize Unda Under / Onda Andar variations to unda under', () => {
      expect(normalizeArtist('Онда Андар')).toBe('unda under');
      expect(normalizeArtist('онда андер')).toBe('unda under');
      expect(normalizeArtist('Унда Ундер')).toBe('unda under');
      expect(normalizeArtist('Onda Andar')).toBe('unda under');
      expect(normalizeArtist('Unda Under')).toBe('unda under');
      expect(isRussianArtist('Unda Under')).toBe(true);
      expect(isRussianArtist('Онда Андар')).toBe(true);
    });

    it('should extract all artists from complex feat patterns across artist and title', () => {
      expect(extractAllArtists('163ONMYNECK', 'ПЕРЕВЕС (feat. SEEMEE)')).toEqual(['163ONMYNECK', 'SEEMEE']);
      expect(extractAllArtists('MЮSLY', 'Телепорт х Онда Андар')).toEqual(['MЮSLY', 'Онда Андар']);
      expect(extractAllArtists('Boulevard Depo', 'ВОТОНЯ (при уч. SEEMEE)')).toEqual(['Boulevard Depo', 'SEEMEE']);
      expect(extractAllArtists('OG Buda feat. Mayot, 163onmyneck', 'Сайфер')).toEqual(['OG Buda', 'Mayot', '163onmyneck']);
      expect(extractAllArtists('мор', 'кашалот (x онда андар)')).toEqual(['мор', 'онда андар']);
      expect(extractAllArtists('Unda Under feat. Metox', 'Ночной')).toEqual(['Unda Under', 'Metox']);
    });

    it('should detect direct seed features with isCollaborationTrack', () => {
      const seedArtists = ['unda under'];

      const directFeat: Track = {
        id: 'feat-1',
        title: 'Телепорт',
        artist: 'MЮSLY х Онда Андар',
        duration: 160,
        audioUrl: 'http://test/1.mp3',
        genre: 'Underground Rap',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      const result = isCollaborationTrack(directFeat, seedArtists);
      expect(result.isCollab).toBe(true);
      expect(result.isDirectSeedFeat).toBe(true);
      expect(result.coArtists).toContain('mюsly');

      const nonFeat: Track = {
        id: 'solo-1',
        title: 'Соло',
        artist: 'Unda Under',
        duration: 150,
        audioUrl: 'http://test/2.mp3',
        genre: 'Rap',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      const soloResult = isCollaborationTrack(nonFeat, seedArtists);
      expect(soloResult.isCollab).toBe(false);
      expect(soloResult.isDirectSeedFeat).toBe(false);
    });

    it('should match tracks with similar sonic style vectors even when genre strings differ', () => {
      const seedTrack: Track = {
        id: 'seed-1',
        title: 'Грустный бит',
        artist: 'Unda Under',
        duration: 170,
        audioUrl: 'http://test/seed.mp3',
        genre: 'Rap',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      const similarVibeTrack: Track = {
        id: 'cand-1',
        title: 'Ночной дождь',
        artist: 'Metox',
        duration: 165,
        audioUrl: 'http://test/cand.mp3',
        genre: 'Alternative / Hip-Hop', // Different genre label
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      const seedVec = service.extractTrackVector(seedTrack);
      const candVec = service.extractTrackVector(similarVibeTrack);

      const seedNorm = service.computeVectorNorm(seedVec);
      const similarity = service.cosineSimilarityFast(seedVec, seedNorm, candVec);

      // Both tracks are hiphop/rap mood, similarity should be high (>= 0.75)
      expect(similarity).toBeGreaterThan(0.75);
    });
  });

  describe('Starter Anti-Repetition and Diverse Wave Launch', () => {
    it('should record starter used and persist to recentStarterIds and recentStarterArtists', () => {
      const testTrack: Track = {
        id: 'starter-test-1',
        title: 'Би-2 Хит',
        artist: 'Би-2',
        duration: 180,
        audioUrl: '/api/stream?title=test',
        genre: 'Rock',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };

      expect(service.isRecentStarter(testTrack)).toBe(false);
      expect(service.isRecentStarterArtist('Би-2')).toBe(false);

      service.recordStarterUsed(testTrack);

      expect(service.isRecentStarter(testTrack)).toBe(true);
      expect(service.isRecentStarterArtist('Би-2')).toBe(true);
      expect(service.getRecentStarterIds().has('starter-test-1')).toBe(true);
    });

    it('pickDiverseStarterTrack should never pick the same starter consecutively when user has library tracks', () => {
      mockLibraryService.tracks.set([
        {
          id: 'lib-1',
          title: 'Track One',
          artist: 'Artist A',
          duration: 180,
          audioUrl: '/api/stream?1',
          genre: 'Rock',
          format: 'mp3',
          plays: 50,
          isFavorite: true,
          addedAt: '2026-01-01',
        },
        {
          id: 'lib-2',
          title: 'Track Two',
          artist: 'Artist B',
          duration: 200,
          audioUrl: '/api/stream?2',
          genre: 'Rock',
          format: 'mp3',
          plays: 10,
          isFavorite: false,
          addedAt: '2026-01-01',
        },
      ]);
      mockLibraryService.mixConfig.set({
        mood: 'all',
        source: 'balanced',
        language: 'all',
      });

      const firstPick = service.pickDiverseStarterTrack('all', 'all');
      expect(firstPick).toBeTruthy();

      // Record first pick as consumed
      service.recordStarterUsed(firstPick);

      // Second pick must NOT be the exact same track!
      const secondPick = service.pickDiverseStarterTrack('all', 'all');
      expect(secondPick).toBeTruthy();
      expect(secondPick?.id).not.toBe(firstPick?.id);
    });

    it('getStarterCandidates should strictly exclude recently used starters', () => {
      const candidates = service.getStarterCandidates('all', 10);
      expect(candidates.length).toBeGreaterThan(0);
      const chosen = candidates[0];

      service.recordStarterUsed(chosen);

      const nextCandidates = service.getStarterCandidates('all', 10);
      expect(nextCandidates.some((t) => t.id === chosen.id)).toBe(false);
    });

    it('blends session vibe from completed/liked tracks into target vector', () => {
      const before = service.getTargetVectorForMood('all');
      const energeticPhonk: Track = {
        id: 'sv-1',
        title: 'Drift Phonk',
        artist: 'Kordhell',
        duration: 150,
        audioUrl: 'u',
        genre: 'Phonk',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };
      service.recordTrackCompletion(energeticPhonk);
      service.recordTrackCompletion({ ...energeticPhonk, id: 'sv-2', title: 'Neon Drift' });
      service.recordTrackLike({ ...energeticPhonk, id: 'sv-3', title: 'Night Bass' });

      const after = service.getTargetVectorForMood('all');
      expect(after.energy).toBeGreaterThan(before.energy);
      expect(after.electronic).toBeGreaterThan(before.electronic);

      service.clearSessionVibe();
    });

    it('applies skip penalty by progress ratio and temporary session artist cooldown', () => {
      const track: Track = {
        id: 'sk-1',
        title: 'Loud Track',
        artist: 'SkipArtist',
        duration: 200,
        audioUrl: 'u',
        genre: 'Electronic',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };
      const target = service.getTargetVectorForMood('all');
      const norm = service.computeVectorNorm(target);
      const baseScore = service.scoreTrack({ ...track, id: 'sk-other' }, 'all', target, norm);

      // Late skip (>=30%) must be neutral
      const beforeLate = service.tasteVector().energy;
      service.recordTrackSkip(track, 90, 0.45);
      expect(service.tasteVector().energy).toBe(beforeLate);

      // Quick skip (<15s) applies penalty & session artist cooldown
      service.recordTrackSkip(track, 5, 0.025);
      service.recordTrackSkip({ ...track, id: 'sk-2' }, 6, 0.03);
      const cooledScore = service.scoreTrack({ ...track, id: 'sk-other' }, 'all', target, norm);
      expect(baseScore - cooledScore).toBeGreaterThanOrEqual(80);
    });

    it('boosts matching tracks with momentum score', () => {
      const baseTrack: Track = {
        id: 'mm-1',
        title: 'Normal Song',
        artist: 'Artist M',
        duration: 180,
        audioUrl: 'u',
        genre: 'Pop',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      };
      const target = service.getTargetVectorForMood('all');
      const norm = service.computeVectorNorm(target);
      const normalScore = service.scoreTrack(baseTrack, 'all', target, norm);
      const risingScore = service.scoreTrack({ ...baseTrack, id: 'mm-2', momentum: 0.9 }, 'all', target, norm);

      expect(risingScore).toBeGreaterThan(normalScore + 15);
    });
  });
});
