import { Injectable, signal, computed, inject, effect, untracked } from '@angular/core';
import { Track, MixConfig, MixMood, MixSource, MixLanguage } from '../models/track.model';
import { LibraryService } from './library.service';
import {
  TasteVector,
  DEFAULT_TASTE_VECTOR,
  STARTER_MIX_TRACKS,
  PlayRecord,
  normalizeArtist,
  extractAllArtists,
  isCollaborationTrack,
  KNOWN_RUSSIAN_LATIN_ARTISTS,
  KNOWN_FOREIGN_SCENE_ARTISTS,
  isRussianArtist,
  isRussianTrack,
  resolveEffectiveLanguage,
  isTrackLanguageMatch,
  normalizeTitle,
  PHONK_REGEX,
  HIPHOP_REGEX,
  ROCK_REGEX,
  ELECTRONIC_REGEX,
  CHILL_REGEX,
  POP_REGEX,
  JUNK_GENRES_REGEX,
  REGIONAL_SPAM_REGEX,
  BEDROOM_PRODUCER_REGEX,
} from './recommendation-helpers';
export * from './recommendation-helpers';

@Injectable({
  providedIn: 'root',
})
export class RecommendationService {
  private readonly libraryService = inject(LibraryService);

  private readonly STORAGE_KEY_TASTE = 'recro_taste_vector_v1';

  private get STORAGE_KEY_RECENT_PLAYS(): string {
    return `signal_recent_plays_${this.libraryService.getStorageUserId()}`;
  }

  private get STORAGE_KEY_RECENT_TITLES(): string {
    return `signal_recent_titles_${this.libraryService.getStorageUserId()}`;
  }

  private get STORAGE_KEY_RECENT_STARTERS(): string {
    return `signal_recent_starters_${this.libraryService.getStorageUserId()}`;
  }

  private get STORAGE_KEY_RECENT_STARTER_ARTISTS(): string {
    return `signal_recent_starter_artists_${this.libraryService.getStorageUserId()}`;
  }

  readonly isMixActive = signal<boolean>(false);
  readonly mixConfig = this.libraryService.mixConfig;
  readonly currentMood = computed<MixMood>(() => this.libraryService.mixConfig().mood);
  readonly isFetchingDiscovery = signal<boolean>(false);

  // User Taste Vector in reactive state
  readonly tasteVector = signal<TasteVector>(this.loadSavedTasteVector());

  // Recent starter history (persisted) to guarantee the first track is never the same across starts and sessions
  private recentStarterIds: string[] = [];
  private recentStarterArtists: string[] = [];

  // Persistent play records to prevent repetition across sessions and days
  // Map of trackId -> PlayRecord
  private readonly recentPlays = new Map<string, PlayRecord>();

  // Normalized artist::title -> PlayRecord to prevent hearing alternate uploads or repeated tracks today
  private readonly recentTitles = new Map<string, PlayRecord>();

  // In-memory cache for track feature vectors to prevent repeated regex and string operations
  private readonly vectorCache = new Map<string, TasteVector>();

  // Disliked tracks (delegated to LibraryService with cloud sync)
  readonly dislikedTrackIds = this.libraryService.dislikedTrackIds;

  // Active mix session history to strictly eliminate any track or alternate version repeat
  private readonly sessionPlayedIds = new Set<string>();
  private readonly sessionPlayedKeys = new Set<string>();
  private onlineDiscoveryPool: Track[] = [];
  private artistSeedOffset = Math.floor(Math.random() * 50);
  private activeDiscoveryFetch: Promise<Track[]> | null = null;
  private sessionVibeVectors: TasteVector[] = [];
  private readonly sessionQuickSkippedArtists = new Map<string, number>();
  private tasteSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly MAX_SESSION_VIBE_TRACKS = 5;

  clearDiscoveryBuffer(): void {
    this.onlineDiscoveryPool = [];
  }

  getBufferedDiscoveries(lang?: MixLanguage, limit = 6): Track[] {
    if (this.onlineDiscoveryPool.length === 0) return [];
    let pool = this.onlineDiscoveryPool.filter(
      (t) => !this.isSessionDuplicate(t) && !this.isDisliked(t) && !this.isLibraryTrack(t)
    );
    if (lang && lang !== 'all') {
      pool = pool.filter((t) => isTrackLanguageMatch(t, lang));
    }

    // Strict artist diversity: max 1 track per artist in any discovery batch!
    const diverse: Track[] = [];
    const seenArtists = new Set<string>();
    const seenTitles = new Set<string>();

    for (const t of pool) {
      if (diverse.length >= limit) break;
      const art = normalizeArtist(t.artist);
      const title = normalizeTitle(t.title);
      if (art && seenArtists.has(art)) continue;
      if (title && seenTitles.has(title)) continue;

      diverse.push(t);
      if (art) seenArtists.add(art);
      if (title) seenTitles.add(title);
    }

    // Remove returned discoveries from buffer so they don't cycle
    const chosenIds = new Set(diverse.map((t) => t.id));
    this.onlineDiscoveryPool = this.onlineDiscoveryPool.filter((t) => !chosenIds.has(t.id));

    return diverse;
  }

  private prewarmTimer: any = null;

  schedulePrewarmDiscovery(delayMs = 1200): void {
    if (this.prewarmTimer) clearTimeout(this.prewarmTimer);
    this.prewarmTimer = setTimeout(() => {
      this.prewarmOnlineDiscovery();
    }, delayMs);
  }

  async prewarmOnlineDiscovery(): Promise<void> {
    if (this.onlineDiscoveryPool.length >= 6 || this.isFetchingDiscovery()) return;
    if (!this.libraryService.isBackendOnline() || this.libraryService.isClusterInOfflineCooldown()) return;
    try {
      const needed = 8 - this.onlineDiscoveryPool.length;
      await this.fetchOnlineDiscoveryTracks(needed, new Set(), new Set(), null);
    } catch {}
  }

  getEffectiveLanguage(currentTrack?: Track | null): MixLanguage {
    return resolveEffectiveLanguage(
      this.libraryService.mixConfig().language,
      currentTrack,
      this.isCyrillicUserLibrary()
    );
  }

  isStarterTrack(track: Track | null | undefined): boolean {
    return !!track && typeof track.id === 'string' && track.id.startsWith('starter-');
  }

  isSessionDuplicate(track: Track): boolean {
    if (!track) return false;
    if (this.sessionPlayedIds.has(track.id)) return true;
    const key = this.getTitleKey(track);
    if (key && this.sessionPlayedKeys.has(key)) return true;
    if (track.audioUrl && this.sessionPlayedKeys.has(track.audioUrl)) return true;
    return false;
  }

  private cachedLibIndexKey: {
    tracksRef: Track[] | null;
    playlistsRef: any;
    dislikedRef: Set<string> | null;
    idSet: Set<string>;
    urlSet: Set<string>;
    titleKeySet: Set<string>;
    normalized: { normTit: string; normArt: string; artists: string[] }[];
  } | null = null;

  private getLibraryLookupIndex() {
    const libTracks = this.libraryService.tracks();
    const playlists = typeof this.libraryService.playlists === 'function' ? this.libraryService.playlists() : [];
    const disliked = typeof this.libraryService.dislikedTrackIds === 'function' ? this.libraryService.dislikedTrackIds() : null;

    if (
      this.cachedLibIndexKey &&
      this.cachedLibIndexKey.tracksRef === libTracks &&
      this.cachedLibIndexKey.playlistsRef === playlists &&
      this.cachedLibIndexKey.dislikedRef === disliked
    ) {
      return this.cachedLibIndexKey;
    }

    const localCandidates = this.getAllLocalCandidates();
    const map = new Map<string, Track>();
    for (const t of libTracks) map.set(t.id, t);
    for (const t of localCandidates) map.set(t.id, t);

    const idSet = new Set<string>();
    const urlSet = new Set<string>();
    const titleKeySet = new Set<string>();
    const normalized: { normTit: string; normArt: string; artists: string[] }[] = [];

    for (const t of map.values()) {
      if (t.id) idSet.add(t.id);
      if (t.audioUrl && t.audioUrl.length > 10) urlSet.add(t.audioUrl);
      const key = this.getTitleKey(t);
      if (key) titleKeySet.add(key);

      const normTit = normalizeTitle(t.title);
      if (normTit) {
        normalized.push({
          normTit,
          normArt: normalizeArtist(t.artist),
          artists: extractAllArtists(t.artist, t.title).map((a) => a.toLowerCase()),
        });
      }
    }

    this.cachedLibIndexKey = {
      tracksRef: libTracks,
      playlistsRef: playlists,
      dislikedRef: disliked,
      idSet,
      urlSet,
      titleKeySet,
      normalized,
    };
    return this.cachedLibIndexKey;
  }

  isLibraryTrack(track: Track): boolean {
    if (!track) return false;
    const idx = this.getLibraryLookupIndex();
    if (idx.idSet.size === 0 && idx.normalized.length === 0) return false;

    // 1. Direct ID match
    if (track.id && idx.idSet.has(track.id)) return true;

    // 2. Direct audio URL match (full valid url)
    if (track.audioUrl && track.audioUrl.length > 10 && idx.urlSet.has(track.audioUrl)) return true;

    // 3. Exact artist::title key match
    const trackKey = this.getTitleKey(track);
    if (trackKey && idx.titleKeySet.has(trackKey)) return true;

    // 4. Robust title & artist normalization matching (catches remixes, re-uploads, official video versions)
    const trackNormTit = normalizeTitle(track.title);
    if (!trackNormTit) return false;
    const trackNormArt = normalizeArtist(track.artist);
    const trackArtists = extractAllArtists(track.artist, track.title).map((a) => a.toLowerCase());

    const VERSION_SUFFIX_REGEX = /^(remix|acoustic|live|slowed|reverb|instrumental|vip|edit|speed up|deluxe|version|radio edit|club mix|extended)$/i;

    function isTitleDuplicate(t1: string, t2: string): boolean {
      if (t1 === t2) return true;
      if (t1.startsWith(t2 + ' ')) {
        const suffix = t1.slice(t2.length).trim();
        if (VERSION_SUFFIX_REGEX.test(suffix)) return true;
      }
      if (t2.startsWith(t1 + ' ')) {
        const suffix = t2.slice(t1.length).trim();
        if (VERSION_SUFFIX_REGEX.test(suffix)) return true;
      }
      return false;
    }

    for (const local of idx.normalized) {
      if (!isTitleDuplicate(trackNormTit, local.normTit)) continue;

      if (trackNormArt && local.normArt) {
        if (trackNormArt === local.normArt || trackNormArt.includes(local.normArt) || local.normArt.includes(trackNormArt)) {
          return true;
        }
      }

      const hasArtistOverlap = trackArtists.some((ta) =>
        local.artists.some((la) => ta === la || (ta.length >= 3 && la.length >= 3 && (ta.includes(la) || la.includes(ta))))
      );
      if (hasArtistOverlap) {
        return true;
      }
    }

    return false;
  }

  registerSessionPlayed(track: Track): void {
    if (!track || track.isLiveStream) return;
    this.sessionPlayedIds.add(track.id);
    const key = this.getTitleKey(track);
    if (key) {
      this.sessionPlayedKeys.add(key);
    }
    if (track.audioUrl) {
      this.sessionPlayedKeys.add(track.audioUrl);
    }
    if (this.sessionPlayedIds.size > 1000) {
      const firstId = this.sessionPlayedIds.keys().next().value;
      if (firstId !== undefined) this.sessionPlayedIds.delete(firstId);
    }
    if (this.sessionPlayedKeys.size > 1000) {
      const firstKey = this.sessionPlayedKeys.keys().next().value;
      if (firstKey !== undefined) this.sessionPlayedKeys.delete(firstKey);
    }
  }

  getSessionPlayedIds(): Set<string> {
    return new Set(this.sessionPlayedIds);
  }

  resetSessionHistory(): void {
    this.sessionPlayedIds.clear();
    this.sessionPlayedKeys.clear();
  }

  private lastCalibratedLibraryKey = '';
  private pendingTasteCalibration = false;
  private hasSyncedHistory = false;

  constructor() {
    this.loadSavedRecentPlays();
    this.loadSavedRecentStarters();
    this.cleanupOldPlays();

    // Defer heavy taste calibration and discovery prewarm until Wave is actually used
    effect(() => {
      const tracks = this.libraryService.tracks();
      untracked(() => {
        if (tracks.length > 0) {
          const libKey = `${tracks.length}:${tracks[0]?.id || ''}:${tracks[tracks.length - 1]?.id || ''}`;
          if (libKey !== this.lastCalibratedLibraryKey) {
            this.pendingTasteCalibration = true;
          }
        }
      });
    });

    // Apply cloud-synced tasteVector whenever /api/sync updates mixConfig
    effect(() => {
      const cloudVec = this.libraryService.mixConfig()?.tasteVector;
      untracked(() => {
        if (cloudVec && typeof cloudVec === 'object') {
          const merged: TasteVector = { ...DEFAULT_TASTE_VECTOR, ...cloudVec };
          const cur = this.tasteVector();
          const changed = (Object.keys(DEFAULT_TASTE_VECTOR) as (keyof TasteVector)[]).some(
            (k) => Math.abs((merged[k] ?? 0) - (cur[k] ?? 0)) > 0.005
          );
          if (changed) {
            this.tasteVector.set(merged);
            if (typeof localStorage !== 'undefined') {
              try {
                localStorage.setItem(this.STORAGE_KEY_TASTE, JSON.stringify(merged));
              } catch {}
            }
          }
        }
      });
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('recro:user-session-changed', () => {
        if (this.prewarmTimer) {
          clearTimeout(this.prewarmTimer);
          this.prewarmTimer = null;
        }
        if (this.tasteSyncTimer) {
          clearTimeout(this.tasteSyncTimer);
          this.tasteSyncTimer = null;
        }
        this.cachedArtistStatsCtx = null;
        this.vectorCache.clear();
        this.recentPlays.clear();
        this.recentTitles.clear();
        this.onlineDiscoveryPool = [];
        this.lastCalibratedLibraryKey = '';
        this.pendingTasteCalibration = false;
        this.hasSyncedHistory = false;
        this.clearSessionVibe();
        this.resetMixSession();
        this.tasteVector.set(this.loadSavedTasteVector());
        this.loadSavedRecentPlays();
        this.loadSavedRecentStarters();
      });
    }
  }

  private ensureWaveInitialized(syncHistory = true): void {
    const tracks = this.libraryService.tracks();
    if (tracks.length > 0) {
      const libKey = `${tracks.length}:${tracks[0]?.id || ''}:${tracks[tracks.length - 1]?.id || ''}`;
      if (this.pendingTasteCalibration || libKey !== this.lastCalibratedLibraryKey) {
        this.lastCalibratedLibraryKey = libKey;
        this.pendingTasteCalibration = false;
        this.calibrateTasteFromLibrary();
      }
    }
    if (syncHistory && !this.hasSyncedHistory) {
      this.hasSyncedHistory = true;
      this.syncWithListeningHistory().catch(() => {});
    }
  }

  setMixMood(mood: MixMood) {
    this.libraryService.setMixConfig({ mood });
  }

  resetMixSession() {
    if (this.prewarmTimer) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    this.isMixActive.set(false);
    this.isFetchingDiscovery.set(false);
    this.onlineDiscoveryPool = [];
    this.vectorCache.clear();
    this.resetSessionHistory();
  }

  updateConfig(partial: Partial<MixConfig>) {
    this.libraryService.setMixConfig(partial);
  }

  private loadSavedTasteVector(): TasteVector {
    const cloudVec = this.libraryService.mixConfig()?.tasteVector;
    if (cloudVec && typeof cloudVec === 'object') {
      return { ...DEFAULT_TASTE_VECTOR, ...cloudVec };
    }
    if (typeof localStorage === 'undefined') return { ...DEFAULT_TASTE_VECTOR };
    try {
      const saved = localStorage.getItem(this.STORAGE_KEY_TASTE);
      if (saved) {
        return { ...DEFAULT_TASTE_VECTOR, ...JSON.parse(saved) };
      }
    } catch {}
    return { ...DEFAULT_TASTE_VECTOR };
  }

  private saveTasteVector(vec: TasteVector) {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.STORAGE_KEY_TASTE, JSON.stringify(vec));
      } catch {}
    }
    if (this.tasteSyncTimer) clearTimeout(this.tasteSyncTimer);
    this.tasteSyncTimer = setTimeout(() => {
      this.tasteSyncTimer = null;
      this.libraryService.setMixConfig({ tasteVector: vec });
    }, 10_000);
  }

  private pushSessionVibe(vec: TasteVector, repeats = 1) {
    for (let i = 0; i < repeats; i++) {
      this.sessionVibeVectors.push({ ...vec });
    }
    if (this.sessionVibeVectors.length > this.MAX_SESSION_VIBE_TRACKS) {
      this.sessionVibeVectors.splice(0, this.sessionVibeVectors.length - this.MAX_SESSION_VIBE_TRACKS);
    }
  }

  private getSessionVector(): TasteVector | null {
    const n = this.sessionVibeVectors.length;
    if (n === 0) return null;
    const sum: TasteVector = {
      energy: 0,
      tempo: 0,
      acoustic: 0,
      hiphop: 0,
      rock: 0,
      electronic: 0,
      pop: 0,
      chill: 0,
    };
    for (const v of this.sessionVibeVectors) {
      sum.energy += v.energy;
      sum.tempo += v.tempo;
      sum.acoustic += v.acoustic;
      sum.hiphop += v.hiphop;
      sum.rock += v.rock;
      sum.electronic += v.electronic;
      sum.pop += v.pop;
      sum.chill += v.chill;
    }
    return {
      energy: sum.energy / n,
      tempo: sum.tempo / n,
      acoustic: sum.acoustic / n,
      hiphop: sum.hiphop / n,
      rock: sum.rock / n,
      electronic: sum.electronic / n,
      pop: sum.pop / n,
      chill: sum.chill / n,
    };
  }

  clearSessionVibe(): void {
    this.sessionVibeVectors = [];
    this.sessionQuickSkippedArtists.clear();
  }

  private loadSavedRecentPlays() {
    if (typeof localStorage === 'undefined') return;
    try {
      const now = Date.now();
      const cutoff48h = now - 48 * 60 * 60 * 1000;
      const cutoff24h = now - 24 * 60 * 60 * 1000;

      // 1. Load trackId records
      const rawPlays = localStorage.getItem(this.STORAGE_KEY_RECENT_PLAYS);
      if (rawPlays) {
        const parsed = JSON.parse(rawPlays);
        for (const [id, record] of Object.entries(parsed as Record<string, any>)) {
          const rawHistory: number[] = Array.isArray(record.history)
            ? record.history
            : typeof record.lastPlayed === 'number'
            ? [record.lastPlayed]
            : [];
          const validHistory = rawHistory.filter((ts) => ts > cutoff48h);
          if (validHistory.length > 0) {
            const last = Math.max(...validHistory);
            const count24h = validHistory.filter((ts) => ts > cutoff24h).length;
            this.recentPlays.set(id, {
              lastPlayed: last,
              playCount24h: count24h,
              history: validHistory,
            });
          }
        }
      }

      // 2. Load normalized title::artist records
      const rawTitles = localStorage.getItem(this.STORAGE_KEY_RECENT_TITLES);
      if (rawTitles) {
        const parsed = JSON.parse(rawTitles);
        for (const [key, record] of Object.entries(parsed as Record<string, any>)) {
          const rawHistory: number[] = Array.isArray(record.history)
            ? record.history
            : typeof record.lastPlayed === 'number'
            ? [record.lastPlayed]
            : [];
          const validHistory = rawHistory.filter((ts) => ts > cutoff48h);
          if (validHistory.length > 0) {
            const last = Math.max(...validHistory);
            const count24h = validHistory.filter((ts) => ts > cutoff24h).length;
            this.recentTitles.set(key, {
              lastPlayed: last,
              playCount24h: count24h,
              history: validHistory,
            });
          }
        }
      }
    } catch {}
  }

  private saveRecentPlays() {
    if (typeof localStorage === 'undefined') return;
    try {
      const playsObj: Record<string, PlayRecord> = {};
      for (const [id, rec] of this.recentPlays.entries()) {
        playsObj[id] = rec;
      }
      localStorage.setItem(this.STORAGE_KEY_RECENT_PLAYS, JSON.stringify(playsObj));

      const titlesObj: Record<string, PlayRecord> = {};
      for (const [key, rec] of this.recentTitles.entries()) {
        titlesObj[key] = rec;
      }
      localStorage.setItem(this.STORAGE_KEY_RECENT_TITLES, JSON.stringify(titlesObj));
    } catch {}
  }

  private loadSavedRecentStarters() {
    if (typeof localStorage === 'undefined') return;
    try {
      const rawIds = localStorage.getItem(this.STORAGE_KEY_RECENT_STARTERS);
      if (rawIds) {
        const parsed = JSON.parse(rawIds);
        if (Array.isArray(parsed)) {
          this.recentStarterIds = parsed.filter((id) => typeof id === 'string').slice(0, 50);
        }
      }
      const rawArtists = localStorage.getItem(this.STORAGE_KEY_RECENT_STARTER_ARTISTS);
      if (rawArtists) {
        const parsed = JSON.parse(rawArtists);
        if (Array.isArray(parsed)) {
          this.recentStarterArtists = parsed.filter((a) => typeof a === 'string').slice(0, 30);
        }
      }
    } catch {}
  }

  private saveRecentStarters() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(this.STORAGE_KEY_RECENT_STARTERS, JSON.stringify(this.recentStarterIds.slice(0, 50)));
      localStorage.setItem(this.STORAGE_KEY_RECENT_STARTER_ARTISTS, JSON.stringify(this.recentStarterArtists.slice(0, 30)));
    } catch {}
  }

  recordStarterUsed(track: Track | null | undefined): void {
    if (!track) return;
    this.recordTrackStarted(track);
    this.registerSessionPlayed(track);

    if (track.id) {
      this.recentStarterIds = [track.id, ...this.recentStarterIds.filter((id) => id !== track.id)].slice(0, 50);
    }

    const primaryArtist = normalizeArtist(track.artist);
    if (primaryArtist) {
      this.recentStarterArtists = [primaryArtist, ...this.recentStarterArtists.filter((a) => a !== primaryArtist)].slice(0, 30);
    }

    this.saveRecentStarters();
  }

  isRecentStarter(track: Track | null | undefined, lookback = 30): boolean {
    if (!track) return false;
    const window = this.recentStarterIds.slice(0, lookback);
    if (track.id && window.includes(track.id)) return true;
    const titleKey = this.getTitleKey(track);
    if (titleKey && window.some((id) => id.includes(titleKey))) return true;
    return false;
  }

  isRecentStarterArtist(artist?: string | null, lookback = 12): boolean {
    if (!artist) return false;
    const norm = normalizeArtist(artist);
    if (!norm) return false;
    const window = this.recentStarterArtists.slice(0, lookback);
    return window.includes(norm);
  }

  getRecentStarterIds(): Set<string> {
    return new Set(this.recentStarterIds);
  }

  getRecentStarterArtists(): Set<string> {
    return new Set(this.recentStarterArtists);
  }

  private cleanupOldPlays() {
    const now = Date.now();
    const cutoff48h = now - 48 * 60 * 60 * 1000;
    const cutoff24h = now - 24 * 60 * 60 * 1000;
    let changed = false;

    for (const [id, rec] of this.recentPlays.entries()) {
      const validHistory = rec.history.filter((t) => t > cutoff48h);
      if (validHistory.length === 0) {
        this.recentPlays.delete(id);
        changed = true;
      } else {
        const count24h = validHistory.filter((t) => t > cutoff24h).length;
        if (validHistory.length !== rec.history.length || count24h !== rec.playCount24h) {
          rec.history = validHistory;
          rec.playCount24h = count24h;
          rec.lastPlayed = Math.max(...validHistory);
          changed = true;
        }
      }
    }

    for (const [key, rec] of this.recentTitles.entries()) {
      const validHistory = rec.history.filter((t) => t > cutoff48h);
      if (validHistory.length === 0) {
        this.recentTitles.delete(key);
        changed = true;
      } else {
        const count24h = validHistory.filter((t) => t > cutoff24h).length;
        if (validHistory.length !== rec.history.length || count24h !== rec.playCount24h) {
          rec.history = validHistory;
          rec.playCount24h = count24h;
          rec.lastPlayed = Math.max(...validHistory);
          changed = true;
        }
      }
    }

    if (changed) {
      this.saveRecentPlays();
    }
  }

  /**
   * Syncs with backend listening history on app startup so play fatigue survives
   * browser storage resets or multi-tab usage.
   */
  async syncWithListeningHistory() {
    try {
      const history = await this.libraryService.getHistory();
      if (!history || history.length === 0) return;
      const now = Date.now();
      const cutoff48h = now - 48 * 60 * 60 * 1000;
      const cutoff24h = now - 24 * 60 * 60 * 1000;
      let changed = false;

      for (const item of history) {
        const playedMs = item.played_at * 1000;
        if (now - playedMs > cutoff48h) continue;

        // 1. By ID
        const existing = this.recentPlays.get(item.track_id);
        if (!existing) {
          this.recentPlays.set(item.track_id, {
            lastPlayed: playedMs,
            playCount24h: playedMs > cutoff24h ? 1 : 0,
            history: [playedMs],
          });
          changed = true;
        } else if (!existing.history.includes(playedMs)) {
          const hist = [...existing.history, playedMs].sort((a, b) => a - b);
          existing.history = hist;
          existing.lastPlayed = Math.max(...hist);
          existing.playCount24h = hist.filter((t) => t > cutoff24h).length;
          changed = true;
        }

        // 2. By Normalized Title & Artist
        const titleKey = this.getTitleKeyFromStrings(item.track_artist, item.track_title);
        if (titleKey) {
          const exTitle = this.recentTitles.get(titleKey);
          if (!exTitle) {
            this.recentTitles.set(titleKey, {
              lastPlayed: playedMs,
              playCount24h: playedMs > cutoff24h ? 1 : 0,
              history: [playedMs],
            });
            changed = true;
          } else if (!exTitle.history.includes(playedMs)) {
            const hist = [...exTitle.history, playedMs].sort((a, b) => a - b);
            exTitle.history = hist;
            exTitle.lastPlayed = Math.max(...hist);
            exTitle.playCount24h = hist.filter((t) => t > cutoff24h).length;
            changed = true;
          }
        }
      }

      if (changed) {
        this.saveRecentPlays();
      }
    } catch {}
  }

  private getTitleKey(track: Track): string {
    return this.getTitleKeyFromStrings(track.artist, track.title);
  }

  private getTitleKeyFromStrings(artist?: string, title?: string): string {
    const art = normalizeArtist(artist);
    const tit = normalizeTitle(title);
    if (!art || !tit) return '';
    return `${art}::${tit}`;
  }

  /**
   * Auto-calibrates the user's taste vector from their actual collection and favorites,
   * so the mix naturally respects their true vibe (Rock, Phonk, Rap, Indie, etc.).
   */
  calibrateTasteFromLibrary() {
    const tracks = this.getAllLocalCandidates();
    if (tracks.length === 0) return;

    let totalWeight = 0;
    let sumEnergy = 0;
    let sumTempo = 0;
    let sumAcoustic = 0;
    let sumHiphop = 0;
    let sumRock = 0;
    let sumElectronic = 0;
    let sumPop = 0;
    let sumChill = 0;

    for (const t of tracks) {
      const vec = this.extractTrackVector(t);
      let weight = 1.0;
      if (t.isFavorite) weight += 3.5;
      if (t.plays && t.plays > 0) weight += Math.min(5, t.plays * 0.6);

      sumEnergy += vec.energy * weight;
      sumTempo += vec.tempo * weight;
      sumAcoustic += vec.acoustic * weight;
      sumHiphop += vec.hiphop * weight;
      sumRock += vec.rock * weight;
      sumElectronic += vec.electronic * weight;
      sumPop += vec.pop * weight;
      sumChill += vec.chill * weight;
      totalWeight += weight;
    }

    if (totalWeight > 0) {
      const calibrated: TasteVector = {
        energy: Math.max(0.05, Math.min(0.98, sumEnergy / totalWeight)),
        tempo: Math.max(0.05, Math.min(0.98, sumTempo / totalWeight)),
        acoustic: Math.max(0.05, Math.min(0.98, sumAcoustic / totalWeight)),
        hiphop: Math.max(0.05, Math.min(0.98, sumHiphop / totalWeight)),
        rock: Math.max(0.05, Math.min(0.98, sumRock / totalWeight)),
        electronic: Math.max(0.05, Math.min(0.98, sumElectronic / totalWeight)),
        pop: Math.max(0.05, Math.min(0.98, sumPop / totalWeight)),
        chill: Math.max(0.05, Math.min(0.98, sumChill / totalWeight)),
      };

      const cur = this.tasteVector();
      const diff =
        Math.abs(cur.energy - calibrated.energy) +
        Math.abs(cur.tempo - calibrated.tempo) +
        Math.abs(cur.acoustic - calibrated.acoustic) +
        Math.abs(cur.hiphop - calibrated.hiphop) +
        Math.abs(cur.rock - calibrated.rock) +
        Math.abs(cur.electronic - calibrated.electronic) +
        Math.abs(cur.pop - calibrated.pop) +
        Math.abs(cur.chill - calibrated.chill);

      if (diff > 0.04) {
        this.tasteVector.set(calibrated);
        this.saveTasteVector(calibrated);
      }
    }
  }

  /**
   * Record when a track starts playing.
   * Immediately activates cooldown fatigue to avoid repetition if the user listens for only 30-60s.
   */
  recordTrackStarted(track: Track) {
    if (!track || track.isLiveStream) return;
    const now = Date.now();
    const cutoff48h = now - 48 * 60 * 60 * 1000;
    const cutoff24h = now - 24 * 60 * 60 * 1000;

    // 1. By Track ID
    const existing = this.recentPlays.get(track.id);
    const validHistory = existing
      ? existing.history.filter((t) => t > cutoff48h)
      : [];
    validHistory.push(now);

    const count24h = validHistory.filter((t) => t > cutoff24h).length;
    this.recentPlays.set(track.id, {
      lastPlayed: now,
      playCount24h: count24h,
      history: validHistory,
    });

    // 2. By Normalized Title & Artist
    const titleKey = this.getTitleKey(track);
    if (titleKey) {
      const existingTitle = this.recentTitles.get(titleKey);
      const titleHist = existingTitle
        ? existingTitle.history.filter((t) => t > cutoff48h)
        : [];
      titleHist.push(now);
      const titleCount24h = titleHist.filter((t) => t > cutoff24h).length;

      this.recentTitles.set(titleKey, {
        lastPlayed: now,
        playCount24h: titleCount24h,
        history: titleHist,
      });

      if (this.recentTitles.size > 300) {
        const firstKey = this.recentTitles.keys().next().value;
        if (firstKey !== undefined) this.recentTitles.delete(firstKey);
      }
    }

    this.saveRecentPlays();
  }

  /**
   * Checks if a track (or alternate version of the same track) was played recently.
   */
  isRecentlyPlayed(track: Track | string, minutesThreshold = 45): boolean {
    const now = Date.now();
    const msThreshold = minutesThreshold * 60 * 1000;

    if (typeof track === 'string') {
      const rec = this.recentPlays.get(track);
      return !!(rec && now - rec.lastPlayed < msThreshold);
    }

    const recId = this.recentPlays.get(track.id);
    if (recId && now - recId.lastPlayed < msThreshold) {
      return true;
    }

    const titleKey = this.getTitleKey(track);
    if (titleKey) {
      const recTitle = this.recentTitles.get(titleKey);
      if (recTitle && now - recTitle.lastPlayed < msThreshold) {
        return true;
      }
    }

    return false;
  }

  /**
   * Generates a normalized 8-dimensional music feature vector for a track.
   * Multi-label additive extraction: supports hybrid genres (e.g. pop-rock, lofi-hiphop)
   * with high-speed in-memory LRU caching.
   */
  extractTrackVector(track: Track): TasteVector {
    const cached = this.vectorCache.get(track.id);
    if (cached) return cached;

    const genre = (track.genre || '').toLowerCase();
    const title = (track.title || '').toLowerCase();
    const artist = (track.artist || '').toLowerCase();
    const album = (track.album || '').toLowerCase();
    const text = `${genre} ${genre} ${title} ${artist} ${album}`;

    let energy = 0.5;
    let tempo = 0.5;
    let acoustic = 0.3;
    let hiphop = 0.1;
    let rock = 0.1;
    let electronic = 0.1;
    let pop = 0.1;
    let chill = 0.1;

    // Phonk / Trap / Hardstyle / Heavy Bass / Hyperpop
    if (PHONK_REGEX.test(text) || (text.includes('bass') && !text.includes('bass guitar'))) {
      energy += 0.42;
      tempo += 0.25;
      electronic += 0.72;
      hiphop += 0.45;
      acoustic -= 0.25;
    }

    const normArt = normalizeArtist(track.artist);
    // Underground Hoodtrap / Jerk / Hyperpop / Soundcloud rap
    const HOODTRAP_ARTISTS = new Set([
      'onda andar', 'unda under', 'fortuna 812', '812', 'kristiee', 'kudokushi', 'odasu',
      'sh0tty', 'boogshi', 'villian', 'cynipal', 'ivycraft', 'locked23', 'snow strippers',
      'jaydes', 'sqwore', 'scally milano', 'uglystephan', 'shadowraze', 'zxcursed', 'dvrst',
      'aquakey', 'type_0', 'hateboyyyy557', 'dabbackwood', 'choppa', 'eryn martin', 'fakemink',
      'bladee', 'ecco2k', 'yung lean', 'black kray', 'sickboyrari', 'lots of hands',
      'chasingwhiterabbits', 'bones', 'xavier wulf', 'ghostemane', 'suicideboys', 'sxmpra',
      'kordhell', 'freddie dredd', 'crystal castles', 'pastel ghost'
    ]);
    if (HOODTRAP_ARTISTS.has(normArt) || text.includes('hoodtrap') || text.includes('hyperpop') || text.includes('glitchcore')) {
      energy += 0.35;
      tempo += 0.22;
      electronic += 0.70;
      hiphop += 0.65;
      acoustic -= 0.20;
    }

    // Alternative Metal / Nu Metal / Shoegaze / Dark Rock
    const ALT_ROCK_METAL_ARTISTS = new Set([
      'deftones', 'tool', 'katatonia', 'pantera', 'team sleep', 'crosses', 'loathe',
      'narrow head', 'hum', 'failure', 'a perfect circle', 'chevelle', 'alice in chains',
      'fleshwater', 'whirr', 'nothing', 'superheaven', 'title fight', 'nirvana', 'soundgarden',
      'korn', 'static-x', 'slipknot'
    ]);
    if (ALT_ROCK_METAL_ARTISTS.has(normArt) || text.includes('shoegaze') || text.includes('nu metal') || text.includes('alt metal')) {
      energy += 0.35;
      tempo += 0.20;
      rock += 0.88;
      electronic += 0.15;
    }

    // Post-Punk / Russian Indie / Midwest Emo / Alt Rock
    const INDIE_POSTPUNK_ARTISTS = new Set([
      'автоспорт', 'cupsize', 'молчат дома', 'сироткин', 'перемотка', 'буерак', 'дурной вкус',
      'увула', 'где фантом', 'ssshhhiiittt', 'щенки', 'свидетельство о смерти', 'дайте танк'
    ]);
    if (INDIE_POSTPUNK_ARTISTS.has(normArt) || text.includes('post-punk') || text.includes('пост-панк') || text.includes('midwest emo')) {
      energy += 0.22;
      tempo += 0.15;
      rock += 0.80;
      acoustic += 0.25;
      chill += 0.25;
    }

    // Hip-Hop / Rap / Drill / Trap / RnB / Soul
    if (HIPHOP_REGEX.test(text)) {
      energy += 0.18;
      tempo += 0.1;
      hiphop += 0.75;
      electronic += 0.15;
    }

    // Rock / Metal / Punk / Alternative / Grunge / Guitar
    if (ROCK_REGEX.test(text)) {
      energy += 0.32;
      tempo += 0.18;
      rock += 0.78;
      acoustic += 0.1;
    }

    // Electronic / Synthwave / EDM / House / Techno / DnB / Club / Trance
    if (ELECTRONIC_REGEX.test(text)) {
      energy += 0.3;
      tempo += 0.22;
      electronic += 0.78;
      acoustic -= 0.25;
    }

    // Chill / Lo-Fi / Ambient / Relax / Acoustic / Piano / Soft
    if (CHILL_REGEX.test(text)) {
      energy -= 0.25;
      tempo -= 0.2;
      chill += 0.78;
      acoustic += 0.5;
    }

    // Pop / Indie / Vocal / K-pop
    if (POP_REGEX.test(text)) {
      pop += 0.68;
      energy += 0.08;
      acoustic += 0.05;
    }

    const vector: TasteVector = {
      energy: Math.max(0.05, Math.min(0.98, energy)),
      tempo: Math.max(0.05, Math.min(0.98, tempo)),
      acoustic: Math.max(0.05, Math.min(0.98, acoustic)),
      hiphop: Math.max(0.05, Math.min(0.98, hiphop)),
      rock: Math.max(0.05, Math.min(0.98, rock)),
      electronic: Math.max(0.05, Math.min(0.98, electronic)),
      pop: Math.max(0.05, Math.min(0.98, pop)),
      chill: Math.max(0.05, Math.min(0.98, chill)),
    };

    if (this.vectorCache.size >= 400) {
      const firstKey = this.vectorCache.keys().next().value;
      if (firstKey !== undefined) this.vectorCache.delete(firstKey);
    }
    this.vectorCache.set(track.id, vector);

    return vector;
  }

  /**
   * Precomputes Euclidean L2 norm of a feature vector
   */
  computeVectorNorm(vec: TasteVector): number {
    return Math.sqrt(
      vec.energy * vec.energy +
      vec.tempo * vec.tempo +
      vec.acoustic * vec.acoustic +
      vec.hiphop * vec.hiphop +
      vec.rock * vec.rock +
      vec.electronic * vec.electronic +
      vec.pop * vec.pop +
      vec.chill * vec.chill
    );
  }

  /**
   * High-performance unrolled cosine similarity: cos(theta) in range [-1, 1], normalized to [0, 1].
   */
  cosineSimilarityFast(a: TasteVector, normA: number, b: TasteVector): number {
    const dot =
      a.energy * b.energy +
      a.tempo * b.tempo +
      a.acoustic * b.acoustic +
      a.hiphop * b.hiphop +
      a.rock * b.rock +
      a.electronic * b.electronic +
      a.pop * b.pop +
      a.chill * b.chill;

    const normB = Math.sqrt(
      b.energy * b.energy +
      b.tempo * b.tempo +
      b.acoustic * b.acoustic +
      b.hiphop * b.hiphop +
      b.rock * b.rock +
      b.electronic * b.electronic +
      b.pop * b.pop +
      b.chill * b.chill
    );

    if (normA <= 0 || normB <= 0) return 0;
    const cos = dot / (normA * normB);
    return Math.max(0, Math.min(1, cos));
  }

  /**
   * Record when user completes a track (>80% played). Strong positive drift + session vibe anchor.
   */
  recordTrackCompletion(track: Track) {
    if (track.isLiveStream) return;
    this.recordTrackStarted(track);

    const tVec = this.extractTrackVector(track);
    this.pushSessionVibe(tVec, 1);

    const cur = this.tasteVector();
    const updated: TasteVector = {
      energy: cur.energy * 0.86 + tVec.energy * 0.14,
      tempo: cur.tempo * 0.86 + tVec.tempo * 0.14,
      acoustic: cur.acoustic * 0.86 + tVec.acoustic * 0.14,
      hiphop: cur.hiphop * 0.86 + tVec.hiphop * 0.14,
      rock: cur.rock * 0.86 + tVec.rock * 0.14,
      electronic: cur.electronic * 0.86 + tVec.electronic * 0.14,
      pop: cur.pop * 0.86 + tVec.pop * 0.14,
      chill: cur.chill * 0.86 + tVec.chill * 0.14,
    };
    this.tasteVector.set(updated);
    this.saveTasteVector(updated);
  }

  /**
   * Record when user likes/favorites a track. Strong positive reinforcement + double session vibe anchor.
   */
  recordTrackLike(track: Track) {
    if (track.isLiveStream) return;
    const tVec = this.extractTrackVector(track);
    this.pushSessionVibe(tVec, 2);

    const cur = this.tasteVector();
    const updated: TasteVector = {
      energy: cur.energy * 0.8 + tVec.energy * 0.2,
      tempo: cur.tempo * 0.8 + tVec.tempo * 0.2,
      acoustic: cur.acoustic * 0.8 + tVec.acoustic * 0.2,
      hiphop: cur.hiphop * 0.8 + tVec.hiphop * 0.2,
      rock: cur.rock * 0.8 + tVec.rock * 0.2,
      electronic: cur.electronic * 0.8 + tVec.electronic * 0.2,
      pop: cur.pop * 0.8 + tVec.pop * 0.2,
      chill: cur.chill * 0.8 + tVec.chill * 0.2,
    };
    this.tasteVector.set(updated);
    this.saveTasteVector(updated);
  }

  /**
   * Record when user skips a track.
   * - Quick skip (<15s or <12%): strong negative nudge + temporary session artist cooldown.
   * - Early skip (<30%): mild negative nudge (0.5x).
   * - Late skip (>=30%): neutral.
   */
  recordTrackSkip(track: Track, elapsedSec?: number, progressRatio?: number) {
    if (track.isLiveStream) return;
    this.recordTrackStarted(track);

    const isQuick =
      elapsedSec === undefined && progressRatio === undefined
        ? true
        : (elapsedSec !== undefined && elapsedSec < 15) ||
          (progressRatio !== undefined && progressRatio < 0.12);
    const isEarly = !isQuick && progressRatio !== undefined && progressRatio < 0.30;
    if (!isQuick && !isEarly) return;

    const factor = isQuick ? 1.0 : 0.5;
    if (isQuick) {
      const art = normalizeArtist(track.artist);
      if (art) {
        this.sessionQuickSkippedArtists.set(art, (this.sessionQuickSkippedArtists.get(art) || 0) + 1);
      }
    }

    const tVec = this.extractTrackVector(track);
    const cur = this.tasteVector();
    const step = 0.04 * factor;
    const genreStep = 0.05 * factor;

    let newEnergy = cur.energy;
    if (tVec.energy > 0.7) newEnergy = Math.max(0.1, cur.energy - step);
    else if (tVec.energy < 0.3) newEnergy = Math.min(0.9, cur.energy + step);

    let newTempo = cur.tempo;
    if (tVec.tempo > 0.7) newTempo = Math.max(0.1, cur.tempo - step);
    else if (tVec.tempo < 0.3) newTempo = Math.min(0.9, cur.tempo + step);

    let newAcoustic = cur.acoustic;
    if (tVec.acoustic > 0.7) newAcoustic = Math.max(0.1, cur.acoustic - step);
    else if (tVec.acoustic < 0.3) newAcoustic = Math.min(0.9, cur.acoustic + step);

    const updated: TasteVector = {
      energy: newEnergy,
      tempo: newTempo,
      acoustic: newAcoustic,
      hiphop: Math.max(0.05, cur.hiphop - (tVec.hiphop > 0.4 ? tVec.hiphop * genreStep : 0)),
      rock: Math.max(0.05, cur.rock - (tVec.rock > 0.4 ? tVec.rock * genreStep : 0)),
      electronic: Math.max(0.05, cur.electronic - (tVec.electronic > 0.4 ? tVec.electronic * genreStep : 0)),
      pop: Math.max(0.05, cur.pop - (tVec.pop > 0.4 ? tVec.pop * genreStep : 0)),
      chill: Math.max(0.05, cur.chill - (tVec.chill > 0.4 ? tVec.chill * genreStep : 0)),
    };

    this.tasteVector.set(updated);
    this.saveTasteVector(updated);
  }

  dislikeTrack(trackOrId: string | Track) {
    this.libraryService.dislikeTrack(trackOrId);
  }

  isDisliked(trackOrId: string | Track): boolean {
    return this.libraryService.isDisliked(trackOrId);
  }

  getAllLocalCandidates(): Track[] {
    const allTracks = this.libraryService.tracks();
    const tracksById = new Map<string, Track>(allTracks.map((t) => [t.id, t]));
    const result = new Map<string, Track>();

    for (const t of allTracks) {
      if (!t.isLiveStream && !this.isDisliked(t) && !this.libraryService.isArtistDisliked(t.artist)) {
        result.set(t.id, t);
      }
    }

    for (const pl of this.libraryService.playlists()) {
      for (const tId of pl.trackIds) {
        if (result.has(tId)) continue;
        const found = tracksById.get(tId);
        if (found && !found.isLiveStream && !this.isDisliked(found) && !this.libraryService.isArtistDisliked(found.artist)) {
          result.set(found.id, found);
        }
      }
    }

    return Array.from(result.values());
  }

  hasUserAffinityForJunk(): boolean {
    const lib = this.getAllLocalCandidates();
    return lib.some((t) => JUNK_GENRES_REGEX.test(`${t.genre} ${t.title} ${t.artist}`));
  }

  isCyrillicUserLibrary(): boolean {
    const lib = this.getAllLocalCandidates();
    if (lib.length === 0) return false;
    const ruCount = lib.filter((t) => /[а-яё]/i.test(`${t.title} ${t.artist}`)).length;
    return (ruCount / lib.length) >= 0.20;
  }

  getTargetVectorForMood(mood: MixMood, currentTrack?: Track | null): TasteVector {
    const base = { ...this.tasteVector() };
    const sessionVec = this.getSessionVector();

    if (sessionVec) {
      // Blend session vibe smoothly: 1 track -> 20%, 2 -> 32%, 3+ -> 45%.
      const count = this.sessionVibeVectors.length;
      const w = count >= 3 ? 0.45 : count === 2 ? 0.32 : 0.20;
      const b = 1 - w;
      base.energy = base.energy * b + sessionVec.energy * w;
      base.tempo = base.tempo * b + sessionVec.tempo * w;
      base.acoustic = base.acoustic * b + sessionVec.acoustic * w;
      base.hiphop = base.hiphop * b + sessionVec.hiphop * w;
      base.rock = base.rock * b + sessionVec.rock * w;
      base.electronic = base.electronic * b + sessionVec.electronic * w;
      base.pop = base.pop * b + sessionVec.pop * w;
      base.chill = base.chill * b + sessionVec.chill * w;
    }

    if (currentTrack && !currentTrack.isLiveStream) {
      const curVec = this.extractTrackVector(currentTrack);
      const cw = sessionVec ? 0.30 : 0.45;
      const cb = 1 - cw;
      base.energy = base.energy * cb + curVec.energy * cw;
      base.tempo = base.tempo * cb + curVec.tempo * cw;
      base.acoustic = base.acoustic * cb + curVec.acoustic * cw;
      base.hiphop = base.hiphop * cb + curVec.hiphop * cw;
      base.rock = base.rock * cb + curVec.rock * cw;
      base.electronic = base.electronic * cb + curVec.electronic * cw;
      base.pop = base.pop * cb + curVec.pop * cw;
      base.chill = base.chill * cb + curVec.chill * cw;
    }

    // Explicit mood parameters strictly dominate the final target vector:
    if (mood === 'energetic') {
      base.energy = Math.max(base.energy, 0.88);
      base.tempo = Math.max(base.tempo, 0.78);
      base.chill = Math.min(base.chill, 0.15);
      base.rock = Math.max(base.rock, 0.55);
      base.electronic = Math.max(base.electronic, 0.55);
    } else if (mood === 'chill') {
      base.energy = Math.min(base.energy, 0.30);
      base.tempo = Math.min(base.tempo, 0.40);
      base.chill = Math.max(base.chill, 0.88);
      base.acoustic = Math.max(base.acoustic, 0.70);
    }

    return base;
  }

  doesTrackMatchMood(track: Track, mood: MixMood): boolean {
    if (!track) return false;
    if (mood === 'all' || mood === 'favorites') return true;
    const vec = this.extractTrackVector(track);
    if (mood === 'energetic') {
      return vec.energy >= 0.50 && vec.chill < 0.65;
    }
    if (mood === 'chill') {
      return vec.energy <= 0.62 && (vec.chill >= 0.35 || vec.acoustic >= 0.35);
    }
    return true;
  }

  /**
   * Scores a track candidate using:
   * - Cosine feature similarity (0..55 pts)
   * - Favorite bonus (+15 pts)
   * - Unplayed library rediscovery bonus (+10 pts)
   * - Strict primary artist anti-clustering (-100 pts back-to-back, -45 pts recent)
   * - Progressive cooldown fatigue penalty (-250 / -90 / -45 / -20 pts)
   * - Daily frequency cap penalty (-20 to -150 pts if played multiple times today)
   */
  private cachedArtistStatsCtx: {
    key: string;
    hasJunkAffinity: boolean;
    artistStats: Map<string, { weight: number; hasCollabLib: boolean }>;
  } | null = null;

  private getPrecomputedScoringContext() {
    const userCandidates = this.getAllLocalCandidates();
    const len = userCandidates.length;
    const key = `${len}:${userCandidates[0]?.id || ''}:${userCandidates[len - 1]?.id || ''}:${this.libraryService.getStorageUserId()}`;
    if (this.cachedArtistStatsCtx && this.cachedArtistStatsCtx.key === key) {
      return this.cachedArtistStatsCtx;
    }

    const artistStats = new Map<string, { weight: number; hasCollabLib: boolean }>();
    let hasJunkAffinity = false;

    for (const libTrack of userCandidates) {
      if (!hasJunkAffinity && JUNK_GENRES_REGEX.test(`${libTrack.genre} ${libTrack.title} ${libTrack.artist}`)) {
        hasJunkAffinity = true;
      }
      const libArtists = extractAllArtists(libTrack.artist, libTrack.title)
        .map((a) => normalizeArtist(a))
        .filter(Boolean);
      if (libArtists.length === 0) continue;

      const weight = (libTrack.isFavorite ? 18 : 6) + Math.min(12, (libTrack.plays || 0) * 1.5);
      const isCollab = libArtists.length > 1;
      for (const la of libArtists) {
        const existing = artistStats.get(la);
        if (existing) {
          if (weight > existing.weight) existing.weight = weight;
          if (isCollab) existing.hasCollabLib = true;
        } else {
          artistStats.set(la, { weight, hasCollabLib: isCollab });
        }
      }
    }

    this.cachedArtistStatsCtx = { key, hasJunkAffinity, artistStats };
    return this.cachedArtistStatsCtx;
  }

  scoreTrack(
    track: Track,
    mood: MixMood,
    targetVec: TasteVector,
    targetNorm: number,
    currentTrack?: Track | null,
    recentArtists?: Set<string>,
    poolSize?: number,
    precomputedCtx?: { hasJunkAffinity: boolean; artistStats: Map<string, { weight: number; hasCollabLib: boolean }> }
  ): number {
    if (this.isDisliked(track)) return -9999;
    if (this.libraryService.isArtistDisliked(track.artist)) return -9999;

    const scoringCtx = precomputedCtx || this.getPrecomputedScoringContext();

    // Strict Junk/Incompatible Genre Rejector (Classical, Quiet Jazz, Ambient Sleep)
    if (!scoringCtx.hasJunkAffinity && JUNK_GENRES_REGEX.test(`${track.genre} ${track.title} ${track.artist} ${track.album || ''}`)) {
      return -9999;
    }

    if (mood === 'favorites' && !track.isFavorite) {
      return -9999;
    }

    const availablePool = poolSize ?? 50;

    // Fatigue lookup across BOTH track.id and normalized title::artist
    const titleKey = this.getTitleKey(track);
    const titleRec = titleKey ? this.recentTitles.get(titleKey) : undefined;
    const playRec = this.recentPlays.get(track.id);

    const playsToday = Math.max(playRec?.playCount24h ?? 0, titleRec?.playCount24h ?? 0);
    const lastPlayedTime = Math.max(playRec?.lastPlayed ?? 0, titleRec?.lastPlayed ?? 0) || undefined;
    const now = Date.now();

    // 1. HARD DAY CAP:
    // Если трек уже звучал 2 или более раз сегодня — строго запрещаем ставить его в 3-й раз!
    if (playsToday >= 2 && availablePool >= 8) {
      return -9999;
    }

    // 2. HARD SESSION COOLDOWN:
    // Если трек играл менее 2.5 часов (150 мин) назад — строгий запрет на повтор при наличии других треков
    if (lastPlayedTime) {
      const minutesAgo = (now - lastPlayedTime) / (1000 * 60);
      if (minutesAgo < 150 && availablePool >= 10) {
        return -9999;
      }
      if (minutesAgo < 45) {
        return -9999;
      }
    }

    const trackVec = this.extractTrackVector(track);
    const similarity = this.cosineSimilarityFast(targetVec, targetNorm, trackVec);

    // Если сходство с вайбом пользователя слишком низкое (< 0.40), полностью отвергаем
    if (similarity < 0.40) {
      return -9999;
    }

    let score = similarity * 60; // 0..60 очков за соответствие вкусовому профилю

    // Breakout / rising momentum bonus (only after passing taste >= 0.40 & language & dislike gates)
    if (typeof track.momentum === 'number' && track.momentum > 0) {
      score += Math.min(28, track.momentum * 28);
    }

    // Explicit user affinity
    if (track.isFavorite) {
      score += 10;
    }

    // Freshness & Rediscovery bonus:
    // Умеренный бонус свежести, не подавляющий разнообразие волны
    if (!lastPlayedTime || playsToday === 0) {
      if (!playRec && (!track.plays || track.plays === 0)) {
        score += 8;
      } else {
        score += 5;
      }
    }

    // Небольшой случайный джиттер для избежания детерминированного зацикливания одних и тех же треков
    score += (Math.random() - 0.5) * 6;

    // Штраф за повторное воспроизведение сегодня (2-й раз за день)
    if (playsToday === 1) {
      score -= 90;
    }

    // Мягкий штраф за недавнее воспроизведение (от 2.5 до 12 часов)
    if (lastPlayedTime) {
      const minutesAgo = (now - lastPlayedTime) / (1000 * 60);
      if (minutesAgo < 360) {
        score -= 75;
      } else if (minutesAgo < 720) {
        score -= 30;
      }
    }

    const effectiveLang = this.getEffectiveLanguage(currentTrack);
    const matches = isTrackLanguageMatch(track, effectiveLang);
    if (!matches) {
      return -99999;
    }
    score += 40;

    // Artist Diversity & Anti-clustering Penalty
    const primaryArt = normalizeArtist(track.artist);
    const curPrimaryArt = normalizeArtist(currentTrack?.artist);

    if (primaryArt) {
      const quickSkips = this.sessionQuickSkippedArtists.get(primaryArt) || 0;
      if (quickSkips >= 2) {
        score -= 120;
      } else if (quickSkips === 1) {
        score -= 40;
      }
    }

    if (primaryArt && curPrimaryArt && primaryArt === curPrimaryArt) {
      score -= 150;
    } else if (recentArtists && primaryArt) {
      for (const recent of recentArtists) {
        if (normalizeArtist(recent) === primaryArt) {
          score -= 55;
          break;
        }
      }
    }

    const trackArtists = extractAllArtists(track.artist, track.title).map((a) => normalizeArtist(a));
    const artistStats = scoringCtx.artistStats;
    let hasCollabWithFavorites = false;
    let maxArtistPlayWeight = 0;

    for (const ta of trackArtists) {
      if (!ta) continue;
      const stat = artistStats.get(ta);
      if (stat) {
        if (stat.weight > maxArtistPlayWeight) {
          maxArtistPlayWeight = stat.weight;
        }
        if (trackArtists.length > 1 || stat.hasCollabLib) {
          hasCollabWithFavorites = true;
        }
      }
    }

    if (maxArtistPlayWeight > 0) {
      score += maxArtistPlayWeight;
    }
    if (hasCollabWithFavorites) {
      score += 15;
    }

    // BPM / Tempo Continuity
    if (currentTrack?.bpm && track.bpm && currentTrack.bpm > 40 && track.bpm > 40) {
      const bpmDiff = Math.abs(currentTrack.bpm - track.bpm);
      if (bpmDiff <= 6) {
        score += 12;
      } else if (bpmDiff <= 14) {
        score += 5;
      } else if (bpmDiff > 35) {
        score -= 15;
      }
    }

    return score;
  }

  /**
   * Selects N next tracks using Efraimidis-Spirakis Algorithm (A-Res) for weighted random sampling
   * with guaranteed artist diversity and session cooldowns.
   */
  pickNextTracks(
    count: number,
    excludeIds: Set<string> = new Set(),
    currentTrack?: Track | null,
    recentArtists: Set<string> = new Set()
  ): Track[] {
    this.ensureWaveInitialized(true);
    const allLocal = this.getAllLocalCandidates();
    const mood = this.currentMood();
    const effectiveLang = this.getEffectiveLanguage(currentTrack);

    const validCandidates = allLocal.filter((t) => {
      if (this.isDisliked(t) || this.libraryService.isArtistDisliked(t.artist)) return false;
      if (mood === 'favorites' && !t.isFavorite) return false;
      if (!isTrackLanguageMatch(t, effectiveLang)) return false;
      return true;
    });

    if (validCandidates.length === 0) return [];

    let available = validCandidates.filter((t) => !excludeIds.has(t.id) && !this.isSessionDuplicate(t));
    if (available.length === 0) {
      available = validCandidates.filter((t) => !excludeIds.has(t.id));
    }
    if (available.length === 0) {
      available = validCandidates;
    }

    const targetVec = this.getTargetVectorForMood(mood, currentTrack);
    const targetNorm = this.computeVectorNorm(targetVec);

    const contextArtists = new Set<string>();
    if (currentTrack?.artist) {
      const curArt = normalizeArtist(currentTrack.artist);
      if (curArt) contextArtists.add(curArt);
    }
    for (const art of recentArtists) {
      const norm = normalizeArtist(art);
      if (norm) contextArtists.add(norm);
    }

    const scoringCtx = this.getPrecomputedScoringContext();
    const scored = available
      .map((track) => ({
        track,
        score: this.scoreTrack(track, mood, targetVec, targetNorm, currentTrack, contextArtists, available.length, scoringCtx),
      }))
      .filter((item) => item.score > -5000);

    if (scored.length === 0) {
      return available.slice(0, count);
    }

    // Строгий приоритет свежести: если в библиотеке достаточно свежих треков (score > -100),
    // полностью исключаем треки, уже игравшие сегодня!
    let eligible = scored;
    const freshCandidates = scored.filter((item) => item.score > -100);
    if (freshCandidates.length >= count) {
      eligible = freshCandidates;
    }

    let minScore = eligible[0].score;
    for (let i = 1; i < eligible.length; i++) {
      if (eligible[i].score < minScore) minScore = eligible[i].score;
    }
    const baseShift = minScore <= 0 ? Math.abs(minScore) + 5 : 0;

    // Efraimidis-Spirakis Weighted Reservoir Sampling with sharpened power curve:
    const weightedItems = eligible.map((item) => {
      const normalizedScore = Math.max(0.1, item.score + baseShift);
      const weight = Math.pow(normalizedScore, 2.2);
      const r = Math.max(1e-10, Math.random());
      const key = Math.log(r) / weight;
      return { track: item.track, key };
    });

    weightedItems.sort((a, b) => b.key - a.key);

    const selected: Track[] = [];
    const usedIds = new Set<string>();
    const pickedArtists = new Set<string>(contextArtists);

    // Pass 1: Select top weighted candidates with STRICT artist diversity
    for (const item of weightedItems) {
      if (selected.length >= count) break;
      const art = normalizeArtist(item.track.artist);
      if (!usedIds.has(item.track.id)) {
        if (!art || !pickedArtists.has(art)) {
          selected.push(item.track);
          usedIds.add(item.track.id);
          if (art) pickedArtists.add(art);
        }
      }
    }

    // Pass 2: If available unique artists in library were fewer than count,
    // fill remaining slots while strictly preventing consecutive duplicate artists
    if (selected.length < count) {
      for (const item of weightedItems) {
        if (selected.length >= count) break;
        if (!usedIds.has(item.track.id)) {
          const art = normalizeArtist(item.track.artist);
          const lastSelectedArt = selected.length > 0 ? normalizeArtist(selected[selected.length - 1].artist) : null;
          if (!art || art !== lastSelectedArt) {
            selected.push(item.track);
            usedIds.add(item.track.id);
          }
        }
      }
    }

    // Emergency Pass 3: If candidate pool has only 1 artist total
    if (selected.length < count) {
      for (const item of weightedItems) {
        if (selected.length >= count) break;
        if (!usedIds.has(item.track.id)) {
          selected.push(item.track);
          usedIds.add(item.track.id);
        }
      }
    }

    return selected;
  }

  /**
   * Generates diverse discovery queries based on mood, language, and user taste.
   * Prioritizes SoundCloud charts, trending CIS rap/trap/phonk/rock, and artist top hits.
   * NEVER queries "плейлист" or "playlist" to avoid returning long mix videos or junk compilations!
   */
  private getDiscoveryQueries(mood: MixMood, lang: MixLanguage, userTopArtists: string[], userTaste: TasteVector): string[] {
    const queries: string[] = [];

    // Filter seed artists by requested language
    const langFilteredArtists = userTopArtists.filter((artist) => {
      if (lang === 'all') return true;
      const isRu = isRussianArtist(artist);
      return lang === 'ru' ? isRu : !isRu;
    });

    if (langFilteredArtists.length > 0) {
      const shuffledSeeds = [...langFilteredArtists].sort(() => 0.5 - Math.random());
      for (const artist of shuffledSeeds.slice(0, 4)) {
        if (lang === 'ru') {
          queries.push(
            `${artist} хиты`,
            `${artist} топ`,
            `${artist}`
          );
        } else if (lang === 'en') {
          queries.push(
            `${artist} top tracks`,
            `${artist} hits`,
            `${artist}`
          );
        } else {
          queries.push(
            `${artist} хиты`,
            `${artist} top hits`,
            `${artist}`
          );
        }
      }
    } else {
      // Fallback seed artists if user library lacks artists in the requested language
      const defaultRuArtists = mood === 'energetic'
        ? ['Кино', 'Король и Шут', 'DVRST', 'Би-2', 'Shortparis', 'Три дня дождя', 'Порнофильмы']
        : mood === 'chill'
        ? ['Сироткин', 'Молчат Дома', 'Скриптонит', 'polnalyubvi', 'Моя Мишель', 'Zivert']
        : ['Кино', 'Би-2', 'Король и Шут', 'Скриптонит', 'SALUKI', 'Сироткин', 'Молчат Дома'];
      const defaultEnArtists = mood === 'energetic'
        ? ['Deftones', 'Snow Strippers', 'Loathe', 'Kordhell', 'Bones', 'SXMPRA', 'Ghostemane', 'TOOL', 'Pantera']
        : mood === 'chill'
        ? ['Crystal Castles', 'Team Sleep', 'Katatonia', 'Eryn Martin', 'Bladee', 'Yung Lean', 'Whirr', 'Joji']
        : ['Deftones', 'Snow Strippers', 'Katatonia', 'TOOL', 'Jaydes', 'Loathe', 'Yung Lean', 'Bones', 'Pantera'];

      const seedList = lang === 'ru' ? defaultRuArtists : lang === 'en' ? defaultEnArtists : [...defaultRuArtists.slice(0, 2), ...defaultEnArtists.slice(0, 2)];
      for (const artist of seedList) {
        if (lang === 'ru') {
          queries.push(`${artist} хиты`, `${artist}`);
        } else {
          queries.push(`${artist} hits`, `${artist}`);
        }
      }
    }

    const ruQueries: string[] = [];
    const enQueries: string[] = [];

    // Mood & genre specific queries
    if (mood === 'energetic') {
      ruQueries.push('бодрый русский рэп', 'энергичный рок', 'дрифт фонк', 'русский фонк');
      enQueries.push('drift phonk', 'alternative metal', 'hard rock', 'underground trap');
    } else if (mood === 'chill') {
      ruQueries.push('спокойная русская музыка', 'русский лоуфай', 'русский инди поп', 'русский пост-панк');
      enQueries.push('chill beats lofi', 'shoegaze dreampop', 'dark ambient synth', 'cloud rap chill');
    }

    if (userTaste.hiphop > 0.40) {
      ruQueries.push('русский рэп хиты', 'хип хоп новинки');
      enQueries.push('underground rap soundcloud', 'cloud rap', 'hoodtrap');
    }
    if (userTaste.electronic > 0.40) {
      ruQueries.push('русская электронная музыка', 'фонк новинки');
      enQueries.push('drift phonk hits', 'witch house electronic', 'dark synthwave');
    }
    if (userTaste.rock > 0.40) {
      ruQueries.push('русский рок хиты', 'русский пост панк', 'альтернативный рок');
      enQueries.push('alternative metal shoegaze', 'dark rock', 'nu metal', 'grunge');
    }
    if (userTaste.pop > 0.40) {
      ruQueries.push('русские поп хиты', 'русская инди музыка');
      enQueries.push('indie shoegaze', 'dream pop', 'alt pop underground');
    }

    if (ruQueries.length === 0) ruQueries.push('русские хиты', 'русский инди рок', 'русский рэп');
    if (enQueries.length === 0) enQueries.push('alternative metal', 'underground cloud rap', 'drift phonk');

    if (lang === 'ru') {
      queries.push(...ruQueries);
    } else if (lang === 'en') {
      queries.push(...enQueries);
    } else {
      queries.push(...ruQueries, ...enQueries);
    }

    return queries;
  }

  /**
   * Discovery Engine: Fetches online tracks matching current mood and user taste.
   * GUARANTEES mutually distinct artists across discovery batches,
   * integrates SoundCloud charts and artist discovery,
   * strictly filters classical/jazz/ambient unless present in user library,
   * rejects playlists/compilations,
   * and enforces strict taste vector cosine similarity!
   */
  async fetchOnlineDiscoveryTracks(
    count = 3,
    excludeIds: Set<string> = new Set(),
    excludeArtists: Set<string> = new Set(),
    seedTrack: Track | null = null
  ): Promise<Track[]> {
    if (this.activeDiscoveryFetch) {
      try {
        await this.activeDiscoveryFetch;
      } catch {}
    }

    const fetchPromise = this.doFetchOnlineDiscoveryTracks(count, excludeIds, excludeArtists, seedTrack);
    this.activeDiscoveryFetch = fetchPromise;
    try {
      return await fetchPromise;
    } finally {
      if (this.activeDiscoveryFetch === fetchPromise) {
        this.activeDiscoveryFetch = null;
      }
    }
  }

  private async doFetchOnlineDiscoveryTracks(
    count = 3,
    excludeIds: Set<string> = new Set(),
    excludeArtists: Set<string> = new Set(),
    seedTrack: Track | null = null
  ): Promise<Track[]> {
    this.ensureWaveInitialized(true);
    this.isFetchingDiscovery.set(true);

    try {
      const candidates = this.getAllLocalCandidates();
      const mood = this.currentMood();
      const effectiveLang = this.getEffectiveLanguage(seedTrack);

      const langFilteredCandidates = candidates.filter((t) => isTrackLanguageMatch(t, effectiveLang));
      const isStarter = this.isStarterTrack(seedTrack);
      const favCandidates = langFilteredCandidates.filter((t) => t.isFavorite && !this.libraryService.isArtistDisliked(t.artist));
      const pool = favCandidates.length > 0 ? favCandidates : langFilteredCandidates;

      let effectiveSeed = (seedTrack && !isStarter && isTrackLanguageMatch(seedTrack, effectiveLang))
        ? seedTrack
        : (pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : null);

      if (!effectiveSeed) {
        const langStarters = this.getStarterCandidates(mood, 10, effectiveLang);
        if (langStarters.length > 0) {
          effectiveSeed = langStarters[Math.floor(Math.random() * langStarters.length)];
        }
      }

      const targetVec = this.getTargetVectorForMood(mood, effectiveSeed);
      const targetNorm = this.computeVectorNorm(targetVec);

      const seedVec = effectiveSeed ? this.extractTrackVector(effectiveSeed) : null;
      const seedNorm = seedVec ? this.computeVectorNorm(seedVec) : 0;
      const seedArtists = effectiveSeed ? extractAllArtists(effectiveSeed.artist, effectiveSeed.title) : [];
      const primarySeedArtist = seedArtists[0] || effectiveSeed?.artist || '';

      // ALWAYS strictly exclude all library and playlist tracks from recommendations
      for (const t of candidates) {
        excludeIds.add(t.id);
      }

      const selectedTracks: Track[] = [];
      const seenArtists = new Set<string>();
      for (const a of excludeArtists) {
        const norm = normalizeArtist(a);
        if (norm) seenArtists.add(norm);
      }
      const seenTitles = new Set<string>();

      const PLAYLIST_NOISE_REGEX = /\b(playlist|плейлист|full album|альбом целиком|сборник|микс|1 hour|10 hours|hour mix|compilation|type beat)\b/i;
      const hasJunkAffinity = this.hasUserAffinityForJunk();

      const dominantGenre = targetVec.hiphop >= 0.4 ? 'rap'
        : targetVec.electronic >= 0.5 ? 'phonk'
        : targetVec.rock >= 0.45 ? 'rock'
        : targetVec.pop >= 0.45 ? 'pop'
        : undefined;

      const remainingBuffer: Track[] = [];
      for (const t of this.onlineDiscoveryPool) {
        if (!t || !t.id || !t.title || !t.artist) continue;
        if (excludeIds.has(t.id) || this.isDisliked(t) || this.isSessionDuplicate(t)) continue;
        if (this.isLibraryTrack(t)) continue;
        if (!isTrackLanguageMatch(t, effectiveLang)) continue;
        const art = normalizeArtist(t.artist);
        const title = normalizeTitle(t.title);
        if (art && seenArtists.has(art)) continue;
        if (title && seenTitles.has(title)) continue;
        if (this.isRecentlyPlayed(t, 60)) continue;

        if (selectedTracks.length < count) {
          selectedTracks.push(t);
          excludeIds.add(t.id);
          if (art) seenArtists.add(art);
          if (title) seenTitles.add(title);
        } else {
          remainingBuffer.push(t);
        }
      }
      this.onlineDiscoveryPool = remainingBuffer;

      if (selectedTracks.length >= count) {
        return selectedTracks.slice(0, count);
      }

      const topArtistsMap = new Map<string, number>();
      for (const t of candidates) {
        const arts = extractAllArtists(t.artist, t.title);
        const weight = (t.isFavorite ? 5 : 1) + (t.plays ? Math.min(5, t.plays) : 0);
        for (const a of arts) {
          const normA = normalizeArtist(a);
          if (normA && normA.length > 1) {
            topArtistsMap.set(normA, (topArtistsMap.get(normA) || 0) + weight);
          }
        }
      }

      const seedGenre = effectiveSeed?.genre || dominantGenre;

      const allUserTopArtists = Array.from(topArtistsMap.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name)
        .filter((a) => !this.libraryService.isArtistDisliked(a));

      let sampledArtists: string[] = [];
      const queried = new Set<string>();
      if (primarySeedArtist) queried.add(normalizeArtist(primarySeedArtist));

      const fallbackEnScene = ['Deftones', 'Snow Strippers', 'Loathe', 'Katatonia', 'TOOL', 'Jaydes', 'Bones', 'Yung Lean', 'Crystal Castles', 'Eryn Martin', 'Pantera'];

      if (effectiveLang === 'ru') {
        const ruArtists = allUserTopArtists.filter((a) => isRussianArtist(a));
        const list = ruArtists.length > 0 ? ruArtists : allUserTopArtists;
        if (list.length > 0) {
          this.artistSeedOffset = (this.artistSeedOffset + 2) % list.length;
          for (let i = 0; i < Math.min(4, list.length); i++) {
            sampledArtists.push(list[(this.artistSeedOffset + i) % list.length]);
          }
        }
      } else if (effectiveLang === 'en') {
        const enArtists = allUserTopArtists.filter((a) => !isRussianArtist(a));
        const list = enArtists.length > 0 ? enArtists : fallbackEnScene;
        this.artistSeedOffset = (this.artistSeedOffset + 2) % list.length;
        for (let i = 0; i < Math.min(4, list.length); i++) {
          sampledArtists.push(list[(this.artistSeedOffset + i) % list.length]);
        }
      } else {
        // 'all': ensure BOTH Russian taste and matching English/foreign underground & alt-rock taste are queried!
        const ruArtists = allUserTopArtists.filter((a) => isRussianArtist(a));
        const enArtists = allUserTopArtists.filter((a) => !isRussianArtist(a));
        const activeEnList = enArtists.length > 0 ? enArtists : fallbackEnScene;

        if (ruArtists.length > 0) {
          this.artistSeedOffset = (this.artistSeedOffset + 1) % ruArtists.length;
          for (let i = 0; i < Math.min(2, ruArtists.length); i++) {
            sampledArtists.push(ruArtists[(this.artistSeedOffset + i) % ruArtists.length]);
          }
        }
        for (let i = 0; i < Math.min(2, activeEnList.length); i++) {
          const idx = (Math.floor(Math.random() * activeEnList.length) + i) % activeEnList.length;
          sampledArtists.push(activeEnList[idx]);
        }
      }

      const favTracks = langFilteredCandidates.filter((t) => t.isFavorite && !this.libraryService.isArtistDisliked(t.artist));
      const shuffledFavSamples = favTracks.length > 0
        ? [...favTracks].sort(() => 0.5 - Math.random()).slice(0, 2)
        : [];

      let rawCandidates: Track[] = [];
      const discoverFn = (this.libraryService as any).discoverWave;
      if (typeof discoverFn === 'function') {
        const dislikedArtists: string[] = [];
        for (const entry of this.libraryService.dislikedTrackIds()) {
          if (entry.startsWith('artist:')) {
            dislikedArtists.push(entry.slice(7));
          }
        }
        rawCandidates = await discoverFn.call(this.libraryService, {
          seed_title: effectiveSeed?.title || undefined,
          seed_artist: primarySeedArtist || undefined,
          artists: sampledArtists.filter((a) => normalizeArtist(a) !== normalizeArtist(primarySeedArtist)),
          favorite_samples: shuffledFavSamples
            .filter((f) => f.title && f.artist)
            .map((f) => ({ title: f.title, artist: f.artist })),
          genre: seedGenre,
          language: effectiveLang,
          exclude_ids: Array.from(excludeIds).slice(0, 200),
          disliked_artists: dislikedArtists,
          limit: 28,
        }).catch(() => [] as Track[]);
      }

      if (rawCandidates.length === 0) {
        const tasks: Promise<Track[]>[] = [];

        if (primarySeedArtist) {
          if (effectiveSeed?.title) {
            tasks.push(
              this.libraryService.getSimilarTracks(effectiveSeed.title, primarySeedArtist, 15, seedGenre).catch(() => [] as Track[])
            );
          }
          tasks.push(
            this.libraryService.getRecommendations(primarySeedArtist, dominantGenre, 15, undefined, seedGenre).catch(() => [] as Track[])
          );
        }

        if (sampledArtists.length > 0) {
          for (const art of sampledArtists) {
            if (tasks.length >= 4) break;
            const normA = normalizeArtist(art);
            if (normA && !queried.has(normA) && !seenArtists.has(normA)) {
              queried.add(normA);
              tasks.push(
                this.libraryService.getRecommendations(art, dominantGenre, 15, undefined, dominantGenre).catch(() => [] as Track[])
              );
            }
          }
        } else if (candidates.length === 0 && tasks.length < 4) {
          const curatedRu = (mood === 'energetic'
            ? ['Shortparis', 'Oxxxymiron', 'Хаски', 'SALUKI', 'DVRST', 'The Hatters', 'Noize MC']
            : mood === 'chill'
            ? ['Сироткин', 'Молчат Дома', 'Скриптонит', 'polnalyubvi', 'Моя Мишель', 'Zivert', 'Mnogoznaal']
            : ['Скриптонит', 'SALUKI', 'Три дня дождя', 'Сироткин', 'Молчат Дома', 'polnalyubvi', 'Oxxxymiron']
          ).filter((a) => !this.libraryService.isArtistDisliked(a));
          const curatedEn = (mood === 'energetic'
            ? ['Deftones', 'Snow Strippers', 'Loathe', 'Kordhell', 'Bones', 'SXMPRA', 'Ghostemane', 'Narrow Head', 'Pantera', 'TOOL']
            : mood === 'chill'
            ? ['Crystal Castles', 'Team Sleep', 'Katatonia', 'Eryn Martin', 'Bladee', 'Yung Lean', 'Whirr', 'Joji']
            : ['Deftones', 'Snow Strippers', 'Katatonia', 'TOOL', 'Jaydes', 'Loathe', 'Yung Lean', 'Bones', 'Team Sleep']
          ).filter((a) => !this.libraryService.isArtistDisliked(a));
          const curated = effectiveLang === 'ru' ? curatedRu : curatedEn;
          const art = curated[Math.floor(Math.random() * curated.length)];
          if (art && (!primarySeedArtist || normalizeArtist(art) !== normalizeArtist(primarySeedArtist))) {
            tasks.push(
              this.libraryService.getRecommendations(art, dominantGenre, 15, undefined, dominantGenre).catch(() => [] as Track[])
            );
          }
        }

        if (tasks.length < 4 && shuffledFavSamples.length > 0 && typeof this.libraryService.getSimilarTracks === 'function') {
          const sampleFav = shuffledFavSamples[0];
          if (sampleFav.title && sampleFav.artist) {
            tasks.push(
              this.libraryService.getSimilarTracks(sampleFav.title, sampleFav.artist, 15, sampleFav.genre || dominantGenre).catch(() => [] as Track[])
            );
          }
        }

        const results = await Promise.all(tasks);
        rawCandidates = results.flat();
      }
      const scoredCandidates: { track: Track; sim: number }[] = [];
      const activeSceneArtists = new Set<string>();
      const userFavoriteArtistsList = Array.from(topArtistsMap.keys());

      for (const t of rawCandidates) {
        if (!t || !t.id || !t.audioUrl?.trim() || !t.title?.trim() || !t.artist?.trim()) continue;
        if (excludeIds.has(t.id) || this.isDisliked(t) || this.libraryService.isArtistDisliked(t.artist) || this.isSessionDuplicate(t)) continue;
        if (this.isLibraryTrack(t)) continue;

        const candArtists = extractAllArtists(t.artist, t.title).map((a) => normalizeArtist(a));
        const isUserArtistCircle = candArtists.some((a) => a && userFavoriteArtistsList.includes(a));

        if (!isUserArtistCircle && !isTrackLanguageMatch(t, effectiveLang)) continue;
        if (t.duration > 0 && (t.duration < 50 || t.duration > 500)) continue;

        const textKey = `${t.genre || ''} ${t.title} ${t.artist}`;
        if (PLAYLIST_NOISE_REGEX.test(textKey) || BEDROOM_PRODUCER_REGEX.test(textKey)) continue;
        if (REGIONAL_SPAM_REGEX.test(textKey)) continue;
        if (!hasJunkAffinity && JUNK_GENRES_REGEX.test(textKey)) continue;

        const normTitle = normalizeTitle(t.title);
        if (normTitle && seenTitles.has(normTitle)) continue;
        if (this.isRecentlyPlayed(t, 60)) continue;

        let artistAffinityBonus = 0;
        let isDirectCircleMatch = false;
        for (const [topArt, weight] of topArtistsMap.entries()) {
          if (candArtists.includes(topArt)) {
            isDirectCircleMatch = true;
            // Strong affinity bonus: ensures user's favorite artists and scene are prioritized!
            artistAffinityBonus = Math.max(artistAffinityBonus, 0.16 + Math.min(0.12, weight * 0.025));
            if (candArtists.length > 1) {
              artistAffinityBonus += 0.08;
            }
          }
        }

        // Collaboration & feat detection across ALL user's favorite artists:
        const collabWithSeed = isCollaborationTrack(t, seedArtists);
        const collabWithAnyFavorite = isCollaborationTrack(t, userFavoriteArtistsList);
        let collabBonus = 0;
        if (collabWithSeed.isDirectSeedFeat || collabWithAnyFavorite.isDirectSeedFeat) {
          isDirectCircleMatch = true;
          // Massive boost for direct features with any favorite artist
          collabBonus = 0.35;
          for (const ca of [...collabWithSeed.coArtists, ...collabWithAnyFavorite.coArtists]) {
            if (ca) activeSceneArtists.add(ca);
          }
        } else if (
          collabWithSeed.coArtists.some((a) => activeSceneArtists.has(a)) ||
          candArtists.some((a) => activeSceneArtists.has(a)) ||
          collabWithAnyFavorite.coArtists.some((a) => activeSceneArtists.has(a))
        ) {
          // Track from an artist collaborating within the same circle/scene
          isDirectCircleMatch = true;
          collabBonus = 0.20;
        }

        // Penalty if this artist is already present in recentArtists or seenArtists
        if (candArtists.some((a) => a && (seenArtists.has(a) || this.isRecentlyPlayed(t, 240)))) {
          artistAffinityBonus -= 0.35;
        }

        const trackVec = this.extractTrackVector(t);
        // Explicit mood enforcement:
        if (mood === 'energetic') {
          if (trackVec.energy < 0.52 || (trackVec.chill > 0.60 && trackVec.energy < 0.65)) continue;
        } else if (mood === 'chill') {
          if (trackVec.energy > 0.65 || (trackVec.chill < 0.35 && trackVec.acoustic < 0.35)) continue;
        }

        // Style-based similarity: compare sonic profile to seed track & mood/taste target (independent of text genre)
        let styleSim: number;
        if (seedVec && seedNorm > 0) {
          const directSeedSim = this.cosineSimilarityFast(seedVec, seedNorm, trackVec);
          const targetSim = this.cosineSimilarityFast(targetVec, targetNorm, trackVec);
          styleSim = directSeedSim * 0.55 + targetSim * 0.45;
        } else {
          styleSim = this.cosineSimilarityFast(targetVec, targetNorm, trackVec);
        }

        let sim = styleSim + artistAffinityBonus + collabBonus;

        // Taste alignment threshold: preserves high musical relevance without dropping valid discovery tracks
        if (collabWithSeed.isDirectSeedFeat || collabWithAnyFavorite.isDirectSeedFeat || isDirectCircleMatch) {
          if (sim < 0.32) continue;
        } else {
          if (sim < 0.40) continue;
        }

        scoredCandidates.push({ track: t, sim });
      }

      // Balanced jittered ranking: prioritizes high taste similarity and favorite artist affinity,
      // while subtle jitter ensures fresh, non-repetitive track order
      const rankedCandidates = scoredCandidates
        .map((item) => {
          const jitter = (Math.random() - 0.5) * 0.12;
          return { track: item.track, finalScore: item.sim + jitter };
        })
        .sort((a, b) => b.finalScore - a.finalScore);

      const bufferPool: Track[] = [];
      const bufferArtistCounts = new Map<string, number>();

      for (const item of rankedCandidates) {
        const t = item.track;
        const art = normalizeArtist(t.artist);
        const title = normalizeTitle(t.title);

        if (selectedTracks.length < count) {
          if (art && seenArtists.has(art)) {
            const countForArt = bufferArtistCounts.get(art) || 0;
            if (countForArt < 2) {
              bufferPool.push(t);
              bufferArtistCounts.set(art, countForArt + 1);
            }
            continue;
          }
          if (title && seenTitles.has(title)) {
            continue;
          }
          selectedTracks.push(t);
          excludeIds.add(t.id);
          if (art) seenArtists.add(art);
          if (title) seenTitles.add(title);
        } else {
          // In discovery pool, limit any artist to maximum 2 tracks to guarantee variety
          if (art) {
            const countForArt = bufferArtistCounts.get(art) || 0;
            if (countForArt >= 2) continue;
            bufferArtistCounts.set(art, countForArt + 1);
          }
          bufferPool.push(t);
        }
      }

      // If strict diversity was starving the quota, fill remaining slots from buffer without duplicate titles or duplicate artists
      if (selectedTracks.length < count && bufferPool.length > 0) {
        for (const t of bufferPool) {
          if (selectedTracks.length >= count) break;
          const art = normalizeArtist(t.artist);
          const title = normalizeTitle(t.title);
          if (!excludeIds.has(t.id) && (!title || !seenTitles.has(title)) && (!art || !seenArtists.has(art))) {
            selectedTracks.push(t);
            excludeIds.add(t.id);
            if (art) seenArtists.add(art);
            if (title) seenTitles.add(title);
          }
        }
      }

      // Shuffle bufferPool so the same artist never bunches up next to each other
      for (let i = bufferPool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bufferPool[i], bufferPool[j]] = [bufferPool[j], bufferPool[i]];
      }
      this.onlineDiscoveryPool = bufferPool.slice(0, 60);

      // Only fall back to starter mix tracks if the user has a completely empty library (first-time user)
      if (selectedTracks.length < count && candidates.length === 0) {
        const starters = this.getStarterCandidates(mood, count * 3, effectiveLang);
        for (const st of starters) {
          if (selectedTracks.length >= count) break;
          const art = normalizeArtist(st.artist);
          const title = normalizeTitle(st.title);
          if (!excludeIds.has(st.id) && !this.isSessionDuplicate(st) && !this.isLibraryTrack(st) && (!art || !seenArtists.has(art)) && (!title || !seenTitles.has(title))) {
            selectedTracks.push(st);
            excludeIds.add(st.id);
            if (art) seenArtists.add(art);
            if (title) seenTitles.add(title);
          }
        }
      }

      return selectedTracks.slice(0, count);
    } catch {
      return [];
    } finally {
      this.isFetchingDiscovery.set(false);
    }
  }

  /**
   * Intelligently selects a starter track for "Моя Волна" / Smart Mix that is GUARANTEED to be diverse
   * and different from recent sessions, avoiding repeating the first track over and over.
   *
   * When the user's library is small (< 8 unique non-disliked artists), discovery tracks and
   * curated starters are mixed in to prevent the same library track from starting every session.
   */
  pickDiverseStarterTrack(
    mood: MixMood = this.currentMood(),
    effectiveLang: MixLanguage = this.getEffectiveLanguage(null)
  ): Track | null {
    const localCandidates = this.getAllLocalCandidates();
    const source = this.mixConfig().source;

    // 1. If library is available and mode is balanced or library_only: pick from user library
    if ((source === 'balanced' || source === 'library_only') && localCandidates.length > 0) {
      const valid = localCandidates.filter((t) => {
        if (this.isDisliked(t) || this.libraryService.isArtistDisliked(t.artist)) return false;
        const isFav = t.isFavorite || (typeof this.libraryService?.isTrackFavorite === 'function' && this.libraryService.isTrackFavorite(t));
        if (mood === 'favorites' && !isFav) return false;
        if (!isTrackLanguageMatch(t, effectiveLang)) return false;
        if (!this.doesTrackMatchMood(t, mood)) return false;
        return true;
      });

      if (valid.length > 0) {
        const picked = this.pickFromLibraryPool(valid);
        if (picked) return picked;
        // If all valid tracks in library were recently used as starters, pick the least recent one
        const nonRecent = valid.filter((t) => !this.isRecentStarter(t, 1));
        const pool = nonRecent.length > 0 ? nonRecent : valid;
        return pool[Math.floor(Math.random() * pool.length)];
      }
    }

    // 2. Online Discovery Buffer: If pre-buffered discovery tracks exist
    const buffered = this.getBufferedDiscoveries(effectiveLang, 10)
      .filter((t) => !this.isLibraryTrack(t) && !this.isDisliked(t));
    if (buffered.length > 0) {
      const freshBuffered = buffered.filter((t) =>
        !this.isRecentStarter(t, 25) &&
        !this.isRecentStarterArtist(t.artist, 10) &&
        !this.isRecentlyPlayed(t, 120)
      );
      const pool = freshBuffered.length > 0 ? freshBuffered : buffered;
      return pool[Math.floor(Math.random() * pool.length)];
    }

    // 3. Fallback: Curated STARTER_MIX_TRACKS if discovery buffer was empty
    const starters = this.getStarterCandidates(mood, 15, effectiveLang)
      .filter((t) => !this.isLibraryTrack(t));
    if (starters.length > 0) {
      const freshStarters = starters.filter((t) =>
        !this.isRecentStarter(t, 20) &&
        !this.isRecentStarterArtist(t.artist, 8) &&
        !this.isRecentlyPlayed(t, 240)
      );
      const candidateStarters = freshStarters.length > 0 ? freshStarters : starters;
      return candidateStarters[Math.floor(Math.random() * candidateStarters.length)];
    }

    return null;
  }

  /**
   * Internal helper: picks a diverse track from a pre-filtered library pool,
   * respecting recent starter history, artist cooldowns, and play fatigue.
   */
  private pickFromLibraryPool(valid: Track[]): Track | null {
    // Pass 1: Strict freshness - not a recent starter (last 25), not a recent starter artist (last 10),
    // not played in the last 4 hours (240 min), not session duplicate
    let strictPool = valid.filter((t) =>
      !this.isRecentStarter(t, 25) &&
      !this.isRecentStarterArtist(t.artist, 10) &&
      !this.isRecentlyPlayed(t, 240) &&
      !this.isSessionDuplicate(t)
    );

    // Pass 2: Relax artist cooldown if strictPool is too small
    if (strictPool.length === 0) {
      strictPool = valid.filter((t) =>
        !this.isRecentStarter(t, 15) &&
        !this.isRecentlyPlayed(t, 90) &&
        !this.isSessionDuplicate(t)
      );
    }

    // Pass 3: Exclude only the last 3 starters and anything played in last 30 minutes
    if (strictPool.length === 0) {
      strictPool = valid.filter((t) =>
        !this.isRecentStarter(t, 3) &&
        !this.isRecentlyPlayed(t, 30)
      );
    }

    // Pass 4: Fallback to any valid track not being the immediate last starter
    if (strictPool.length === 0) {
      const lastStarterId = this.recentStarterIds[0];
      strictPool = valid.filter((t) => t.id !== lastStarterId);
      if (strictPool.length === 0) strictPool = valid;
    }

    if (strictPool.length > 0) {
      const shuffled = [...strictPool];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const favs = shuffled.filter((t) => t.isFavorite || (typeof this.libraryService?.isTrackFavorite === 'function' && this.libraryService.isTrackFavorite(t)));
      const pickFrom = favs.length > 0 && Math.random() < 0.65 ? favs : shuffled;
      return pickFrom[Math.floor(Math.random() * pickFrom.length)];
    }

    return null;
  }

  getStarterCandidates(mood: MixMood = 'all', count = 5, lang: MixLanguage = this.libraryService.mixConfig().language): Track[] {
    let pool = STARTER_MIX_TRACKS.filter(
      (t) => !this.isDisliked(t) && !this.libraryService.isArtistDisliked(t.artist)
    );
    if (lang && lang !== 'all') {
      pool = pool.filter((t) => isTrackLanguageMatch(t, lang));
    }
    if (mood === 'energetic') {
      pool = pool.filter((t) => t.genre.includes('Rock') || t.genre.includes('Rap') || t.genre.includes('Trap') || t.genre.includes('Phonk') || t.genre.includes('Alternative') || t.genre.includes('Synthpop') || t.genre.includes('Dance'));
    } else if (mood === 'chill') {
      pool = pool.filter((t) => (t.genre.includes('Hip-Hop') || t.genre.includes('Pop') || t.genre.includes('Lo-Fi') || t.genre.includes('Indie') || t.genre.includes('Post-Punk') || t.genre.includes('Acoustic') || t.genre.includes('Ambient')) && !t.genre.includes('Viral'));
    }
    const nonLibrary = pool.filter((t) => !this.isLibraryTrack(t));
    const activePool = nonLibrary.length > 0 ? nonLibrary : pool;
    const unplayed = activePool.filter((t) => !this.isSessionDuplicate(t));
    const candidatePool = unplayed.length >= count ? unplayed : (unplayed.length > 0 ? unplayed : activePool);

    // True Fisher-Yates shuffle
    const shuffled = [...candidatePool];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    // Strict priority: exclude recent starters (last 20) and recent starter artists (last 8)
    const freshNonStarters = shuffled.filter(
      (t) => !this.isRecentStarter(t, 20) && !this.isRecentStarterArtist(t.artist, 8) && !this.isRecentlyPlayed(t, 1440)
    );
    if (freshNonStarters.length >= count) {
      return freshNonStarters.slice(0, count).map((t) => ({ ...t }));
    }

    // Deprioritize tracks played recently across 48 hours (2880 mins) so starter track NEVER repeats daily!
    const fresh48h = shuffled.filter((t) => !this.isRecentlyPlayed(t, 2880) && !this.isRecentStarter(t, 10));
    if (fresh48h.length >= count) {
      return fresh48h.slice(0, count).map((t) => ({ ...t }));
    }

    const fresh24h = shuffled.filter((t) => !this.isRecentlyPlayed(t, 1440) && !this.isRecentStarter(t, 3));
    if (fresh24h.length >= count) {
      return fresh24h.slice(0, count).map((t) => ({ ...t }));
    }

    // If all starters were played recently, pick the least recently played tracks with random jitter:
    const sortedByOldest = [...shuffled].sort((a, b) => {
      const recA = this.recentPlays.get(a.id)?.lastPlayed || 0;
      const recB = this.recentPlays.get(b.id)?.lastPlayed || 0;
      return (recA - recB) + (Math.random() - 0.5) * 60000;
    });

    return sortedByOldest.slice(0, count).map((t) => ({ ...t }));
  }

  /**
   * Sets user taste explicitly from quick-start vibes (Cold start)
   */
  setQuickStartVibe(vibe: 'phonk' | 'hiphop' | 'rock' | 'lofi' | 'pop' | 'indie') {
    let vec: TasteVector = { ...DEFAULT_TASTE_VECTOR };
    switch (vibe) {
      case 'phonk':
        vec = { energy: 0.95, tempo: 0.8, acoustic: 0.05, hiphop: 0.8, rock: 0.3, electronic: 0.95, pop: 0.2, chill: 0.1 };
        break;
      case 'hiphop':
        vec = { energy: 0.75, tempo: 0.65, acoustic: 0.2, hiphop: 0.95, rock: 0.2, electronic: 0.5, pop: 0.4, chill: 0.3 };
        break;
      case 'rock':
        vec = { energy: 0.9, tempo: 0.75, acoustic: 0.4, hiphop: 0.1, rock: 0.95, electronic: 0.2, pop: 0.3, chill: 0.1 };
        break;
      case 'lofi':
        vec = { energy: 0.25, tempo: 0.35, acoustic: 0.85, hiphop: 0.4, rock: 0.05, electronic: 0.2, pop: 0.2, chill: 0.95 };
        break;
      case 'pop':
        vec = { energy: 0.7, tempo: 0.6, acoustic: 0.3, hiphop: 0.3, rock: 0.2, electronic: 0.4, pop: 0.95, chill: 0.4 };
        break;
      case 'indie':
        vec = { energy: 0.55, tempo: 0.5, acoustic: 0.65, hiphop: 0.2, rock: 0.6, electronic: 0.3, pop: 0.6, chill: 0.7 };
        break;
    }
    this.tasteVector.set(vec);
    this.saveTasteVector(vec);
  }
}
