import { Injectable, signal, computed, inject, effect, OnDestroy } from '@angular/core';
import { Track, Playlist, RadioStation, MixConfig, DEFAULT_MIX_CONFIG, ChartArtist, ChartSummary, ChartDetail, ReleaseItem, HomeExploreData } from '../models/track.model';
import { OfflineService } from './offline.service';
import { AuthService, HistoryItem, WrappedStats } from './auth.service';
import { CLUSTER_BACKENDS, resolveDefaultBackend, getClusterCandidates, MONOBLOCK_NODE, MOSCOW_NODE, MOSCOW_DIRECT_NODE, VERCEL_NODE, getNodeDisplayName, isCloudColdStartNode } from '../models/cluster.config';

export interface ExtractedResult {
  playlistTitle: string | null;
  tracks: Track[];
  mainVideo?: Track | null;
  isRadioMix?: boolean;
  hasChapters?: boolean;
}

export const BUILTIN_DISLIKED_ARTISTS: string[] = [
  'pharaoh',
  'фараон',
  'og buda',
  'оуджи буда',
  'оуджибуда',
  'big baby tape',
  'биг бейби тейп',
  'бигбейби тейп',
  'kizaru',
  'кизару',
  'серега пират',
  'серёга пират',
  'serega pirat',
  'kostromin',
  'костромин',
];

@Injectable({
  providedIn: 'root',
})
export class LibraryService implements OnDestroy {
  private get defaultBackendUrl(): string {
    return resolveDefaultBackend();
  }

  private activeBackendUrl = '';
  readonly activeBackendUrlSignal = signal<string>(resolveDefaultBackend());
  readonly activeNodeName = computed(() => getNodeDisplayName(this.activeBackendUrlSignal()));

  readonly offlineService = inject(OfflineService);
  readonly authService = inject(AuthService);

  // --- Ключи localStorage изолированы по user_id ---
  // Гость использует 'guest', авторизованный — свой UUID.
  // Это гарантирует что два пользователя на одном браузере видят только своё.
  private get storageUserId(): string {
    return this.authService.currentUser()?.id || 'guest';
  }

  private get STORAGE_KEY_TRACKS(): string {
    return `signal_tracks_${this.storageUserId}`;
  }
  private get STORAGE_KEY_FAVORITES(): string {
    return `signal_favs_${this.storageUserId}`;
  }
  private get STORAGE_KEY_PLAYLISTS(): string {
    return `signal_playlists_${this.storageUserId}`;
  }
  private get STORAGE_KEY_STATIONS(): string {
    return `signal_stations_${this.storageUserId}`;
  }
  private get STORAGE_KEY_UPDATED_AT(): string {
    return `signal_updated_at_${this.storageUserId}`;
  }
  private get STORAGE_KEY_CLOUD_UPDATED_AT(): string {
    return `signal_cloud_updated_at_${this.storageUserId}`;
  }
  private get STORAGE_KEY_MIX_CONFIG(): string {
    return `signal_mix_config_${this.storageUserId}`;
  }
  private get STORAGE_KEY_DISLIKES(): string {
    return `signal_dislikes_${this.storageUserId}`;
  }
  private get STORAGE_KEY_DELETED(): string {
    return `signal_deleted_track_ids_${this.storageUserId}`;
  }

  getDeletedTrackIds(): Set<string> {
    if (typeof localStorage === 'undefined') return new Set<string>();
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY_DELETED);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr);
      }
    } catch {}
    return new Set<string>();
  }

  markTrackDeleted(trackId: string) {
    if (!trackId || typeof localStorage === 'undefined') return;
    try {
      const set = this.getDeletedTrackIds();
      set.add(trackId);
      const arr = Array.from(set).slice(-2000);
      localStorage.setItem(this.STORAGE_KEY_DELETED, JSON.stringify(arr));
    } catch {}
  }

  getStorageUserId(): string {
    return this.storageUserId;
  }

  readonly mixConfig = signal<MixConfig>(this.loadInitialMixConfig());
  readonly dislikedTrackIds = signal<Set<string>>(this.loadInitialDislikes());

  private loadInitialMixConfig(): MixConfig {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_MIX_CONFIG };
    try {
      const saved = localStorage.getItem(this.STORAGE_KEY_MIX_CONFIG);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.source === 'balanced') {
          parsed.source = 'discovery_heavy';
        }
        return { ...DEFAULT_MIX_CONFIG, ...parsed };
      }
    } catch {}
    return { ...DEFAULT_MIX_CONFIG };
  }

  private loadInitialDislikes(): Set<string> {
    const defaults = ['artist:pharaoh', 'artist:og buda', 'artist:big baby tape', 'artist:kizaru'];
    if (typeof localStorage === 'undefined') return new Set(defaults);
    try {
      const saved = localStorage.getItem(this.STORAGE_KEY_DISLIKES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter(
            (k) => typeof k === 'string' && !k.toLowerCase().includes('cupsize') && !k.toLowerCase().includes('капсайз')
          );
          return new Set([...defaults, ...filtered]);
        }
      }
    } catch {}
    return new Set(defaults);
  }

  setMixConfig(newConfig: Partial<MixConfig>) {
    const updated = { ...this.mixConfig(), ...newConfig };
    this.mixConfig.set(updated);
    try {
      localStorage.setItem(this.STORAGE_KEY_MIX_CONFIG, JSON.stringify(updated));
    } catch {}
    this.markUpdated();
  }

  isArtistDisliked(artist?: string): boolean {
    if (!artist) return false;
    const lower = artist.toLowerCase().trim();
    for (const b of BUILTIN_DISLIKED_ARTISTS) {
      if (lower.includes(b)) return true;
    }
    const dislikes = this.dislikedTrackIds();
    for (const entry of dislikes) {
      if (entry.startsWith('artist:')) {
        const art = entry.substring(7).trim().toLowerCase();
        if (art && (lower.includes(art) || art.includes(lower))) {
          return true;
        }
      }
    }
    return false;
  }

  dislikeArtist(artist: string) {
    if (!artist) return;
    const key = `artist:${artist.trim().toLowerCase()}`;
    this.dislikedTrackIds.update((set) => {
      const next = new Set(set);
      next.add(key);
      return next;
    });
    try {
      localStorage.setItem(this.STORAGE_KEY_DISLIKES, JSON.stringify(Array.from(this.dislikedTrackIds())));
    } catch {}
    this.markUpdated();
  }

  dislikeTrack(trackOrId: string | Track) {
    let trackId = typeof trackOrId === 'string' ? trackOrId : trackOrId.id;
    let trackObj = typeof trackOrId === 'object' ? trackOrId : this.tracks().find((t) => t.id === trackId);

    this.dislikedTrackIds.update((set) => {
      const next = new Set(set);
      next.add(trackId);
      if (trackObj && trackObj.artist) {
        if (trackObj.title) {
          const key = `${trackObj.artist.trim().toLowerCase()}::${trackObj.title.trim().toLowerCase()}`;
          next.add(key);
        }
        // Blacklist artist so they never play in recommendation mixes
        const artKey = `artist:${trackObj.artist.trim().toLowerCase()}`;
        next.add(artKey);
      }
      return next;
    });

    try {
      localStorage.setItem(this.STORAGE_KEY_DISLIKES, JSON.stringify(Array.from(this.dislikedTrackIds())));
    } catch {}

    const tr = this.tracks().find((t) => t.id === trackId);
    if (tr && tr.isFavorite) {
      this.toggleFavorite(trackId, tr);
    } else {
      this.markUpdated();
    }
  }

  isDisliked(trackOrId: string | Track): boolean {
    const dislikes = this.dislikedTrackIds();
    if (typeof trackOrId === 'string') {
      if (dislikes.has(trackOrId)) return true;
      const track = this.tracks().find((t) => t.id === trackOrId);
      if (track && track.artist && this.isArtistDisliked(track.artist)) return true;
      return false;
    }
    if (dislikes.has(trackOrId.id)) return true;
    if (trackOrId.artist) {
      if (this.isArtistDisliked(trackOrId.artist)) return true;
      if (trackOrId.title) {
        const key = `${trackOrId.artist.trim().toLowerCase()}::${trackOrId.title.trim().toLowerCase()}`;
        if (dislikes.has(key)) return true;
      }
    }
    return false;
  }

  readonly defaultTracks: Track[] = [];

  readonly defaultRadioStations: RadioStation[] = [
    { id: 'default-1', name: 'Radio Record', streamUrl: 'https://radiorecord.hostingradio.ru/rr_main96.aacp', genre: 'Dance / EDM', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-2', name: 'Europa Plus Top 40', streamUrl: 'https://europaplus.hostingradio.ru:8014/ep-top256.mp3', genre: 'Pop / Top 40', country: 'RU', bitrate: '256k MP3', favicon: '/radio/europaplus-2.png' },
    { id: 'default-3', name: 'Europa Plus Live', streamUrl: 'https://ep128server.streamr.ru:8030/ep128', genre: 'Pop / Hits', country: 'RU', bitrate: '128k MP3', favicon: '/radio/europaplus-2.png' },
    { id: 'default-4', name: 'Record Chill-Out', streamUrl: 'https://radiorecord.hostingradio.ru/chil96.aacp', genre: 'Chillout / Lounge', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-5', name: 'Record Deep', streamUrl: 'https://radiorecord.hostingradio.ru/deep96.aacp', genre: 'Deep House', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-6', name: 'DFM', streamUrl: 'https://dfm.hostingradio.ru/dfm96.aacp', genre: 'Club / Dance', country: 'RU', bitrate: '96k AAC', favicon: '/radio/dfm.png' },
    { id: 'default-7', name: 'Record Synthwave', streamUrl: 'https://radiorecord.hostingradio.ru/synth96.aacp', genre: 'Synthwave / Retro', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-8', name: 'Record Lo-Fi', streamUrl: 'https://radiorecord.hostingradio.ru/lofi96.aacp', genre: 'Lo-Fi / Beats', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-lofi.png' },
    { id: 'default-9', name: 'SomaFM: Groove Salad', streamUrl: 'https://ice4.somafm.com/groovesalad-128-mp3', genre: 'Ambient / Downtempo', country: 'US', bitrate: '128k Live', favicon: '/radio/groovesalad.jpg' },
    { id: 'default-10', name: 'Record Russian Hits', streamUrl: 'https://radiorecord.hostingradio.ru/rus96.aacp', genre: 'Pop / Russian', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-11', name: 'Радио Дача', streamUrl: 'https://listen2.vdfm.ru:8000/dacha', genre: 'Pop / Retro / Hits', country: 'RU', bitrate: '128k MP3', favicon: '/radio/dacha-2.png' },
    { id: 'default-12', name: 'Record Phonk', streamUrl: 'https://radiorecord.hostingradio.ru/phonk96.aacp', genre: 'Phonk / Drift', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-13', name: 'Record Rap Hits', streamUrl: 'https://radiorecord.hostingradio.ru/rap96.aacp', genre: 'Hip-Hop / Rap', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-14', name: 'Record Rap Classics', streamUrl: 'https://radiorecord.hostingradio.ru/rapclassics96.aacp', genre: 'Old School Rap', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-15', name: 'Record Club', streamUrl: 'https://radiorecord.hostingradio.ru/club96.aacp', genre: 'Club / House', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-16', name: 'Record Trap', streamUrl: 'https://radiorecord.hostingradio.ru/trap96.aacp', genre: 'Trap / Bass', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-17', name: 'Record Trancemission', streamUrl: 'https://radiorecord.hostingradio.ru/tm96.aacp', genre: 'Trance / Uplifting', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-18', name: 'Record Dubstep', streamUrl: 'https://radiorecord.hostingradio.ru/dub96.aacp', genre: 'Dubstep / Bass', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-19', name: 'Record Dancecore', streamUrl: 'https://radiorecord.hostingradio.ru/dc96.aacp', genre: 'Dancecore / Hard', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-20', name: 'Record Ambient', streamUrl: 'https://radiorecord.hostingradio.ru/ambient96.aacp', genre: 'Ambient / Calm', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-lofi.png' },
    { id: 'default-21', name: 'Record Liquid Funk', streamUrl: 'https://radiorecord.hostingradio.ru/liquidfunk96.aacp', genre: 'Drum & Bass / Liquid', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-lofi.png' },
    { id: 'default-22', name: 'Record Future Bass', streamUrl: 'https://radiorecord.hostingradio.ru/fbass96.aacp', genre: 'Future Bass', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-23', name: 'Record Pirate Station', streamUrl: 'https://radiorecord.hostingradio.ru/ps96.aacp', genre: 'Drum & Bass', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-24', name: 'Record Rock', streamUrl: 'https://radiorecord.hostingradio.ru/rock96.aacp', genre: 'Rock / Alternative', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record-main.jpg' },
    { id: 'default-25', name: 'Record Remix', streamUrl: 'https://radiorecord.hostingradio.ru/rmx96.aacp', genre: 'Remixes / Dance', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-26', name: 'Record Superdiskoteka 90x', streamUrl: 'https://radiorecord.hostingradio.ru/sd9096.aacp', genre: '90s / Retro Dance', country: 'RU', bitrate: '96k AAC', favicon: '/radio/record.png' },
    { id: 'default-27', name: 'Дорожное Радио', streamUrl: 'https://dorognoe.hostingradio.ru/radio', genre: 'Pop / Road / Retro', country: 'RU', bitrate: '128k MP3' },
    { id: 'default-28', name: 'Ретро FM', streamUrl: 'https://retroserver.streamr.ru:8043/retro256.mp3', genre: 'Retro / 70s-90s', country: 'RU', bitrate: '256k MP3' },
    { id: 'default-29', name: 'Наше Радио', streamUrl: 'https://nashe1.hostingradio.ru/nashe-128.mp3', genre: 'Russian Rock', country: 'RU', bitrate: '128k MP3' },
    { id: 'default-30', name: 'Хит FM', streamUrl: 'https://hitfm.hostingradio.ru/hitfm96.aacp', genre: 'Pop / Hits', country: 'RU', bitrate: '96k AAC' },
  ];

  readonly tracks = signal<Track[]>([]);
  readonly playlists = signal<Playlist[]>([]);
  readonly radioStations = signal<RadioStation[]>([]);
  readonly searchQuery = signal<string>('');
  readonly selectedGenre = signal<string>('all');
  readonly selectedView = signal<'all' | 'favorites' | 'uploads' | 'streams' | 'playlist' | 'offline' | 'profile' | 'search' | 'charts' | 'library'>('all');
  readonly activePlaylistId = signal<string | null>(null);

  readonly onlineSearchResults = signal<Track[]>([]);
  readonly isSearchingOnline = signal<boolean>(false);
  readonly isBackendOnline = signal<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  readonly isMonoblockOnline = signal<boolean>(false);
  private edgeNodeMonitorInterval: ReturnType<typeof setInterval> | null = null;

  readonly availableGenres = computed(() => {
    const pseudo = new Set(['discovery', 'online', 'chart', 'rap', 'undefined', 'null']);
    const all = this.tracks()
      .map((t) => t.genre)
      .filter((g) => g && !pseudo.has(g.trim().toLowerCase()));
    return ['all', ...Array.from(new Set(all))];
  });

  readonly offlineTracksCount = computed(() => {
    return this.tracks().filter((t) => this.offlineService.isTrackOffline(t.id)).length;
  });

  readonly allTracksCount = computed(() => {
    return this.tracks().filter((t) => !t.playlistOnly).length;
  });

  readonly filteredTracks = computed(() => {
    const query = this.searchQuery().trim().toLowerCase();
    const genre = this.selectedGenre();
    const view = this.selectedView();
    const playlistId = this.activePlaylistId();

    if (view === 'playlist' && playlistId) {
      const pl = this.playlists().find((p) => p.id === playlistId);
      if (!pl) return [];
      const trackMap = new Map(this.tracks().map((t) => [t.id, t]));
      const orderedTracks = pl.trackIds
        .map((id) => trackMap.get(id))
        .filter((t): t is Track => !!t);

      return orderedTracks.filter((track) => {
        if (genre !== 'all' && track.genre.toLowerCase() !== genre.toLowerCase()) {
          return false;
        }
        if (query) {
          const matchTitle = track.title.toLowerCase().includes(query);
          const matchArtist = track.artist.toLowerCase().includes(query);
          const matchAlbum = track.album?.toLowerCase().includes(query) ?? false;
          const matchGenre = track.genre.toLowerCase().includes(query);
          const matchUrl = track.audioUrl.toLowerCase().includes(query);
          if (!matchTitle && !matchArtist && !matchAlbum && !matchGenre && !matchUrl) {
            return false;
          }
        }
        return true;
      });
    }

    return this.tracks().filter((track) => {
      if ((view === 'all' || view === 'library') && track.playlistOnly) return false;
      if (view === 'favorites' && !track.isFavorite) return false;
      if (view === 'uploads' && !track.isLocalUpload) return false;
      if (view === 'streams' && !track.isLiveStream && track.format !== 'stream') return false;
      if (view === 'offline' && !this.offlineService.isTrackOffline(track.id)) return false;

      if (genre !== 'all' && track.genre.toLowerCase() !== genre.toLowerCase()) {
        return false;
      }

      if (query) {
        const matchTitle = track.title.toLowerCase().includes(query);
        const matchArtist = track.artist.toLowerCase().includes(query);
        const matchAlbum = track.album?.toLowerCase().includes(query) ?? false;
        const matchGenre = track.genre.toLowerCase().includes(query);
        const matchUrl = track.audioUrl.toLowerCase().includes(query);
        if (!matchTitle && !matchArtist && !matchAlbum && !matchGenre && !matchUrl) {
          return false;
        }
      }

      return true;
    });
  });

  readonly isCloudSynced = signal<boolean>(false);
  private syncTimeout: ReturnType<typeof setTimeout> | null = null;
  private syncPollInterval: ReturnType<typeof setInterval> | null = null;
  private visibilityHandler: (() => void) | null = null;
  private networkMonitorAbort: AbortController | null = null;
  private sseAbortController: AbortController | null = null;
  private sseConnTimer: ReturnType<typeof setTimeout> | null = null;
  private isSseOpen = false;
  private sseReconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private lastAuthUserId: string = this.storageUserId;

  constructor() {
    if (typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem('recro_fastest_backend');
        const isStaleRu = Boolean(saved?.includes('recro-player.ru') && !saved?.includes('vercel.app'));
        if (saved && (saved.includes('177.3.217.64') || saved.includes('80.87.202.157') || saved.includes('onrender.com') || isStaleRu)) {
          localStorage.removeItem('recro_fastest_backend');
        }
      } catch {}
    }
    this.initLibrary();
    if (typeof window !== 'undefined') {
      setTimeout(() => {
        // Cold start race: detect in 15-30ms if user is in RU without VPN or using VPN in Europe
        this.checkBackendHealth(true).then((winner) => {
          this.syncWithBackendOnStartup();
          this.startAutoSync();
          this.startRealtimeClusterMonitor();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('recro:fastest-node-ready', { detail: { node: winner } }));
          }
        });
      }, 0);
    } else {
      this.checkBackendHealth(true).then(() => {
        this.syncWithBackendOnStartup();
        this.startAutoSync();
      });
    }

    effect(() => {
      const user = this.authService.currentUser();
      const isAuth = this.authService.isAuthenticated();
      const uid = user?.id || 'guest';
      if (isAuth) {
        if (uid !== this.lastAuthUserId) {
          this.lastAuthUserId = uid;
          this.mixConfig.set(this.loadInitialMixConfig());
          this.dislikedTrackIds.set(this.loadInitialDislikes());
          this.initLibrary();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('recro:user-session-changed', { detail: { userId: uid } }));
          }
          this.syncWithBackendOnStartup(true);
        }
        this.connectRealtimeSync();
      } else {
        if (this.lastAuthUserId !== 'guest') {
          this.lastAuthUserId = 'guest';
          this.tracks.set([]);
          this.playlists.set([]);
          this.activePlaylistId.set(null);
          this.radioStations.set([...this.defaultRadioStations]);
          this.isCloudSynced.set(false);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('recro:user-session-changed', { detail: { userId: 'guest' } }));
          }
        }
        this.disconnectRealtimeSync();
      }
    });
  }

  private disconnectRealtimeSync() {
    this.isSseOpen = false;
    if (this.sseConnTimer) {
      clearTimeout(this.sseConnTimer);
      this.sseConnTimer = null;
    }
    if (this.sseAbortController) {
      this.sseAbortController.abort();
      this.sseAbortController = null;
    }
    if (this.sseReconnectTimeout) {
      clearTimeout(this.sseReconnectTimeout);
      this.sseReconnectTimeout = null;
    }
  }

  ngOnDestroy(): void {
    if (this.syncPollInterval) clearInterval(this.syncPollInterval);
    if (this.syncTimeout) clearTimeout(this.syncTimeout);
    if (this.edgeNodeMonitorInterval) clearInterval(this.edgeNodeMonitorInterval);
    if (this.visibilityHandler) document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.networkMonitorAbort?.abort();
    this.disconnectRealtimeSync();
  }

  private lastFullClusterProbeTime = 0;

  private lastClusterDownAt = 0;
  private readonly CLUSTER_DOWN_COOLDOWN_MS = 15_000;
  private readonly UNREACHABLE_NODE_TTL_MS = 5 * 60_000;
  private readonly unreachableNodes = new Map<string, number>();
  private sseRetryCount = 0;

  isNodeUnreachable(url: string): boolean {
    if (!url) return false;
    const norm = url.replace(/\/+$/, '');
    const failedAt = this.unreachableNodes.get(norm);
    if (!failedAt) return false;
    if (Date.now() - failedAt > this.UNREACHABLE_NODE_TTL_MS) {
      this.unreachableNodes.delete(norm);
      return false;
    }
    return true;
  }

  markNodeUnreachable(url: string): void {
    if (!url) return;
    this.unreachableNodes.set(url.replace(/\/+$/, ''), Date.now());
  }

  private clearNodeUnreachable(url: string): void {
    if (!url) return;
    this.unreachableNodes.delete(url.replace(/\/+$/, ''));
  }

  isClusterInOfflineCooldown(): boolean {
    return this.lastClusterDownAt > 0 && (Date.now() - this.lastClusterDownAt) < this.CLUSTER_DOWN_COOLDOWN_MS;
  }

  private scheduleSseReconnect() {
    if (this.sseReconnectTimeout) clearTimeout(this.sseReconnectTimeout);
    const delayMs = Math.min(60_000, 4000 * Math.pow(2, Math.min(this.sseRetryCount, 4)));
    this.sseReconnectTimeout = setTimeout(() => {
      if (!this.authService.isAuthenticated()) return;
      if (this.isClusterInOfflineCooldown()) {
        this.sseRetryCount++;
        this.scheduleSseReconnect();
        return;
      }
      this.connectRealtimeSync();
    }, delayMs);
  }

  private startRealtimeClusterMonitor() {
    if (typeof window === 'undefined') return;
    if (this.edgeNodeMonitorInterval) clearInterval(this.edgeNodeMonitorInterval);
    this.networkMonitorAbort?.abort();
    this.networkMonitorAbort = new AbortController();
    const signal = this.networkMonitorAbort.signal;

    // Фоновый сторож кластера (каждые 45 секунд):
    // Быстро проверяет активный узел, и только при сбое или редкой рекалибровке опрашивает резервы.
    let ticksSinceFullProbe = 0;
    this.edgeNodeMonitorInterval = setInterval(async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      ticksSinceFullProbe++;
      const shouldProbeFull = !this.isBackendOnline() || ticksSinceFullProbe >= 4;
      if (shouldProbeFull) ticksSinceFullProbe = 0;
      try {
        await this.checkBackendHealth(shouldProbeFull);
      } catch {}
    }, 45_000);

    // Мгновенные триггеры при изменении состояния сети (VPN toggle, смена интерфейса, возврат во вкладку):
    const handleNetworkStateChange = (resetUnreachable = false) => {
      console.log('[Cluster] Network state change event detected. Probing cluster in real-time...');
      this.lastClusterDownAt = 0;
      if (resetUnreachable) {
        this.unreachableNodes.clear();
      }
      this.sseRetryCount = 0;
      this.checkBackendHealth(resetUnreachable);
    };

    window.addEventListener('online', () => handleNetworkStateChange(true), { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        handleNetworkStateChange(false);
      }
    }, { signal });

    if (typeof navigator !== 'undefined' && 'connection' in navigator) {
      try {
        (navigator as any).connection?.addEventListener('change', () => handleNetworkStateChange(true), { signal });
      } catch {}
    }
  }

  connectRealtimeSync() {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
    this.disconnectRealtimeSync();
    if (!this.authService.isAuthenticated()) return;
    if (!this.isBackendOnline() && this.isClusterInOfflineCooldown()) {
      this.scheduleSseReconnect();
      return;
    }

    const backendUrl = this.getBackendUrl();
    const url = `${backendUrl}/api/sync/events`;
    const controller = new AbortController();
    this.sseAbortController = controller;

    this.sseConnTimer = setTimeout(() => {
      if (this.sseAbortController === controller && !this.isSseOpen) {
        console.warn('[SSE] Stream connection stalled, retrying...');
        controller.abort();
        this.sseRetryCount++;
        this.scheduleSseReconnect();
      }
    }, 6000);

    (async () => {
      try {
        const res = await fetch(url, {
          headers: {
            ...this.authService.getAuthHeaders(),
            Accept: 'text/event-stream',
          },
          credentials: 'include',
          signal: controller.signal,
        });

        if (this.sseConnTimer) {
          clearTimeout(this.sseConnTimer);
          this.sseConnTimer = null;
        }
        if (!res.ok || !res.body) {
          if (res.status === 401) {
            return;
          }
          throw new Error(`SSE HTTP ${res.status}`);
        }

        this.isSseOpen = true;
        this.sseRetryCount = 0;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';

        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (!line) {
              currentEvent = 'message';
            } else if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              if (currentEvent === 'library_updated') {
                this.syncWithBackendOnStartup(true);
              } else if (currentEvent === 'profile_updated') {
                this.authService.verifyRemoteSession(backendUrl);
              }
            }
          }
        }
        if (!controller.signal.aborted && this.authService.isAuthenticated()) {
          this.isSseOpen = false;
          this.sseRetryCount++;
          this.scheduleSseReconnect();
        }
      } catch {
        if (this.sseConnTimer) {
          clearTimeout(this.sseConnTimer);
          this.sseConnTimer = null;
        }
        if (!controller.signal.aborted && this.authService.isAuthenticated()) {
          this.isSseOpen = false;
          this.sseRetryCount++;
          this.scheduleSseReconnect();
        }
      }
    })();
  }

  getBackendUrl(): string {
    return this.activeBackendUrl || this.defaultBackendUrl;
  }

  private lastSyncTime = 0;

  startAutoSync() {
    if (this.syncPollInterval || typeof window === 'undefined') return;

    // Регулярная авто-синхронизация как резерв для SSE (раз в 2 минуты если SSE отключен)
    this.syncPollInterval = setInterval(() => {
      if (!this.isSseOpen) {
        this.syncAllWithBackend();
      }
    }, 120_000);

    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - this.lastSyncTime > 120_000) {
          this.lastSyncTime = now;
          this.syncAllWithBackend();
        }
      }
    };

    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  private initLibrary() {
    let savedTracks: Track[] = [];
    const deletedIds = this.getDeletedTrackIds();
    try {
      const stored = localStorage.getItem(this.STORAGE_KEY_TRACKS);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          savedTracks = parsed.filter(
            (t: Track) => t && t.id && !deletedIds.has(t.id) && !t.id.startsWith('radio-') && !t.isLiveStream
          );
        }
      }
    } catch {
      savedTracks = [];
    }

    // Строгая изоляция по текущему storageUserId — никогда не подгружаем треки других аккаунтов или устаревшие гостевые ключи!
    if (typeof localStorage !== 'undefined') {
      const candidateMap = new Map<string, Track>(savedTracks.map((t) => [t.id, t]));

      // Восстанавливаем только оффлайн-треки, принадлежащие текущему пользователю
      try {
        const offlineList = this.offlineService.getOfflineTracksForUser(this.storageUserId);
        if (offlineList && offlineList.length > 0) {
          for (const ot of offlineList) {
            if (
              ot &&
              ot.id &&
              !deletedIds.has(ot.id) &&
              !ot.id.startsWith('radio-') &&
              !ot.isLiveStream &&
              !candidateMap.has(ot.id)
            ) {
              candidateMap.set(ot.id, { ...ot, isOffline: true });
            }
          }
        }
      } catch {}

      savedTracks = Array.from(candidateMap.values());
    }

    let favIds: string[] = [];
    try {
      const storedFavs = localStorage.getItem(this.STORAGE_KEY_FAVORITES);
      if (storedFavs) favIds = JSON.parse(storedFavs);
    } catch {
      favIds = [];
    }

    let savedPlaylists: Playlist[] = [];
    try {
      const storedPl = localStorage.getItem(this.STORAGE_KEY_PLAYLISTS);
      if (storedPl) savedPlaylists = JSON.parse(storedPl);
    } catch {
      savedPlaylists = [];
    }

    let savedStations: RadioStation[] = [];
    try {
      const storedSt = localStorage.getItem(this.STORAGE_KEY_STATIONS);
      if (storedSt) savedStations = JSON.parse(storedSt);
    } catch {
      savedStations = [];
    }

    // Очищаем любые устаревшие демонстрационные треки
    const rawTracksBefore = savedTracks;
    savedTracks = (savedTracks || []).filter((t) => !t.id.startsWith('default-track-') && !t.id.startsWith('starter-'));
    savedTracks = this.sanitizeTracks(savedTracks);
    try {
      const nextTracksJson = JSON.stringify(savedTracks);
      if (localStorage.getItem(this.STORAGE_KEY_TRACKS) !== nextTracksJson || savedTracks.length !== rawTracksBefore.length) {
        localStorage.setItem(this.STORAGE_KEY_TRACKS, nextTracksJson);
      }
    } catch {}

    savedStations = this.sanitizeStations(savedStations);
    try {
      const nextStationsJson = JSON.stringify(savedStations);
      if (localStorage.getItem(this.STORAGE_KEY_STATIONS) !== nextStationsJson) {
        localStorage.setItem(this.STORAGE_KEY_STATIONS, nextStationsJson);
      }
    } catch {}

    const processedTracks = savedTracks.map((t) => ({
      ...t,
      isFavorite: favIds.includes(t.id),
    }));

    this.tracks.set(processedTracks);
    this.playlists.set(savedPlaylists);
    this.radioStations.set(savedStations);
  }

  private static readonly SVG_PLACEHOLDER_DATA_URI =
    'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="10" fill="#111827"/><circle cx="60" cy="60" r="24" fill="none" stroke="#4b5563" stroke-width="4"/><circle cx="60" cy="60" r="6" fill="#6b7280"/></svg>'
    );

  private readonly coverUrlCache = new Map<string, string | undefined>();

  formatCoverUrl(coverUrl?: string, title?: string, artist?: string, width?: number): string | undefined {
    const key = `${coverUrl || ''}|${title || ''}|${artist || ''}|${width || 0}`;
    if (this.coverUrlCache.has(key)) {
      return this.coverUrlCache.get(key);
    }

    const activeBase = this.getBackendUrl();
    const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const queryParams: string[] = [];
    if (title) queryParams.push(`title=${encodeURIComponent(title)}`);
    if (artist) queryParams.push(`artist=${encodeURIComponent(artist)}`);
    const glue = queryParams.length > 0 ? `&${queryParams.join('&')}` : '';
    const sizeParam = width ? `&w=${width}` : '';

    let result: string | undefined;

    if (!coverUrl) {
      if (title) {
        result = `${activeBase}/api/cover?title=${encodeURIComponent(title)}${artist ? `&artist=${encodeURIComponent(artist)}` : ''}${sizeParam}`;
      } else {
        result = undefined;
      }
    } else if (coverUrl.startsWith('data:') || coverUrl.startsWith('blob:')) {
      result = coverUrl;
    } else if (coverUrl.includes('/api/cover')) {
      const idx = coverUrl.indexOf('/api/cover');
      let tail = coverUrl.slice(idx).replace(/([?&])w=\d+/g, '$1').replace(/[?&]$/, '').replace('?&', '?');
      if (width) {
        tail += `${tail.includes('?') ? '&' : '?'}w=${width}`;
      }
      result = `${activeBase}${tail}`;
    } else if (coverUrl.startsWith('/')) {
      result = `${activeBase}${coverUrl}`;
    } else if (
      width ||
      coverUrl.includes('ytimg.com') ||
      coverUrl.includes('sndcdn.com') ||
      coverUrl.includes('soundcloud.com') ||
      coverUrl.includes('spotifycdn.com') ||
      coverUrl.includes('scdn.co') ||
      coverUrl.includes('mzstatic.com') ||
      coverUrl.includes('dzcdn.net')
    ) {
      result = `${activeBase}/api/cover?url=${encodeURIComponent(coverUrl)}${glue}${sizeParam}`;
    } else if (isHttps && coverUrl.startsWith('http://')) {
      result = coverUrl.replace(/^http:\/\//, 'https://');
    } else {
      result = coverUrl;
    }

    if (this.coverUrlCache.size < 3000) {
      this.coverUrlCache.set(key, result);
    }
    return result;
  }

  getFallbackCoverUrl(title?: string, artist?: string, width?: number): string {
    const activeBase = this.getBackendUrl();
    const sizeParam = width ? `&w=${width}` : '';
    return `${activeBase}/api/cover?title=${encodeURIComponent(title || 'Track')}&artist=${encodeURIComponent(artist || 'Artist')}${sizeParam}`;
  }

  handleCoverError(
    event: Event,
    target?: { title?: string; artist?: string } | string | null,
    artistArg?: string
  ): void {
    const img = event.target as HTMLImageElement | null;
    if (!img || img.src.startsWith('data:image/svg+xml')) return;

    const title = typeof target === 'string' ? target : target?.title;
    const artist = typeof target === 'string' ? artistArg : target?.artist;

    if (title || artist) {
      const fallback = this.getFallbackCoverUrl(title, artist, 120);
      let canonicalFallback = fallback;
      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
        canonicalFallback = new URL(fallback, origin).href;
      } catch {}

      if (
        img.dataset['coverFallbackTried'] !== canonicalFallback &&
        img.src !== canonicalFallback &&
        img.src !== fallback
      ) {
        img.dataset['coverFallbackTried'] = canonicalFallback;
        img.src = fallback;
        return;
      }
    }

    img.src = LibraryService.SVG_PLACEHOLDER_DATA_URI;
  }

  getDirectStreamNode(): string {
    const currentHost = (typeof window !== 'undefined' && window.location?.hostname) ? window.location.hostname : '';
    // Route production web audio streams through Vercel Edge (recro-player.vercel.app)
    // instead of Cloudflare-proxied api.recro-player.ru, which stalls/resets at ~16 KB in RU.
    const isProdWebHost =
      currentHost === 'recro-player.ru' ||
      currentHost === 'www.recro-player.ru' ||
      currentHost === 'recro-player.vercel.app' ||
      (currentHost.startsWith('recro-player-') && currentHost.endsWith('.vercel.app'));
    if (isProdWebHost && !this.isNodeUnreachable(VERCEL_NODE)) {
      if (currentHost.includes('vercel.app')) {
        return window.location.origin.replace(/\/+$/, '');
      }
      return VERCEL_NODE;
    }
    const cur = this.activeBackendUrl;
    const isOfficialVercel = (u: string) => u === VERCEL_NODE || u.startsWith(`${VERCEL_NODE}/`);
    const allowSameOriginVercel = currentHost.includes('vercel.app');
    if (cur && (allowSameOriginVercel || isOfficialVercel(cur) || !cur.includes('vercel.app')) && !cur.includes('node-home') && cur.startsWith('http') && !this.isNodeUnreachable(cur)) {
      return cur;
    }
    if (typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem('recro_fastest_backend');
        if (saved && (allowSameOriginVercel || isOfficialVercel(saved) || !saved.includes('vercel.app')) && !saved.includes('node-home') && saved.startsWith('http') && !this.isNodeUnreachable(saved)) {
          return saved;
        }
      } catch {}
    }
    const def = resolveDefaultBackend();
    if (!this.isNodeUnreachable(def)) {
      return def;
    }
    const healthyFallback = getClusterCandidates().find((c) => (allowSameOriginVercel || isOfficialVercel(c) || !c.includes('vercel.app')) && !this.isNodeUnreachable(c));
    return healthyFallback || def;
  }

  private activeHealthCheckPromise: Promise<string> | null = null;

  applyClusterNode(winner: string, reason: string): boolean {
    const previous = this.activeBackendUrl;
    const isFirstRun = !previous;
    const hasChanged = Boolean(previous && previous !== winner);
    const isFailureFallback = reason === 'fallback_error';
    const isManualFailover = reason === 'manual_failover';

    this.activeBackendUrl = winner;
    this.activeBackendUrlSignal.set(winner);
    try {
      localStorage.setItem('recro_fastest_backend', winner);
    } catch {}

    if (isFailureFallback) {
      this.isBackendOnline.set(false);
      this.isMonoblockOnline.set(false);
    } else {
      this.isBackendOnline.set(typeof navigator !== 'undefined' ? navigator.onLine : true);
      this.isMonoblockOnline.set(winner === MONOBLOCK_NODE);
    }
    this.authService.setActiveBackendUrl(winner);

    if (!isFailureFallback && !isManualFailover && (hasChanged || (isFirstRun && (this.authService.isAuthenticated() || Boolean(this.authService.getAuthToken()))))) {
      this.authService.verifyRemoteSession(winner);
    }

    if (hasChanged) {
      console.log(`[Cluster] Real-time failover executed: ${previous} -> ${winner} (reason: ${reason})`);
      this.coverUrlCache.clear();

      if (!isFailureFallback && !isManualFailover) {
        this.connectRealtimeSync();

        const currentTracks = this.tracks();
        if (currentTracks.length > 0) {
          this.tracks.set(this.sanitizeTracks(currentTracks));
        }

        this.syncWithBackendOnStartup(true).catch(() => {});
      }

      if (!isFailureFallback && typeof window !== 'undefined') {
        const nodeName = getNodeDisplayName(winner);
        window.dispatchEvent(
          new CustomEvent('recro:cluster-failover', {
            detail: {
              previousNode: previous,
              activeNode: winner,
              reason,
              nodeName,
            },
          })
        );
      }
    } else if (isFirstRun && !isFailureFallback) {
      this.connectRealtimeSync();
    }

    return hasChanged;
  }

  checkBackendHealth(force = false): Promise<string> {
    if (this.activeHealthCheckPromise) {
      return this.activeHealthCheckPromise;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.lastClusterDownAt = Date.now();
      this.isBackendOnline.set(false);
      return Promise.resolve(this.getBackendUrl());
    }
    if (this.isClusterInOfflineCooldown()) {
      return Promise.resolve(this.getBackendUrl());
    }

    this.activeHealthCheckPromise = (async () => {
      try {
        const current = this.getBackendUrl();
        // 1. Быстрая проверка текущего активного узла через легкий /api/health (без прокачки 21KB /api/home)
        if (!force && current) {
          try {
            const pingTimeoutMs = isCloudColdStartNode(current) ? 15000 : 3500;
            const currentPing = await fetch(`${current}/api/health?_t=${Date.now()}`, {
              signal: AbortSignal.timeout(pingTimeoutMs),
              cache: 'no-store',
            });
            if (currentPing.ok) {
              this.lastClusterDownAt = 0;
              return current;
            }
          } catch {}
        }

        // 2. Проверяем доступные узлы кластера (пропускаем недавно отвалившиеся узлы, если есть живые кандидаты)
        const currentHostForCluster = (typeof window !== 'undefined' && window.location?.hostname) ? window.location.hostname : '';
        const rawCandidates = getClusterCandidates().filter((u) => {
          if (u.includes('vercel.app') && u !== VERCEL_NODE && !currentHostForCluster.includes('vercel.app')) return false;
          if (u.includes('177.3.217.64')) return false;
          if (u.includes('80.87.202.157')) return false;
          if (u.includes('node-home') && !this.isMonoblockOnline()) return false;
          return true;
        });
        const healthyCandidates = rawCandidates.filter((u) => !this.isNodeUnreachable(u));
        const candidates = healthyCandidates.length > 0 ? healthyCandidates : rawCandidates;

        interface NodePingResult {
          url: string;
          rtt: number;
        }

        const raceAbort = new AbortController();

        const pingNode = async (url: string): Promise<NodePingResult> => {
          const t0 = (typeof performance !== 'undefined') ? performance.now() : Date.now();
          const currentHost = (typeof window !== 'undefined' && window.location?.hostname) ? window.location.hostname : '';
          const isRemoteRuFromVercel = currentHost.includes('vercel.app') && url.includes('recro-player.ru');
          const timeout = isRemoteRuFromVercel ? 8000 : (isCloudColdStartNode(url) ? 45000 : 4000);
          const reqController = new AbortController();
          const onRaceAbort = () => reqController.abort();
          raceAbort.signal.addEventListener('abort', onRaceAbort, { once: true });
          const timer = setTimeout(() => reqController.abort(), timeout);

          try {
            const res = await fetch(`${url}/api/health?_t=${Date.now()}`, {
              signal: reqController.signal,
              cache: 'no-store',
            });
            if (res.ok) {
              this.clearNodeUnreachable(url);
              const rtt = Math.round(((typeof performance !== 'undefined') ? performance.now() : Date.now()) - t0);
              console.log(`[Cluster] Node ok: ${getNodeDisplayName(url)} in ${rtt}ms (${url})`);
              return { url, rtt };
            }
            this.markNodeUnreachable(url);
          } catch {
            if (!raceAbort.signal.aborted) {
              this.markNodeUnreachable(url);
            }
          } finally {
            clearTimeout(timer);
            raceAbort.signal.removeEventListener('abort', onRaceAbort);
          }

          throw new Error(`Node ${url} unreachable`);
        };

        const successful: NodePingResult[] = [];
        let abortTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          const probePromises = candidates.map((u) =>
            pingNode(u).then((res) => {
              successful.push(res);
              // Give same-origin sibling nodes a 40ms window, then immediately abort slow/dead tails
              if (!abortTimer) {
                abortTimer = setTimeout(() => raceAbort.abort(), 40);
              }
              return res;
            })
          );
          await Promise.any(probePromises);
          if (candidates.length > 1) {
            await new Promise((r) => setTimeout(r, 45));
          }
          raceAbort.abort();
          await Promise.allSettled(probePromises);
        } finally {
          if (abortTimer) clearTimeout(abortTimer);
          raceAbort.abort();
        }
        successful.sort((a, b) => a.rtt - b.rtt);

        if (successful.length === 0) {
          throw new Error('All cluster nodes unreachable');
        }

        this.lastClusterDownAt = 0;
        let winner = successful[0].url;

        // Prefer official Vercel proxy over recro-player.ru because /api/health (27B) cannot detect 16KB stream stalls on recro-player.ru.
        const currentOrigin = (typeof window !== 'undefined' && window.location.origin) ? window.location.origin.replace(/\/+$/, '') : '';
        const preferredNode = successful.find((s) => s.url === VERCEL_NODE || (currentOrigin.includes('vercel.app') && s.url === currentOrigin));
        if (preferredNode) {
          winner = preferredNode.url;
        } else {
          const sameOriginNode = successful.find((s) => s.url === currentOrigin);
          if (sameOriginNode && Math.abs(sameOriginNode.rtt - successful[0].rtt) <= 25) {
            winner = sameOriginNode.url;
          }
        }

        console.log(`[Cluster] Fast race winner selected: ${winner} (${getNodeDisplayName(winner)})`);
        this.applyClusterNode(winner, force ? 'forced_probe' : 'fast_race');
        return winner;
      } catch (e) {
        this.lastClusterDownAt = Date.now();
        console.warn('[Cluster] Parallel health race failed, falling back to default:', e);
        const fallback = resolveDefaultBackend();
        this.applyClusterNode(fallback, 'fallback_error');
        return fallback;
      } finally {
        this.activeHealthCheckPromise = null;
      }
    })();

    return this.activeHealthCheckPromise;
  }

  private async executeClusterRequest<T>(
    path: string,
    init: RequestInit | undefined,
    timeoutMs: number,
    parseJson: boolean
  ): Promise<T> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.lastClusterDownAt = Date.now();
      this.isBackendOnline.set(false);
      throw new Error(`Device is offline for ${path}`);
    }
    if (!path.includes('/api/health') && this.isClusterInOfflineCooldown()) {
      throw new Error(`All cluster nodes unreachable (cooldown) for ${path}`);
    }
    const currentHostForFailover = (typeof window !== 'undefined' && window.location?.hostname) ? window.location.hostname : '';
    const cluster = getClusterCandidates().filter((u) => currentHostForFailover.includes('vercel.app') || u === VERCEL_NODE || !u.includes('vercel.app'));
    const current = this.getBackendUrl();
    const rawOrdered = [current, ...cluster.filter((c) => c !== current)];
    const reachableOrdered = rawOrdered.filter((u) => !this.isNodeUnreachable(u));
    const ordered = reachableOrdered.length > 0 ? reachableOrdered : rawOrdered;

    let lastError: any = null;
    let attemptIndex = 0;
    for (const baseUrl of ordered) {
      if (baseUrl.includes('node-home') && !this.isMonoblockOnline()) {
        continue;
      }
      attemptIndex++;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const url = path.startsWith('http') ? path : `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
        const controller = new AbortController();
        const rawEffectiveTimeout = baseUrl.includes('node-home')
          ? 1000
          : (isCloudColdStartNode(baseUrl) ? Math.max(timeoutMs, 30000) : timeoutMs);
        const effectiveTimeout = attemptIndex > 1 && isCloudColdStartNode(baseUrl)
          ? Math.min(rawEffectiveTimeout, Math.max(timeoutMs, 10000))
          : rawEffectiveTimeout;
        timer = setTimeout(() => controller.abort(), effectiveTimeout);

        const res = await fetch(url, { ...init, signal: controller.signal });
        if (parseJson && res.status === 401) {
          if (timer) clearTimeout(timer);
          throw new Error('UNAUTHORIZED_401');
        }
        if (res.ok) {
          const payload = parseJson ? await res.json() : res;
          if (timer) clearTimeout(timer);
          this.lastClusterDownAt = 0;
          this.clearNodeUnreachable(baseUrl);
          if (this.activeBackendUrl !== baseUrl) {
            this.applyClusterNode(baseUrl, 'failover_request');
          }
          return payload as T;
        }
        if (timer) clearTimeout(timer);
        if (!parseJson && res.status < 500) {
          return res as unknown as T;
        }
        if (res.status >= 502) {
          this.markNodeUnreachable(baseUrl);
        }
        throw new Error(`HTTP ${res.status}`);
      } catch (err: any) {
        if (timer) clearTimeout(timer);
        if (err?.message === 'UNAUTHORIZED_401') {
          throw err;
        }
        if (!err?.message?.startsWith('HTTP 4')) {
          this.markNodeUnreachable(baseUrl);
        }
        lastError = err;
        if (parseJson) {
          console.warn(`[Cluster] Request to ${baseUrl}${path} failed/stalled:`, err?.message || err);
        }
        if (attemptIndex === 1 && !err?.message?.startsWith('HTTP 4') && !this.isClusterInOfflineCooldown()) {
          this.checkBackendHealth(true).catch(() => {});
        }
      }
    }
    this.lastClusterDownAt = Date.now();
    this.isBackendOnline.set(false);
    throw lastError || new Error(`All cluster nodes failed for ${path}`);
  }

  async fetchWithClusterFailover(path: string, init?: RequestInit, timeoutMs = 3500): Promise<Response> {
    return this.executeClusterRequest<Response>(path, init, timeoutMs, false);
  }

  async fetchJsonWithClusterFailover<T = any>(path: string, init?: RequestInit, timeoutMs = 3500): Promise<T> {
    return this.executeClusterRequest<T>(path, init, timeoutMs, true);
  }

  async failoverBackend(markCurrentUnreachable = false): Promise<string> {
    const current = this.getBackendUrl();
    if (markCurrentUnreachable && current) {
      this.markNodeUnreachable(current);
    }
    const currentOrigin = (typeof window !== 'undefined' && window.location?.origin) ? window.location.origin.replace(/\/+$/, '') : '';
    const allowVercelFallback = !currentOrigin.includes('vercel.app');
    const candidates = getClusterCandidates().filter(
      (u) => (allowVercelFallback || !u.includes('vercel.app')) && !this.isNodeUnreachable(u)
    );
    const idx = candidates.indexOf(current);
    const alt = idx >= 0 && candidates.length > 1
      ? candidates[(idx + 1) % candidates.length]
      : (candidates.find((c) => c !== current) || current);

    if (alt === current) {
      console.warn(`[LibraryService] No healthy alternative node to failover from ${current}`);
      return current;
    }

    console.warn(`[LibraryService] Failing over backend from ${current} -> ${alt} (${getNodeDisplayName(alt)})`);
    this.applyClusterNode(alt, 'manual_failover');
    return alt;
  }

  async searchOnline(query: string): Promise<Track[]> {
    const q = query.trim();
    if (!q) {
      this.onlineSearchResults.set([]);
      return [];
    }

    this.isSearchingOnline.set(true);
    try {
      const data: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string }[] =
        await this.fetchJsonWithClusterFailover(`/api/search?q=${encodeURIComponent(q)}`, undefined, 4500);

      const tracks: Track[] = (Array.isArray(data) ? data : [])
        .filter((item) => !item.id.startsWith('audius-') && !item.audio_url?.includes('audius.co'))
        .map((item) => ({
          id: item.id.startsWith('yt-') || item.id.startsWith('sc-') || item.id.startsWith('dz-') ? item.id : (item.id.length === 11 ? 'yt-' + item.id : item.id),
          title: item.title,
          artist: item.artist,
          duration: Math.round(item.duration),
          audioUrl: item.audio_url,
          coverUrl: this.formatCoverUrl(item.cover_url),
          genre: '',
          format: 'mp3',
          bitrate: '192 kbps',
          plays: 0,
          isFavorite: false,
          addedAt: new Date().toISOString().split('T')[0],
        }));

      this.onlineSearchResults.set(tracks);
      return tracks;
    } catch (e) {
      console.warn('Online search error:', e);
      this.onlineSearchResults.set([]);
      return [];
    } finally {
      this.isSearchingOnline.set(false);
    }
  }

  async getRecommendations(artist?: string, genre?: string, limit = 10, trackId?: string, fallbackGenre?: string): Promise<Track[]> {
    const a = (artist || '').trim();
    const g = (genre || '').trim();
    const tid = (trackId || '').trim();
    if (!a && !g && !tid) return [];

    try {
      const queryParams = new URLSearchParams();
      if (tid) queryParams.set('track_id', tid);
      if (a) queryParams.set('artist', a);
      if (g) queryParams.set('genre', g);
      queryParams.set('limit', limit.toString());

      const data: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string }[] =
        await this.fetchJsonWithClusterFailover(`/api/recommendations?${queryParams.toString()}`, undefined, 3500);

      return (Array.isArray(data) ? data : [])
        .filter((item) => !item.id.startsWith('audius-') && !item.audio_url?.includes('audius.co'))
        .map((item) => ({
          id: item.id.startsWith('dz-') || item.id.startsWith('sc-') || item.id.startsWith('yt-') ? item.id : 'sc-' + item.id,
          title: item.title,
          artist: item.artist,
          duration: Math.round(item.duration),
          audioUrl: item.audio_url,
          coverUrl: this.formatCoverUrl(item.cover_url),
          genre: g || fallbackGenre || '',
          format: 'mp3',
          bitrate: '192 kbps',
          plays: 0,
          isFavorite: false,
          addedAt: new Date().toISOString().split('T')[0],
        }));
    } catch (e) {
      console.warn('Get recommendations error:', e);
      return [];
    }
  }

  async discoverWave(payload: {
    seed_title?: string;
    seed_artist?: string;
    artists?: string[];
    favorite_samples?: { title: string; artist: string }[];
    genre?: string;
    language?: string;
    exclude_ids?: string[];
    disliked_artists?: string[];
    limit?: number;
  }): Promise<Track[]> {
    try {
      const data: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string }[] =
        await this.fetchJsonWithClusterFailover('/api/wave/discover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }, 5500);

      return (Array.isArray(data) ? data : [])
        .filter((item) => !item.id.startsWith('audius-') && !item.audio_url?.includes('audius.co'))
        .map((item) => ({
          id: item.id.startsWith('dz-') || item.id.startsWith('sc-') || item.id.startsWith('yt-') ? item.id : 'sc-' + item.id,
          title: item.title,
          artist: item.artist,
          duration: Math.round(item.duration),
          audioUrl: item.audio_url,
          coverUrl: this.formatCoverUrl(item.cover_url),
          genre: payload.genre || '',
          format: 'mp3' as const,
          bitrate: '192 kbps',
          plays: 0,
          isFavorite: false,
          addedAt: new Date().toISOString().split('T')[0],
        }));
    } catch {
      return [];
    }
  }

  async getSoundCloudCharts(genre?: string, limit = 10): Promise<Track[]> {
    try {
      const queryParams = new URLSearchParams();
      queryParams.set('chart', 'soundcloud');
      if (genre) queryParams.set('genre', genre);
      queryParams.set('limit', limit.toString());

      const data: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string }[] =
        await this.fetchJsonWithClusterFailover(`/api/recommendations?${queryParams.toString()}`, undefined, 3500);

      return (Array.isArray(data) ? data : [])
        .filter((item) => !item.id.startsWith('audius-') && !item.audio_url?.includes('audius.co'))
        .map((item) => ({
          id: item.id.startsWith('dz-') || item.id.startsWith('sc-') || item.id.startsWith('yt-') ? item.id : 'sc-' + item.id,
          title: item.title,
          artist: item.artist,
          duration: Math.round(item.duration),
          audioUrl: item.audio_url,
          coverUrl: this.formatCoverUrl(item.cover_url),
          genre: genre || 'SoundCloud Chart',
          format: 'mp3',
          bitrate: '192 kbps',
          plays: 0,
          isFavorite: false,
          addedAt: new Date().toISOString().split('T')[0],
        }));
    } catch (e) {
      console.warn('Get SoundCloud charts error:', e);
      return [];
    }
  }

  async getSimilarTracks(title: string, artist: string, limit = 10, fallbackGenre?: string): Promise<Track[]> {
    const t = (title || '').trim();
    const a = (artist || '').trim();
    if (!t && !a) return [];

    try {
      const queryParams = new URLSearchParams();
      if (t) queryParams.set('title', t);
      if (a) queryParams.set('artist', a);
      queryParams.set('limit', limit.toString());

      const data: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string }[] =
        await this.fetchJsonWithClusterFailover(`/api/similar-tracks?${queryParams.toString()}`, undefined, 3500);

      return data
        .filter((item) => !item.id.startsWith('audius-') && !item.audio_url?.includes('audius.co'))
        .map((item) => ({
          id: item.id.startsWith('dz-') || item.id.startsWith('sc-') || item.id.startsWith('yt-') || item.id.startsWith('lfm-') ? item.id : 'dz-' + item.id,
          title: item.title,
          artist: item.artist,
          duration: Math.round(item.duration),
          audioUrl: item.audio_url,
          coverUrl: this.formatCoverUrl(item.cover_url),
          genre: fallbackGenre || 'Similar',
          format: 'mp3' as const,
          bitrate: '192 kbps',
          plays: 0,
          isFavorite: false,
          addedAt: new Date().toISOString().split('T')[0],
        }));
    } catch (e) {
      console.warn('Get similar tracks error:', e);
      return [];
    }
  }

  async extractFromUrl(url: string): Promise<ExtractedResult> {
    const targetUrl = url.trim();
    if (!targetUrl) return { playlistTitle: null, tracks: [] };

    const res = await fetch(`${this.getBackendUrl()}/api/extract?url=${encodeURIComponent(targetUrl)}`);
    if (!res.ok) throw new Error('Extract failed');

    const data: {
      playlist_title: string | null;
      tracks: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string }[];
      main_video?: { id: string; title: string; artist: string; duration: number; audio_url: string; cover_url?: string } | null;
      is_radio_mix?: boolean;
      has_chapters?: boolean;
    } = await res.json();

    const seenIds = new Set<string>();
    const tracks: Track[] = [];

    for (const item of data.tracks || []) {
      const cleanId = 'yt-' + item.id;
      if (seenIds.has(cleanId)) continue;
      seenIds.add(cleanId);

      tracks.push({
        id: cleanId,
        title: item.title,
        artist: item.artist,
        duration: Math.round(item.duration),
        audioUrl: item.audio_url,
        coverUrl: this.formatCoverUrl(item.cover_url),
        genre: 'YouTube',
        format: 'mp3',
        bitrate: '192 kbps',
        plays: 0,
        isFavorite: false,
        addedAt: new Date().toISOString().split('T')[0],
      });
    }

    let mainVideo: Track | null = null;
    if (data.main_video) {
      mainVideo = {
        id: 'yt-' + data.main_video.id,
        title: data.main_video.title,
        artist: data.main_video.artist,
        duration: Math.round(data.main_video.duration),
        audioUrl: data.main_video.audio_url,
        coverUrl: this.formatCoverUrl(data.main_video.cover_url),
        genre: 'YouTube Mix',
        format: 'mp3',
        bitrate: '192 kbps',
        plays: 0,
        isFavorite: false,
        addedAt: new Date().toISOString().split('T')[0],
      };
    }

    return {
      playlistTitle: data.playlist_title,
      tracks,
      mainVideo,
      isRadioMix: !!data.is_radio_mix,
      hasChapters: !!data.has_chapters,
    };
  }

  importPlaylist(title: string, tracks: Track[]): Playlist {
    const newTracks: Track[] = [];
    const finalTrackIds: string[] = [];
    const cur = this.tracks();
    const byId = new Map(cur.map((x) => [x.id, x]));
    const byUrl = new Map<string, Track>();
    for (const x of cur) {
      if (x.audioUrl) byUrl.set(x.audioUrl, x);
    }

    for (const t of tracks) {
      const existing = byId.get(t.id) || (t.audioUrl ? byUrl.get(t.audioUrl) : undefined);
      if (existing) {
        finalTrackIds.push(existing.id);
      } else {
        const playlistTrack: Track = { ...t, playlistOnly: true };
        newTracks.push(playlistTrack);
        byId.set(playlistTrack.id, playlistTrack);
        if (playlistTrack.audioUrl) byUrl.set(playlistTrack.audioUrl, playlistTrack);
        finalTrackIds.push(playlistTrack.id);
      }
    }

    if (newTracks.length > 0) {
      this.tracks.update((current) => [...newTracks, ...current]);
      this.persistTracks();
    }

    const playlist = this.createPlaylist(title, `Импортировано: ${finalTrackIds.length} треков`);

    this.playlists.update((pls) =>
      pls.map((p) => (p.id === playlist.id ? { ...p, trackIds: finalTrackIds } : p))
    );
    this.persistPlaylists();

    return playlist;
  }

  private getLocalUpdatedAt(): number {
    try {
      const v = localStorage.getItem(this.STORAGE_KEY_UPDATED_AT);
      return v ? parseInt(v, 10) || 0 : 0;
    } catch {
      return 0;
    }
  }

  private markUpdated() {
    try {
      localStorage.setItem(this.STORAGE_KEY_UPDATED_AT, Date.now().toString());
    } catch {}
    this.scheduleCloudSync();
  }

  private persistTracks() {
    const persistable = this.tracks().filter((t) => !t.audioUrl.startsWith('blob:'));
    try {
      localStorage.setItem(this.STORAGE_KEY_TRACKS, JSON.stringify(persistable));
    } catch (e) {
      console.warn('Failed to save tracks to localStorage:', e);
    }
    this.markUpdated();
  }

  private persistPlaylists() {
    try {
      localStorage.setItem(this.STORAGE_KEY_PLAYLISTS, JSON.stringify(this.playlists()));
    } catch (e) {
      console.warn('Failed to save playlists to localStorage:', e);
    }
    this.markUpdated();
  }

  private persistStations() {
    try {
      localStorage.setItem(this.STORAGE_KEY_STATIONS, JSON.stringify(this.radioStations()));
    } catch (e) {
      console.warn('Failed to save stations to localStorage:', e);
    }
    this.markUpdated();
  }

  private saveLocalWithoutCloudSync() {
    const persistable = this.tracks().filter((t) => !t.audioUrl.startsWith('blob:'));
    try {
      localStorage.setItem(this.STORAGE_KEY_TRACKS, JSON.stringify(persistable));
      localStorage.setItem(this.STORAGE_KEY_PLAYLISTS, JSON.stringify(this.playlists()));
      localStorage.setItem(this.STORAGE_KEY_STATIONS, JSON.stringify(this.radioStations()));
      const favs = persistable.filter((t) => t.isFavorite).map((t) => t.id);
      localStorage.setItem(this.STORAGE_KEY_FAVORITES, JSON.stringify(favs));
    } catch (e) {
      console.warn('Local save error:', e);
    }
  }

  scheduleCloudSync() {
    this.isCloudSynced.set(false);
    if (this.syncTimeout) clearTimeout(this.syncTimeout);
    this.syncTimeout = setTimeout(() => {
      this.pushLibraryToBackend();
    }, 1500);
  }

  async pushLibraryToBackend() {
    if (this.syncTimeout) {
      clearTimeout(this.syncTimeout);
      this.syncTimeout = null;
    }
    if (!this.isBackendOnline()) return;
    if (!this.authService.isAuthenticated()) return;

    try {
      const updatedAt = Date.now();
      try {
        localStorage.setItem(this.STORAGE_KEY_UPDATED_AT, updatedAt.toString());
      } catch {}

      const payload = {
        updated_at: updatedAt,
        tracks: this.tracks().filter((t) => !t.audioUrl.startsWith('blob:')),
        playlists: this.playlists(),
        radio_stations: this.radioStations(),
        mix_config: this.mixConfig(),
        disliked_ids: Array.from(this.dislikedTrackIds()),
      };

      const res = await this.fetchWithClusterFailover('/api/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authService.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      }, 4000);

      if (res.status === 401) {
        console.warn('[LibraryService] /api/sync POST returned 401, preserving local library.');
        return;
      }

      if (res.ok) {
        this.isCloudSynced.set(true);
      }
    } catch (e) {
      console.warn('Background sync failed:', e);
    }
  }

  async syncAllWithBackend(forceCloud = false): Promise<void> {
    if (!this.isBackendOnline() || !this.authService.isAuthenticated()) return;
    const backendUrl = this.getBackendUrl();
    await Promise.allSettled([
      this.syncWithBackendOnStartup(forceCloud),
      this.authService.verifyRemoteSession(backendUrl),
    ]);
  }

  async resizeImageFile(file: File, maxDimension = 500, quality = 0.85): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          let width = img.width;
          let height = img.height;

          if (width > maxDimension || height > maxDimension) {
            if (width > height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(reader.result as string);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          let mime = 'image/webp';
          try {
            if (!canvas.toDataURL('image/webp').startsWith('data:image/webp')) {
              mime = 'image/jpeg';
            }
          } catch {
            mime = 'image/jpeg';
          }
          resolve(canvas.toDataURL(mime, quality));
        };
        img.onerror = () => reject(new Error('Image failed to load'));
        img.src = e.target?.result as string;
      };
      reader.onerror = () => reject(new Error('File reading failed'));
      reader.readAsDataURL(file);
    });
  }

  async syncWithBackendOnStartup(forceCloud = false) {
    if (!this.isBackendOnline()) return;
    if (!this.authService.isAuthenticated()) return;

    try {
      const localTracksSnapshot = this.tracks();
      const lastCloudUpdatedAt = parseInt(localStorage.getItem(this.STORAGE_KEY_CLOUD_UPDATED_AT) || '0', 10) || 0;
      const syncPath = (!forceCloud && lastCloudUpdatedAt > 0 && localTracksSnapshot.length > 0)
        ? `/api/sync?since=${lastCloudUpdatedAt}`
        : '/api/sync';

      let data: any;
      try {
        data = await this.fetchJsonWithClusterFailover(syncPath, {
          headers: this.authService.getAuthHeaders(),
          credentials: 'include',
        }, 3500);
      } catch (e: any) {
        if (e?.message === 'UNAUTHORIZED_401') {
          console.warn('[LibraryService] /api/sync GET returned 401, preserving local library.');
          return;
        }
        console.warn('[LibraryService] /api/sync failed across all cluster nodes:', e);
        return;
      }
      if (!data) return;
      if (data.unchanged === true) {
        this.isCloudSynced.set(true);
        return;
      }

      if (data.mix_config) {
        const mergedConfig: MixConfig = { ...DEFAULT_MIX_CONFIG, ...data.mix_config };
        this.mixConfig.set(mergedConfig);
        try {
          localStorage.setItem(this.STORAGE_KEY_MIX_CONFIG, JSON.stringify(mergedConfig));
        } catch {}
      }
      if (Array.isArray(data.disliked_ids)) {
        const mergedDislikes = new Set([...this.dislikedTrackIds(), ...data.disliked_ids]);
        this.dislikedTrackIds.set(mergedDislikes);
        try {
          localStorage.setItem(this.STORAGE_KEY_DISLIKES, JSON.stringify(Array.from(mergedDislikes)));
        } catch {}
      }

      const cloudUpdatedAt = typeof data.updated_at === 'number' ? data.updated_at : 0;
      const localTracks = this.tracks();

      if (Array.isArray(data.tracks)) {
        const rawTracks: Track[] = data.tracks;
        const cloudTracks: Track[] = this.sanitizeTracks(
          rawTracks.filter((t: Track) => !t.id.startsWith('default-track-'))
        );
        const cloudPlaylists: Playlist[] = Array.isArray(data.playlists)
          ? data.playlists.map((p: any) => ({
              ...p,
              coverUrl: typeof p.coverUrl === 'string' && p.coverUrl.trim() ? p.coverUrl.trim() : undefined,
            }))
          : [];
        const cloudStations: RadioStation[] = this.sanitizeStations(
          Array.isArray(data.radio_stations) && data.radio_stations.length > 0
            ? data.radio_stations
            : [...this.defaultRadioStations]
        );

        // If cloud library has never been populated (new account) and local device has tracks, upload them
        if (cloudTracks.length === 0 && localTracks.length > 0 && cloudUpdatedAt === 0) {
          await this.pushLibraryToBackend();
          this.isCloudSynced.set(true);
          return;
        }

        const localUpdatedAt = parseInt(localStorage.getItem(this.STORAGE_KEY_UPDATED_AT) || '0', 10);

        // Bidirectional smart merge between local and cloud tracks
        const { merged: finalTracks, hasNewLocal } = this.mergeTrackLists(localTracks, cloudTracks);
        const { mergedPlaylists, hasNewLocalPlaylists } = this.mergePlaylistLists(this.playlists(), cloudPlaylists);

        const stationsToSet = cloudStations.length > 0 ? cloudStations : this.radioStations();

        const tracksChanged = JSON.stringify(finalTracks) !== JSON.stringify(localTracks);
        const playlistsChanged = JSON.stringify(mergedPlaylists) !== JSON.stringify(this.playlists());
        const stationsChanged = JSON.stringify(stationsToSet) !== JSON.stringify(this.radioStations());

        if (tracksChanged) {
          this.tracks.set(finalTracks);
        }
        if (playlistsChanged) {
          this.playlists.set(mergedPlaylists);
        }
        if (stationsChanged) {
          this.radioStations.set(stationsToSet);
        }
        if (tracksChanged || playlistsChanged || stationsChanged) {
          this.saveLocalWithoutCloudSync();
        }

        try {
          const maxUpdated = Math.max(cloudUpdatedAt, localUpdatedAt, Date.now());
          localStorage.setItem(this.STORAGE_KEY_UPDATED_AT, maxUpdated.toString());
          if (cloudUpdatedAt > 0) {
            localStorage.setItem(this.STORAGE_KEY_CLOUD_UPDATED_AT, cloudUpdatedAt.toString());
          }
        } catch {}

        if (hasNewLocal || hasNewLocalPlaylists || (finalTracks.length > cloudTracks.length && !forceCloud)) {
          // Device had tracks or playlists that cloud lacked - push merged state to cloud
          await this.pushLibraryToBackend();
          try {
            localStorage.removeItem(this.STORAGE_KEY_CLOUD_UPDATED_AT);
          } catch {}
        }

        try {
          const offlineSvc = this.offlineService;
          const pendingOffline = finalTracks.filter(
            (t) =>
              t.isOffline &&
              !offlineSvc.isTrackOffline(t.id) &&
              !offlineSvc.isDownloading(t.id) &&
              Boolean(t.audioUrl) &&
              !t.audioUrl.startsWith('blob:')
          );
          if (pendingOffline.length > 0) {
            if (typeof offlineSvc.enqueueOfflineSync === 'function') {
              offlineSvc.enqueueOfflineSync(pendingOffline, 2500);
            } else {
              for (const t of pendingOffline) {
                await offlineSvc.saveTrackOffline(t).catch(() => {});
              }
            }
          }
        } catch {}

        this.isCloudSynced.set(true);
      }
    } catch (e) {
      console.warn('Sync error:', e);
    }
  }

  private mergeTrackLists(localTracks: Track[], cloudTracks: Track[]): { merged: Track[]; hasNewLocal: boolean } {
    const keyOf = (t: Track): string => {
      if (t.id && !t.id.startsWith('default-track-')) {
        return t.id;
      }
      const a = (t.artist || '').trim().toLowerCase();
      const tit = (t.title || '').trim().toLowerCase();
      return `${a}::${tit}`;
    };

    const secondaryKeyOf = (t: Track): string => {
      const a = (t.artist || '').trim().toLowerCase();
      const tit = (t.title || '').trim().toLowerCase();
      return `${a}::${tit}`;
    };

    const deletedIds = this.getDeletedTrackIds();
    const mergedMap = new Map<string, Track>();
    const titleArtistMap = new Map<string, string>();

    // 1. Сначала добавляем локальные треки, чтобы сохранить их точный порядок (треки больше никогда не прыгают!)
    for (const lt of localTracks) {
      if (
        !lt ||
        !lt.id ||
        lt.id.startsWith('default-track-') ||
        lt.id.startsWith('radio-') ||
        lt.isLiveStream ||
        deletedIds.has(lt.id)
      ) {
        continue;
      }
      const primaryKey = keyOf(lt);
      const secKey = secondaryKeyOf(lt);
      mergedMap.set(primaryKey, { ...lt });
      if (secKey && secKey !== '::') {
        titleArtistMap.set(secKey, primaryKey);
      }
    }

    const cloudIds = new Set(cloudTracks.map((t) => t.id));
    const hasNewLocal = localTracks.some((t) => t && t.id && !cloudIds.has(t.id) && !t.id.startsWith('default-track-') && !t.id.startsWith('radio-'));

    // 2. Добавляем обновления из облака и прикрепляем новые облачные треки в конец
    for (const ct of cloudTracks) {
      if (
        !ct ||
        !ct.id ||
        ct.id.startsWith('default-track-') ||
        ct.id.startsWith('radio-') ||
        ct.isLiveStream ||
        deletedIds.has(ct.id)
      ) {
        continue;
      }
      const primaryKey = keyOf(ct);
      const secKey = secondaryKeyOf(ct);

      let existingKey = mergedMap.has(primaryKey) ? primaryKey : null;
      if (!existingKey && secKey && titleArtistMap.has(secKey)) {
        existingKey = titleArtistMap.get(secKey)!;
      }

      if (existingKey) {
        const existing = mergedMap.get(existingKey)!;
        const mergedTrack: Track = {
          ...existing,
          isFavorite: Boolean(existing.isFavorite || ct.isFavorite),
          plays: Math.max(existing.plays || 0, ct.plays || 0),
          isOffline: Boolean(existing.isOffline || ct.isOffline),
          audioUrl: existing.audioUrl && !existing.audioUrl.startsWith('blob:') ? existing.audioUrl : ct.audioUrl,
          coverUrl: existing.coverUrl || ct.coverUrl,
          album: existing.album || ct.album,
          genre: existing.genre || ct.genre,
        };
        mergedMap.set(existingKey, mergedTrack);
      } else {
        mergedMap.set(primaryKey, { ...ct });
        if (secKey && secKey !== '::') {
          titleArtistMap.set(secKey, primaryKey);
        }
      }
    }

    return {
      merged: Array.from(mergedMap.values()),
      hasNewLocal,
    };
  }

  private mergePlaylistLists(local: Playlist[], cloud: Playlist[]): { mergedPlaylists: Playlist[]; hasNewLocalPlaylists: boolean } {
    const plMap = new Map<string, Playlist>();
    for (const cp of cloud) {
      if (cp.id) plMap.set(cp.id, { ...cp });
    }
    let hasNewLocalPlaylists = false;
    for (const lp of local) {
      if (!lp.id) continue;
      if (!plMap.has(lp.id)) {
        plMap.set(lp.id, { ...lp });
        hasNewLocalPlaylists = true;
      } else {
        const existing = plMap.get(lp.id)!;
        const combinedIds = Array.from(new Set([...(existing.trackIds || []), ...(lp.trackIds || [])]));
        plMap.set(lp.id, {
          ...existing,
          title: existing.title || lp.title,
          coverUrl: existing.coverUrl || lp.coverUrl,
          description: existing.description || lp.description,
          trackIds: combinedIds,
        });
      }
    }
    return {
      mergedPlaylists: Array.from(plMap.values()),
      hasNewLocalPlaylists,
    };
  }

  updateTrackOfflineStatus(trackId: string, isOffline: boolean) {
    this.tracks.update((current) =>
      current.map((t) => (t.id === trackId ? { ...t, isOffline } : t))
    );
    this.persistTracks();
    this.pushLibraryToBackend();
  }

  isTrackFavorite(track: Track | null | undefined): boolean {
    if (!track || !track.id) return false;
    const all = this.tracks();
    const tId = track.id;

    const match = all.find((t) => t.id === tId);
    if (match) return !!match.isFavorite;
    return !!track.isFavorite;
  }

  toggleFavorite(trackId: string, trackObj?: Track): boolean {
    if (!trackId) return false;
    const all = this.tracks();
    const existing = all.find((t) => t.id === trackId);

    let newStatus = true;
    if (!existing && trackObj) {
      const newTrack: Track = { ...trackObj, id: trackId, isFavorite: true, playlistOnly: false };
      trackObj.isFavorite = true;
      this.tracks.update((cur) => [newTrack, ...cur]);
      newStatus = true;
    } else if (existing) {
      newStatus = !existing.isFavorite;
      existing.isFavorite = newStatus;
      if (trackObj) {
        trackObj.isFavorite = newStatus;
      }
      this.tracks.update((current) =>
        current.map((t) => {
          if (t.id === trackId) {
            return { ...t, isFavorite: newStatus };
          }
          return t;
        })
      );
    } else if (trackObj) {
      const newTrack: Track = { ...trackObj, id: trackId, isFavorite: true, playlistOnly: false };
      trackObj.isFavorite = true;
      this.tracks.update((cur) => [newTrack, ...cur]);
      newStatus = true;
    }

    const favs = this.tracks()
      .filter((t) => t.isFavorite)
      .map((t) => t.id);
    try {
      localStorage.setItem(this.STORAGE_KEY_FAVORITES, JSON.stringify(favs));
    } catch {}
    this.persistTracks();
    this.pushLibraryToBackend();
    return newStatus;
  }

  addTrackToLibrary(track: Track) {
    const existing = this.tracks().find((t) => t.id === track.id || (Boolean(track.audioUrl) && t.audioUrl === track.audioUrl));
    if (!existing) {
      this.tracks.update((cur) => [{ ...track, playlistOnly: false }, ...cur]);
      this.persistTracks();
      this.pushLibraryToBackend();
    } else if (existing.playlistOnly || (track.isOffline && !existing.isOffline)) {
      this.tracks.update((cur) =>
        cur.map((t) => (t.id === existing.id ? { ...t, playlistOnly: false, isOffline: track.isOffline || t.isOffline } : t))
      );
      this.persistTracks();
      this.pushLibraryToBackend();
    }
  }

  addMultipleTracks(tracks: Track[]) {
    const toAdd: Track[] = [];
    const idsToUnmarkPlaylistOnly = new Set<string>();
    const cur = this.tracks();
    const byId = new Map(cur.map((x) => [x.id, x]));
    const byUrl = new Map<string, Track>();
    for (const x of cur) {
      if (x.audioUrl) byUrl.set(x.audioUrl, x);
    }

    for (const t of tracks) {
      const existing = byId.get(t.id) || (t.audioUrl ? byUrl.get(t.audioUrl) : undefined);
      if (!existing) {
        const added = { ...t, playlistOnly: false };
        toAdd.push(added);
        byId.set(added.id, added);
        if (added.audioUrl) byUrl.set(added.audioUrl, added);
      } else if (existing.playlistOnly) {
        idsToUnmarkPlaylistOnly.add(existing.id);
      }
    }

    if (toAdd.length > 0 || idsToUnmarkPlaylistOnly.size > 0) {
      this.tracks.update((cur) => {
        let updated = cur;
        if (idsToUnmarkPlaylistOnly.size > 0) {
          updated = updated.map((t) => (idsToUnmarkPlaylistOnly.has(t.id) ? { ...t, playlistOnly: false } : t));
        }
        return [...toAdd, ...updated];
      });
      this.persistTracks();
      this.pushLibraryToBackend();
    }
  }

  addRadioStation(station: { name: string; streamUrl: string; genre?: string; country?: string; bitrate?: string }) {
    const cleanUrl = station.streamUrl.trim();
    if (!cleanUrl) return;

    const newStation: RadioStation = {
      id: 'custom-' + Date.now(),
      name: station.name.trim() || 'Пользовательская станция',
      streamUrl: cleanUrl,
      genre: station.genre?.trim() || 'Radio',
      country: station.country?.trim() || 'Custom',
      bitrate: station.bitrate?.trim() || 'Live',
      isCustom: true,
    };

    this.radioStations.update((cur) => [newStation, ...cur]);
    this.persistStations();
  }

  removeRadioStation(stationId: string) {
    this.radioStations.update((cur) => cur.filter((s) => s.id !== stationId));
    this.persistStations();
  }

  sanitizeStations(stations: RadioStation[]): RadioStation[] {
    if (!Array.isArray(stations) || stations.length === 0) {
      return [...this.defaultRadioStations];
    }

    const isBroken = (url: string) =>
      !url ||
      url.includes(':8052') ||
      url.includes('wostreaming.net') ||
      url.includes('stream.zeno.fm') ||
      url.includes('emgsound.ru') ||
      url.includes('14_dacha_64') ||
      url.includes('ep256.hostingradio.ru') ||
      url.includes('europaplus256.mp3') ||
      (url.includes('streamr.ru') && !url.includes('streamr.ru:8030/ep128') && !url.includes('retroserver.streamr.ru:8043/retro256.mp3')) ||
      (url.includes('hostingradio.ru:8014') && !url.includes('ep-top256.mp3')) ||
      url.includes('gkvr.ru');

    const sanitized = stations
      .map((st) => {
        const lowerName = (st.name || '').toLowerCase();
        if (lowerName.includes('dacha') || lowerName.includes('дача') || st.id === 'default-11' || (st.streamUrl && (st.streamUrl.includes('gkvr.ru') || st.streamUrl.includes('14_dacha_64') || st.streamUrl.includes('3B5A19735277E7D7B37FACC403CC5AE7') || st.streamUrl.includes('DA5C043538839B160A74AC94A3C2DCA9') || st.streamUrl.includes('n340.com')))) {
          return {
            ...st,
            streamUrl: 'https://listen2.vdfm.ru:8000/dacha',
            bitrate: '128k MP3'
          };
        }
        if (lowerName.includes('europa plus') || st.id === 'default-2' || st.id === 'default-3' || (st.streamUrl && st.streamUrl.includes('emgsound.ru')) || isBroken(st.streamUrl)) {
          if (lowerName.includes('top 40') || st.id === 'default-2' || (st.streamUrl && st.streamUrl.includes('ep-top'))) {
            return {
              ...st,
              streamUrl: 'https://europaplus.hostingradio.ru:8014/ep-top256.mp3',
              bitrate: '256k MP3'
            };
          }
          if (lowerName.includes('europa plus') || st.id === 'default-3') {
            return {
              ...st,
              streamUrl: 'https://ep128server.streamr.ru:8030/ep128',
              bitrate: '128k MP3'
            };
          }
        }
        return st;
      })
      .filter((st) => !isBroken(st.streamUrl));

    // Ensure all default radio stations exist
    for (const def of this.defaultRadioStations) {
      const existing = sanitized.find((s) => s.id === def.id || (s.name && s.name.toLowerCase() === def.name.toLowerCase()));
      if (!existing) {
        sanitized.push(def);
      } else if (!existing.favicon && def.favicon) {
        existing.favicon = def.favicon;
      }
    }

    return sanitized;
  }

  sanitizeTracks(tracks: Track[]): Track[] {
    if (!Array.isArray(tracks)) return [];
    const backendUrl = this.getBackendUrl();
    const isBroken = (url: string) =>
      !url ||
      url.includes(':8052') ||
      url.includes('wostreaming.net') ||
      url.includes('stream.zeno.fm') ||
      url.includes('emgsound.ru') ||
      url.includes('14_dacha_64') ||
      url.includes('ep256.hostingradio.ru') ||
      url.includes('europaplus256.mp3') ||
      (url.includes('streamr.ru') && !url.includes('streamr.ru:8030/ep128') && !url.includes('retroserver.streamr.ru:8043/retro256.mp3')) ||
      (url.includes('hostingradio.ru:8014') && !url.includes('ep-top256.mp3')) ||
      url.includes('gkvr.ru');

    return tracks.map((t) => {
      let audioUrl = t.audioUrl || '';
      let coverUrl = t.coverUrl;

      if (!audioUrl && t.title) {
        const cleanTitle = encodeURIComponent((t.title || '').replace(/\(.*?\)|\[.*?]/g, '').trim());
        const cleanArtist = encodeURIComponent((t.artist || '').replace(/\(.*?\)|\[.*?]/g, '').trim());
        const idParam = t.id && !t.id.startsWith('default-') && !t.id.startsWith('radio-') ? `&id=${encodeURIComponent(t.id)}` : '';
        audioUrl = `${backendUrl || ''}/api/stream?title=${cleanTitle}&artist=${cleanArtist}${idParam}`;
      }

      // Rewrites all /api/ endpoints (e.g. /api/stream, /api/cover) to current backendUrl,
      // regardless of whether they were originally stored with localhost, raw IP (80.87.202.157), or another domain
      if (backendUrl) {
        const idx = audioUrl.indexOf('/api/');
        if (idx !== -1) {
          audioUrl = `${backendUrl}${audioUrl.slice(idx)}`;
        }
        if (coverUrl && coverUrl.indexOf('/api/') !== -1) {
          const idx = coverUrl.indexOf('/api/');
          coverUrl = `${backendUrl}${coverUrl.slice(idx)}`;
        }
      }

      const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
      if (isHttps) {
        if (audioUrl.includes('80.87.202.157')) {
          audioUrl = audioUrl.replace(/https?:\/\/80\.87\.202\.157(:3000|:8085)?/, 'https://recro.80.87.202.157.sslip.io');
        } else if (audioUrl.includes('177.3.217.64')) {
          audioUrl = audioUrl.replace(/https?:\/\/(recro\.)?177\.3\.217\.64(\.sslip\.io)?(:3000|:8085)?/, 'https://recro-player.ru');
        } else if (audioUrl.startsWith('http://') && !audioUrl.includes('localhost') && !audioUrl.includes('127.0.0.1')) {
          audioUrl = audioUrl.replace(/^http:\/\//, 'https://');
        }

        if (coverUrl) {
          if (coverUrl.includes('80.87.202.157')) {
            coverUrl = coverUrl.replace(/https?:\/\/80\.87\.202\.157(:3000|:8085)?/, 'https://recro.80.87.202.157.sslip.io');
          } else if (coverUrl.includes('177.3.217.64')) {
            coverUrl = coverUrl.replace(/https?:\/\/(recro\.)?177\.3\.217\.64(\.sslip\.io)?(:3000|:8085)?/, 'https://recro-player.ru');
          } else if (coverUrl.startsWith('http://')) {
            coverUrl = coverUrl.replace(/^http:\/\//, 'https://');
          }
        }
      }

      const lowerTitle = (t.title || '').toLowerCase();
      const isRadio = Boolean(t.isLiveStream || t.id.startsWith('radio-') || t.id.startsWith('default-'));
      if (isRadio && (lowerTitle.includes('дача') || lowerTitle.includes('dacha') || t.id.includes('default-11') || audioUrl.includes('gkvr.ru') || audioUrl.includes('14_dacha_64') || audioUrl.includes('3B5A19735277E7D7B37FACC403CC5AE7') || audioUrl.includes('DA5C043538839B160A74AC94A3C2DCA9') || audioUrl.includes('n340.com'))) {
        return {
          ...t,
          audioUrl: 'https://listen2.vdfm.ru:8000/dacha',
          coverUrl,
          bitrate: '128k MP3',
          isLiveStream: true,
        };
      }
      if (isRadio && (isBroken(audioUrl) || audioUrl.includes('emgsound.ru'))) {
        const isTop = lowerTitle.includes('top 40') || t.id.includes('default-2') || audioUrl.includes('ep-top');
        const newUrl = isTop
          ? 'https://europaplus.hostingradio.ru:8014/ep-top256.mp3'
          : 'https://ep128server.streamr.ru:8030/ep128';
        return {
          ...t,
          audioUrl: newUrl,
          coverUrl,
          bitrate: isTop ? '256k MP3' : '128k MP3',
          isLiveStream: true,
        };
      }
      return {
        ...t,
        audioUrl,
        coverUrl,
      };
    });
  }

  resetDefaultStations() {
    this.radioStations.set([...this.defaultRadioStations]);
    this.persistStations();
  }

  createTrackFromStation(station: RadioStation): Track {
    const track: Track = {
      id: 'radio-' + station.id,
      title: station.name,
      artist: station.country ? `Радио (${station.country})` : 'Интернет-радио',
      album: 'Live Radio Stations',
      duration: 0,
      audioUrl: station.streamUrl,
      coverUrl: station.favicon,
      genre: station.genre || 'Radio',
      format: 'stream',
      bitrate: station.bitrate || 'Live Stream',
      plays: 0,
      isFavorite: false,
      addedAt: new Date().toISOString().split('T')[0],
      isLiveStream: true,
    };
    return track;
  }

  async searchRadioBrowser(query: string): Promise<RadioStation[]> {
    const q = query.trim();
    if (!q) return [];

    try {
      const res = await fetch(`https://de1.api.radio-browser.info/json/stations/byname/${encodeURIComponent(q)}?limit=20`);
      if (!res.ok) throw new Error('Radio search failed');

      const data: any[] = await res.json();
      return data.map((item) => ({
        id: 'rb-' + (item.stationuuid || Math.random()),
        name: item.name,
        streamUrl: item.url_resolved || item.url,
        genre: item.tags ? item.tags.split(',').slice(0, 2).join(' / ') : 'Radio',
        country: item.countrycode || item.country || '',
        bitrate: item.bitrate ? `${item.bitrate}k` : 'Live',
        favicon: item.favicon || undefined,
        isCustom: false,
      }));
    } catch {
      return [];
    }
  }

  async addStreamTrack(
    url: string,
    customTitle?: string,
    customArtist?: string,
    customGenre?: string,
    isLive = false
  ): Promise<Track> {
    const cleanUrl = url.trim();

    let format: Track['format'] = 'stream';
    if (cleanUrl.endsWith('.flac')) format = 'flac';
    else if (cleanUrl.endsWith('.wav')) format = 'wav';
    else if (cleanUrl.endsWith('.ogg')) format = 'ogg';
    else if (cleanUrl.endsWith('.m4a')) format = 'm4a';
    else if (cleanUrl.endsWith('.mp3')) format = 'mp3';

    let title = customTitle?.trim();
    if (!title) {
      try {
        const pathname = new URL(cleanUrl).pathname;
        const lastPart = pathname.split('/').pop() || 'Web Stream';
        title = decodeURIComponent(lastPart.replace(/\.[^/.]+$/, '')) || 'Web Audio Stream';
      } catch {
        title = 'Web Audio Stream';
      }
    }

    const artist = customArtist?.trim() || (isLive ? 'Live Radio' : 'Network Stream');
    const genre = customGenre?.trim() || (isLive ? 'Radio' : 'Web Stream');

    const isYtOrSc =
      cleanUrl.includes('youtube.com') ||
      cleanUrl.includes('youtu.be') ||
      cleanUrl.includes('soundcloud.com');

    let finalAudioUrl = cleanUrl;
    if (isYtOrSc) {
      finalAudioUrl = `/api/stream?url=${encodeURIComponent(cleanUrl)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`;
    }

    let duration = 0;
    if (!isLive && !isYtOrSc) {
      duration = await new Promise<number>((resolve) => {
        const probeAudio = new Audio(cleanUrl);
        let settled = false;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        const finish = (val: number) => {
          if (settled) return;
          settled = true;
          if (timerId !== null) clearTimeout(timerId);
          probeAudio.removeEventListener('loadedmetadata', onMeta);
          probeAudio.removeEventListener('error', onErr);
          try {
            probeAudio.pause();
            probeAudio.removeAttribute('src');
            probeAudio.load();
          } catch {}
          resolve(val);
        };
        const onMeta = () => {
          const d = probeAudio.duration;
          finish(isFinite(d) && d > 0 ? Math.round(d) : 0);
        };
        const onErr = () => finish(0);
        probeAudio.addEventListener('loadedmetadata', onMeta);
        probeAudio.addEventListener('error', onErr);
        timerId = setTimeout(() => finish(0), 2000);
      });
    }

    const isLossless = format === 'flac' || format === 'wav';
    const newTrack: Track = {
      id: 'stream-' + Date.now() + '-' + (++this.uploadSeq) + '-' + Math.floor(Math.random() * 1000),
      title,
      artist,
      album: isLive ? 'Live Radio Stations' : 'Web Streams',
      duration: duration || 0,
      audioUrl: finalAudioUrl,
      genre,
      year: new Date().getFullYear(),
      format,
      bitrate: isLossless ? '1411 kbps (Lossless FLAC)' : (isLive ? 'Live Stream' : 'Direct URL'),
      isLossless,
      plays: 0,
      isFavorite: false,
      addedAt: new Date().toISOString().split('T')[0],
      isLiveStream: isLive,
    };

    this.tracks.update((current) => [newTrack, ...current]);
    this.persistTracks();
    this.pushLibraryToBackend();
    return newTrack;
  }

  private uploadSeq = 0;

  async addUploadedFile(
    file: File,
    customTitle?: string,
    customArtist?: string,
    customGenre?: string
  ): Promise<Track> {
    const audioUrl = URL.createObjectURL(file);

    const ext = file.name.split('.').pop()?.toLowerCase() || 'mp3';
    const validFormat: Track['format'] = ['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(ext)
      ? (ext as Track['format'])
      : 'mp3';

    const rawName = file.name.replace(/\.[^/.]+$/, '');
    let title = customTitle || rawName;
    let artist = customArtist || 'Локальный файл';

    if (!customTitle && rawName.includes(' - ')) {
      const parts = rawName.split(' - ');
      artist = parts[0].trim();
      title = parts.slice(1).join(' - ').trim();
    }

    const duration = await new Promise<number>((resolve) => {
      const tempAudio = new Audio(audioUrl);
      let settled = false;
      let timerId: ReturnType<typeof setTimeout> | null = null;
      const finish = (val: number) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) clearTimeout(timerId);
        tempAudio.removeEventListener('loadedmetadata', onMeta);
        tempAudio.removeEventListener('error', onErr);
        try {
          tempAudio.pause();
          tempAudio.removeAttribute('src');
          tempAudio.load();
        } catch {}
        resolve(val);
      };
      const onMeta = () => finish(Math.round(tempAudio.duration) || 0);
      const onErr = () => finish(0);
      tempAudio.addEventListener('loadedmetadata', onMeta);
      tempAudio.addEventListener('error', onErr);
      timerId = setTimeout(() => finish(0), 3000);
    });

    const isLossless = validFormat === 'flac' || validFormat === 'wav';
    const computedBitrate = isLossless
      ? (validFormat === 'flac' ? '1411 kbps (Lossless FLAC)' : '1411 kbps (Lossless WAV)')
      : Math.round((file.size * 8) / (duration || 180) / 1000) + ' kbps';

    const newTrack: Track = {
      id: 'upload-' + Date.now() + '-' + (++this.uploadSeq) + '-' + Math.floor(Math.random() * 1000),
      title,
      artist,
      album: 'Локальные файлы',
      duration,
      audioUrl,
      genre: customGenre || 'Audio',
      year: new Date().getFullYear(),
      format: validFormat,
      bitrate: computedBitrate,
      isLossless,
      bitDepth: isLossless ? 16 : undefined,
      sampleRate: isLossless ? 44100 : undefined,
      plays: 0,
      isFavorite: false,
      addedAt: new Date().toISOString().split('T')[0],
      isLocalUpload: true,
      isOffline: true,
    };

    await this.offlineService.saveBlobOffline(newTrack, file);

    this.tracks.update((current) => [newTrack, ...current]);
    this.persistTracks();
    return newTrack;
  }

  private revokeBlobUrlsForRemovedTracks(removedTracks: Track[], remainingTracks: Track[] = this.tracks()) {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    const stillInUse = new Set<string>();
    for (const t of remainingTracks) {
      if (t?.audioUrl?.startsWith('blob:')) {
        stillInUse.add(t.audioUrl);
      }
    }
    for (const t of removedTracks) {
      const url = t?.audioUrl;
      if (url && url.startsWith('blob:') && !stillInUse.has(url)) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
    }
  }

  deleteTrack(trackId: string) {
    if (!trackId) return;
    this.markTrackDeleted(trackId);
    const removed = this.tracks().filter((t) => t.id === trackId);
    const remaining = this.tracks().filter((t) => t.id !== trackId);
    this.tracks.set(remaining);
    this.revokeBlobUrlsForRemovedTracks(removed, remaining);
    this.playlists.update((pls) =>
      pls.map((p) => ({
        ...p,
        trackIds: p.trackIds.filter((id) => id !== trackId),
      }))
    );
    this.offlineService.removeTrackOffline(trackId).catch(() => {});
    this.persistTracks();
    this.persistPlaylists();

    // Clean up only current user's storage keys (never touch other users' cached data)
    if (typeof localStorage !== 'undefined') {
      try {
        const purgeKeys = [this.STORAGE_KEY_TRACKS, this.STORAGE_KEY_FAVORITES];
        if (this.storageUserId === 'guest') {
          purgeKeys.push('signal_tracks_guest', 'signal_tracks', 'signal_library_tracks', 'signal_favs_guest', 'signal_favs');
        }
        for (const k of Array.from(new Set(purgeKeys))) {
          const raw = localStorage.getItem(k);
          if (raw) {
            try {
              const list = JSON.parse(raw);
              if (Array.isArray(list)) {
                const cleaned = list.filter((item: any) => typeof item === 'string' ? item !== trackId : item?.id !== trackId);
                localStorage.setItem(k, JSON.stringify(cleaned));
              }
            } catch {}
          }
        }
      } catch {}
    }

    this.pushLibraryToBackend();
  }

  removeTrackFromPlaylist(playlistId: string, trackId: string) {
    this.playlists.update((pls) =>
      pls.map((p) => (p.id === playlistId ? { ...p, trackIds: p.trackIds.filter((id) => id !== trackId) } : p))
    );
    this.persistPlaylists();

    const otherTrackIds = new Set(this.playlists().flatMap((p) => p.trackIds));
    if (!otherTrackIds.has(trackId)) {
      this.tracks.update((tracks) => tracks.filter((t) => !(t.id === trackId && t.playlistOnly)));
      this.persistTracks();
    }
    this.pushLibraryToBackend();
  }

  clearAllTracks() {
    const removed = this.tracks();
    this.tracks.set([]);
    this.revokeBlobUrlsForRemovedTracks(removed, []);
    this.playlists.update((pls) => pls.map((p) => ({ ...p, trackIds: [] })));
    this.persistTracks();
    this.persistPlaylists();
    this.pushLibraryToBackend();
  }

  createPlaylist(title: string, description?: string, coverUrl?: string): Playlist {
    const cleanTitle = title.trim();
    const coverText = cleanTitle.slice(0, 2).toUpperCase();
    const newPl: Playlist = {
      id: 'pl-' + Date.now(),
      title: cleanTitle,
      description: description?.trim() || 'Пользовательский плейлист',
      trackIds: [],
      coverText,
      coverUrl: coverUrl?.trim() || undefined,
    };
    this.playlists.update((pls) => [...pls, newPl]);
    this.persistPlaylists();
    this.pushLibraryToBackend();
    return newPl;
  }

  updatePlaylistCover(playlistId: string, coverUrl: string) {
    this.playlists.update((pls) =>
      pls.map((p) => (p.id === playlistId ? { ...p, coverUrl: coverUrl.trim() || undefined } : p))
    );
    this.persistPlaylists();
    this.pushLibraryToBackend();
  }


  deletePlaylist(playlistId: string) {
    const pl = this.playlists().find((p) => p.id === playlistId);
    this.playlists.update((pls) => pls.filter((p) => p.id !== playlistId));
    if (this.activePlaylistId() === playlistId) {
      this.activePlaylistId.set(null);
      this.selectedView.set('all');
    }
    this.persistPlaylists();

    if (pl && pl.trackIds.length > 0) {
      const otherTrackIds = new Set(this.playlists().flatMap((p) => p.trackIds));
      this.tracks.update((tracks) =>
        tracks.filter((t) => !(t.playlistOnly && pl.trackIds.includes(t.id) && !otherTrackIds.has(t.id)))
      );
      this.persistTracks();
    }
    this.pushLibraryToBackend();
  }

  toggleTrackInPlaylist(playlistId: string, trackId: string): boolean {
    let isAdded = false;
    this.playlists.update((pls) =>
      pls.map((p) => {
        if (p.id === playlistId) {
          if (p.trackIds.includes(trackId)) {
            isAdded = false;
            return { ...p, trackIds: p.trackIds.filter((id) => id !== trackId) };
          } else {
            isAdded = true;
            return { ...p, trackIds: [...p.trackIds, trackId] };
          }
        }
        return p;
      })
    );
    this.persistPlaylists();
    this.pushLibraryToBackend();
    return isAdded;
  }

  reorderTracksInPlaylist(
    playlistId: string, 
    fromTrackIdOrIndex: string | number, 
    toTrackIdOrIndex: string | number, 
    position: 'before' | 'after' = 'before'
  ): boolean {
    let success = false;
    this.playlists.update((pls) =>
      pls.map((p) => {
        if (p.id === playlistId) {
          const fromIdx = typeof fromTrackIdOrIndex === 'number'
            ? fromTrackIdOrIndex
            : p.trackIds.indexOf(fromTrackIdOrIndex);

          const toIdx = typeof toTrackIdOrIndex === 'number'
            ? toTrackIdOrIndex
            : p.trackIds.indexOf(toTrackIdOrIndex);

          if (fromIdx < 0 || fromIdx >= p.trackIds.length || toIdx < 0 || toIdx >= p.trackIds.length || fromIdx === toIdx) {
            return p;
          }

          const updated = [...p.trackIds];
          const [moved] = updated.splice(fromIdx, 1);
          let insertIdx = typeof toTrackIdOrIndex === 'string' 
            ? updated.indexOf(toTrackIdOrIndex) 
            : (toIdx > fromIdx ? toIdx - 1 : toIdx);

          if (position === 'after') {
            insertIdx += 1;
          }
          const finalIdx = Math.max(0, Math.min(updated.length, insertIdx));
          updated.splice(finalIdx, 0, moved);
          success = true;
          return { ...p, trackIds: updated };
        }
        return p;
      })
    );
    if (success) {
      this.persistPlaylists();
      this.pushLibraryToBackend();
    }
    return success;
  }

  exportLibrary() {
    const backupData = {
      version: 1,
      exportedAt: new Date().toISOString(),
      tracks: this.tracks().filter((t) => !t.audioUrl.startsWith('blob:')),
      playlists: this.playlists(),
      radioStations: this.radioStations(),
    };
    const jsonStr = JSON.stringify(backupData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `recro-backup-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  importLibrary(content: string): { tracksCount: number; playlistsCount: number; stationsCount: number } {
    let data: any;
    try {
      data = JSON.parse(content);
    } catch {
      throw new Error('Некорректный JSON файл бэкапа — не удалось разобрать файл');
    }
    if (!data || typeof data !== 'object') throw new Error('Некорректный формат файла бэкапа');

    let importedTracks = 0;
    if (Array.isArray(data.tracks)) {
      const current = this.tracks();
      const existingIds = new Set(current.map((x) => x.id));
      const existingUrls = new Set(current.map((x) => x.audioUrl).filter(Boolean));
      const newTracks: Track[] = [];
      for (const t of data.tracks) {
        if (t && t.id && t.title && !existingIds.has(t.id) && (!t.audioUrl || !existingUrls.has(t.audioUrl))) {
          newTracks.push(t);
          existingIds.add(t.id);
          if (t.audioUrl) existingUrls.add(t.audioUrl);
        }
      }
      if (newTracks.length > 0) {
        this.tracks.update((cur) => [...newTracks, ...cur]);
        this.persistTracks();
      }
      importedTracks = newTracks.length;
    }

    let importedPlaylists = 0;
    if (Array.isArray(data.playlists)) {
      const current = this.playlists();
      const newPlaylists: Playlist[] = [];
      for (const p of data.playlists) {
        if (p && p.id && p.title && !current.some((x) => x.id === p.id)) {
          newPlaylists.push(p);
        }
      }
      if (newPlaylists.length > 0) {
        this.playlists.update((cur) => [...cur, ...newPlaylists]);
        this.persistPlaylists();
      }
      importedPlaylists = newPlaylists.length;
    }

    let importedStations = 0;
    if (Array.isArray(data.radioStations)) {
      const current = this.radioStations();
      const newStations: RadioStation[] = [];
      for (const s of data.radioStations) {
        if (s && s.id && s.name && s.streamUrl && !current.some((x) => x.id === s.id || x.streamUrl === s.streamUrl)) {
          newStations.push(s);
        }
      }
      if (newStations.length > 0) {
        this.radioStations.update((cur) => [...cur, ...newStations]);
        this.persistStations();
      }
      importedStations = newStations.length;
    }

    return {
      tracksCount: importedTracks,
      playlistsCount: importedPlaylists,
      stationsCount: importedStations,
    };
  }

  private get STORAGE_KEY_HISTORY(): string {
    return `signal_history_${this.storageUserId}`;
  }

  private historyCache = new Map<string, HistoryItem[]>();
  private historyDbPromise: Promise<IDBDatabase | null> | null = null;

  private openHistoryDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (!this.historyDbPromise) {
      this.historyDbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open('recro_history_db', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('history')) {
              db.createObjectStore('history');
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.historyDbPromise;
  }

  private async readHistoryFromIdb(key: string): Promise<HistoryItem[] | null> {
    const db = await this.openHistoryDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('history', 'readonly');
        const req = tx.objectStore('history').get(key);
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async writeHistoryToIdb(key: string, list: HistoryItem[]): Promise<void> {
    const db = await this.openHistoryDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('history', 'readwrite');
        tx.objectStore('history').put(list.slice(0, 1000), key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async deleteHistoryFromIdb(key: string): Promise<void> {
    const db = await this.openHistoryDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('history', 'readwrite');
        tx.objectStore('history').delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async loadLocalHistoryAsync(): Promise<HistoryItem[]> {
    const key = this.STORAGE_KEY_HISTORY;
    const cached = this.historyCache.get(key);
    if (cached) return cached;

    const fromIdb = await this.readHistoryFromIdb(key);
    if (fromIdb && fromIdb.length > 0) {
      this.historyCache.set(key, fromIdb);
      return fromIdb;
    }

    // One-time migration from legacy localStorage
    if (typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem(key);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) {
            this.historyCache.set(key, parsed);
            await this.writeHistoryToIdb(key, parsed);
            localStorage.removeItem(key);
            return parsed;
          }
        }
      } catch {}
    }

    this.historyCache.set(key, []);
    return [];
  }

  getLocalHistory(): HistoryItem[] {
    const key = this.STORAGE_KEY_HISTORY;
    const cached = this.historyCache.get(key);
    if (cached) return cached;
    // Trigger async hydration for subsequent calls
    void this.loadLocalHistoryAsync();
    if (typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem(key);
        if (saved) return JSON.parse(saved);
      } catch {}
    }
    return [];
  }

  private saveLocalHistory(list: HistoryItem[]) {
    const trimmed = list.slice(0, 1000);
    const key = this.STORAGE_KEY_HISTORY;
    this.historyCache.set(key, trimmed);
    void this.writeHistoryToIdb(key, trimmed);
  }

  async recordHistoryPlay(track: Track) {
    if (!track || !track.title) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const newItem: HistoryItem = {
      id: Date.now(),
      track_id: track.id,
      track_title: track.title,
      track_artist: track.artist || 'Unknown Artist',
      track_genre: track.genre || 'Music',
      cover_url: track.coverUrl,
      duration: track.duration || 0,
      played_at: nowSec,
    };

    // 1. Всегда надежно сохраняем в локальную историю устройства (IndexedDB)
    const currentList = await this.loadLocalHistoryAsync();
    // Исключаем дубликаты за последние 3 секунды (защита от дребезга)
    const filtered = currentList.filter(
      (item) => !(item.track_id === track.id && Math.abs(item.played_at - nowSec) < 3)
    );
    filtered.unshift(newItem);
    this.saveLocalHistory(filtered);

    // 2. Если авторизован и бэкенд на связи, синхронизируем с бэкендом
    if (this.isBackendOnline() && this.authService.isAuthenticated()) {
      try {
        await fetch(`${this.getBackendUrl()}/api/history`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.authService.getAuthHeaders(),
          },
          credentials: 'include',
          signal: AbortSignal.timeout(2500),
          body: JSON.stringify({
            track_id: track.id,
            title: track.title,
            artist: track.artist,
            genre: track.genre,
            cover_url: track.coverUrl,
            duration: track.duration,
          }),
        });
      } catch {}
    }
  }

  async getHistory(): Promise<HistoryItem[]> {
    const local = await this.loadLocalHistoryAsync();
    if (!this.isBackendOnline() || !this.authService.isAuthenticated()) {
      return local;
    }
    try {
      const res = await fetch(`${this.getBackendUrl()}/api/history`, {
        headers: this.authService.getAuthHeaders(),
        credentials: 'include',
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const remote: HistoryItem[] = await res.json();
        // Объединяем удаленные и локальные данные
        const map = new Map<string, HistoryItem>();
        for (const item of [...remote, ...local]) {
          const key = `${item.track_id}_${item.played_at}`;
          if (!map.has(key)) {
            map.set(key, item);
          }
        }
        const merged = Array.from(map.values()).sort((a, b) => b.played_at - a.played_at).slice(0, 500);
        this.saveLocalHistory(merged);
        return merged;
      }
    } catch {}
    return local;
  }

  async clearHistory(): Promise<boolean> {
    const key = this.STORAGE_KEY_HISTORY;
    this.historyCache.delete(key);
    await this.deleteHistoryFromIdb(key);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(key);
      } catch {}
    }
    if (this.isBackendOnline() && this.authService.isAuthenticated()) {
      try {
        await fetch(`${this.getBackendUrl()}/api/history`, {
          method: 'DELETE',
          headers: this.authService.getAuthHeaders(),
          credentials: 'include',
          signal: AbortSignal.timeout(3500),
        });
      } catch {}
    }
    return true;
  }

  async getWrappedStats(): Promise<WrappedStats | null> {
    // 1. Пробуем бэкенд для авторизованного пользователя
    if (this.isBackendOnline() && this.authService.isAuthenticated()) {
      try {
        const res = await fetch(`${this.getBackendUrl()}/api/stats/wrapped`, {
          headers: this.authService.getAuthHeaders(),
          credentials: 'include',
          signal: AbortSignal.timeout(3500),
        });
        if (res.ok) {
          const stats = await res.json();
          if (stats && stats.total_plays > 0) {
            return stats;
          }
        }
      } catch {}
    }

    // 2. Если бэкенд не вернул данные, рассчитываем Музыкальный итог на клиенте из локальной истории!
    const history = await this.getHistory();
    const username = this.authService.currentUser()?.username || (typeof localStorage !== 'undefined' && localStorage.getItem('signal_custom_username')) || 'Слушатель';

    if (!history || history.length === 0) {
      return {
        username,
        total_plays: 0,
        total_minutes: 0,
        unique_tracks: 0,
        unique_artists: 0,
        top_tracks: [],
        top_artists: [],
        top_genres: [],
        personality: {
          title: 'Исследователь Частот',
          tag: '#EXPLORER',
          description: 'Вы только формируете свой звуковой почерк в экосистеме Recro.',
        },
      };
    }

    const total_plays = history.length;
    const total_duration_secs = history.reduce((acc, h) => acc + (h.duration || 180), 0);
    const total_minutes = Math.round(total_duration_secs / 60);

    const trackCounts = new Map<string, { item: HistoryItem; count: number }>();
    const artistCounts = new Map<string, number>();
    const genreCounts = new Map<string, number>();

    for (const h of history) {
      // Tracks
      const trackKey = h.track_id || `${h.track_artist} - ${h.track_title}`;
      const tEntry = trackCounts.get(trackKey);
      if (tEntry) {
        tEntry.count++;
      } else {
        trackCounts.set(trackKey, { item: h, count: 1 });
      }

      // Artists
      if (h.track_artist && h.track_artist.trim()) {
        const a = h.track_artist.trim();
        artistCounts.set(a, (artistCounts.get(a) || 0) + 1);
      }

      // Genres
      if (h.track_genre && h.track_genre.trim() && h.track_genre.toLowerCase() !== 'unknown') {
        const g = h.track_genre.trim();
        genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
      }
    }

    const unique_tracks = trackCounts.size;
    const unique_artists = artistCounts.size;

    const top_tracks = Array.from(trackCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map(({ item, count }) => ({
        track_id: item.track_id,
        title: item.track_title,
        artist: item.track_artist,
        cover_url: item.cover_url,
        plays: count,
      }));

    const top_artists = Array.from(artistCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([artist, plays]) => ({
        artist,
        plays,
      }));

    const totalGenrePlays = Array.from(genreCounts.values()).reduce((a, b) => a + b, 0);
    const top_genres = Array.from(genreCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([genre, plays]) => ({
        genre,
        plays,
        percentage: totalGenrePlays > 0 ? Math.round((plays / totalGenrePlays) * 1000) / 10 : 0,
      }));

    const primaryGenre = (top_genres[0]?.genre || '').toLowerCase();
    let personality = {
      title: 'Исследователь Частот',
      tag: '#EXPLORER',
      description: 'Вы только формируете свой звуковой почерк в экосистеме Recro.',
    };

    if (primaryGenre.includes('electron') || primaryGenre.includes('synth') || primaryGenre.includes('techno')) {
      personality = {
        title: 'Кибер-Архитектор',
        tag: '#CYBER_SOUND',
        description: 'Ваш пульс синхронизирован с синтезаторами и цифровым потоком Recro.',
      };
    } else if (primaryGenre.includes('ambient') || primaryGenre.includes('chill') || primaryGenre.includes('lounge')) {
      personality = {
        title: 'Космический Дрейфующий',
        tag: '#DEEP_DRIFT',
        description: 'Глубокие текстуры и медитативное спокойствие определяют ваше музыкальное поле.',
      };
    } else if (primaryGenre.includes('hip') || primaryGenre.includes('rap') || primaryGenre.includes('trap')) {
      personality = {
        title: 'Ритмический Стратег',
        tag: '#BEAT_DOMINATION',
        description: 'Вы цените панчи, бас и честный флоу без лишних компромиссов.',
      };
    } else if (primaryGenre.includes('rock') || primaryGenre.includes('metal')) {
      personality = {
        title: 'Перегруженный Драйвер',
        tag: '#HIGH_VOLTAGE',
        description: 'Максимальная энергия и чистый драйв звучат в каждом вашем треке.',
      };
    } else if (total_plays > 20) {
      personality = {
        title: 'Аудио-Сингулярность',
        tag: '#INFINITE_AUDIO',
        description: 'Музыка звучит бесконечно, исследуя десятки различных жанров и миров.',
      };
    }

    return {
      username,
      total_plays,
      total_minutes,
      unique_tracks,
      unique_artists,
      top_tracks,
      top_artists,
      top_genres,
      personality,
    };
  }

  async getTopArtists(force = false): Promise<ChartArtist[]> {
    try {
      const path = force ? '/api/top-artists?force=true' : '/api/top-artists';
      const res = await this.fetchWithClusterFailover(path, undefined, 4000);
      if (!res.ok) return [];
      return await res.json();
    } catch {
      return [];
    }
  }

  private readonly STORAGE_KEY_HOME_CACHE = 'recro_cached_home_data';
  private inFlightHomeExplore: Promise<HomeExploreData | null> | null = null;

  getCachedHomeExplore(): HomeExploreData | null {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY_HOME_CACHE);
      if (raw) return JSON.parse(raw);
    } catch {}
    return null;
  }

  async getHomeExplore(): Promise<HomeExploreData | null> {
    if (this.inFlightHomeExplore) {
      return this.inFlightHomeExplore;
    }

    const promise = (async (): Promise<HomeExploreData | null> => {
      try {
        const res = await this.fetchWithClusterFailover('/api/home', undefined, 6500);
        if (!res.ok) return null;
        const data = await res.json();
        const popular_tracks: Track[] = (data.popular_tracks || []).map((item: any) => ({
          id: item.id,
          title: item.title,
          artist: item.artist,
          duration: Math.round(item.duration || 0),
          audioUrl: item.audio_url,
          coverUrl: this.formatCoverUrl(item.cover_url),
          genre: 'Top',
          format: 'mp3',
          bitrate: '320 kbps',
          plays: item.plays || 0,
          isFavorite: this.isTrackInLibrary(item.id),
          addedAt: new Date().toISOString().split('T')[0],
        }));

        const popular_albums: ReleaseItem[] = (data.popular_albums || []).map((item: any) => ({
          ...item,
          cover_url: this.formatCoverUrl(item.cover_url),
        }));

        const result: HomeExploreData = {
          ...data,
          popular_tracks,
          popular_albums,
        };

        try {
          const serialized = JSON.stringify(result);
          if (localStorage.getItem(this.STORAGE_KEY_HOME_CACHE) !== serialized) {
            localStorage.setItem(this.STORAGE_KEY_HOME_CACHE, serialized);
          }
        } catch {}

        return result;
      } catch {
        return null;
      }
    })();

    this.inFlightHomeExplore = promise;
    try {
      return await promise;
    } finally {
      if (this.inFlightHomeExplore === promise) {
        this.inFlightHomeExplore = null;
      }
    }
  }

  async getCharts(): Promise<ChartSummary[]> {
    try {
      const res = await this.fetchWithClusterFailover('/api/charts', undefined, 4000);
      if (!res.ok) return [];
      return await res.json();
    } catch {
      return [];
    }
  }

  async getChartDetail(chartId: string): Promise<ChartDetail | null> {
    try {
      const res = await fetch(`${this.getBackendUrl()}/api/charts/${encodeURIComponent(chartId)}`);
      if (!res.ok) return null;
      const data = await res.json();
      const tracks: Track[] = (data.tracks || []).map((item: any) => ({
        id: item.id,
        title: item.title,
        artist: item.artist,
        duration: Math.round(item.duration || 0),
        audioUrl: item.audio_url,
        coverUrl: this.formatCoverUrl(item.cover_url),
        genre: '',
        format: 'mp3',
        bitrate: '320 kbps',
        plays: item.plays || 0,
        isFavorite: false,
        addedAt: new Date().toISOString().split('T')[0],
      }));
      return {
        ...data,
        tracks,
      };
    } catch {
      return null;
    }
  }

  isTrackInLibrary(trackId: string): boolean {
    return this.tracks().some((t) => (t.id === trackId || (trackId && t.id.endsWith(trackId))) && !t.playlistOnly);
  }

  toggleTrackInLibrary(track: Track) {
    if (this.isTrackInLibrary(track.id)) {
      this.deleteTrack(track.id);
    } else {
      this.addTrackToLibrary(track);
    }
  }


  async onUserLoggedIn() {
    this.revokeBlobUrlsForRemovedTracks(this.tracks(), []);
    this.tracks.set([]);
    this.playlists.set([]);
    this.activePlaylistId.set(null);

    // 1. Проверяем наличие треков, добавленных до авторизации (в гостевом режиме)
    let guestTracks: Track[] = [];
    let guestPlaylists: Playlist[] = [];
    let guestFavs: string[] = [];
    try {
      const gTr = localStorage.getItem('signal_tracks_guest') || localStorage.getItem('signal_tracks');
      if (gTr) guestTracks = JSON.parse(gTr);
      const gPl = localStorage.getItem('signal_playlists_guest') || localStorage.getItem('signal_playlists');
      if (gPl) guestPlaylists = JSON.parse(gPl);
      const gFav = localStorage.getItem('signal_favs_guest') || localStorage.getItem('signal_favs');
      if (gFav) guestFavs = JSON.parse(gFav);
    } catch {}

    guestTracks = (guestTracks || []).filter((t) => !t.id.startsWith('default-track-'));

    // 2. Загружаем локальный кэш, настройки микса и дизлайки вошедшего пользователя
    this.lastAuthUserId = this.storageUserId;
    this.mixConfig.set(this.loadInitialMixConfig());
    this.dislikedTrackIds.set(this.loadInitialDislikes());
    this.initLibrary();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('recro:user-session-changed', { detail: { userId: this.storageUserId } }));
    }

    // 3. Если были гостевые треки, мигрируем их в профиль пользователя
    if (guestTracks.length > 0) {
      const existingIds = new Set(this.tracks().map((t) => t.id));
      const existingUrls = new Set(this.tracks().map((t) => t.audioUrl));
      const toAdd = guestTracks
        .filter((t) => !existingIds.has(t.id) && !existingUrls.has(t.audioUrl))
        .map((t) => ({ ...t, isFavorite: guestFavs.includes(t.id) || t.isFavorite }));

      if (toAdd.length > 0) {
        this.tracks.update((cur) => [...cur, ...toAdd]);
        this.persistTracks();
      }

      if (guestPlaylists.length > 0) {
        const existingPlIds = new Set(this.playlists().map((p) => p.id));
        const plToAdd = guestPlaylists.filter((p) => !existingPlIds.has(p.id));
        if (plToAdd.length > 0) {
          this.playlists.update((cur) => [...cur, ...plToAdd]);
          this.persistPlaylists();
        }
      }
    }

    // 4. Очищаем гостевой кэш, чтобы при выходе из аккаунта музыка не оставалась
    try {
      localStorage.removeItem('signal_tracks_guest');
      localStorage.removeItem('signal_tracks');
      localStorage.removeItem('signal_favs_guest');
      localStorage.removeItem('signal_favs');
      localStorage.removeItem('signal_playlists_guest');
      localStorage.removeItem('signal_playlists');
    } catch {}

    // 5. Синхронизируем с облачной базой данных
    await this.syncWithBackendOnStartup(true);

    // 6. Если появились новые треки, сохраняем в облако
    if (this.tracks().length > 0) {
      await this.pushLibraryToBackend();
    }
  }

  onUserLoggedOut() {
    this.lastAuthUserId = 'guest';
    this.disconnectRealtimeSync();
    this.revokeBlobUrlsForRemovedTracks(this.tracks(), []);
    this.tracks.set([]);
    this.playlists.set([]);
    this.activePlaylistId.set(null);
    this.radioStations.set([...this.defaultRadioStations]);
    this.mixConfig.set({ ...DEFAULT_MIX_CONFIG });
    this.dislikedTrackIds.set(this.loadInitialDislikes());
    this.isCloudSynced.set(false);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('recro:user-session-changed', { detail: { userId: 'guest' } }));
    }

    try {
      localStorage.removeItem('signal_tracks_guest');
      localStorage.removeItem('signal_tracks');
      localStorage.removeItem('signal_favs_guest');
      localStorage.removeItem('signal_favs');
      localStorage.removeItem('signal_playlists_guest');
      localStorage.removeItem('signal_playlists');
    } catch {}
  }
}
