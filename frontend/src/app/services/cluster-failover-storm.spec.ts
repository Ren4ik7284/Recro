import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AuthService } from './auth.service';
import { LibraryService } from './library.service';
import { AudioService } from './audio.service';
import { MOSCOW_DIRECT_NODE, MOSCOW_NODE, RENDER_NODE, getClusterCandidates, getNodeDisplayName, isCloudColdStartNode } from '../models/cluster.config';

describe('Dead-host cluster failover & playback storm prevention', () => {
  let libraryService: LibraryService;
  let audioService: AudioService;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    TestBed.configureTestingModule({
      providers: [AuthService, LibraryService, AudioService],
    });
    libraryService = TestBed.inject(LibraryService);
    audioService = TestBed.inject(AudioService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('coalesces concurrent health probes and enters offline cooldown when all nodes fail', async () => {
    (libraryService as any).lastClusterDownAt = 0;
    (libraryService as any).activeHealthCheckPromise = null;
    (libraryService as any).activeBackendUrl = MOSCOW_DIRECT_NODE;
    fetchSpy.mockClear();

    const failoverEvents: any[] = [];
    const listener = (e: Event) => failoverEvents.push((e as CustomEvent).detail);
    window.addEventListener('recro:cluster-failover', listener);

    try {
      await Promise.all([
        libraryService.checkBackendHealth(true),
        libraryService.checkBackendHealth(true),
        libraryService.checkBackendHealth(true),
      ]);

      // All 3 concurrent callers share a single probe race (1 call per candidate node, not 3x)
      expect(fetchSpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect(libraryService.isBackendOnline()).toBe(false);
      expect(libraryService.isClusterInOfflineCooldown()).toBe(true);
      // fallback_error must never fire recro:cluster-failover or ping-pong AudioService
      expect(failoverEvents.length).toBe(0);

      // Subsequent calls during cooldown short-circuit without firing network requests
      const callsBeforeCooldown = fetchSpy.mock.calls.length;
      await libraryService.checkBackendHealth(true);
      await expect(libraryService.fetchJsonWithClusterFailover('/api/recommendations')).rejects.toThrow(/cooldown/i);
      expect(fetchSpy.mock.calls.length).toBe(callsBeforeCooldown);
    } finally {
      window.removeEventListener('recro:cluster-failover', listener);
    }
  });

  it('ignores fallback_error failover events in AudioService and stops duplicate failure retries cleanly', () => {
    const seekSpy = vi.spyOn(audioService, 'seek').mockImplementation(() => {});
    audioService.currentTrack.set({
      id: 'online-1',
      title: 'Test Track',
      artist: 'Test Artist',
      duration: 180,
      audioUrl: `${MOSCOW_NODE}/api/stream?title=Test`,
      genre: 'Pop',
      format: 'mp3',
      plays: 0,
      isFavorite: false,
      addedAt: '2026-01-01',
    });
    audioService.isPlaying.set(true);

    // Must NOT restart playback when all cluster nodes are dead (fallback_error)
    (audioService as any).handleRealtimeClusterFailover(MOSCOW_NODE, MOSCOW_DIRECT_NODE, 'fallback_error', 'Moscow');
    expect(seekSpy).not.toHaveBeenCalled();

    // During offline cooldown, handlePlaybackFailure stops cleanly once without ping-pong failover
    (libraryService as any).lastClusterDownAt = Date.now();
    (libraryService as any).isBackendOnline.set(false);
    const failoverSpy = vi.spyOn(libraryService, 'failoverBackend');

    (audioService as any).currentPlayRequestId = 42;
    (audioService as any).handledFailureRequestId = -1;
    (audioService as any).handlePlaybackFailure('native_error');
    (audioService as any).handlePlaybackFailure('play_rejection');

    expect(failoverSpy).not.toHaveBeenCalled();
  });

  it('includes Render node in cluster candidates and formats its display name', () => {
    expect(getNodeDisplayName(RENDER_NODE)).toBe('Render (Франкфурт)');
    expect(getNodeDisplayName(MOSCOW_NODE)).toBe('Основной (recro-player.ru)');
    expect(isCloudColdStartNode(MOSCOW_NODE)).toBe(false);
    expect(isCloudColdStartNode(RENDER_NODE)).toBe(true);
    expect(isCloudColdStartNode('http://localhost:8085')).toBe(false);
    expect(getClusterCandidates().length).toBeGreaterThanOrEqual(1);
    expect(MOSCOW_NODE).toBe('https://recro-player.ru');
  });

  it('does not failover back onto nodes previously marked unreachable', async () => {
    const origLocation = window.location;
    vi.stubGlobal('location', {
      ...origLocation,
      hostname: 'recro-player.vercel.app',
      origin: 'https://recro-player.vercel.app',
      protocol: 'https:',
    });
    try {
      (libraryService as any).activeBackendUrl = RENDER_NODE;
      (libraryService as any).markNodeUnreachable(MOSCOW_NODE);

      const next = await libraryService.failoverBackend();
      expect(next).toBe(RENDER_NODE);
      expect(libraryService.isNodeUnreachable(MOSCOW_NODE)).toBe(true);

      fetchSpy.mockClear();
      fetchSpy.mockResolvedValueOnce(new Response('ok', { status: 200 }));
      await libraryService.checkBackendHealth(true);
      const fetchedUrls = fetchSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(fetchedUrls.some((u: string) => u.includes('recro-player.ru'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('short-circuits health checks and API failover when navigator.onLine is false', async () => {
    const origNavigator = window.navigator;
    vi.stubGlobal('navigator', { ...origNavigator, onLine: false });
    try {
      (libraryService as any).lastClusterDownAt = 0;
      (libraryService as any).activeHealthCheckPromise = null;
      fetchSpy.mockClear();

      await libraryService.checkBackendHealth(true);
      await expect(libraryService.fetchJsonWithClusterFailover('/api/home')).rejects.toThrow(/offline/i);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(libraryService.isBackendOnline()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caps fallback timeout on secondary cloud-cold-start candidates to avoid 60s double waits', async () => {
    const origLocation = window.location;
    const origSetTimeout = globalThis.setTimeout;
    const recordedTimeouts: number[] = [];
    vi.stubGlobal('location', {
      ...origLocation,
      hostname: 'recro-player.vercel.app',
      origin: 'https://recro-player.vercel.app',
      protocol: 'https:',
    });
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: any, ms?: number, ...args: any[]) => {
      if (typeof ms === 'number' && ms >= 6500) {
        recordedTimeouts.push(ms);
      }
      return origSetTimeout(cb, ms, ...args);
    }) as any);

    try {
      (libraryService as any).lastClusterDownAt = 0;
      (libraryService as any).activeBackendUrl = RENDER_NODE;
      (libraryService as any).unreachableNodes.clear();
      fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(libraryService.fetchJsonWithClusterFailover('/api/home', undefined, 6500)).rejects.toThrow();
      // Primary cloud request gets 30s, secondary Vercel VPS proxy caps at requested timeout (6500ms) without 60s double wait
      expect(recordedTimeouts).toContain(30000);
      expect(recordedTimeouts).toContain(6500);
      expect(recordedTimeouts.filter((t) => t === 30000).length).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not blacklist a healthy node on a single transient non-5xx request error', async () => {
    (libraryService as any).lastClusterDownAt = 0;
    (libraryService as any).activeBackendUrl = MOSCOW_NODE;
    (libraryService as any).unreachableNodes.clear();
    (libraryService as any).nodeFailureCounts.clear();
    let lyricsCalls = 0;
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/health')) {
        return new Response('ok', { status: 200 });
      }
      lyricsCalls++;
      if (lyricsCalls === 1) {
        throw new Error('timeout');
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    await expect(libraryService.fetchJsonWithClusterFailover('/api/lyrics', undefined, 3500)).resolves.toEqual({ ok: true });
    expect(libraryService.isNodeUnreachable(MOSCOW_NODE)).toBe(false);
  });

  it('advances past a single unplayable library track and stops after 3 consecutive failures', () => {
    vi.useFakeTimers();
    try {
      const nextSpy = vi.spyOn(audioService, 'next').mockResolvedValue();
      const tracks = [1, 2, 3, 4].map((i) => ({
        id: `lib-${i}`,
        title: `Track ${i}`,
        artist: 'Artist',
        duration: 180,
        audioUrl: `${MOSCOW_NODE}/api/stream?id=lib-${i}`,
        genre: 'Pop',
        format: 'mp3' as const,
        plays: 0,
        isFavorite: false,
        addedAt: '2026-01-01',
      }));
      audioService.queue.set(tracks);
      audioService.queueIndex.set(0);
      audioService.currentTrack.set(tracks[0]);
      audioService.isPlaying.set(true);

      // Simulate exhausted retries on track 1 (library queue, not mix) -> advances to next track
      (audioService as any).consecutiveErrorCount = 2;
      (audioService as any).consecutiveTrackFailures = 0;
      (audioService as any).currentPlayRequestId = 10;
      (audioService as any).handledFailureRequestId = -1;
      (audioService as any).handlePlaybackFailure('native_error');
      vi.advanceTimersByTime(500);
      expect(nextSpy).toHaveBeenCalledTimes(1);

      // Simulate 3rd consecutive failing track -> stops cleanly instead of looping forever
      (audioService as any).consecutiveErrorCount = 2;
      (audioService as any).consecutiveTrackFailures = 2;
      (audioService as any).currentPlayRequestId = 11;
      (audioService as any).handledFailureRequestId = -1;
      (audioService as any).handlePlaybackFailure('native_error');
      vi.advanceTimersByTime(500);
      expect(nextSpy).toHaveBeenCalledTimes(1);
      expect(audioService.isPlaying()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
