import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { LibraryService } from './library.service';
import { AudioService } from './audio.service';
import { BpmService } from './bpm.service';
import { VisualizerComponent } from '../components/visualizer/visualizer.component';
import { WavySliderComponent } from '../components/wavy-slider/wavy-slider.component';
import { LiveBackgroundService } from './live-background.service';
import { TimerService } from './timer.service';
import { ThemeService } from './theme.service';
import { OfflineService } from './offline.service';
import { RecommendationService } from './recommendation.service';
import { AuthService } from './auth.service';
import { signal } from '@angular/core';

describe('Memory leak regressions', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  let activeBlobUrls: Set<string>;
  let blobCounter: number;

  beforeEach(() => {
    localStorage.clear();
    activeBlobUrls = new Set<string>();
    blobCounter = 0;

    URL.createObjectURL = vi.fn(() => {
      const url = `blob:http://localhost/test-${++blobCounter}`;
      activeBlobUrls.add(url);
      return url;
    });

    URL.revokeObjectURL = vi.fn((url: string) => {
      activeBlobUrls.delete(url);
    });
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('revokes Blob URLs when uploaded local tracks are deleted or cleared', async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), LibraryService, OfflineService],
    });
    const library = TestBed.inject(LibraryService);

    // Mock Audio metadata probe to settle immediately
    const origAudio = globalThis.Audio;
    (globalThis as any).Audio = class {
      duration = 120;
      addEventListener(ev: string, cb: () => void) {
        if (ev === 'loadedmetadata') queueMicrotask(cb);
      }
      removeEventListener() {}
      pause() {}
      removeAttribute() {}
      load() {}
    };

    try {
      vi.spyOn(library['offlineService'], 'saveBlobOffline').mockResolvedValue(true);
      vi.spyOn(library['offlineService'], 'removeTrackOffline').mockResolvedValue(true);

      const file1 = new File([new Uint8Array(100)], 'Artist - Song 1.mp3', { type: 'audio/mpeg' });
      const file2 = new File([new Uint8Array(100)], 'Artist - Song 2.mp3', { type: 'audio/mpeg' });
      const file3 = new File([new Uint8Array(100)], 'Artist - Song 3.mp3', { type: 'audio/mpeg' });

      const t1 = await library.addUploadedFile(file1);
      const t2 = await library.addUploadedFile(file2);
      const t3 = await library.addUploadedFile(file3);

      expect(activeBlobUrls.size).toBe(3);

      library.deleteTrack(t1.id);
      expect(activeBlobUrls.has(t1.audioUrl)).toBe(false);
      expect(activeBlobUrls.size).toBe(2);

      library.deleteTrack(t2.id);
      library.deleteTrack(t3.id);
      expect(activeBlobUrls.size).toBe(0);

      await library.addUploadedFile(file1);
      expect(activeBlobUrls.size).toBe(1);
      library.clearAllTracks();
      expect(activeBlobUrls.size).toBe(0);
    } finally {
      (globalThis as any).Audio = origAudio;
    }
  });

  it('revokes local Blob URLs when LiveBackgroundService replaces them with server URL or removes custom file', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: '/cache/bg_compressed.mp4', mediaType: 'video' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), LiveBackgroundService, ThemeService],
    });
    const bg = TestBed.inject(LiveBackgroundService);

    for (let i = 0; i < 3; i++) {
      const file = new File([new Uint8Array(64)], `bg_${i}.gif`, { type: 'image/gif' });
      await bg.handleFileUpload(file);
      // Wait for fetch promise chain to resolve
      await new Promise((r) => setTimeout(r, 20));
      await bg.removeCustomFile();
    }

    expect(activeBlobUrls.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('closes AudioContext after TimerService finish chime completes or on repeated chimes', () => {
    vi.useFakeTimers();

    const instances: { state: string; close: ReturnType<typeof vi.fn> }[] = [];
    const origAudioCtx = (window as any).AudioContext;

    (window as any).AudioContext = class {
      currentTime = 0;
      state = 'running';
      destination = {};
      close = vi.fn().mockImplementation(async () => {
        this.state = 'closed';
      });
      resume = vi.fn().mockResolvedValue(undefined);
      createOscillator = () => ({
        type: 'sine',
        frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as any,
      });
      createGain = () => ({
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      constructor() {
        instances.push(this);
      }
    };

    try {
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection(), TimerService],
      });
      const timer = TestBed.inject(TimerService);

      (timer as any).playFinishChime();
      (timer as any).playFinishChime();
      (timer as any).playFinishChime();

      expect(instances.length).toBe(3);
      // First two contexts were closed immediately when the next chime started
      expect(instances[0].close).toHaveBeenCalledTimes(1);
      expect(instances[1].close).toHaveBeenCalledTimes(1);

      // Advance past the 2.8s cleanup fallback for the third context
      vi.advanceTimersByTime(3000);
      expect(instances[2].close).toHaveBeenCalledTimes(1);
      expect(instances.every((c) => c.state === 'closed')).toBe(true);
    } finally {
      (window as any).AudioContext = origAudioCtx;
    }
  });

  it('prevents infinite onCoverError loops on apostrophe titles and settles on SVG data URI', () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), LibraryService],
    });
    const lib = TestBed.inject(LibraryService);

    const img = document.createElement('img');
    img.src = `${lib.getBackendUrl()}/api/cover?url=https%3A%2F%2Fis1-ssl.mzstatic.com%2Fbroken.jpg&w=120`;

    const assignments: string[] = [];
    let currentSrc = img.src;
    Object.defineProperty(img, 'src', {
      get: () => currentSrc,
      set: (val: string) => {
        assignments.push(val);
        currentSrc = new URL(val, window.location.origin).href;
      },
      configurable: true,
    });

    const track = { title: "It's the Most Wonderful Time", artist: "Andy's Band" };
    // 1st error: attempts backend fallback once (canonical URL has %27 while fallback has raw apostrophe)
    lib.handleCoverError({ target: img } as unknown as Event, track);
    expect(assignments.length).toBe(1);
    expect(assignments[0]).toContain('/api/cover?title=');
    expect(currentSrc).toContain('%27');

    // 2nd error: fallback itself fails -> switches to inline SVG placeholder immediately
    lib.handleCoverError({ target: img } as unknown as Event, track);
    expect(assignments.length).toBe(2);
    expect(currentSrc.startsWith('data:image/svg+xml')).toBe(true);

    // 3rd+ error: completely stops (never retries network)
    lib.handleCoverError({ target: img } as unknown as Event, track);
    lib.handleCoverError({ target: img } as unknown as Event, track);
    expect(assignments.length).toBe(2);
  });

  it('routes external CDN artwork through /api/cover with bounded width parameter', () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), LibraryService],
    });
    const lib = TestBed.inject(LibraryService);

    const artistUrl = lib.formatCoverUrl(
      'https://image-cdn-ak.spotifycdn.com/image/ab6761610000e5ebaf20f7db5288bce9beede034',
      undefined,
      'Justin Bieber',
      240
    );
    expect(artistUrl).toContain('/api/cover?url=');
    expect(artistUrl).toContain('&w=240');

    const trackRowUrl = lib.formatCoverUrl(
      '/api/cover?url=https%3A%2F%2Fis1-ssl.mzstatic.com%2Fcover.jpg',
      'Track',
      'Artist',
      120
    );
    expect(trackRowUrl).toContain('/api/cover?url=');
    expect(trackRowUrl).toContain('&w=120');
  });

  it('deduplicates concurrent getHomeExplore() calls into a single /api/home fetch', async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), LibraryService],
    });
    const lib = TestBed.inject(LibraryService);

    const fetchSpy = vi.spyOn(lib as any, 'fetchWithClusterFailover').mockResolvedValue(
      new Response(
        JSON.stringify({
          popular_tracks: [],
          popular_artists: [],
          popular_albums: [],
          charts: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const [a, b] = await Promise.all([lib.getHomeExplore(), lib.getHomeExplore()]);
    expect(a).toBeTruthy();
    expect(b).toBe(a);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('bounds cover preload width to 120px and clears preloadCoverImg on stopPlayback', async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), AudioService, LibraryService],
    });
    const audio = TestBed.inject(AudioService);
    const lib = TestBed.inject(LibraryService);
    const formatSpy = vi.spyOn(lib, 'formatCoverUrl');

    const nextTrack = {
      id: 'next-1',
      title: 'Next Song',
      artist: 'Artist',
      duration: 180,
      audioUrl: '/api/stream?id=next-1',
      coverUrl: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
      genre: 'Pop',
      format: 'mp3' as const,
      plays: 0,
      isFavorite: false,
      addedAt: '2026-01-01',
    };

    audio.queue.set([
      { ...nextTrack, id: 'cur-1', title: 'Cur Song' },
      nextTrack,
    ]);
    audio.queueIndex.set(0);

    await (audio as any).preloadNextTrack();

    expect(formatSpy).toHaveBeenCalledWith(nextTrack.coverUrl, nextTrack.title, nextTrack.artist, 120);
    const preloadImg = (audio as any).preloadCoverImg as HTMLImageElement | null;
    expect(preloadImg).toBeTruthy();
    expect(preloadImg?.src).toContain('w=120');

    audio.stopPlayback();
    expect((audio as any).preloadCoverImg).toBeNull();
  });

  it('bounds visualizer color extraction cover request to 120px thumbnail', () => {
    TestBed.configureTestingModule({
      imports: [VisualizerComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(VisualizerComponent);
    const comp = fixture.componentInstance;
    const lib = TestBed.inject(LibraryService);
    const formatSpy = vi.spyOn(lib, 'formatCoverUrl');

    (comp as any).updateTrackColor({
      id: 'vis-1',
      title: 'Visual Track',
      artist: 'Visual Artist',
      duration: 120,
      audioUrl: '/api/stream?id=vis-1',
      coverUrl: 'https://is1-ssl.mzstatic.com/image/thumb/cover.jpg',
      genre: 'Electronic',
      format: 'mp3',
      plays: 0,
      isFavorite: false,
      addedAt: '2026-01-01',
    });

    expect(formatSpy).toHaveBeenCalledWith(
      'https://is1-ssl.mzstatic.com/image/thumb/cover.jpg',
      'Visual Track',
      'Visual Artist',
      120
    );
    fixture.destroy();
  });

  it('checks WavySliderComponent visibility without per-frame getBoundingClientRect calls', () => {
    TestBed.configureTestingModule({
      imports: [WavySliderComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(WavySliderComponent);
    const comp = fixture.componentInstance;
    fixture.detectChanges();

    (comp as any).cachedWidth = 300;
    (comp as any).cachedHeight = 24;
    (comp as any).isIntersecting = true;

    const hostRectSpy = vi.spyOn(fixture.nativeElement, 'getBoundingClientRect');
    expect((comp as any).isVisible()).toBe(true);
    expect(hostRectSpy).not.toHaveBeenCalled();

    (comp as any).cachedWidth = 0;
    expect((comp as any).isVisible()).toBe(false);
    expect(hostRectSpy).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('stops BpmService detection loop when WebAudio frequency data remains unavailable', () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), BpmService, AudioService],
    });
    const bpm = TestBed.inject(BpmService);
    const audio = TestBed.inject(AudioService);
    audio.isPlaying.set(true);
    vi.spyOn(audio, 'getAudioFrequencyData').mockReturnValue(false);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1 as any);

    (bpm as any).currentTrackId = 'opaque-1';
    (bpm as any).isDetecting.set(true);
    (bpm as any).detectStartTime = performance.now();
    (bpm as any).lastSampleTime = 0;
    (bpm as any).unavailableFrames = 59;

    (bpm as any).loopDetect();

    expect(bpm.isDetecting()).toBe(false);
    rafSpy.mockRestore();
  });

  it('defers RecommendationService history sync and discovery prewarm on startup', async () => {
    const mockLib = {
      mixConfig: signal({ mood: 'all', source: 'discovery_heavy', language: 'all' }),
      dislikedTrackIds: signal(new Set<string>()),
      tracks: signal([
        {
          id: 't1',
          title: 'Test Track',
          artist: 'Test Artist',
          duration: 180,
          audioUrl: '/api/stream?id=t1',
          genre: 'Rock',
          format: 'mp3',
          plays: 1,
          isFavorite: true,
          addedAt: '2026-01-01',
        },
      ]),
      playlists: signal([]),
      getStorageUserId: () => 'test-user',
      isDisliked: () => false,
      isArtistDisliked: () => false,
      isBackendOnline: () => true,
      isClusterInOfflineCooldown: () => false,
      getHistory: vi.fn().mockResolvedValue([]),
      discoverWave: vi.fn().mockResolvedValue([]),
      getRecommendations: vi.fn().mockResolvedValue([]),
      getSimilarTracks: vi.fn().mockResolvedValue([]),
    };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        RecommendationService,
        { provide: LibraryService, useValue: mockLib },
      ],
    });
    const rec = TestBed.inject(RecommendationService);
    await Promise.resolve();

    expect(mockLib.getHistory).not.toHaveBeenCalled();
    expect(mockLib.discoverWave).not.toHaveBeenCalled();
    expect(mockLib.getRecommendations).not.toHaveBeenCalled();
    expect(rec.isMixActive()).toBe(false);
  });

  it('processes OfflineService downloads sequentially (concurrency=1) and bounds Blob URLs', async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), OfflineService, LibraryService, AuthService],
    });
    const offline = TestBed.inject(OfflineService);

    let inFlight = 0;
    let maxInFlight = 0;
    vi.spyOn(offline, 'saveTrackOffline').mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return true;
    });

    const tracks = [1, 2, 3].map((i) => ({
      id: `off-${i}`,
      title: `Track ${i}`,
      artist: 'Artist',
      duration: 180,
      audioUrl: `/api/stream?id=off-${i}`,
      genre: 'Pop',
      format: 'mp3' as const,
      plays: 0,
      isFavorite: false,
      isOffline: true,
      addedAt: '2026-01-01',
    }));

    offline.enqueueOfflineSync(tracks, 0);
    await new Promise((r) => setTimeout(r, 450));
    expect(maxInFlight).toBe(1);

    (offline as any).blobUrlByTrackId.set('a', 'blob:http://localhost/test-a');
    (offline as any).blobUrlByTrackId.set('b', 'blob:http://localhost/test-b');
    (offline as any).blobUrlByTrackId.set('c', 'blob:http://localhost/test-c');
    (offline as any).blobUrlByTrackId.set('d', 'blob:http://localhost/test-d');
    (offline as any).evictExcessBlobUrls('d');
    expect((offline as any).blobUrlByTrackId.size).toBe(3);
    expect((offline as any).blobUrlByTrackId.has('a')).toBe(false);
  });

  it('does not mirror profile data into recro_user_data cookie in AuthService.updateProfile', async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), AuthService],
    });
    const auth = TestBed.inject(AuthService);
    await auth.updateProfile({ username: 'Tester', avatar_url: 'data:image/png;base64,AAA' });
    expect(document.cookie).not.toContain('recro_user_data=');
  });

  it('short-circuits LibraryService.syncWithBackendOnStartup when server reports unchanged', async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), LibraryService, AuthService],
    });
    const lib = TestBed.inject(LibraryService);
    const auth = TestBed.inject(AuthService);

    vi.spyOn(auth, 'isAuthenticated').mockReturnValue(true);
    lib.tracks.set([
      {
        id: 't-keep',
        title: 'Keep',
        artist: 'Artist',
        duration: 120,
        audioUrl: '/api/stream?id=t-keep',
        genre: 'Pop',
        format: 'mp3',
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      },
    ]);
    localStorage.setItem((lib as any).STORAGE_KEY_CLOUD_UPDATED_AT, '123456');

    const fetchSpy = vi.spyOn(lib, 'fetchJsonWithClusterFailover').mockResolvedValue({
      unchanged: true,
      updated_at: 123456,
    });

    await lib.syncWithBackendOnStartup(false);
    expect(fetchSpy).toHaveBeenCalledWith('/api/sync?since=123456', expect.any(Object), 3500);
    expect(lib.isCloudSynced()).toBe(true);
  });

  it('preloads idx+1 into a single revocable Blob slot and warms idx+2 sequentially on server only', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('prefetch=1')) {
        return new Response(null, { status: 204 });
      }
      const bytes = new Uint8Array(64 * 1024);
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mp4',
          'Content-Length': String(bytes.byteLength),
        },
      });
    }));

    try {
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection(), AudioService, LibraryService],
      });
      const audio = TestBed.inject(AudioService);
      const makeTrack = (id: string) => ({
        id,
        title: `Track ${id}`,
        artist: 'Artist',
        duration: 180,
        audioUrl: `/api/stream?id=${id}`,
        genre: 'Pop',
        format: 'mp3' as const,
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      });
      audio.queue.set([makeTrack('t0'), makeTrack('t1'), makeTrack('t2')]);
      audio.queueIndex.set(0);

      audio.preloadNextTrack();
      await new Promise((r) => setTimeout(r, 40));

      const streamCalls = calls.filter((u) => u.includes('/api/stream'));
      expect(streamCalls.length).toBe(3);
      expect(streamCalls[0]).toContain('id=t1');
      expect(streamCalls[0]).toContain('prefetch=1');
      expect(streamCalls[1]).toContain('id=t1');
      expect(streamCalls[1]).not.toContain('prefetch=1');
      expect(streamCalls[2]).toContain('id=t2');
      expect(streamCalls[2]).toContain('prefetch=1');
      expect(activeBlobUrls.size).toBe(1);
      expect((audio as any).preloadedAudioTrackId).toBe('t1');

      audio.stopPlayback();
      expect(activeBlobUrls.size).toBe(0);
      expect((audio as any).preloadedAudioBlobUrl).toBeNull();
      expect((audio as any).activePreloadedBlobUrl).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
