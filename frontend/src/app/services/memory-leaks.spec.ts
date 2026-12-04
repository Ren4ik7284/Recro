import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { LibraryService } from './library.service';
import { LiveBackgroundService } from './live-background.service';
import { TimerService } from './timer.service';
import { ThemeService } from './theme.service';
import { OfflineService } from './offline.service';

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
});
