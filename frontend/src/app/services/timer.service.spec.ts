import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TimerService } from './timer.service';
import { AudioService } from './audio.service';
import { LibraryService } from './library.service';
import { RecommendationService } from './recommendation.service';
import { NavigationService } from './navigation.service';
import { I18nService } from './i18n.service';
import { Track } from '../models/track.model';

function createTrack(id: string, duration = 180): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    duration,
    audioUrl: `https://example.com/${id}.mp3`,
    format: 'mp3',
    plays: 0,
    isFavorite: true,
    genre: 'lofi',
    addedAt: new Date().toISOString(),
  };
}

describe('TimerService', () => {
  let service: TimerService;
  let navService: NavigationService;

  const mockTracks = signal<Track[]>([
    createTrack('1', 200),
    createTrack('2', 220),
    createTrack('3', 240),
  ]);

  const mockAudioService = {
    currentTrack: signal<Track | null>(null),
    queue: signal<Track[]>([]),
    queueIndex: signal<number>(-1),
    duration: signal<number>(0),
    currentTime: signal<number>(0),
    isPlaying: signal<boolean>(false),
    playTrack: () => {},
    playNext: () => {},
    play: () => {},
    pause: () => {},
  };

  const mockLibraryService = {
    tracks: mockTracks,
    playlists: signal([]),
    searchOnline: async () => [],
  };

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        TimerService,
        NavigationService,
        I18nService,
        { provide: AudioService, useValue: mockAudioService },
        { provide: LibraryService, useValue: mockLibraryService },
        { provide: RecommendationService, useValue: {} },
      ],
    });
    service = TestBed.inject(TimerService);
    navService = TestBed.inject(NavigationService);
  });

  it('should open and close timer modal and sync with navigation overlay', async () => {
    expect(service.isTimerModalOpen()).toBe(false);

    service.openTimerModal();
    TestBed.flushEffects();
    expect(service.isTimerModalOpen()).toBe(true);
    expect(navService.currentOverlay()).toBe('timer');

    service.closeTimerModal();
    TestBed.flushEffects();
    expect(service.isTimerModalOpen()).toBe(false);
    expect(navService.currentOverlay()).toBe(null);
  });

  it('should not immediately reopen when closeTimerModal(false) runs while overlay is timer', () => {
    service.openTimerModal(true);
    TestBed.flushEffects();
    expect(service.isTimerModalOpen()).toBe(true);

    service.closeTimerModal(false);
    TestBed.flushEffects();
    expect(service.isTimerModalOpen()).toBe(false);
  });

  it('should open modal and generate preview tracks when deep-linked via timer overlay', async () => {
    expect(service.previewTracks().length).toBe(0);
    navService.currentOverlay.set('timer');
    TestBed.flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(service.isTimerModalOpen()).toBe(true);
    expect(service.previewTracks().length).toBeGreaterThan(0);
  });

  it('should sync finish modal with timer-finish overlay', () => {
    navService.currentOverlay.set('timer-finish');
    TestBed.flushEffects();
    expect(service.isFinishModalOpen()).toBe(true);

    service.closeFinishModal();
    TestBed.flushEffects();
    expect(service.isFinishModalOpen()).toBe(false);
  });

  it('should keep timer modal disabled on phone viewports', () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    try {
      service.openTimerModal();
      navService.currentOverlay.set('timer');
      TestBed.flushEffects();
      expect(service.isTimerModalOpen()).toBe(false);

      navService.currentOverlay.set('timer-finish');
      TestBed.flushEffects();
      expect(service.isFinishModalOpen()).toBe(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: prevWidth, configurable: true });
    }
  });
});
