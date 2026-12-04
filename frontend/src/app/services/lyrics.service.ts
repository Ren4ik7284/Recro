import { Injectable, signal, computed, inject, effect, OnDestroy } from '@angular/core';
import { AudioService } from './audio.service';
import { NavigationService } from './navigation.service';
import { LibraryService } from './library.service';
import { Track } from '../models/track.model';

export interface LyricWord {
  text: string;
  startTime: number;
  endTime?: number;
}

export interface LyricLine {
  startTime: number;
  endTime?: number;
  text: string;
  words?: LyricWord[];
}

export interface ParsedLyrics {
  isSynced: boolean;
  isWordByWord: boolean;
  lines: LyricLine[];
  plainText: string;
  raw?: string;
  source: 'lrclib' | 'kugou' | 'embedded' | 'imported' | 'none';
  duration?: number;
}

import { BpmService } from './bpm.service';

@Injectable({
  providedIn: 'root',
})
export class LyricsService implements OnDestroy {
  private readonly audioService = inject(AudioService);
  private readonly navService = inject(NavigationService);
  private readonly libraryService = inject(LibraryService);
  private readonly bpmService = inject(BpmService);
  private visibilityListenerAbort: AbortController | null = null;

  readonly isLyricsOpen = signal<boolean>(false);
  readonly isLoading = signal<boolean>(false);
  readonly currentLyrics = signal<ParsedLyrics | null>(null);
  readonly syncOffsetMs = signal<number>(0);
  readonly lyricsSpeedRate = signal<number>(1.0);
  readonly errorMessage = signal<string | null>(null);
  readonly isAutoScrollLocked = signal<boolean>(false);
  readonly isExternalTrackingActive = signal<boolean>(false);

  // BPM and rhythmic beat duration in ms
  readonly currentBpm = computed(() => this.bpmService.currentBpm());
  readonly beatDurationMs = computed(() => {
    const bpm = this.currentBpm();
    return bpm && bpm > 0 ? Math.round((60 / bpm) * 1000) : 500;
  });

  private lastLoadedTrackId: string | null = null;
  private autoScrollLockTimeout: any = null;
  private currentAbortController: AbortController | null = null;
  private updateIntervalId: ReturnType<typeof setInterval> | null = null;
  readonly precisePlaybackTime = signal<number>(0);

  // True 1:1 synchronization (0.0s): eliminates premature line jumps and rushing
  public static readonly VOCAL_LEAD_TIME_SEC = 0.0;

  private rafId: number | null = null;

  private lastReportedAudioTime = 0;
  private lastAudioTimeTimestamp = 0;
  private lastSmoothedTime = 0;

  /** Высокоточное время воспроизведения без скачков назад */
  getSmoothedCurrentTime(): number {
    const raw = this.audioService.getPreciseCurrentTime();
    if (!this.audioService.isPlaying()) {
      this.lastReportedAudioTime = raw;
      return raw;
    }

    // Если был перемот (скачок назад или резкий скачок вперед > 0.5с) — сбрасываем базу
    if (raw < this.lastReportedAudioTime || Math.abs(raw - this.lastReportedAudioTime) > 0.5) {
      this.lastReportedAudioTime = raw;
      return raw;
    }

    this.lastReportedAudioTime = raw;
    return raw;
  }

  // Balanced vocal lead (~40ms): aligns line highlight naturally with vocal phoneme onset
  // without premature jumps ahead of the singer
  getTempoLeadSec(): number {
    return 0.04;
  }

  // Индекс активной строки текста в зависимости от текущего времени трека и скорости
  readonly activeLineIndex = computed<number>(() => {
    const lyrics = this.currentLyrics();
    if (!lyrics || !lyrics.isSynced || lyrics.lines.length === 0) return -1;

    const speed = this.lyricsSpeedRate();
    const lead = this.getTempoLeadSec();
    const t = Math.max(0, (this.precisePlaybackTime() * speed) + this.syncOffsetMs() / 1000 + lead);

    // До первой фразы вокала держим -1 (вступление/интро без ложной подсветки)
    if (t < lyrics.lines[0].startTime) {
      return -1;
    }

    let activeIdx = -1;
    for (let i = 0; i < lyrics.lines.length; i++) {
      const line = lyrics.lines[i];
      if (line.startTime >= 0 && t >= line.startTime) {
        activeIdx = i;
      } else if (line.startTime > t) {
        break;
      }
    }

    return activeIdx;
  });

  // Текущая звучащая строка текста
  readonly currentLyricLine = computed<LyricLine | null>(() => {
    const lyrics = this.currentLyrics();
    const idx = this.activeLineIndex();
    if (!lyrics || idx < 0 || idx >= lyrics.lines.length) return null;
    return lyrics.lines[idx];
  });

  // Следующая строка текста
  readonly nextLyricLine = computed<LyricLine | null>(() => {
    const lyrics = this.currentLyrics();
    const idx = this.activeLineIndex();
    if (!lyrics || lyrics.lines.length === 0) return null;
    const nextIdx = idx < 0 ? 0 : idx + 1;
    if (nextIdx >= lyrics.lines.length) return null;
    return lyrics.lines[nextIdx];
  });

  // Активная строка подсвечена как звучащая, когда текущее время достигло её начала
  readonly isLineSinging = computed<boolean>(() => {
    const idx = this.activeLineIndex();
    const lyrics = this.currentLyrics();
    if (idx === -1 || !lyrics || idx >= lyrics.lines.length) return false;
    const speed = this.lyricsSpeedRate();
    const lead = this.getTempoLeadSec();
    const t = Math.max(0, (this.precisePlaybackTime() * speed) + this.syncOffsetMs() / 1000 + lead);
    const line = lyrics.lines[idx];
    if (line.startTime < 0 || t < line.startTime) {
      return false;
    }
    if (line.endTime && t > line.endTime) {
      return false;
    }
    return true;
  });

  // Прогресс воспроизведения внутри текущей строки (0..1)
  readonly activeLineProgress = computed<number>(() => {
    const idx = this.activeLineIndex();
    const lyrics = this.currentLyrics();
    if (idx === -1 || !lyrics || idx >= lyrics.lines.length) return 0;

    const currentLine = lyrics.lines[idx];
    if (currentLine.startTime < 0) return 0;

    const speed = this.lyricsSpeedRate();
    const lead = this.getTempoLeadSec();
    const adjustedTime = Math.max(0, (this.precisePlaybackTime() * speed) + this.syncOffsetMs() / 1000 + lead);
    const start = currentLine.startTime;
    const nextLine = lyrics.lines[idx + 1];
    const end = currentLine.endTime || (nextLine && nextLine.startTime >= 0 ? nextLine.startTime : start + 4);

    if (end <= start) return 1;
    if (adjustedTime < start) return 0;
    const progress = (adjustedTime - start) / (end - start);
    return Math.min(1, Math.max(0, progress));
  });

  private lyricsCache = new Map<string, ParsedLyrics>();
  private static readonly CACHE_MAX_SIZE = 60;

  /** FIFO-кэш с лимитом: удаляет самый старый трек при переполнении */
  private setCachedLyrics(trackId: string, lyrics: ParsedLyrics): void {
    if (this.lyricsCache.size >= LyricsService.CACHE_MAX_SIZE) {
      const firstKey = this.lyricsCache.keys().next().value;
      if (firstKey !== undefined) {
        this.lyricsCache.delete(firstKey);
      }
    }
    this.lyricsCache.set(trackId, lyrics);
  }

  resetAllOffsets(): void {
    if (typeof localStorage !== 'undefined') {
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith('signal_lyrics_offset_')) {
            localStorage.removeItem(k);
          }
        }
      } catch {}
    }
    this.syncOffsetMs.set(0);
  }

  constructor() {
    if (typeof window !== 'undefined') {
      // Clear legacy corrupted offsets from older versions once
      if (!localStorage.getItem('recro_lyrics_clean_sync_v2')) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('signal_lyrics_offset_')) {
              localStorage.removeItem(k);
            }
          }
          localStorage.setItem('recro_lyrics_clean_sync_v2', 'true');
        } catch {}
      }

      // Purge any accidental stuck extreme offsets (e.g. user clicked -5s repeatedly thinking it's speed)
      if (!localStorage.getItem('recro_lyrics_clean_extreme_offsets_v3')) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('signal_lyrics_offset_')) {
              const val = parseInt(localStorage.getItem(k) || '0', 10);
              if (Math.abs(val) >= 14000) {
                localStorage.removeItem(k);
              }
            }
          }
          localStorage.setItem('recro_lyrics_clean_extreme_offsets_v3', 'true');
        } catch {}
      }

      // 1. Фоновый таймер — обновляет время только при активном воспроизведении синхронизированного текста (RAF берёт управление когда открыт)
      this.updateIntervalId = setInterval(() => {
        if (!this.isLyricsOpen() && this.audioService.isPlaying() && this.currentLyrics()?.isSynced) {
          this.precisePlaybackTime.set(this.getSmoothedCurrentTime());
        }
      }, 150);

      // 2. Реактивная мгновенная загрузка текста при смене трека (0мс задержки)
      effect(() => {
        const cur = this.audioService.currentTrack();
        if (cur) {
          if (cur.id !== this.lastLoadedTrackId) {
            this.lastLoadedTrackId = cur.id;
            this.precisePlaybackTime.set(0);
            this.currentLyrics.set(null);

            // Синхронно восстанавливаем сохраненное смещение из localStorage без нулевой вспышки
            let initialOffset = 0;
            try {
              const saved = localStorage.getItem(`signal_lyrics_offset_${cur.id}`);
              if (saved !== null) {
                const parsed = parseInt(saved, 10);
                if (!isNaN(parsed) && Math.abs(parsed) < 14000) {
                  initialOffset = parsed;
                } else {
                  // Очищаем застрявшие экстремальные значения
                  localStorage.removeItem(`signal_lyrics_offset_${cur.id}`);
                }
              }
            } catch {}
            this.syncOffsetMs.set(initialOffset);

            // Восстанавливаем сохраненную скорость или детектируем по названию трека
            let initialSpeed = this.detectInitialSpeed(cur);
            try {
              const savedSpeed = localStorage.getItem(`signal_lyrics_speed_${cur.id}`);
              if (savedSpeed !== null) {
                const parsedSpeed = parseFloat(savedSpeed);
                if (!isNaN(parsedSpeed) && parsedSpeed >= 0.5 && parsedSpeed <= 2.0) {
                  initialSpeed = parsedSpeed;
                }
              }
            } catch {}
            this.lyricsSpeedRate.set(initialSpeed);

            this.loadLyricsForTrack(cur);
          }
        } else {
          this.lastLoadedTrackId = null;
          this.precisePlaybackTime.set(0);
          this.syncOffsetMs.set(0);
          this.lyricsSpeedRate.set(1.0);
          this.currentLyrics.set(null);
          this.isLoading.set(false);
        }
      });

      // 3. Умная предзагрузка текста для следующего трека («Моя Волна» / очередь)
      effect(() => {
        const next = this.audioService.preloadedNextTrack();
        if (next && next.id) {
          this.prefetchNextTrackLyrics(next);
        }
      });

      // 4. Pause 60fps RAF loop automatically while audio is paused or browser tab is hidden
      effect(() => {
        const open = this.isLyricsOpen();
        const ext = this.isExternalTrackingActive();
        const playing = this.audioService.isPlaying();
        if ((open || ext) && playing && typeof document !== 'undefined' && !document.hidden) {
          this.startHighPrecisionTracking();
        } else {
          this.stopHighPrecisionTracking(true);
        }
      });

      this.visibilityListenerAbort = new AbortController();
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) {
            this.stopHighPrecisionTracking(true);
          } else if ((this.isLyricsOpen() || this.isExternalTrackingActive()) && this.audioService.isPlaying()) {
            this.startHighPrecisionTracking();
          }
        }, { signal: this.visibilityListenerAbort.signal });
      }
    }
  }

  ngOnDestroy(): void {
    this.stopHighPrecisionTracking(true);
    this.visibilityListenerAbort?.abort();
    if (this.updateIntervalId) {
      clearInterval(this.updateIntervalId);
      this.updateIntervalId = null;
    }
    if (this.autoScrollLockTimeout) {
      clearTimeout(this.autoScrollLockTimeout);
      this.autoScrollLockTimeout = null;
    }
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
  }

  // 60fps высокоточное отслеживание момента звука без рывков таймера
  public startHighPrecisionTracking() {
    if (this.rafId !== null || typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!this.audioService.isPlaying()) return;

    const loop = () => {
      const active = (this.isLyricsOpen() || this.isExternalTrackingActive())
        && this.audioService.isPlaying()
        && (typeof document === 'undefined' || !document.hidden);
      if (active) {
        const exact = this.getSmoothedCurrentTime();
        this.precisePlaybackTime.set(exact);
        this.rafId = requestAnimationFrame(loop);
      } else {
        this.rafId = null;
      }
    };

    this.rafId = requestAnimationFrame(loop);
  }

  public stopHighPrecisionTracking(force = false) {
    if (this.rafId !== null && (force || (!this.isLyricsOpen() && !this.isExternalTrackingActive()))) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public setExternalTracking(active: boolean) {
    this.isExternalTrackingActive.set(active);
    if (active && this.audioService.isPlaying()) {
      this.startHighPrecisionTracking();
    } else if (!this.isLyricsOpen()) {
      this.stopHighPrecisionTracking();
    }
  }

  toggleLyricsView() {
    if (this.isLyricsOpen()) {
      this.closeLyrics();
    } else {
      this.openLyrics();
    }
  }

  openLyrics(pushHistory = true) {
    this.isLyricsOpen.set(true);
    this.startHighPrecisionTracking();
    if (pushHistory) {
      this.navService.pushOverlay('lyrics');
    }
    // Загружаем текст только если он ещё не загружен и не грузится.
    // Это устраняет дублирующий запрос: при смене трека effect уже запустил загрузку.
    // Если текст не нашёлся (null) и loading = false — попробуем ещё раз при повторном открытии.
    const cur = this.audioService.currentTrack();
    if (cur && !this.currentLyrics() && !this.isLoading()) {
      this.loadLyricsForTrack(cur);
    }
  }

  closeLyrics(popHistory = true) {
    this.isLyricsOpen.set(false);
    this.stopHighPrecisionTracking();
    if (popHistory) {
      this.navService.closeOverlay('lyrics');
    }
    if (this.navService.currentTab() === 'profile') {
      this.navService.setTab('all', null, false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('recro:tab-sync', { detail: 'all' }));
      }
    }
  }

  detectInitialSpeed(track: Track): number {
    if (!track || !track.title) return 1.0;
    const lower = `${track.title} ${track.artist || ''}`.toLowerCase();
    if (/(speed\s*up|sped\s*up|nightcore|ускорен)/i.test(lower)) {
      return 1.15;
    }
    if (/(slowed|reverb|slow\s*down|замедлен)/i.test(lower)) {
      return 0.85;
    }
    return 1.0;
  }

  setLyricsSpeedRate(speed: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Number(speed.toFixed(2))));
    this.lyricsSpeedRate.set(clamped);
    const cur = this.audioService.currentTrack();
    if (cur) {
      try {
        localStorage.setItem(`signal_lyrics_speed_${cur.id}`, clamped.toString());
      } catch {}
    }
  }

  adjustOffset(deltaMs: number) {
    this.syncOffsetMs.update((v) => Math.max(-15000, Math.min(15000, v + deltaMs)));
    const cur = this.audioService.currentTrack();
    if (cur) {
      try {
        localStorage.setItem(`signal_lyrics_offset_${cur.id}`, this.syncOffsetMs().toString());
      } catch {}
      this.persistOffsetToCloud(cur, this.syncOffsetMs());
    }
  }

  // Мгновенный сдвиг на 1 строку вперед или назад
  shiftByLine(direction: 1 | -1) {
    const lyrics = this.currentLyrics();
    const idx = this.activeLineIndex();
    if (!lyrics || !lyrics.isSynced || lyrics.lines.length === 0) return;

    let deltaSec = 3.2;
    if (idx >= 0) {
      if (direction > 0 && idx < lyrics.lines.length - 1) {
        deltaSec = Math.max(1.0, lyrics.lines[idx + 1].startTime - lyrics.lines[idx].startTime);
      } else if (direction < 0 && idx > 0) {
        deltaSec = Math.max(1.0, lyrics.lines[idx].startTime - lyrics.lines[idx - 1].startTime);
      }
    }
    // direction > 0: слова отстают, ускоряем их появление (+delta)
    // direction < 0: слова спешат, задерживаем (-delta)
    this.adjustOffset(Math.round(direction * deltaSec * 1000));
  }

  // Привязать текущий момент песни точно к выбранной строке (100% точная синхронизация в 1 клик)
  syncCurrentPlaybackToLine(lineIndex: number) {
    const lyrics = this.currentLyrics();
    if (!lyrics || !lyrics.isSynced || lineIndex < 0 || lineIndex >= lyrics.lines.length) return;
    const targetLine = lyrics.lines[lineIndex];
    if (targetLine.startTime < 0) return;

    const current = this.precisePlaybackTime() * this.lyricsSpeedRate();
    const newOffsetMs = Math.round((targetLine.startTime - current) * 1000);
    this.syncOffsetMs.set(newOffsetMs);
    const cur = this.audioService.currentTrack();
    if (cur) {
      try {
        localStorage.setItem(`signal_lyrics_offset_${cur.id}`, newOffsetMs.toString());
      } catch {}
      this.persistOffsetToCloud(cur, newOffsetMs);
    }
  }

  // Мгновенная калибровка «В такт голосу»: привязывает текущее звучание песни к ближайшей строке
  syncNowToCurrentVoice() {
    const lyrics = this.currentLyrics();
    if (!lyrics || !lyrics.isSynced || lyrics.lines.length === 0) return;

    const curTime = this.precisePlaybackTime() * this.lyricsSpeedRate();
    let minDiff = Infinity;
    let targetIdx = 0;
    for (let i = 0; i < lyrics.lines.length; i++) {
      const diff = Math.abs(lyrics.lines[i].startTime - curTime);
      if (diff < minDiff) {
        minDiff = diff;
        targetIdx = i;
      }
    }

    this.syncCurrentPlaybackToLine(targetIdx);
  }

  // Проверка спето ли слово (для пословного караоке)
  isWordSung(word: LyricWord): boolean {
    const speed = this.lyricsSpeedRate();
    const lead = this.getTempoLeadSec() * 0.7;
    const t = Math.max(0, (this.precisePlaybackTime() * speed) + this.syncOffsetMs() / 1000 + lead);
    return t >= word.startTime;
  }

  resetOffset() {
    this.syncOffsetMs.set(0);
    this.lyricsSpeedRate.set(1.0);
    const cur = this.audioService.currentTrack();
    if (cur) {
      try {
        localStorage.removeItem(`signal_lyrics_offset_${cur.id}`);
        localStorage.removeItem(`signal_lyrics_speed_${cur.id}`);
      } catch {}
      this.persistOffsetToCloud(cur, 0);
    }
  }

  private async persistOffsetToCloud(track: any, offsetMs: number) {
    if (!track || !track.id || !this.libraryService.authService.isAuthenticated()) return;
    try {
      const backendUrl = this.libraryService.getBackendUrl();
      await fetch(`${backendUrl}/api/track/meta`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.libraryService.authService.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({
          track_id: track.id,
          title: track.title,
          artist: track.artist,
          duration: track.duration,
          lyrics_offset_ms: offsetMs,
          bpm: this.currentBpm(),
        }),
      });
    } catch {}
  }

  private async persistLyricsToCloud(track: any, syncedLyrics: string) {
    if (!track || !track.id || !syncedLyrics || !this.libraryService.authService.isAuthenticated()) return;
    try {
      const backendUrl = this.libraryService.getBackendUrl();
      await fetch(`${backendUrl}/api/track/meta`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.libraryService.authService.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({
          track_id: track.id,
          title: track.title,
          artist: track.artist,
          duration: track.duration,
          synced_lyrics: syncedLyrics,
          bpm: this.currentBpm(),
        }),
      });
    } catch {}
  }

  seekToLine(line: LyricLine) {
    if (line.startTime < 0) return;
    const speed = this.lyricsSpeedRate() || 1.0;
    const target = Math.max(0, (line.startTime - this.syncOffsetMs() / 1000) / speed);
    this.audioService.seek(target);
    this.unlockAutoScroll();
  }

  // При ручном скролле блокируем автоцентровку на 3.5 секунды
  onUserScroll() {
    this.isAutoScrollLocked.set(true);
    if (this.autoScrollLockTimeout) clearTimeout(this.autoScrollLockTimeout);
    this.autoScrollLockTimeout = setTimeout(() => {
      this.isAutoScrollLocked.set(false);
    }, 3500);
  }

  unlockAutoScroll() {
    this.isAutoScrollLocked.set(false);
    if (this.autoScrollLockTimeout) clearTimeout(this.autoScrollLockTimeout);
  }

  /**
   * Полностью автоматическая калибровка синхронизации текста без участия пользователя.
   * Анализирует разницу длительности между аудио-потоком и оригинальной студийной версией текста.
   * Если на YouTube присутствует клиповое интро (напр. логотип, диалог перед песней),
   * плеер сам высчитывает смещение и точно сопоставляет караоке с аудио.
   */
  async loadLyricsForTrack(track: Track, forceReload = false) {
    this.errorMessage.set(null);

    // Отменяем любые предыдущие сетевые запросы
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    const abortCtrl = new AbortController();
    this.currentAbortController = abortCtrl;
    const targetTrackId = track.id;
    const searchInfo = this.extractSearchInfo(track);
    const cleanTitle = searchInfo.title || track.title || '';
    const cleanArtist = searchInfo.artist || track.artist || '';

    // 1. Запрашиваем метаданные трека из SQLite базы (BPM, смещение, сохраненный текст)
    let serverMeta: { bpm?: number; lyrics_offset_ms?: number; synced_lyrics?: string } | null = null;
    try {
      const backendUrl = this.libraryService.getBackendUrl();
      const qId = encodeURIComponent(targetTrackId);
      const qTitle = encodeURIComponent(cleanTitle);
      const qArtist = encodeURIComponent(cleanArtist);
      const metaRes = await fetch(`${backendUrl}/api/track/meta?id=${qId}&title=${qTitle}&artist=${qArtist}`, {
        signal: abortCtrl.signal,
      });
      if (metaRes.ok) {
        serverMeta = await metaRes.json();
      }
    } catch {}

    if (abortCtrl.signal.aborted || this.audioService.currentTrack()?.id !== targetTrackId) {
      return;
    }

    // Запускаем анализ BPM (или применяем сохраненный BPM из БД)
    this.bpmService.startDetectionForTrack(targetTrackId, serverMeta?.bpm ?? null);

    // Восстанавливаем сохраненный оффсет таймингов: приоритет локальному localStorage, затем серверной БД
    let hasExplicitOffset = false;
    try {
      const savedOffset = localStorage.getItem(`signal_lyrics_offset_${targetTrackId}`);
      if (savedOffset !== null) {
        const val = parseInt(savedOffset, 10);
        if (!isNaN(val) && Math.abs(val) <= 15000) {
          this.syncOffsetMs.set(val);
          hasExplicitOffset = true;
        } else {
          this.syncOffsetMs.set(0);
          localStorage.removeItem(`signal_lyrics_offset_${targetTrackId}`);
        }
      } else if (serverMeta && serverMeta.lyrics_offset_ms !== undefined && serverMeta.lyrics_offset_ms !== 0) {
        if (Math.abs(serverMeta.lyrics_offset_ms) <= 15000) {
          this.syncOffsetMs.set(serverMeta.lyrics_offset_ms);
          hasExplicitOffset = true;
        } else {
          this.syncOffsetMs.set(0);
        }
      } else {
        this.syncOffsetMs.set(0);
      }
    } catch {
      this.syncOffsetMs.set(0);
    }

    // 2. Проверяем локальный сохраненный пользователем текст
    if (!forceReload) {
      try {
        const savedCustom = localStorage.getItem(`signal_custom_lyrics_${targetTrackId}`);
        if (savedCustom) {
          const parsed = this.parseLrc(savedCustom, 'imported');
          if (parsed.lines.length > 0) {
            this.currentLyrics.set(parsed);
            this.isLoading.set(false);
            return;
          }
        }
      } catch {}

      // Проверяем сохраненный текст в серверной БД
      if (serverMeta && serverMeta.synced_lyrics) {
        const parsed = this.parseLrc(serverMeta.synced_lyrics, 'indexed' as any);
        if (parsed.lines.length > 0) {
          this.setCachedLyrics(targetTrackId, parsed);
          this.currentLyrics.set(parsed);
          this.isLoading.set(false);
          return;
        }
      }

      // Проверяем кэш сессии
      const inMemory = this.lyricsCache.get(targetTrackId);
      if (inMemory) {
        this.currentLyrics.set(inMemory);
        this.isLoading.set(false);
        return;
      }
    }

    // Мгновенно очищаем экран от текста предыдущей песни, чтобы не показывать чужой текст
    this.currentLyrics.set(null);
    this.isLoading.set(true);

    // 3. Запрашиваем через наш бэкенд-агрегатор (LRCLIB + Kugou + кэш)
    try {
      const backendUrl = this.libraryService.getBackendUrl();
      const qTitle = encodeURIComponent(cleanTitle);
      const qArtist = encodeURIComponent(cleanArtist);
      const dur = Math.round(track.duration || 0);
      const url = `${backendUrl}/api/lyrics?title=${qTitle}&artist=${qArtist}&duration=${dur}`;

      const res = await fetch(url, { signal: abortCtrl.signal });
      if (res.ok) {
        const data = await res.json();
        if (data && data.lyrics && !abortCtrl.signal.aborted && this.audioService.currentTrack()?.id === targetTrackId) {
          const score = this.matchScore(
            {
              trackName: data.track_name || cleanTitle,
              artistName: data.artist_name || cleanArtist,
              duration: data.duration,
              syncedLyrics: data.lyrics,
            },
            cleanTitle,
            cleanArtist,
            track.duration || 0
          );

          if (score >= 40 || data.source === 'genius' || data.source === 'lyrics_ovh') {
            const parsed = this.parseLrc(data.lyrics, (data.source || 'lrclib') as any);
            if (data.duration && data.duration > 0) {
              parsed.duration = data.duration;
            }
            if (parsed.lines.length > 0) {
              this.setCachedLyrics(targetTrackId, parsed);
              this.currentLyrics.set(parsed);
              this.isLoading.set(false);

              const cur = this.audioService.currentTrack();
              if (cur && cur.id === targetTrackId && (!cur.duration || cur.duration <= 0)) {
                const lastLine = parsed.lines[parsed.lines.length - 1];
                const estimated = Math.round(lastLine.endTime || (lastLine.startTime + 6));
                if (estimated > 10) {
                  cur.duration = estimated;
                  this.audioService.duration.set(estimated);
                }
              }
              return;
            }
          } else {
            console.warn('[Lyrics] Backend returned mismatched candidate, falling back:', data.track_name, data.artist_name);
          }
        }
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      console.warn('[Lyrics] Backend aggregator unavailable, trying direct web fallback:', e);
    }

    if (abortCtrl.signal.aborted || this.audioService.currentTrack()?.id !== targetTrackId) {
      return;
    }

    try {
      const lyricsData = await this.fetchFromLrcLib(track, abortCtrl.signal);

      if (abortCtrl.signal.aborted || this.audioService.currentTrack()?.id !== targetTrackId) {
        return;
      }

      if (lyricsData) {
        this.setCachedLyrics(targetTrackId, lyricsData);
        this.currentLyrics.set(lyricsData);
        this.isLoading.set(false);
        if (lyricsData.raw) {
          this.persistLyricsToCloud(track, lyricsData.raw);
        }


        // Восстанавливаем длительность трека, если она отсутствовала или была 0
        const cur = this.audioService.currentTrack();
        if (cur && cur.id === targetTrackId && (!cur.duration || cur.duration <= 0)) {
          if (lyricsData.lines.length > 0) {
            const lastLine = lyricsData.lines[lyricsData.lines.length - 1];
            const estimated = Math.round(lastLine.endTime || (lastLine.startTime + 6));
            if (estimated > 10) {
              cur.duration = estimated;
              this.audioService.duration.set(estimated);
            }
          }
        }
        return;
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      console.warn('[Lyrics] Failed to fetch from LRCLIB:', e);
    }

    if (!abortCtrl.signal.aborted && this.audioService.currentTrack()?.id === targetTrackId) {
      this.isLoading.set(false);
      this.currentLyrics.set(null);
    }
  }

  /**
   * Фоновая предзагрузка текста для следующего трека («Моя Волна» / очередь).
   * Не грузит процессор, работает тихо в фоне без изменения UI.
   * Когда трек переключится, текст появится с задержкой 0мс.
   */
  async prefetchNextTrackLyrics(track: Track): Promise<void> {
    if (!track || !track.id || this.lyricsCache.has(track.id)) return;

    try {
      const { artist: cleanA, title: cleanT } = this.extractSearchInfo(track);
      const backendUrl = this.libraryService.getBackendUrl();
      const qTitle = encodeURIComponent(cleanT || track.title || '');
      const qArtist = encodeURIComponent(cleanA || track.artist || '');
      const dur = Math.round(track.duration || 0);
      const url = `${backendUrl}/api/lyrics?title=${qTitle}&artist=${qArtist}&duration=${dur}`;

      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data && data.lyrics) {
          const matchTitle = cleanT || track.title || '';
          const matchArtist = cleanA || track.artist || '';
          const score = this.matchScore(
            {
              trackName: data.track_name || matchTitle,
              artistName: data.artist_name || matchArtist,
              duration: data.duration,
              syncedLyrics: data.lyrics,
            },
            matchTitle,
            matchArtist,
            track.duration || 0
          );
          if (score < 40 && data.source !== 'genius' && data.source !== 'lyrics_ovh') {
            return;
          }
          const parsed = this.parseLrc(data.lyrics, (data.source || 'lrclib') as any);
          if (data.duration && data.duration > 0) {
            parsed.duration = data.duration;
          }
          if (parsed.lines.length > 0) {
            this.setCachedLyrics(track.id, parsed);
            this.persistLyricsToCloud(track, data.lyrics);
          }
        }
      }
    } catch {}
  }

  importLrcText(rawContent: string, trackId?: string) {
    if (!rawContent || !rawContent.trim()) return false;
    const parsed = this.parseLrc(rawContent.trim(), 'imported');
    if (parsed.lines.length === 0) return false;

    this.currentLyrics.set(parsed);
    const tid = trackId || this.audioService.currentTrack()?.id;
    if (parsed.lines.length > 0) {
      const cur = this.audioService.currentTrack();
      if (cur && (!cur.duration || cur.duration <= 0)) {
        const lastLine = parsed.lines[parsed.lines.length - 1];
        const estimated = Math.round(lastLine.endTime || (lastLine.startTime + 6));
        if (estimated > 10) {
          cur.duration = estimated;
          this.audioService.duration.set(estimated);
        }
      }
    }
    if (tid) {
      try {
        localStorage.setItem(`signal_custom_lyrics_${tid}`, rawContent.trim());
      } catch {}
      const cur = this.audioService.currentTrack();
      if (cur) {
        this.persistLyricsToCloud(cur, rawContent.trim());
      }
    }
    return true;
  }

  clearCustomLyrics(trackId?: string) {
    const tid = trackId || this.audioService.currentTrack()?.id;
    if (tid) {
      try {
        localStorage.removeItem(`signal_custom_lyrics_${tid}`);
      } catch {}
    }
    const cur = this.audioService.currentTrack();
    if (cur) {
      this.loadLyricsForTrack(cur, true);
    } else {
      this.currentLyrics.set(null);
    }
  }

  /**
   * Парсинг LRC и Enhanced LRC (пословного караоке) с поддержкой тега [offset: +/- ms]
   */
  parseLrc(lrcText: string, source: 'lrclib' | 'embedded' | 'imported' = 'imported'): ParsedLyrics {
    const lines: LyricLine[] = [];
    let isWordByWord = false;

    // Считываем смещение [offset: +/- ms] по стандарту LRC
    let fileOffsetSec = 0;
    const offsetMatch = lrcText.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
    if (offsetMatch) {
      const ms = parseInt(offsetMatch[1], 10) || 0;
      fileOffsetSec = ms / 1000;
    }

    const rawLines = lrcText.split(/\r?\n/);
    const lineTagRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const wordTagRegex = /<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>([^<]+)/g;

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      // Пропуск мета-тегов [ar:], [ti:], [al:], [offset:], etc.
      if (/^\[(ar|ti|al|by|offset|length|re|ve):/i.test(trimmed)) {
        continue;
      }

      // Собираем все временные метки строки
      const timestamps: number[] = [];
      let match: RegExpExecArray | null;
      let lastMatchEnd = 0;

      lineTagRegex.lastIndex = 0;
      while ((match = lineTagRegex.exec(trimmed)) !== null) {
        const mins = parseInt(match[1], 10);
        const secs = parseInt(match[2], 10);
        const msStr = match[3] || '0';
        const ms = msStr.length === 1
          ? parseInt(msStr, 10) * 100
          : (msStr.length === 2 ? parseInt(msStr, 10) * 10 : parseInt(msStr.slice(0, 3), 10));
        // Корректируем с учетом [offset:]
        const timeInSecs = Math.max(0, mins * 60 + secs + ms / 1000 - fileOffsetSec);
        timestamps.push(timeInSecs);
        lastMatchEnd = lineTagRegex.lastIndex;
      }

      const textPayload = trimmed.slice(lastMatchEnd).trim();

      if (timestamps.length > 0) {
        // Проверяем наличие пословных таймингов <mm:ss.xx>Слово
        let words: LyricWord[] | undefined = undefined;
        wordTagRegex.lastIndex = 0;
        const foundWords: LyricWord[] = [];
        let wMatch: RegExpExecArray | null;

        while ((wMatch = wordTagRegex.exec(textPayload)) !== null) {
          const wMins = parseInt(wMatch[1], 10);
          const wSecs = parseInt(wMatch[2], 10);
          const wMsStr = wMatch[3] || '0';
          const wMs = wMsStr.length === 1
            ? parseInt(wMsStr, 10) * 100
            : (wMsStr.length === 2 ? parseInt(wMsStr, 10) * 10 : parseInt(wMsStr.slice(0, 3), 10));
          const wTime = Math.max(0, wMins * 60 + wSecs + wMs / 1000 - fileOffsetSec);
          const wText = wMatch[4].trim();
          if (wText) {
            foundWords.push({ text: wText, startTime: wTime });
          }
        }

        if (foundWords.length > 0) {
          isWordByWord = true;
          for (let wi = 0; wi < foundWords.length; wi++) {
            if (wi < foundWords.length - 1) {
              foundWords[wi].endTime = foundWords[wi + 1].startTime;
            }
          }
          words = foundWords;
        }

        const cleanText = textPayload.replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();

        // Пропуск технических титров в начале песни (作词, 作曲, Written by, Composed by, etc.)
        if (timestamps[0] <= 4.0 && /^(作词|作曲|written\s*by|composed\s*by|lyrics\s*by|producer)\s*[:：]/i.test(cleanText)) {
          continue;
        }

        if (cleanText.length === 0) {
          // Если строка с таймингом пустая (конец фразы / пауза перед соло),
          // закрываем предыдущую звучащую строку этим моментом времени
          if (lines.length > 0) {
            const last = lines[lines.length - 1];
            if (last.startTime >= 0 && (!last.endTime || timestamps[0] > last.startTime)) {
              last.endTime = timestamps[0];
            }
          }
          continue;
        }

        for (const t of timestamps) {
          lines.push({
            startTime: t,
            text: cleanText,
            words: words ? [...words] : undefined,
          });
        }
      } else if (trimmed.length > 0) {
        // Несинхронизированная строка текста
        lines.push({
          startTime: -1,
          text: trimmed,
        });
      }
    }

    const isSynced = lines.some((l) => l.startTime >= 0);

    let finalLines = lines;
    if (isSynced) {
      // Оставляем только строки с таймингом и текстом, сортируем по возрастанию времени
      finalLines = lines.filter((l) => l.startTime >= 0 && l.text.length > 0);
      finalLines.sort((a, b) => a.startTime - b.startTime);

      // Расчет времени окончания строк с сохранением реалистичных пауз и проигрышей
      for (let i = 0; i < finalLines.length; i++) {
        const cur = finalLines[i];
        const next = i < finalLines.length - 1 ? finalLines[i + 1] : null;

        // Строка остаётся активной до следующей фразы, либо завершается при паузе/проигрыше
        if (!cur.endTime || cur.endTime <= cur.startTime) {
          if (cur.words && cur.words.length > 0) {
            const lastWord = cur.words[cur.words.length - 1];
            cur.endTime = lastWord.endTime || (lastWord.startTime + 0.6);
          } else if (next && next.startTime > cur.startTime) {
            const gap = next.startTime - cur.startTime;
            const wordCount = cur.text.split(/\s+/).filter(Boolean).length;
            const estimatedDuration = Math.max(1.8, Math.min(gap - 0.4, (wordCount * 0.38) + 1.0));
            if (gap >= 3.5) {
              cur.endTime = cur.startTime + estimatedDuration;
            } else {
              cur.endTime = next.startTime;
            }
          } else {
            const wordCount = cur.text.split(/\s+/).filter(Boolean).length;
            cur.endTime = cur.startTime + Math.max(2.5, (wordCount * 0.4) + 1.2);
          }
        }
      }
    }

    const plainText = finalLines.map((l) => l.text).join('\n');

    return {
      isSynced,
      isWordByWord,
      lines: finalLines,
      plainText,
      raw: lrcText,
      source,
    };
  }

  private cleanTextNoise(text: string): string {
    return text
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\((?:official|music|video|audio|lyrics|lyric|remastered|hd|hq|4k|visualizer|feat|ft|prod|клип|премьера|with|extended|original|slowed|reverb|speed|sped|live|bonus|deluxe|edit|acoustic|cover|clip|instrumental|dub|mix)[^)]*\)/gi, ' ')
      .replace(/\{(?:official|music|video|audio|lyrics|lyric|remastered|hd|hq|4k|visualizer|feat|ft|prod|клип|премьера|with|extended|original|slowed|reverb|speed|sped|live|bonus|deluxe|edit|acoustic|cover|clip|instrumental|dub|mix)[^}]*\}/gi, ' ')
      .replace(/\b(?:feat\.?|ft\.?|with)\s+[^\s–—\-()[\]]+/gi, ' ')
      .replace(/\b(official\s+music\s+video|official\s+video|official\s+audio|music\s+video|lyric\s+video|lyrics|official|audio|remastered|hd|hq|4k|visualizer|clip\s+officiel|full\s+album|премьера\s+клипа|премьера\s+песни|премьера\s+трека|официальный\s+клип|текст\s+песни|клип|новинка|хит|slowed\s*[\+&]\s*reverb|slowed\s*reverb|slowed|reverb|speed\s*up|sped\s*up|bass\s*boosted)\b/gi, ' ')
      .replace(/^["'«»“”]+|["'«»“”]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private cleanArtist(artist: string): string {
    return (artist || '')
      .replace(/\b(topic|records|vevo|official|channel|music|label)\b/gi, ' ')
      .replace(/\b(?:feat\.?|ft\.?|with|при\s+уч\.?|с\s+участием)\s+[^\s–—\-()[\]]+/gi, ' ')
      .replace(/^[-–—\s]+|[-–—\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeForComparison(s: string): string {
    return (s || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  public getArtistAliases(artist: string): string[] {
    const norm = this.normalizeForComparison(artist);
    const aliases: string[] = [];
    const pairs: [string, string][] = [
      ['эндшпиль', 'endspiel'],
      ['эндшпиль', 'andy panda'],
      ['скриптонит', 'scriptonite'],
      ['баста', 'basta'],
      ['кино', 'kino'],
      ['оксимирон', 'oxxxymiron'],
      ['макс корж', 'max korzh'],
      ['моргенштерн', 'morgenshtern'],
      ['лсп', 'lsp'],
      ['хаски', 'husky'],
      ['би 2', 'bi 2'],
      ['би-2', 'bi-2'],
      ['король и шут', 'korol i shut'],
      ['земфира', 'zemfira'],
      ['миджи', 'miyagi'],
      ['мияги', 'miyagi'],
      ['капсайз', 'cupsize'],
      ['мадкид', 'madk1d'],
      ['лилкидд', 'lil kidd'],
      ['лилкид', 'lil kid'],
      ['лил кидд', 'lil kidd'],
      ['лил кид', 'lil kid'],
      ['бугши', 'boogshi'],
      ['сквор', 'sqwore'],
      ['айвикрафт', 'ivycraft'],
      ['унки', 'unki'],
      ['виллиан', 'villian'],
      ['травма', 'travma'],
      ['майот', 'mayot'],
      ['сода лав', 'soda luv'],
      ['платина', 'platina'],
      ['оджи буда', 'og buda'],
      ['буда', 'og buda'],
      ['бульвар депо', 'boulevard depo'],
      ['маркул', 'markul'],
      ['салуки', 'saluki'],
      ['джизус', 'jizus'],
      ['дора', 'dora'],
      ['инстасамка', 'instasamka'],
      ['три дня дождя', 'tri dnya dozhdya'],
      ['три дня дождя', 'three days of rain'],
      ['полматери', 'polmateri'],
      ['дайте танк', 'dayte tank'],
      ['дайте танк', 'daite tank'],
      ['пошлая молли', 'poshlaya molly'],
      ['кишлак', 'kishlak'],
      ['алена швец', 'alyona shvets'],
      ['алёна швец', 'alyona shvets'],
      ['слава кпсс', 'slava kpss'],
      ['серебро', 'serebro'],
      ['федук', 'feduk'],
      ['тима белорусских', 'tima belorusskih'],
      ['монеточка', 'monetochka'],
      ['гречка', 'grechka'],
      ['автоспорт', 'avtosport'],
      ['кудокуши', 'kudokushi'],
      ['цынипал', 'cynipal'],
      ['цинипал', 'cynipal'],
      ['нексюша', 'nexyusha'],
      ['серега пират', 'serega pirat'],
      ['шарлот', 'sharlot'],
    ];

    for (const [ru, en] of pairs) {
      if ((norm.includes(ru) || norm === ru) && !norm.includes(en)) {
        aliases.push(en);
      } else if ((norm.includes(en) || norm === en) && !norm.includes(ru)) {
        aliases.push(ru);
      }
    }
    return aliases;
  }

  private checkTranslitArtistMatch(exp: string, cand: string): boolean {
    const pairs: [string, string][] = [
      ['эндшпиль', 'endspiel'],
      ['эндшпиль', 'andy panda'],
      ['скриптонит', 'scriptonite'],
      ['баста', 'basta'],
      ['кино', 'kino'],
      ['оксимирон', 'oxxxymiron'],
      ['макс корж', 'max korzh'],
      ['моргенштерн', 'morgenshtern'],
      ['лсп', 'lsp'],
      ['хаски', 'husky'],
      ['би 2', 'bi 2'],
      ['би-2', 'bi-2'],
      ['король и шут', 'korol i shut'],
      ['земфира', 'zemfira'],
      ['миджи', 'miyagi'],
      ['мияги', 'miyagi'],
      ['капсайз', 'cupsize'],
      ['мадкид', 'madk1d'],
      ['лилкидд', 'lil kidd'],
      ['лилкид', 'lil kid'],
      ['лил кидд', 'lil kidd'],
      ['лил кид', 'lil kid'],
      ['бугши', 'boogshi'],
      ['сквор', 'sqwore'],
      ['айвикрафт', 'ivycraft'],
      ['унки', 'unki'],
      ['виллиан', 'villian'],
      ['травма', 'travma'],
      ['майот', 'mayot'],
      ['сода лав', 'soda luv'],
      ['платина', 'platina'],
      ['оджи буда', 'og buda'],
      ['буда', 'og buda'],
      ['бульвар депо', 'boulevard depo'],
      ['маркул', 'markul'],
      ['салуки', 'saluki'],
      ['джизус', 'jizus'],
      ['дора', 'dora'],
      ['инстасамка', 'instasamka'],
      ['три дня дождя', 'tri dnya dozhdya'],
      ['три дня дождя', 'three days of rain'],
      ['полматери', 'polmateri'],
      ['дайте танк', 'dayte tank'],
      ['дайте танк', 'daite tank'],
      ['пошлая молли', 'poshlaya molly'],
      ['кишлак', 'kishlak'],
      ['алена швец', 'alyona shvets'],
      ['алёна швец', 'alyona shvets'],
      ['слава кпсс', 'slava kpss'],
      ['серебро', 'serebro'],
      ['федук', 'feduk'],
      ['тима белорусских', 'tima belorusskih'],
      ['монеточка', 'monetochka'],
      ['гречка', 'grechka'],
      ['автоспорт', 'avtosport'],
      ['кудокуши', 'kudokushi'],
      ['цынипал', 'cynipal'],
      ['цинипал', 'cynipal'],
      ['нексюша', 'nexyusha'],
      ['серега пират', 'serega pirat'],
      ['шарлот', 'sharlot'],
    ];

    for (const [ru, en] of pairs) {
      if ((exp.includes(ru) && cand.includes(en)) || (exp.includes(en) && cand.includes(ru))) {
        return true;
      }
    }
    return false;
  }

  /**
   * Корректно извлекает артиста и название песни из метаданных трека и строки заголовка
   */
  extractSearchInfo(track: Track): { artist: string; title: string; fallbackArtist?: string } {
    let rawTitle = (track.title || '').trim();
    let rawArtist = (track.artist || '').trim();

    let extractedArtist = '';
    let extractedTitle = rawTitle;

    // Check for common artist-title separators
    const separators = [' - ', ' – ', ' — ', ' | ', ' // '];
    for (const sep of separators) {
      if (rawTitle.includes(sep)) {
        const parts = rawTitle.split(sep);
        extractedArtist = parts[0].trim();
        extractedTitle = parts.slice(1).join(sep).trim();
        break;
      }
    }

    const cleanCandidateTitle = this.cleanTextNoise(extractedTitle)
      .replace(/^[-–—\s]+|[-–—\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const cleanCandidateArtist = extractedArtist ? this.cleanArtist(extractedArtist) : '';
    let cleanRawArtist = rawArtist ? this.cleanArtist(rawArtist) : '';

    if (/^(unknown|неизвестный|разные|youtube|soundcloud)/i.test(cleanRawArtist)) {
      cleanRawArtist = '';
    }

    let primaryArtist = '';
    let fallbackArtist = '';

    if (cleanCandidateArtist && cleanRawArtist) {
      const isGenericRaw =
        /^(unknown|неизвестный|разные|youtube|soundcloud|topic|vevo|records|music|label|production|official)/i.test(cleanRawArtist) ||
        cleanRawArtist.toLowerCase() === 'разные исполнители';

      if (isGenericRaw || cleanCandidateArtist.toLowerCase() === cleanRawArtist.toLowerCase()) {
        primaryArtist = cleanCandidateArtist;
      } else {
        primaryArtist = cleanCandidateArtist;
        fallbackArtist = cleanRawArtist;
      }
    } else if (cleanCandidateArtist) {
      primaryArtist = cleanCandidateArtist;
    } else {
      primaryArtist = cleanRawArtist;
    }

    // Split multi-artist collabs to get pure primary artist for lookup
    const collabMarkers = [
      ' feat. ', ' feat ', ' ft. ', ' ft ', ' featuring ',
      ' with ', ' при уч. ', ' при уч ', ' с участием ',
      ' & ', ' and ', ' x ', ' х ', ' / ', ', ', ','
    ];
    let purePrimary = primaryArtist;
    const lowerP = primaryArtist.toLowerCase();
    for (const marker of collabMarkers) {
      const idx = lowerP.indexOf(marker);
      if (idx !== -1) {
        purePrimary = primaryArtist.slice(0, idx).trim();
        if (!fallbackArtist) {
          fallbackArtist = primaryArtist;
        }
        break;
      }
    }

    return {
      artist: purePrimary || primaryArtist,
      title: cleanCandidateTitle || this.cleanTextNoise(rawTitle),
      fallbackArtist: fallbackArtist || undefined,
    };
  }

  /**
   * Строгая валидация соответствия кандидата из LRCLIB текущему треку.
   * Надежно исключает показ текста чужих песен, поддерживая правильные совпадения
   * даже если на YouTube артистом указан канал/лейбл перезалива.
   */
  matchScore(item: any, expectedTitle: string, expectedArtist: string, expectedDuration: number): number {
    const itemTitleNorm = this.normalizeForComparison(item.trackName || item.name);
    const expTitleNorm = this.normalizeForComparison(expectedTitle);
    const itemArtistNorm = this.normalizeForComparison(item.artistName);
    const expArtistNorm = this.normalizeForComparison(expectedArtist);

    if (!itemTitleNorm || !expTitleNorm) return -999;

    // 1. Проверка длительности трека: отсекаем явно чужие версии (>45с разницы)
    let durationPenalty = 0;
    if (expectedDuration > 20 && item.duration > 20) {
      const diff = Math.abs(item.duration - expectedDuration);
      if (diff > 45) return -999;
      if (diff > 15) {
        durationPenalty = Math.round((diff - 15) * 0.8);
      }
    }

    // 2. Проверка названия трека
    const expWords = expTitleNorm.split(' ').filter((w) => w.length >= 2);
    const itemWords = itemTitleNorm.split(' ').filter((w) => w.length >= 2);

    const isSwapped = (expArtistNorm && (itemTitleNorm.includes(expArtistNorm) || expArtistNorm.includes(itemTitleNorm))) &&
                      (itemArtistNorm.includes(expTitleNorm) || expTitleNorm.includes(itemArtistNorm));

    let titleScore = 0;
    let titleRatio = 0;

    if (itemTitleNorm === expTitleNorm || isSwapped) {
      titleRatio = 1.0;
      titleScore = 60;
    } else if (expWords.length === 1) {
      const targetWord = expWords[0];
      const containsTarget = itemWords.includes(targetWord) || itemTitleNorm.includes(targetWord);
      if (containsTarget) {
        const noiseWords = new Set([
          'official', 'video', 'audio', 'remastered', 'remaster', 'hd', '4k',
          'visualizer', 'clip', 'slowed', 'reverb', 'speed', 'sped', 'up',
          'live', 'edit', 'version', 'acoustic', 'cover', 'instrumental',
          'prod', 'feat', 'ft', 'lyrics', 'lyric', 'mix', 'original', 'extended',
          'клип', 'новинка', 'песня', 'трек', 'хит'
        ]);
        const expAWordsSet = new Set(expArtistNorm.split(' ').filter((w) => w.length >= 2));
        const extraNonNoise = itemWords.filter((w) => w !== targetWord && !noiseWords.has(w) && !expAWordsSet.has(w));
        titleRatio = 1.0 / (1.0 + extraNonNoise.length * 0.25);
        titleScore = Math.max(25, 55 - extraNonNoise.length * 5);
      } else {
        return -999;
      }
    } else {
      let matched = 0;
      for (const w of expWords) {
        if (itemWords.includes(w) || itemTitleNorm.includes(w)) matched++;
      }
      titleRatio = matched / expWords.length;
      if (titleRatio < 0.45) {
        return -999;
      }
      titleScore = Math.round(titleRatio * 50);
    }

    // 3. Проверка артиста
    let artistMatched = false;

    if (isSwapped) {
      artistMatched = true;
    } else if (expArtistNorm && expArtistNorm.length >= 2) {
      if (itemArtistNorm === expArtistNorm || itemArtistNorm.includes(expArtistNorm) || expArtistNorm.includes(itemArtistNorm)) {
        artistMatched = true;
      } else {
        const expAWords = expArtistNorm.split(' ').filter((w) => w.length >= 2);
        const itemAWords = itemArtistNorm.split(' ').filter((w) => w.length >= 2);
        for (const ew of expAWords) {
          if (itemAWords.some((iw) => iw.includes(ew) || ew.includes(iw))) {
            artistMatched = true;
            break;
          }
        }
        if (!artistMatched && this.checkTranslitArtistMatch(expArtistNorm, itemArtistNorm)) {
          artistMatched = true;
        }
      }
    } else {
      artistMatched = true;
    }

    if (!artistMatched) {
      // Если артист был задан, но не совпал — строго отвергаем кандидата, чтобы никогда не брать чужой текст
      if (expArtistNorm && expArtistNorm.length >= 2) {
        return -999;
      }
    }

    let score = titleScore - durationPenalty;
    if (artistMatched) {
      score += 25;
    } else {
      score += 10;
    }
    if (item.syncedLyrics && item.syncedLyrics.trim().length > 0) {
      score += 20;
    }
    if (expectedDuration > 20 && item.duration > 20) {
      const diff = Math.abs(item.duration - expectedDuration);
      if (diff <= 5) score += 15;
      else if (diff <= 12) score += 8;
    }

    return score;
  }

  private async fetchFromLrcLib(track: Track, abortSignal: AbortSignal): Promise<ParsedLyrics | null> {
    const { artist: cleanA, title: cleanT, fallbackArtist } = this.extractSearchInfo(track);
    if (!cleanT) return null;

    const durationSec = Math.round(track.duration || 0);

    const allCandidates: any[] = [];
    const seenIds = new Set<number>();

    const addCandidates = (items: any[]) => {
      if (!Array.isArray(items)) return;
      for (const it of items) {
        if (it && it.id && !seenIds.has(it.id)) {
          seenIds.add(it.id);
          allCandidates.push(it);
        }
      }
    };

    // 1. Попытка точного поиска через /api/get с артистом и названием
    if (cleanA) {
      try {
        let q = `track_name=${encodeURIComponent(cleanT)}&artist_name=${encodeURIComponent(cleanA)}`;
        if (durationSec > 20) q += `&duration=${durationSec}`;
        const res = await fetch(`https://lrclib.net/api/get?${q}`, { signal: abortSignal });
        if (res.ok) {
          const item = await res.json();
          addCandidates([item]);
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') throw e;
      }
    }

    if (abortSignal.aborted) return null;

    // 2. Попытка точного поиска без длительности
    if (allCandidates.length === 0 && cleanA) {
      try {
        const q = `track_name=${encodeURIComponent(cleanT)}&artist_name=${encodeURIComponent(cleanA)}`;
        const res = await fetch(`https://lrclib.net/api/get?${q}`, { signal: abortSignal });
        if (res.ok) {
          const item = await res.json();
          addCandidates([item]);
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') throw e;
      }
    }

    if (abortSignal.aborted) return null;

    // 3. Поиск по каталогу LRCLIB
    const searchQueries: string[] = [];
    if (cleanA) {
      searchQueries.push(`${cleanA} ${cleanT}`);
      for (const alias of this.getArtistAliases(cleanA)) {
        if (!searchQueries.includes(`${alias} ${cleanT}`)) {
          searchQueries.push(`${alias} ${cleanT}`);
        }
      }
    }
    if (cleanA) searchQueries.push(`${cleanT} ${cleanA}`);
    if (fallbackArtist && fallbackArtist !== cleanA) searchQueries.push(`${fallbackArtist} ${cleanT}`);
    // Ищем только по названию ТОЛЬКО если артист не был известен
    if (!cleanA && !fallbackArtist) {
      searchQueries.push(cleanT);
    }

    for (const q of searchQueries) {
      if (allCandidates.length >= 8 || abortSignal.aborted) break;
      try {
        const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, { signal: abortSignal });
        if (res.ok) {
          const results = await res.json();
          addCandidates(results);
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') throw e;
      }
    }

    if (abortSignal.aborted || allCandidates.length === 0) return null;

    // Выбираем кандидата с максимальным совпадением
    let bestCandidate: any = null;
    let bestScore = 55; // Высокий порог: требует совпадения названия и артиста

    for (const item of allCandidates) {
      const score = this.matchScore(item, cleanT, cleanA || fallbackArtist || '', durationSec);
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = item;
      }
    }

    if (bestCandidate) {
      if ((!track.duration || track.duration <= 0) && bestCandidate.duration > 0) {
        track.duration = bestCandidate.duration;
        this.audioService.duration.set(bestCandidate.duration);
      }
      let resParsed: ParsedLyrics | null = null;
      if (bestCandidate.syncedLyrics && bestCandidate.syncedLyrics.trim().length > 0) {
        resParsed = this.parseLrc(bestCandidate.syncedLyrics, 'lrclib');
      } else if (bestCandidate.plainLyrics && bestCandidate.plainLyrics.trim().length > 0) {
        resParsed = this.parseLrc(bestCandidate.plainLyrics, 'lrclib');
      }
      if (resParsed && bestCandidate.duration > 0) {
        resParsed.duration = bestCandidate.duration;
      }
      return resParsed;
    }

    return null;
  }
}
