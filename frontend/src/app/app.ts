import {
  Component,
  ChangeDetectionStrategy,
  OnInit,
  OnDestroy,
  inject,
  signal,
  computed,
  effect,
  HostListener,
  ViewEncapsulation,
  ChangeDetectorRef,
  ElementRef,
  viewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AudioService } from './services/audio.service';
import { LibraryService, ExtractedResult } from './services/library.service';
import { Track, Playlist, RadioStation, MixMood, MixSource, MixLanguage, MixConfig, DEFAULT_MIX_CONFIG, ChartSummary, ChartDetail, ReleaseItem, ChartArtist, HomeExploreData } from './models/track.model';
import { HeaderComponent } from './components/header/header.component';
import { SidebarComponent } from './components/sidebar/sidebar.component';
import { PlayerBarComponent } from './components/player-bar/player-bar.component';
import { WavySliderComponent } from './components/wavy-slider/wavy-slider.component';
import { VisualizerComponent } from './components/visualizer/visualizer.component';
import { OfflineService } from './services/offline.service';
import { AuthService, AuthSubmitResult, HistoryItem, WrappedStats } from './services/auth.service';
import { RecommendationService } from './services/recommendation.service';
import { LyricsService } from './services/lyrics.service';
import { LyricsComponent } from './components/lyrics/lyrics.component';
import { ProfileComponent } from './components/profile/profile.component';
import { FloatingMiniPlayerComponent } from './components/floating-mini-player/floating-mini-player.component';
import { NavigationService } from './services/navigation.service';
import { AmbientService } from './services/ambient.service';
import { PwaService, InstallPlatform } from './services/pwa.service';
import { TimerService } from './services/timer.service';
import { SleepTimerModalComponent } from './components/sleep-timer-modal/sleep-timer-modal.component';
import { PLAYLIST_COVER_PRESETS, PlaylistCoverPreset } from './components/profile/profile-presets';
import { ThemeService } from './services/theme.service';
import { I18nService } from './services/i18n.service';
import { PipService } from './services/pip.service';
import { LiveBackgroundService } from './services/live-background.service';
import { LiveBackgroundComponent } from './components/live-background/live-background.component';
import { LiveBackgroundSettingsComponent } from './components/live-background-settings/live-background-settings.component';
import { WaveSphereComponent } from './components/wave-sphere/wave-sphere.component';
import { QueueDrawerComponent } from './components/queue-drawer/queue-drawer.component';
import { HistoryModalComponent } from './components/history-modal/history-modal.component';
import { AddStationModalComponent } from './components/add-station-modal/add-station-modal.component';
import { AddToPlaylistModalComponent } from './components/add-to-playlist-modal/add-to-playlist-modal.component';
import { InstallModalComponent } from './components/install-modal/install-modal.component';
import { ImportModalComponent } from './components/import-modal/import-modal.component';
import { QuickStartMixModalComponent } from './components/quick-start-mix-modal/quick-start-mix-modal.component';
import { CreatePlaylistModalComponent } from './components/create-playlist-modal/create-playlist-modal.component';
import { MixSettingsModalComponent } from './components/mix-settings-modal/mix-settings-modal.component';

declare global {
  interface Window {
    google?: any;
  }
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    HeaderComponent,
    SidebarComponent,
    PlayerBarComponent,
    WavySliderComponent,
    VisualizerComponent,
    LyricsComponent,
    ProfileComponent,
    FloatingMiniPlayerComponent,
    LiveBackgroundComponent,
    WaveSphereComponent,
    LiveBackgroundSettingsComponent,
    SleepTimerModalComponent,
    QueueDrawerComponent,
    HistoryModalComponent,
    AddStationModalComponent,
    AddToPlaylistModalComponent,
    InstallModalComponent,
    ImportModalComponent,
    QuickStartMixModalComponent,
    CreatePlaylistModalComponent,
    MixSettingsModalComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  readonly audioService = inject(AudioService);
  readonly libraryService = inject(LibraryService);
  readonly offlineService = inject(OfflineService);
  readonly authService = inject(AuthService);
  readonly recService = inject(RecommendationService);
  readonly lyricsService = inject(LyricsService);
  readonly navService = inject(NavigationService);
  readonly ambientService = inject(AmbientService);
  readonly timerService = inject(TimerService);
  readonly themeService = inject(ThemeService);
  readonly i18n = inject(I18nService);
  readonly pipService = inject(PipService);
  readonly bgService = inject(LiveBackgroundService);
  get timerMoods() { return this.timerService.localizedMoods(); }
  readonly Math = Math;

  readonly isInitialLoading = signal<boolean>(true);
  readonly isInitialLoadingFading = signal<boolean>(false);
  readonly isMobileViewport = signal<boolean>(true);
  readonly isPhoneScreen = signal<boolean>(typeof window !== 'undefined' ? window.innerWidth <= 768 : false);

  readonly mainScrollContainerRef = viewChild<ElementRef<HTMLElement>>('mainScrollContainer');
  readonly trackListContainerRef = viewChild<ElementRef<HTMLElement>>('trackListContainer');
  private readonly mainScrollTop = signal<number>(0);
  private readonly mainViewportHeight = signal<number>(typeof window !== 'undefined' ? window.innerHeight : 900);
  private readonly trackListOffsetTop = signal<number>(0);
  private scrollRafId: number | null = null;
  private homeRefreshIntervalId: ReturnType<typeof setInterval> | null = null;

  private readonly TRACK_VIRTUAL_THRESHOLD = 30;
  private readonly DESKTOP_TRACK_ROW_HEIGHT = 50;
  private readonly MOBILE_TRACK_ROW_HEIGHT = 62;
  private readonly TRACK_OVERSCAN_ROWS = 8;

  readonly trackListWindow = computed(() => {
    const tracks = this.libraryService.filteredTracks();
    const total = tracks.length;
    if (total <= this.TRACK_VIRTUAL_THRESHOLD) {
      return {
        items: tracks,
        startIndex: 0,
        topSpacerPx: 0,
        bottomSpacerPx: 0,
      };
    }

    const rowHeight = this.isMobileViewport() ? this.MOBILE_TRACK_ROW_HEIGHT : this.DESKTOP_TRACK_ROW_HEIGHT;
    const relScroll = Math.max(0, this.mainScrollTop() - this.trackListOffsetTop());
    const visibleCount = Math.max(12, Math.ceil(this.mainViewportHeight() / rowHeight));
    const maxStartIndex = Math.max(0, total - visibleCount);
    const startIndex = Math.min(
      maxStartIndex,
      Math.max(0, Math.floor(relScroll / rowHeight) - this.TRACK_OVERSCAN_ROWS)
    );
    const endIndex = Math.min(total, startIndex + visibleCount + this.TRACK_OVERSCAN_ROWS * 2);
    const topSpacerPx = startIndex * rowHeight;
    const bottomSpacerPx = Math.max(0, (total - endIndex) * rowHeight);

    return {
      items: tracks.slice(startIndex, endIndex),
      startIndex,
      topSpacerPx,
      bottomSpacerPx,
    };
  });

  onMainScroll(event: Event) {
    const el = event.target as HTMLElement | null;
    if (!el || typeof window === 'undefined') return;
    if (this.scrollRafId !== null) return;
    this.scrollRafId = requestAnimationFrame(() => {
      this.scrollRafId = null;
      this.syncTrackListScrollMetrics(el);
    });
  }

  private syncTrackListScrollMetrics(scrollEl?: HTMLElement | null) {
    const el = scrollEl || this.mainScrollContainerRef()?.nativeElement;
    if (!el) return;
    const listEl = this.trackListContainerRef()?.nativeElement;
    if (listEl) {
      const offset = Math.max(0, listEl.offsetTop - el.offsetTop);
      if (this.trackListOffsetTop() !== offset) {
        this.trackListOffsetTop.set(offset);
      }
    }
    this.mainScrollTop.set(el.scrollTop);
    this.mainViewportHeight.set(el.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 900));
  }

  @HostListener('window:resize')
  onViewportResize() {
    if (typeof window === 'undefined') return;
    const phone = window.innerWidth <= 768;
    if (this.isPhoneScreen() !== phone) {
      this.isPhoneScreen.set(phone);
      if (phone) {
        if (this.bgService.isSettingsOpen()) this.bgService.closeSettings();
        if (this.timerService.isTimerModalOpen()) this.timerService.closeTimerModal(false);
        if (this.timerService.isFinishModalOpen()) this.timerService.closeFinishModal(false);
      }
    }
    this.syncTrackListScrollMetrics();
  }

  constructor() {
    effect(() => {
      const isBgReady = this.bgService.isBackgroundReady();
      if (isBgReady && this.isInitialLoading() && !this.isInitialLoadingFading()) {
        this.dismissInitialLoading();
      }
    });

    effect(() => {
      if (typeof document === 'undefined') return;
      const track = this.audioService.currentTrack();
      const isPlaying = this.audioService.isPlaying();
      if (track) {
        const icon = isPlaying ? '▶' : '⏸';
        document.title = `${icon} ${track.title} • ${track.artist} | Recro`;
      } else {
        document.title = 'Recro - Аудиоплеер';
      }
    });

    effect(() => {
      const notice = this.audioService.toastNotice();
      if (notice) {
        this.showToast(notice.message);
      }
    });

    let lastFilterKey = '';
    effect(() => {
      const key = `${this.libraryService.selectedView()}|${this.libraryService.selectedGenre()}|${this.libraryService.searchQuery()}|${this.libraryService.activePlaylistId() || ''}`;
      if (lastFilterKey && lastFilterKey !== key) {
        this.mainScrollTop.set(0);
        const mainEl = this.mainScrollContainerRef()?.nativeElement;
        if (mainEl) mainEl.scrollTop = 0;
      }
      lastFilterKey = key;
    });

    if (typeof window !== 'undefined') {
      window.addEventListener(
        'recro:tab-sync',
        (ev: any) => {
          const nextTab = ev?.detail;
          if (nextTab && this.activeTab() !== nextTab) {
            this.setView(nextTab, undefined, false);
          }
        },
        { signal: this.tabSyncAbort.signal }
      );
    }
  }

  readonly draggedQueueIndex = signal<number | null>(null);
  readonly dragOverQueueIndex = signal<number | null>(null);
  private touchStartIndex: number | null = null;

  readonly isQuickStartMixModalOpen = signal<boolean>(false);
  readonly isMixSettingsModalOpen = signal<boolean>(false);

  readonly isAuthModalOpen = signal<boolean>(false);
  readonly authModalTab = signal<'login' | 'register' | 'verify' | 'forgot' | 'reset'>('login');
  readonly authUsernameInput = signal<string>('');
  readonly authEmailInput = signal<string>('');
  readonly authPasswordInput = signal<string>('');
  readonly authVerifyEmail = signal<string>('');
  readonly authVerifyCode = signal<string>('');
  readonly authVerifyCooldown = signal<number>(0);
  readonly isAuthVerifyBusy = signal<boolean>(false);
  readonly authVerifyNotice = signal<string | null>(null);
  private authVerifyTimer: ReturnType<typeof setInterval> | null = null;
  readonly authResetEmail = signal<string>('');
  readonly authResetCode = signal<string>('');
  readonly authResetPassword = signal<string>('');
  readonly authResetPasswordConfirm = signal<string>('');
  readonly authResetNotice = signal<string | null>(null);
  readonly authResetCooldown = signal<number>(0);
  readonly isAuthResetBusy = signal<boolean>(false);
  readonly showResetPassword = signal<boolean>(false);
  readonly showResetPasswordConfirm = signal<boolean>(false);
  private authResetTimer: ReturnType<typeof setInterval> | null = null;
  readonly showPassword = signal<boolean>(false);
  readonly canSubmitPasswordReset = computed(
    () =>
      this.authResetCode().length === 6 &&
      this.authService.isValidPassword(this.authResetPassword()) &&
      this.authResetPassword() === this.authResetPasswordConfirm() &&
      !this.isAuthResetBusy()
  );
  readonly authModalReason = signal<string | null>(null);
  readonly isGuestBannerDismissed = signal<boolean>(
    typeof window !== 'undefined' && sessionStorage.getItem('signal_guest_banner_dismissed') === 'true'
  );

  readonly isWrappedModalOpen = signal<boolean>(false);
  readonly wrappedStats = signal<WrappedStats | null>(null);
  readonly isLoadingWrapped = signal<boolean>(false);

  readonly isProfileModalOpen = signal<boolean>(false);
  readonly isImportModalOpen = signal<boolean>(false);
  readonly isTopAvatarMenuOpen = signal<boolean>(false);

  readonly isHistoryModalOpen = signal<boolean>(false);
  readonly historyList = signal<HistoryItem[]>([]);
  readonly isLoadingHistory = signal<boolean>(false);

  readonly isAddModalOpen = signal<boolean>(false);
  readonly addModalTab = signal<'youtube' | 'search' | 'radio' | 'url' | 'file'>('youtube');
  readonly isPlaylistModalOpen = signal<boolean>(false);
  readonly isQueueDrawerOpen = signal<boolean>(false);
  readonly activeTab = signal<'all' | 'favorites' | 'uploads' | 'streams' | 'playlist' | 'offline' | 'profile' | 'search' | 'charts' | 'library'>('all');
  readonly homeData = signal<HomeExploreData | null>(null);
  readonly isLoadingHome = signal<boolean>(false);
  readonly homeLoadError = signal<boolean>(false);
  readonly charts = signal<ChartSummary[]>([]);
  readonly isLoadingCharts = signal<boolean>(false);
  readonly selectedChart = signal<ChartDetail | null>(null);
  readonly isLoadingChartDetail = signal<boolean>(false);
  readonly toastMessage = signal<string | null>(null);

  readonly isMobilePlayerExpanded = signal<boolean>(false);
  readonly isMobilePlaylistsOpen = signal<boolean>(false);
  readonly isMobilePlayerMenuOpen = signal<boolean>(false);
  readonly waveBurstToken = signal<number>(0);
  readonly mobileHomeSegment = signal<'music' | 'all' | 'radio'>('all');
  readonly mobileLibraryFilter = signal<'all' | 'playlists' | 'offline'>('all');
  readonly mobileRecommendedTags = [
    'FRIENDLY THUG 52 NGG',
    'ALBLAK 52',
    'Whole Lotta Swag',
    'Скриптонит',
    'Lo-Fi',
    'Phonk',
  ];

  readonly mobileLibraryTracks = computed(() =>
    this.libraryService.tracks().filter((t) => !t.playlistOnly)
  );

  readonly mobileOfflineTracks = computed(() =>
    this.libraryService.tracks().filter((t) => Boolean(t.isOffline || this.offlineService.isTrackOffline(t.id)))
  );

  readonly mobileQuickTiles = computed(() => {
    const items: Array<{ type: 'favorites' | 'playlist' | 'track'; id: string; title: string; coverUrl?: string; track?: Track }> = [
      {
        type: 'favorites',
        id: 'fav',
        title: this.i18n.currentLang() === 'ru' ? 'Любимые треки' : 'Liked Songs',
      },
    ];
    for (const pl of this.libraryService.playlists().slice(0, 5)) {
      if (items.length >= 6) break;
      items.push({ type: 'playlist', id: pl.id, title: pl.title, coverUrl: pl.coverUrl });
    }
    const popTracks = this.homeData()?.popular_tracks || this.libraryService.tracks();
    for (const t of popTracks) {
      if (items.length >= 6) break;
      items.push({ type: 'track', id: t.id, title: t.title, coverUrl: t.coverUrl, track: t });
    }
    return items;
  });

  readonly mobileNewTracks = computed(() => {
    const pop = this.homeData()?.popular_tracks || [];
    return (pop.length > 0 ? pop : this.libraryService.tracks()).slice(0, 12);
  });

  readonly mobileSimilarAlbums = computed(() => {
    const albums = this.homeData()?.popular_albums || [];
    return albums.slice(0, 12);
  });

  readonly homePopularArtists = computed(() => (this.homeData()?.popular_artists || []).slice(0, 12));
  readonly homeRuTopTracks = signal<Track[]>([]);
  readonly homeGlobalTopTracks = signal<Track[]>([]);
  readonly homeViralTopTracks = signal<Track[]>([]);
  readonly homeEditorsTopTracks = signal<Track[]>([]);

  cleanChartTitle(chartId: string, fallback: string): string {
    const ru = this.i18n.currentLang() === 'ru';
    switch (chartId) {
      case 'global-top':
        return ru ? 'Мировой топ' : 'Global Top';
      case 'ru-top':
        return ru ? 'Топ: Россия и СНГ' : 'Top: RU & CIS';
      case 'world-hits':
        return ru ? 'Глобальный чарт' : 'World Hits';
      case 'global-editors':
        return ru ? 'Выбор редакции' : 'Editor Picks';
      case 'soundcloud-top':
        return ru ? 'Фонк и ремиксы' : 'Phonk & Remixes';
      case 'viral-trends':
        return ru ? 'Вирусные хиты' : 'Viral Hits';
      default:
        return fallback.replace(/spotify|yandex|яндекс|deezer|дизер|soundcloud|tiktok|reels/gi, '').trim() || (ru ? 'Топ чарт' : 'Top Chart');
    }
  }

  readonly mobileSimilarTitle = computed(() => {
    const cur = this.audioService.currentTrack();
    if (cur?.title) return cur.title;
    const firstAlbum = this.homeData()?.popular_albums?.[0];
    return firstAlbum?.title || 'Recro Mix';
  });

  readonly mobileRecentTracks = computed<Track[]>(() => {
    const hist = this.historyList();
    if (hist.length > 0) {
      return hist.slice(0, 10).map((h) => ({
        id: h.track_id,
        title: h.track_title,
        artist: h.track_artist,
        album: '',
        duration: h.duration || 0,
        audioUrl: '',
        coverUrl: h.cover_url,
        genre: h.track_genre || '',
        format: 'mp3',
        bitrate: '',
        plays: 0,
        isFavorite: false,
        addedAt: '',
      }));
    }
    const lib = this.libraryService.tracks();
    if (lib.length > 0) return lib.slice(0, 10);
    return (this.homeData()?.popular_tracks || []).slice(0, 10);
  });

  readonly mobileTopCharts = computed(() => {
    const list = this.homeData()?.charts || this.charts();
    return list;
  });

  readonly mobileTopbarTitle = computed(() => {
    const tab = this.activeTab();
    if (tab === 'search') return this.i18n.currentLang() === 'ru' ? 'Поиск' : 'Search';
    if (tab === 'library') return this.i18n.currentLang() === 'ru' ? 'Медиатека' : 'Library';
    if (tab === 'profile') return this.i18n.currentLang() === 'ru' ? 'Профиль' : 'Profile';
    if (tab === 'favorites') return this.i18n.currentLang() === 'ru' ? 'Любимые' : 'Favorites';
    if (tab === 'offline') return this.i18n.currentLang() === 'ru' ? 'Скачано' : 'Downloads';
    if (tab === 'streams') return this.i18n.currentLang() === 'ru' ? 'Радио' : 'Radio';
    if (tab === 'charts') return this.i18n.currentLang() === 'ru' ? 'Чарты' : 'Charts';
    if (tab === 'playlist') return this.currentPlaylist()?.title || (this.i18n.currentLang() === 'ru' ? 'Плейлист' : 'Playlist');
    return 'Recro';
  });

  readonly pwaService = inject(PwaService);
  readonly isMobileDevice = this.pwaService.isMobile;
  readonly shouldShowInstallBanner = this.pwaService.shouldShowInstallButton;
  readonly canInstallPwa = this.pwaService.canPromptInstall;
  readonly isPwaModalOpen = this.pwaService.isInstallModalOpen;
  readonly isIos = this.pwaService.isIos;
  readonly installPlatformTab = this.pwaService.activeInstallTab;

  readonly modalSearchInput = signal<string>('');

  readonly currentPlaylist = computed(() => {
    const id = this.libraryService.activePlaylistId();
    if (!id) return null;
    return this.libraryService.playlists().find((p) => p.id === id) || null;
  });

  readonly activePlaylistPickerTrackId = signal<string | null>(null);

  readonly youtubeUrlInput = signal<string>('');
  readonly isExtractingUrl = signal<boolean>(false);
  readonly extractedResult = signal<ExtractedResult | null>(null);
  readonly extractMode = signal<'single' | 'playlist'>('single');
  readonly selectedExtractedTrackIds = signal<Set<string>>(new Set());
  readonly extractError = signal<string | null>(null);

  readonly radioSearchInput = signal<string>('');
  readonly isSearchingRadio = signal<boolean>(false);
  readonly radioSearchResults = signal<RadioStation[]>([]);
  readonly isAddStationModalOpen = signal<boolean>(false);
  readonly newStationName = signal<string>('');
  readonly newStationUrl = signal<string>('');
  readonly newStationGenre = signal<string>('Pop');

  readonly inputUrl = signal<string>('');
  readonly inputTitle = signal<string>('');
  readonly inputArtist = signal<string>('');
  readonly inputGenre = signal<string>('Web Stream');
  readonly isLiveStreamCheckbox = signal<boolean>(false);
  readonly isUrlValidating = signal<boolean>(false);

  readonly uploadFile = signal<File | null>(null);
  readonly uploadFileName = signal<string>('');
  readonly uploadTitle = signal<string>('');
  readonly uploadArtist = signal<string>('');
  readonly uploadGenre = signal<string>('Electronic');
  readonly isDragging = signal<boolean>(false);

  readonly playlistTitleInput = signal<string>('');
  readonly playlistDescInput = signal<string>('');
  readonly playlistCoverInput = signal<string>('');

  readonly isAddToPlaylistModalOpen = signal<boolean>(false);
  readonly targetTrackForPlaylist = signal<Track | null>(null);
  readonly isRefreshingLibrary = signal<boolean>(false);

  readonly isScrubbing = signal<boolean>(false);
  readonly scrubTime = signal<number>(0);

  readonly currentProgressPercent = computed(() => {
    if (this.isScrubbing()) {
      const d = this.audioService.duration();
      if (!d || d <= 0) return 0;
      return Math.min(100, Math.max(0, (this.scrubTime() / d) * 100));
    }
    return this.audioService.progressPercent();
  });
  private toastTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private pendingTimeouts: ReturnType<typeof setTimeout>[] = [];
  private scrubResetEffect = effect(() => {
    this.audioService.currentTrack();
    this.isMobilePlayerExpanded();
    this.isScrubbing.set(false);
  });

  onScrubStart() {
    this.isScrubbing.set(true);
    this.scrubTime.set(this.audioService.currentTime());
  }

  onScrubberInput(val: number) {
    this.isScrubbing.set(true);
    this.scrubTime.set(val);
  }

  onScrubberChange(val: number) {
    this.isScrubbing.set(false);
    this.audioService.seek(val);
  }

  formatTime(seconds: number): string {
    if (isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  formatCover(url?: string, title?: string, artist?: string, width?: number): string | undefined {
    return this.libraryService.formatCoverUrl(url, title, artist, width) || url;
  }

  dismissInitialLoading(delayMs: number = 80) {
    if (this.isInitialLoadingFading() || !this.isInitialLoading()) return;
    const t1 = setTimeout(() => {
      if (!this.isInitialLoading()) return;
      this.isInitialLoadingFading.set(true);
      const t2 = setTimeout(() => {
        this.isInitialLoading.set(false);
      }, 420);
      this.pendingTimeouts.push(t2);
    }, delayMs);
    this.pendingTimeouts.push(t1);
  }

  ngOnInit() {
    const initTimer = setTimeout(() => {
      if (this.isInitialLoading()) {
        this.dismissInitialLoading(0);
      }
    }, 400);
    this.pendingTimeouts.push(initTimer);

    const cachedHome = this.libraryService.getCachedHomeExplore();
    if (cachedHome) {
      this.homeData.set(cachedHome);
      this.homeLoadError.set(false);
      if (cachedHome.charts && cachedHome.charts.length > 0) {
        this.charts.set(cachedHome.charts);
      }
      this.refreshHomeDataSilently();
    } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.homeLoadError.set(true);
    } else {
      this.loadHomeData();
    }

    this.authService.fetchAuthConfig(this.libraryService.getBackendUrl());

    const prewarmTimer = setTimeout(() => {
      if (!this.audioService.isPlaying() && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        this.audioService.prewarmSmartWaveStarter().catch(() => {});
      }
    }, 1500);
    this.pendingTimeouts.push(prewarmTimer);

    this.homeRefreshIntervalId = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      this.refreshHomeDataSilently();
    }, 20 * 60 * 1000);

    this.navService.init((state) => {
      this.setView(state.tab, state.playlistId || undefined, false);

      const o = state.overlay;

      if (o === 'lyrics') {
        this.lyricsService.openLyrics(false);
      } else if (this.lyricsService.isLyricsOpen()) {
        this.lyricsService.closeLyrics(false);
      }

      if (o === 'visualizer') {
        this.audioService.openVisualizer(false);
      } else if (this.audioService.isVisualizerOpen()) {
        this.audioService.closeVisualizer(false);
      }

      this.isMobilePlayerExpanded.set(o === 'player');

      this.isQueueDrawerOpen.set(o === 'queue');

      this.isAddModalOpen.set(o === 'add');

      this.isMobilePlaylistsOpen.set(o === 'playlists');

      this.isPlaylistModalOpen.set(o === 'playlist-new');

      this.isAddToPlaylistModalOpen.set(o === 'playlist-add');

      if (o === 'history') {
        if (!this.isHistoryModalOpen()) {
          this.openHistoryModal(false);
        }
      } else {
        this.isHistoryModalOpen.set(false);
      }

      this.isMixSettingsModalOpen.set(o === 'mix-settings');

      this.isAuthModalOpen.set(o === 'auth');

      if (o === 'wrapped') {
        if (!this.isWrappedModalOpen()) {
          this.openWrappedModal(false);
        }
      } else {
        this.isWrappedModalOpen.set(false);
      }

      if (o === 'pwa') {
        this.pwaService.openInstallModal();
      } else if (this.isPwaModalOpen()) {
        this.pwaService.closeInstallModal();
      }

      if (o !== 'chart' && this.selectedChart()) {
        this.selectedChart.set(null);
      }

      this.cdr.markForCheck();
    });
  }

  private readonly tabSyncAbort = new AbortController();

  ngOnDestroy() {
    this.tabSyncAbort.abort();
    this.stopAuthVerifyCooldown();
    this.stopAuthResetCooldown();
    if (this.homeRefreshIntervalId !== null) {
      clearInterval(this.homeRefreshIntervalId);
      this.homeRefreshIntervalId = null;
    }
    if (this.scrollRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.scrollRafId);
      this.scrollRafId = null;
    }
    if (this.toastTimeoutId !== null) {
      clearTimeout(this.toastTimeoutId);
      this.toastTimeoutId = null;
    }
    for (const id of this.pendingTimeouts) {
      clearTimeout(id);
    }
    this.pendingTimeouts = [];
  }

  onCoverError(event: Event, target?: { title?: string; artist?: string } | Track | null) {
    this.libraryService.handleCoverError(event, target);
  }

  private sheetTouchStartY = 0;
  private sheetTouchCurrentY = 0;

  onSheetTouchStart(e: TouchEvent) {
    const target = e.target as HTMLElement;
    if (target && target.closest('input, button, app-wavy-slider, .scrub-slider-container, .sheet-vol-row, .sheet-lyrics-card, .sheet-art-wrap')) {
      this.sheetTouchStartY = 0;
      this.sheetTouchCurrentY = 0;
      return;
    }
    const sheet = e.currentTarget as HTMLElement;
    if (sheet && sheet.scrollTop > 6) {
      this.sheetTouchStartY = 0;
      this.sheetTouchCurrentY = 0;
      return;
    }
    this.sheetTouchStartY = e.touches[0].clientY;
    this.sheetTouchCurrentY = this.sheetTouchStartY;
  }

  onSheetTouchMove(e: TouchEvent) {
    if (!this.sheetTouchStartY) return;
    this.sheetTouchCurrentY = e.touches[0].clientY;
  }

  onSheetTouchEnd() {
    if (!this.sheetTouchStartY) return;
    const deltaY = this.sheetTouchCurrentY - this.sheetTouchStartY;
    if (deltaY > 85) {
      this.collapseMobilePlayer();
    }
    this.sheetTouchStartY = 0;
    this.sheetTouchCurrentY = 0;
  }

  downloadApk() {
    if (typeof document === 'undefined') return;
    if (this.pwaService.isStandalone() || this.pwaService.isInstalled()) {
      this.showToast('Приложение уже установлено на вашем устройстве');
      return;
    }
    const a = document.createElement('a');
    a.href = '/recro.apk';
    a.download = 'recro.apk';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    try {
      localStorage.setItem('recro_installed', 'true');
    } catch {}
    this.showToast('Загрузка Recro APK началась');
  }

  downloadIpa() {
    if (typeof document === 'undefined') return;
    const a = document.createElement('a');
    a.href = '/recro.ipa';
    a.download = 'recro.ipa';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    this.showToast('Загрузка Recro IPA началась');
  }

  async openPwaInstallModal(platform?: InstallPlatform | void, pushHistory = true) {
    if (this.isMobilePlaylistsOpen()) {
      this.closeMobilePlaylists();
    }

    this.pwaService.openInstallModal(platform ? platform : undefined);
    if (pushHistory) {
      this.navService.pushOverlay('pwa');
    }
    this.cdr.markForCheck();
  }

  closePwaModal() {
    this.pwaService.closeInstallModal();
    this.navService.closeOverlay('pwa');
  }

  installPwa(platform?: InstallPlatform | void) {
    if (this.isMobilePlaylistsOpen()) {
      this.closeMobilePlaylists();
    }

    if (!platform && this.canInstallPwa()) {
      this.pwaService.promptInstall();
      return;
    }

    this.openPwaInstallModal(platform || undefined);
  }

  readonly selectedLinuxDistro = signal<'pwa' | 'deb' | 'rpm' | 'appimage' | 'aur'>('pwa');
  readonly selectedAndroidDistro = signal<'pwa' | 'apk'>('pwa');
  readonly selectedIosDistro = signal<'pwa' | 'ipa'>('pwa');

  getDownloadButtonLabel(): string {
    const tab = this.installPlatformTab();
    const isRu = this.i18n.currentLang() === 'ru';
    if (tab === 'linux') {
      const distro = this.selectedLinuxDistro();
      if (distro === 'pwa') return isRu ? 'Установить в систему' : 'Install App';
      if (distro === 'aur') return 'yay -S recro-bin';
      if (distro === 'deb') return isRu ? 'Скачать .deb' : 'Download .deb';
      if (distro === 'rpm') return isRu ? 'Скачать .rpm' : 'Download .rpm';
      if (distro === 'appimage') return isRu ? 'Скачать AppImage' : 'Download AppImage';
    }
    if (tab === 'android') {
      const distro = this.selectedAndroidDistro();
      if (distro === 'pwa') {
        if (this.pwaService.isStandalone()) return isRu ? 'Уже установлено' : 'Already installed';
        return isRu ? 'Установить PWA на телефон' : 'Install PWA to Phone';
      }
      return isRu ? 'Скачать APK' : 'Download APK';
    }
    if (tab === 'ios') {
      const distro = this.selectedIosDistro();
      if (distro === 'pwa') {
        if (this.pwaService.isInAppBrowser()) {
          return isRu ? 'Скопировать ссылку для Safari' : 'Copy Link for Safari';
        }
        return isRu ? 'Понятно (Закрыть)' : 'Got It (Close)';
      }
      return isRu ? 'Скачать IPA' : 'Download IPA';
    }
    if (tab === 'windows' || tab === 'macos') {
      if (this.pwaService.isStandalone()) return isRu ? 'Уже установлено' : 'Already installed';
      return isRu ? 'Установить PWA' : 'Install PWA';
    }
    return isRu ? 'Установить' : 'Install';
  }

  getInstallOrigin(): string {
    if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
      return window.location.origin.replace(/\/+$/, '');
    }
    return 'https://recro-player.vercel.app';
  }

  getLinuxInstallCommand(): string {
    return `curl -fsSL ${this.getInstallOrigin()}/install.sh | bash`;
  }

  downloadSelectedPackage() {
    const tab = this.installPlatformTab();
    if (tab === 'linux') {
      const distro = this.selectedLinuxDistro();
      if (distro === 'pwa') {
        if (this.canInstallPwa()) {
          this.pwaService.promptInstall();
        } else {
          this.copyInstallCommand(this.getLinuxInstallCommand());
          this.showToast(this.i18n.currentLang() === 'ru' ? 'Команда установки скопирована в буфер обмена' : 'Install command copied to clipboard');
        }
      } else if (distro === 'deb') {
        this.triggerDownload('/recro.deb', 'recro.deb');
      } else if (distro === 'rpm') {
        this.triggerDownload('/recro.rpm', 'recro.rpm');
      } else if (distro === 'appimage') {
        this.triggerDownload('/recro.AppImage', 'recro.AppImage');
      } else if (distro === 'aur') {
        this.copyInstallCommand('yay -S recro-bin');
      }
    } else if (tab === 'android') {
      const distro = this.selectedAndroidDistro();
      if (distro === 'pwa') {
        if (this.canInstallPwa()) {
          this.pwaService.promptInstall();
        } else {
          this.showToast(this.i18n.currentLang() === 'ru' ? 'Нажмите меню ⋮ в браузере → «Установить приложение»' : 'Tap menu ⋮ in browser → "Install app"');
        }
      } else {
        if (this.pwaService.isInAppBrowser()) {
          this.showToast(this.i18n.currentLang() === 'ru' ? 'Встроенный браузер блокирует APK. Нажмите ⋮ вверху → «Открыть в Chrome»' : 'In-app browser blocks APK. Tap ⋮ → "Open in Chrome"');
        }
        this.triggerDownload('/recro.apk', 'recro.apk');
      }
    } else if (tab === 'ios') {
      const distro = this.selectedIosDistro();
      if (distro === 'pwa') {
        if (this.pwaService.isInAppBrowser()) {
          const currentUrl = typeof window !== 'undefined' ? window.location.origin : 'https://recro-player.ru';
          this.copyInstallCommand(currentUrl);
          this.showToast(this.i18n.currentLang() === 'ru' ? 'Ссылка скопирована! Откройте её в Safari' : 'Link copied! Open it in Safari');
        } else {
          this.closePwaModal();
          this.showToast(this.i18n.currentLang() === 'ru' ? 'Нажмите значок «Поделиться» (⎋) внизу Safari → «На экран Домой»' : 'Tap Share (⎋) in Safari → "Add to Home Screen"');
        }
      } else {
        this.triggerDownload('/recro.ipa', 'recro.ipa');
      }
    } else if (tab === 'windows' || tab === 'macos') {
      if (this.canInstallPwa()) {
        this.pwaService.promptInstall();
      } else {
        this.showToast(this.i18n.currentLang() === 'ru' ? 'Нажмите иконку установки в адресной строке браузера' : 'Click the install icon in your browser address bar');
      }
    }
  }

  triggerDownload(url: string, filename: string) {
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      this.showToast(this.i18n.currentLang() === 'ru' ? `Загрузка ${filename} началась` : `Downloading ${filename}...`);
    }
  }

  copyInstallCommand(cmd: string = this.getLinuxInstallCommand()) {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(cmd).then(() => {
        this.showToast(this.i18n.currentLang() === 'ru' ? 'Команда скопирована! Вставьте в терминал.' : 'Command copied to clipboard!');
      }).catch(() => {
        this.showToast(cmd);
      });
    }
  }

  @HostListener('wheel', ['$event'])
  onWindowWheel(event: WheelEvent) {
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

    let el = event.target as HTMLElement | null;
    while (el && el !== document.body && el !== document.documentElement) {
      const style = window.getComputedStyle(el);
      const isHorizScrollable = (style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth;
      const isVertScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;

      if (isHorizScrollable && !isVertScrollable) {
        el.scrollLeft += event.deltaY;
        event.preventDefault();
        return;
      }

      if (isHorizScrollable) {
        const atVertBoundary = !isVertScrollable || 
          (event.deltaY > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1) ||
          (event.deltaY < 0 && el.scrollTop <= 1);
        
        if (atVertBoundary) {
          el.scrollLeft += event.deltaY;
          event.preventDefault();
          return;
        }
      }

      el = el.parentElement;
    }
  }

  onQueueDragStart(event: DragEvent, index: number) {
    this.draggedQueueIndex.set(index);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', index.toString());
    }
  }

  onQueueDragOver(event: DragEvent, index: number) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (this.dragOverQueueIndex() !== index) {
      this.dragOverQueueIndex.set(index);
    }
  }

  onQueueDragLeave(event: DragEvent, index: number) {
    if (this.dragOverQueueIndex() === index) {
      this.dragOverQueueIndex.set(null);
    }
  }

  onQueueDrop(event: DragEvent, targetIndex: number) {
    event.preventDefault();
    const fromIdx = this.draggedQueueIndex();
    if (fromIdx !== null && fromIdx !== targetIndex) {
      this.audioService.moveQueueItem(fromIdx, targetIndex);
    }
    this.draggedQueueIndex.set(null);
    this.dragOverQueueIndex.set(null);
  }

  onQueueDragEnd() {
    this.draggedQueueIndex.set(null);
    this.dragOverQueueIndex.set(null);
  }

  onQueueTouchStart(event: TouchEvent, index: number) {
    this.touchStartIndex = index;
    this.draggedQueueIndex.set(index);
  }

  onQueueTouchMove(event: TouchEvent) {
    if (this.touchStartIndex === null) return;
    if (event.cancelable) {
      event.preventDefault();
    }
    const touch = event.touches[0];
    const targetEl = document.elementFromPoint(touch.clientX, touch.clientY);
    if (!targetEl) return;
    const queueItem = targetEl.closest('.queue-item') as HTMLElement | null;
    if (queueItem && queueItem.dataset['index'] !== undefined) {
      const idx = parseInt(queueItem.dataset['index'], 10);
      if (!isNaN(idx) && this.dragOverQueueIndex() !== idx) {
        this.dragOverQueueIndex.set(idx);
      }
    }
  }

  onQueueTouchEnd() {
    const fromIdx = this.touchStartIndex;
    const toIdx = this.dragOverQueueIndex();
    if (fromIdx !== null && toIdx !== null && fromIdx !== toIdx) {
      this.audioService.moveQueueItem(fromIdx, toIdx);
    }
    this.touchStartIndex = null;
    this.draggedQueueIndex.set(null);
    this.dragOverQueueIndex.set(null);
  }

  @HostListener('window:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'BUTTON' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (event.code === 'Space') {
      event.preventDefault();
      this.audioService.togglePlay();
    } else if (event.shiftKey && event.code === 'ArrowRight') {
      event.preventDefault();
      this.audioService.next();
      this.showToast('Следующий трек');
    } else if (event.shiftKey && event.code === 'ArrowLeft') {
      event.preventDefault();
      this.audioService.prev();
      this.showToast('Предыдущий трек');
    } else if (event.code === 'ArrowRight') {
      event.preventDefault();
      this.audioService.skipBy(5);
      this.showToast('Перемотка +5с');
    } else if (event.code === 'ArrowLeft') {
      event.preventDefault();
      this.audioService.skipBy(-5);
      this.showToast('Перемотка -5с');
    } else if (event.code === 'ArrowUp') {
      event.preventDefault();
      this.audioService.setVolume(this.audioService.volume() + 0.05);
    } else if (event.code === 'ArrowDown') {
      event.preventDefault();
      this.audioService.setVolume(this.audioService.volume() - 0.05);
    } else if (event.key === 'n' || event.key === 'N' || event.key === 'т' || event.key === 'Т') {
      event.preventDefault();
      this.audioService.next();
      this.showToast('Следующий трек');
    } else if (event.key === 'p' || event.key === 'P' || event.key === 'з' || event.key === 'З') {
      event.preventDefault();
      this.audioService.prev();
      this.showToast('Предыдущий трек');
    } else if (event.key === 't' || event.key === 'T' || event.key === 'е' || event.key === 'Е') {
      event.preventDefault();
      this.lyricsService.toggleLyricsView();
    } else if (event.key === 'm' || event.key === 'ь' || event.key === 'M' || event.key === 'Ь') {
      event.preventDefault();
      this.audioService.toggleMute();
      this.showToast(this.audioService.isMuted() ? 'Звук выключен' : 'Звук включен');
    } else if (event.key === 'l' || event.key === 'д' || event.key === 'L' || event.key === 'Д') {
      const current = this.audioService.currentTrack();
      if (current) {
        event.preventDefault();
        this.toggleFavorite(current);
      }
    } else if (event.key === 'v' || event.key === 'V' || event.key === 'м' || event.key === 'М') {
      event.preventDefault();
      this.audioService.toggleVisualizer();
      this.showToast(this.audioService.isVisualizerOpen() ? 'Визуализатор открыт' : 'Визуализатор закрыт');
    } else if (event.key === 'r' || event.key === 'R' || event.key === 'к' || event.key === 'К') {
      event.preventDefault();
      this.audioService.cycleRepeat();
    } else if (event.key === 's' || event.key === 'S' || event.key === 'ы' || event.key === 'Ы') {
      event.preventDefault();
      this.audioService.toggleShuffle();
    } else if (event.key === 'Escape') {
      if (this.bgService.isSettingsOpen()) {
        this.bgService.closeSettings();
      } else if (this.timerService.isTimerModalOpen()) {
        this.timerService.closeTimerModal();
      } else if (this.timerService.isFinishModalOpen()) {
        this.timerService.closeFinishModal();
      } else if (this.lyricsService.isLyricsOpen()) {
        this.lyricsService.closeLyrics();
      } else if (this.audioService.isVisualizerOpen()) {
        this.audioService.closeVisualizer();
      } else if (this.isQueueDrawerOpen()) {
        this.closeQueueDrawer();
      } else if (this.isAddModalOpen()) {
        this.closeAddModal();
      } else if (this.isPlaylistModalOpen()) {
        this.closeCreatePlaylistModal();
      } else if (this.isAddToPlaylistModalOpen()) {
        this.closeAddToPlaylistModal();
      } else if (this.isAuthModalOpen()) {
        this.closeAuthModal();
      } else if (this.isWrappedModalOpen()) {
        this.closeWrappedModal();
      } else if (this.isHistoryModalOpen()) {
        this.closeHistoryModal();
      } else if (this.isProfileModalOpen()) {
        this.closeProfileModal();
      } else if (this.isMixSettingsModalOpen()) {
        this.closeMixSettings();
      } else if (this.isPwaModalOpen()) {
        this.closePwaModal();
      } else if (this.isMobilePlaylistsOpen()) {
        this.closeMobilePlaylists();
      } else if (this.isMobilePlayerExpanded()) {
        this.collapseMobilePlayer();
      } else if (this.selectedChart()) {
        this.backToChartsList();
      }
    }
  }

  showToast(msg: string) {
    if (this.toastTimeoutId !== null) {
      clearTimeout(this.toastTimeoutId);
    }
    this.toastMessage.set(msg);
    this.toastTimeoutId = setTimeout(() => {
      this.toastMessage.set(null);
      this.toastTimeoutId = null;
    }, 3000);
  }

  dismissGuestBanner() {
    this.isGuestBannerDismissed.set(true);
    try {
      sessionStorage.setItem('signal_guest_banner_dismissed', 'true');
    } catch {}
  }

  /** Guard: требует авторизацию, иначе открывает модалку с поясняющей плашкой */
  requireAuth(actionName?: string): boolean {
    if (this.authService.isAuthenticated()) return true;
    const toastMsg = actionName
      ? `Действие требует аккаунт: ${actionName}`
      : 'Войдите в аккаунт для этого действия';
    this.showToast(toastMsg);

    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(30); } catch {}
    }

    const reason = actionName
      ? `Чтобы ${actionName}, необходимо войти в аккаунт или зарегистрироваться.`
      : 'Для доступа к этой функции необходимо войти в систему.';
    this.openAuthModal('register', reason);
    return false;
  }

  openAddModalGuarded(tab?: 'youtube' | 'search' | 'radio' | 'url' | 'file', pushHistory = true) {
    if (tab) this.addModalTab.set(tab);
    this.isAddModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('add');
    }
  }

  closeAddModal() {
    this.isAddModalOpen.set(false);
    this.navService.closeOverlay('add');
  }

  openAuthModal(tab: 'login' | 'register' = 'login', reason?: string, pushHistory = true) {
    this.stopAuthVerifyCooldown();
    this.clearResetState();
    this.authService.clearPendingVerification();
    this.authModalTab.set(tab);
    this.authModalReason.set(reason || null);
    this.authUsernameInput.set('');
    this.authEmailInput.set('');
    this.authPasswordInput.set('');
    this.authVerifyEmail.set('');
    this.authVerifyCode.set('');
    this.authVerifyNotice.set(null);
    this.isAuthVerifyBusy.set(false);
    this.authService.authError.set(null);
    this.isAuthModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('auth');
    }

    this.renderGoogleButton();
  }

  closeAuthModal() {
    this.stopAuthVerifyCooldown();
    this.clearResetState();
    this.authService.clearPendingVerification();
    this.authPasswordInput.set('');
    this.authEmailInput.set('');
    this.authVerifyCode.set('');
    this.authVerifyNotice.set(null);
    this.isAuthVerifyBusy.set(false);
    this.isAuthModalOpen.set(false);
    this.navService.closeOverlay('auth');
  }

  private isAuthSubflowTab(): boolean {
    const tab = this.authModalTab();
    return tab === 'verify' || tab === 'forgot' || tab === 'reset';
  }

  private googleInitializedClientId: string | null = null;
  readonly googleScriptFailed = signal<boolean>(false);

  switchAuthTab(tab: 'login' | 'register') {
    if (this.authModalTab() === tab) return;
    this.authModalTab.set(tab);
    this.authService.authError.set(null);
    this.renderGoogleButtonSlot();
  }

  async renderGoogleButton() {
    this.googleScriptFailed.set(false);
    const backendUrl = this.libraryService.getBackendUrl();

    this.authService.fetchAuthConfig(backendUrl).then(() => {
      const updatedId = this.authService.googleClientId();
      if (updatedId && updatedId !== this.googleInitializedClientId && this.isAuthModalOpen()) {
        this.initAndRenderGoogleClient(updatedId);
      }
    }).catch(() => {});

    const clientId = this.authService.googleClientId();
    if (!clientId) return;

    await this.initAndRenderGoogleClient(clientId);
  }

  private async initAndRenderGoogleClient(clientId: string) {
    const loaded = await this.ensureGoogleScriptLoaded();
    if (!loaded || !window.google?.accounts?.id) {
      this.googleScriptFailed.set(true);
      this.cdr.markForCheck();
      return;
    }

    this.googleScriptFailed.set(false);
    try {
      if (this.googleInitializedClientId !== clientId) {
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: async (response: any) => {
            if (!response?.credential || this.isAuthSubflowTab()) return;
            const mode: 'login' | 'register' = this.authModalTab() === 'register' ? 'register' : 'login';
            const res = await this.authService.loginWithGoogle(
              this.libraryService.getBackendUrl(),
              response.credential,
              mode
            );
            if (res.ok) {
              this.closeAuthModal();
              const username = this.authService.currentUser()?.username || 'пользователь';
              this.showToast(
                res.isNewUser
                  ? `Аккаунт создан! Добро пожаловать, ${username}!`
                  : `Вход выполнен! С возвращением, ${username}!`
              );
              this.audioService.resetSessionAudio();
              await this.libraryService.onUserLoggedIn();
            } else if (mode === 'login' && res.code === 'ACCOUNT_NOT_FOUND') {
              this.authModalTab.set('register');
              this.authService.authError.set(
                this.i18n.currentLang() === 'ru'
                  ? 'Аккаунт ещё не создан — нажмите кнопку Google ниже ещё раз для регистрации.'
                  : 'No account found yet — click the Google button below to register.'
              );
              this.renderGoogleButtonSlot();
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: 'popup',
          context: 'signin',
        });
        this.googleInitializedClientId = clientId;
      }

      this.renderGoogleButtonSlot();
    } catch (err) {
      console.warn('[Recro GSI] Ошибка инициализации кнопки Google:', err);
      this.googleScriptFailed.set(true);
      this.cdr.markForCheck();
    }
  }

  private renderGoogleButtonSlot(attempt = 0) {
    setTimeout(() => {
      if (!this.isAuthModalOpen() || this.isAuthSubflowTab()) return;
      const slot = document.getElementById('google-btn-slot');
      if (!slot) {
        if (attempt < 15) this.renderGoogleButtonSlot(attempt + 1);
        return;
      }
      if (window.google?.accounts?.id) {
        slot.innerHTML = '';
        const buttonWidth = typeof window !== 'undefined' ? Math.min(320, window.innerWidth - 64) : 280;
        const isRegister = this.authModalTab() === 'register';
        window.google.accounts.id.renderButton(slot, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: isRegister ? 'signup_with' : 'signin_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: buttonWidth,
        });
      }
    }, 60);
  }

  private ensureGoogleScriptLoaded(): Promise<boolean> {
    if (typeof window === 'undefined') return Promise.resolve(false);
    if (window.google?.accounts?.id) return Promise.resolve(true);

    if (typeof document !== 'undefined' && !document.querySelector('script[src*="accounts.google.com/gsi/client"]')) {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }

    return new Promise((resolve) => {
      let attempts = 0;
      const timer = setInterval(() => {
        attempts++;
        if (window.google?.accounts?.id) {
          clearInterval(timer);
          resolve(true);
        } else if (attempts >= 80) {
          clearInterval(timer);
          resolve(false);
        }
      }, 100);
    });
  }

  async submitAuth() {
    const backendUrl = this.libraryService.getBackendUrl();

    if (this.authModalTab() === 'login') {
      const loginVal = this.authUsernameInput().trim();
      const pass = this.authPasswordInput();

      if (!loginVal || !pass) {
        this.authService.authError.set('Заполните логин/email и пароль');
        return;
      }

      if (this.authService.hasWhitespace(loginVal)) {
        this.authService.authError.set('Логин или email не должен содержать пробелы');
        return;
      }

      const res = await this.authService.login(backendUrl, loginVal, pass);
      this.authPasswordInput.set('');
      if (res.status === 'authenticated') {
        this.closeAuthModal();
        this.showToast(`Добро пожаловать, ${res.user.username || loginVal}!`);
        this.audioService.resetSessionAudio();
        await this.libraryService.onUserLoggedIn();
      } else if (res.status === 'verification_required') {
        this.enterVerificationStep(res, true);
      }
    } else if (this.authModalTab() === 'register') {
      const username = this.authUsernameInput().trim();
      const email = this.authEmailInput().trim();
      const pass = this.authPasswordInput();

      if (!username || !email || !pass) {
        this.authService.authError.set('Заполните логин, email и пароль');
        return;
      }

      if (this.authService.hasWhitespace(username)) {
        this.authService.authError.set('Имя пользователя не должно содержать пробелы');
        return;
      }

      if (!this.authService.isValidUsername(username)) {
        this.authService.authError.set('Имя пользователя должно быть от 3 до 30 символов (только латиница, цифры, _ и -)');
        return;
      }

      if (!this.authService.isValidEmail(email)) {
        this.authService.authError.set('Введите корректный email (например, name@gmail.com)');
        return;
      }

      const passErr = this.authService.getPasswordValidationError(pass, this.i18n.currentLang());
      if (passErr) {
        this.authService.authError.set(passErr);
        return;
      }

      const res = await this.authService.register(backendUrl, username, pass, email);
      this.authPasswordInput.set('');
      if (res.status === 'authenticated') {
        this.closeAuthModal();
        this.showToast(`Регистрация успешна! Добро пожаловать, ${res.user.username || username}!`);
        this.audioService.resetSessionAudio();
        await this.libraryService.onUserLoggedIn();
      } else if (res.status === 'verification_required') {
        this.enterVerificationStep(res, false);
      }
    } else if (this.authModalTab() === 'verify') {
      await this.submitVerifyCode();
    } else if (this.authModalTab() === 'forgot') {
      await this.requestPasswordResetCode();
    } else if (this.authModalTab() === 'reset') {
      await this.submitPasswordReset();
    }
  }

  private enterVerificationStep(
    res: Extract<AuthSubmitResult, { status: 'verification_required' }>,
    fromLogin: boolean
  ) {
    const email = (res.user.email || this.authEmailInput() || '').trim().toLowerCase();
    this.authModalReason.set(null);
    this.authService.authError.set(null);
    this.authVerifyEmail.set(email);
    this.authVerifyCode.set('');
    this.authVerifyNotice.set(null);
    this.isAuthVerifyBusy.set(false);
    this.authModalTab.set('verify');

    if (res.code_sent) {
      this.startAuthVerifyCooldown(res.cooldown_secs ?? 60);
      this.authVerifyNotice.set(
        this.i18n.currentLang() === 'ru'
          ? 'Код отправлен. Проверьте «Входящие» и папку «Спам».'
          : 'Code sent. Check your Inbox and Spam folder.'
      );
      if (email) {
        this.showToast(
          fromLogin
            ? `Подтвердите почту: код отправлен на ${email}`
            : `Код подтверждения отправлен на ${email}`
        );
      }
    } else if (res.retry_after_secs) {
      this.startAuthVerifyCooldown(res.retry_after_secs);
      this.authVerifyNotice.set(
        this.i18n.currentLang() === 'ru'
          ? 'Код уже был отправлен недавно. Проверьте «Входящие» и «Спам».'
          : 'A code was already sent recently. Check your Inbox and Spam folder.'
      );
    } else {
      this.authService.authError.set(
        res.email_error || 'Не удалось отправить код подтверждения. Попробуйте ещё раз.'
      );
    }
    this.cdr.markForCheck();
  }

  private startAuthVerifyCooldown(seconds: number) {
    this.stopAuthVerifyCooldown();
    const initial = Math.max(1, Math.floor(seconds));
    this.authVerifyCooldown.set(initial);
    this.authVerifyTimer = setInterval(() => {
      const next = this.authVerifyCooldown() - 1;
      if (next <= 0) {
        this.stopAuthVerifyCooldown();
      } else {
        this.authVerifyCooldown.set(next);
      }
      this.cdr.markForCheck();
    }, 1000);
  }

  private stopAuthVerifyCooldown() {
    if (this.authVerifyTimer) {
      clearInterval(this.authVerifyTimer);
      this.authVerifyTimer = null;
    }
    this.authVerifyCooldown.set(0);
  }

  onAuthVerifyCodeChange(raw: string) {
    const clean = (raw || '').replace(/\D/g, '').slice(0, 6);
    this.authVerifyCode.set(clean);
  }

  async resendAuthVerifyCode() {
    if (this.isAuthVerifyBusy() || this.authVerifyCooldown() > 0) return;
    this.authService.authError.set(null);
    this.authVerifyNotice.set(null);
    this.isAuthVerifyBusy.set(true);
    this.cdr.markForCheck();

    try {
      const res = await this.authService.sendEmailVerificationCode(
        this.libraryService.getBackendUrl()
      );
      if (res.ok) {
        if (res.status === 'already_verified') {
          this.authService.authError.set(null);
          this.authVerifyNotice.set(
            this.i18n.currentLang() === 'ru'
              ? 'Почта уже подтверждена. Введите код или войдите заново.'
              : 'Email is already verified. Sign in again.'
          );
          this.cancelPendingVerification('Почта уже подтверждена. Войдите в аккаунт.');
          return;
        }
        this.startAuthVerifyCooldown(res.cooldown_secs ?? 60);
        this.authVerifyNotice.set(
          this.i18n.currentLang() === 'ru'
            ? 'Новый код отправлен. Проверьте «Входящие» и «Спам».'
            : 'New code sent. Check your Inbox and Spam folder.'
        );
        this.showToast(`Новый код отправлен на ${this.authVerifyEmail()}`);
      } else {
        if (res.httpStatus === 401) {
          this.cancelPendingVerification('Сессия подтверждения истекла. Войдите заново.');
          return;
        }
        if (res.retry_after_secs) {
          this.startAuthVerifyCooldown(res.retry_after_secs);
        }
        this.authService.authError.set(res.error || 'Не удалось отправить код повторно');
      }
    } finally {
      this.isAuthVerifyBusy.set(false);
      this.cdr.markForCheck();
    }
  }

  async submitVerifyCode() {
    const code = this.authVerifyCode().replace(/\D/g, '').slice(0, 6);
    this.authService.authError.set(null);
    if (code.length !== 6) {
      this.authService.authError.set('Введите 6-значный код из письма');
      return;
    }

    this.isAuthVerifyBusy.set(true);
    this.cdr.markForCheck();
    try {
      const res = await this.authService.verifyEmailCode(
        code,
        this.libraryService.getBackendUrl()
      );
      if (res.ok) {
        const username = res.user?.username || this.authService.currentUser()?.username || 'пользователь';
        this.closeAuthModal();
        this.showToast(`Почта подтверждена! Добро пожаловать, ${username}!`);
        this.audioService.resetSessionAudio();
        await this.libraryService.onUserLoggedIn();
      } else if (res.httpStatus === 401) {
        this.cancelPendingVerification('Сессия подтверждения истекла. Войдите заново.');
      } else {
        this.authService.authError.set(res.error || 'Неверный код подтверждения');
      }
    } finally {
      this.isAuthVerifyBusy.set(false);
      this.cdr.markForCheck();
    }
  }

  cancelPendingVerification(errorMsg?: string) {
    this.stopAuthVerifyCooldown();
    this.authService.clearPendingVerification();
    this.authVerifyCode.set('');
    this.authVerifyNotice.set(null);
    this.isAuthVerifyBusy.set(false);
    this.authModalTab.set('login');
    this.authService.authError.set(errorMsg || null);
    this.renderGoogleButton();
    this.cdr.markForCheck();
  }

  openForgotPassword() {
    this.clearResetState();
    const loginVal = this.authUsernameInput().trim();
    if (this.authService.isValidEmail(loginVal)) {
      this.authResetEmail.set(loginVal.toLowerCase());
    }
    this.authModalReason.set(null);
    this.authService.authError.set(null);
    this.authModalTab.set('forgot');
    this.cdr.markForCheck();
  }

  private clearResetState() {
    this.stopAuthResetCooldown();
    this.authResetEmail.set('');
    this.authResetCode.set('');
    this.authResetPassword.set('');
    this.authResetPasswordConfirm.set('');
    this.authResetNotice.set(null);
    this.isAuthResetBusy.set(false);
    this.showResetPassword.set(false);
    this.showResetPasswordConfirm.set(false);
  }

  private startAuthResetCooldown(seconds: number) {
    this.stopAuthResetCooldown();
    const initial = Math.max(1, Math.floor(seconds));
    this.authResetCooldown.set(initial);
    this.authResetTimer = setInterval(() => {
      const next = this.authResetCooldown() - 1;
      if (next <= 0) {
        this.stopAuthResetCooldown();
      } else {
        this.authResetCooldown.set(next);
      }
      this.cdr.markForCheck();
    }, 1000);
  }

  private stopAuthResetCooldown() {
    if (this.authResetTimer) {
      clearInterval(this.authResetTimer);
      this.authResetTimer = null;
    }
    this.authResetCooldown.set(0);
  }

  onAuthResetCodeChange(raw: string) {
    const clean = (raw || '').replace(/\D/g, '').slice(0, 6);
    this.authResetCode.set(clean);
  }

  async requestPasswordResetCode(isResend = false) {
    if (this.isAuthResetBusy() || (isResend && this.authResetCooldown() > 0)) return;
    const email = this.authResetEmail().trim().toLowerCase();
    this.authService.authError.set(null);
    this.authResetNotice.set(null);

    if (!this.authService.isValidEmail(email)) {
      this.authService.authError.set(
        this.i18n.currentLang() === 'ru'
          ? 'Введите корректный email (например, name@gmail.com)'
          : 'Enter a valid email address (e.g., name@gmail.com)'
      );
      return;
    }

    this.isAuthResetBusy.set(true);
    this.cdr.markForCheck();
    try {
      const res = await this.authService.requestPasswordReset(
        this.libraryService.getBackendUrl(),
        email
      );
      if (res.ok) {
        this.authResetEmail.set(email);
        if (!isResend) {
          this.authResetCode.set('');
          this.authResetPassword.set('');
          this.authResetPasswordConfirm.set('');
          this.authModalTab.set('reset');
        }
        this.startAuthResetCooldown(res.cooldown_secs ?? 60);
        const notice =
          this.i18n.currentLang() === 'ru'
            ? (res.message || 'Если аккаунт с таким email существует, мы отправили 6-значный код. Проверьте «Входящие» и «Спам».')
            : 'If an account with this email exists, we sent a 6-digit code. Check Inbox and Spam.';
        this.authResetNotice.set(notice);
        this.showToast(
          this.i18n.currentLang() === 'ru'
            ? 'Если аккаунт найден, код отправлен на почту'
            : 'If the account exists, a reset code was sent'
        );
      } else {
        this.authService.authError.set(
          res.error ||
            (this.i18n.currentLang() === 'ru'
              ? 'Не удалось отправить код для сброса пароля'
              : 'Failed to send password reset code')
        );
      }
    } finally {
      this.isAuthResetBusy.set(false);
      this.cdr.markForCheck();
    }
  }

  async resendPasswordResetCode() {
    await this.requestPasswordResetCode(true);
  }

  async submitPasswordReset() {
    if (this.isAuthResetBusy()) return;
    const email = this.authResetEmail().trim().toLowerCase();
    const code = this.authResetCode().replace(/\D/g, '').slice(0, 6);
    const newPassword = this.authResetPassword();
    const confirmPassword = this.authResetPasswordConfirm();

    this.authService.authError.set(null);

    if (code.length !== 6) {
      this.authService.authError.set(
        this.i18n.currentLang() === 'ru'
          ? 'Введите 6-значный код из письма'
          : 'Enter the 6-digit code from your email'
      );
      return;
    }

    const passErr = this.authService.getPasswordValidationError(newPassword, this.i18n.currentLang());
    if (passErr) {
      this.authService.authError.set(passErr);
      return;
    }

    if (newPassword !== confirmPassword) {
      this.authService.authError.set(
        this.i18n.currentLang() === 'ru'
          ? 'Пароли не совпадают'
          : 'Passwords do not match'
      );
      return;
    }

    this.isAuthResetBusy.set(true);
    this.cdr.markForCheck();
    try {
      const res = await this.authService.confirmPasswordReset(
        this.libraryService.getBackendUrl(),
        email,
        code,
        newPassword,
        confirmPassword
      );
      if (res.ok) {
        this.clearResetState();
        this.authUsernameInput.set(email);
        this.authPasswordInput.set('');
        this.authModalTab.set('login');
        this.authService.authError.set(null);
        this.showToast(
          this.i18n.currentLang() === 'ru'
            ? 'Пароль успешно изменён. Войдите с новым паролем.'
            : 'Password updated successfully. Sign in with your new password.'
        );
        this.renderGoogleButton();
      } else {
        if (res.httpStatus === 429) {
          this.authResetCode.set('');
        }
        this.authService.authError.set(
          res.error ||
            (this.i18n.currentLang() === 'ru'
              ? 'Неверный или просроченный код сброса пароля'
              : 'Invalid or expired password reset code')
        );
      }
    } finally {
      this.isAuthResetBusy.set(false);
      this.cdr.markForCheck();
    }
  }

  cancelPasswordReset() {
    this.clearResetState();
    this.authService.authError.set(null);
    this.authModalTab.set('login');
    this.renderGoogleButton();
    this.cdr.markForCheck();
  }

  async openWrappedModal(pushHistory = true) {
    this.isLoadingWrapped.set(true);
    this.isWrappedModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('wrapped');
    }
    try {
      const stats = await this.libraryService.getWrappedStats();
      this.wrappedStats.set(stats);
    } catch {
      this.showToast(this.i18n.t('wrapped.loadError', 'Не удалось загрузить статистику'));
    } finally {
      this.isLoadingWrapped.set(false);
    }
  }

  closeWrappedModal() {
    this.isWrappedModalOpen.set(false);
    this.navService.closeOverlay('wrapped');
  }

  openProfileModal(pushHistory = true) {
    this.setView('profile', undefined, pushHistory);
  }

  closeProfileModal() {
    this.isProfileModalOpen.set(false);
    this.setView('all');
  }

  openPlaylistFromProfile(playlistId: string) {
    this.closeProfileModal();
    this.setView('playlist', playlistId);
  }

  searchArtistFromProfile(artistName: string) {
    this.closeProfileModal();
    this.openOnlineSearchWithQuery(artistName);
  }

  async openHistoryModal(pushHistory = true) {
    this.isLoadingHistory.set(true);
    this.isHistoryModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('history');
    }
    try {
      const history = await this.libraryService.getHistory();
      this.historyList.set(history);
    } catch {
      this.showToast(this.i18n.t('history.loadError', 'Не удалось загрузить историю'));
    } finally {
      this.isLoadingHistory.set(false);
    }
  }

  closeHistoryModal() {
    this.isHistoryModalOpen.set(false);
    this.navService.closeOverlay('history');
  }

  async clearListeningHistory() {
    const confirmMsg = this.i18n.currentLang() === 'ru' 
      ? 'Очистить всю историю прослушиваний?' 
      : 'Clear entire listening history?';
    if (confirm(confirmMsg)) {
      const ok = await this.libraryService.clearHistory();
      if (ok) {
        this.historyList.set([]);
        this.showToast(this.i18n.t('history.cleared', 'История прослушиваний очищена'));
      }
    }
  }

  playFromHistory(item: HistoryItem) {
    const existing = this.libraryService.tracks().find((t) => t.id === item.track_id);
    if (existing) {
      this.playTrack(existing);
    } else {
      const tempTrack: Track = {
        id: item.track_id,
        title: item.track_title,
        artist: item.track_artist,
        duration: item.duration || 0,
        audioUrl: `${this.libraryService.getBackendUrl()}/api/stream?id=${encodeURIComponent(item.track_id.replace(/^yt-/, ''))}&title=${encodeURIComponent(item.track_title)}&artist=${encodeURIComponent(item.track_artist)}`,
        coverUrl: item.cover_url,
        genre: item.track_genre || 'Music',
        format: 'mp3',
        plays: 1,
        isFavorite: false,
        addedAt: new Date(item.played_at * 1000).toISOString().split('T')[0],
      };
      this.libraryService.addTrackToLibrary(tempTrack);
      this.playTrack(tempTrack);
    }
    const playingMsg = this.i18n.currentLang() === 'ru' ? 'Воспроизведение: ' : 'Playing: ';
    this.showToast(`${playingMsg}${item.track_title}`);
  }

  formatHistoryDate(timestampSecs: number): string {
    if (!timestampSecs) return '';
    const isRu = this.i18n.currentLang() === 'ru';
    const date = new Date(timestampSecs * 1000);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return isRu ? 'Только что' : 'Just now';
    if (diffMins < 60) return isRu ? `${diffMins} мин назад` : `${diffMins}m ago`;
    
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return isRu ? `${diffHours} ч назад` : `${diffHours}h ago`;

    return date.toLocaleDateString(isRu ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  setView(view: 'all' | 'favorites' | 'uploads' | 'streams' | 'playlist' | 'offline' | 'profile' | 'search' | 'charts' | 'library', playlistId?: string, pushHistory = true) {
    this.selectedChart.set(null);
    if (this.navService.currentOverlay() === 'chart') {
      this.navService.closeOverlay('chart');
    }
    this.activeTab.set(view);
    this.libraryService.selectedView.set(view);
    if (playlistId) {
      this.libraryService.activePlaylistId.set(playlistId);
    } else {
      this.libraryService.activePlaylistId.set(null);
    }
    this.isMobilePlaylistsOpen.set(false);
    if (this.isProfileModalOpen()) {
      this.isProfileModalOpen.set(false);
    }

    if (view === 'all') {
      if (!this.homeData()) {
        this.loadHomeData();
      }
    }

    if (view === 'charts') {
      if (this.charts().length === 0) {
        this.loadCharts();
      }
    }

    if (pushHistory) {
      this.navService.setTab(view, playlistId, true);
    }
    this.mainScrollTop.set(0);
    const mainEl = this.mainScrollContainerRef()?.nativeElement;
    if (mainEl) {
      mainEl.scrollTop = 0;
    }
    this.cdr.markForCheck();
  }

  async loadHomeData() {
    if (this.isLoadingHome()) return;
    this.isLoadingHome.set(true);
    this.homeLoadError.set(false);
    try {
      const data = await this.libraryService.getHomeExplore();
      if (data) {
        this.homeData.set(data);
        this.homeLoadError.set(false);
        if (data.charts && data.charts.length > 0) {
          this.charts.set(data.charts);
        }
        this.loadHomeTopTracks();
      } else if (!this.homeData()) {
        this.homeLoadError.set(true);
      }
    } catch (e) {
      console.error('Error loading home data:', e);
      if (!this.homeData()) {
        this.homeLoadError.set(true);
      }
    } finally {
      this.isLoadingHome.set(false);
      this.cdr.markForCheck();
    }
  }

  private lastHomeFetchTime = Date.now();

  private getHomeFingerprint(d: HomeExploreData | null): string {
    if (!d) return '';
    return [
      (d.popular_tracks || []).map((t) => t.id).join(','),
      (d.popular_artists || []).map((a) => a.name).join(','),
      (d.popular_albums || []).map((a) => a.id).join(','),
      (d.charts || []).map((c) => c.id).join(','),
    ].join('|');
  }

  async refreshHomeDataSilently() {
    try {
      const data = await this.libraryService.getHomeExplore();
      if (data) {
        if (this.getHomeFingerprint(data) !== this.getHomeFingerprint(this.homeData())) {
          this.homeData.set(data);
          if (data.charts && data.charts.length > 0) {
            this.charts.set(data.charts);
          }
          this.cdr.markForCheck();
        }
        this.lastHomeFetchTime = Date.now();
      }
    } catch {
    }
  }

  @HostListener('window:online')
  onWindowOnline() {
    if (!this.homeData() && !this.isLoadingHome()) {
      this.loadHomeData();
    }
  }

  @HostListener('document:visibilitychange')
  onDocumentVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      const now = Date.now();
      if (now - this.lastHomeFetchTime > 15 * 60 * 1000) {
        this.refreshHomeDataSilently();
      }
    }
  }

  readonly popularTracksRef = viewChild<ElementRef<HTMLDivElement>>('popularTracksTrack');

  scrollPopularTracks(direction: 'left' | 'right') {
    const el = this.popularTracksRef()?.nativeElement;
    if (!el) return;
    const step = Math.max(320, el.clientWidth * 0.7);
    el.scrollBy({
      left: direction === 'left' ? -step : step,
      behavior: 'smooth',
    });
  }

  onPopularTracksWheel(event: WheelEvent) {
    const el = this.popularTracksRef()?.nativeElement;
    if (!el) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      el.scrollLeft += event.deltaY;
      event.preventDefault();
    }
  }

  private isLoadingHomeTopTracks = false;

  async loadHomeTopTracks() {
    if (this.isLoadingHomeTopTracks) return;
    if (this.homeRuTopTracks().length > 0 && this.homeGlobalTopTracks().length > 0) return;
    this.isLoadingHomeTopTracks = true;
    try {
      const [ruDetail, globalDetail, viralDetail, editorsDetail] = await Promise.all([
        this.libraryService.getChartDetail('ru-top').catch(() => null),
        this.libraryService.getChartDetail('global-top').catch(() => null),
        this.libraryService.getChartDetail('viral-trends').catch(() => null),
        this.libraryService.getChartDetail('global-editors').catch(() => null),
      ]);
      if (ruDetail?.tracks?.length) {
        this.homeRuTopTracks.set(ruDetail.tracks.slice(0, 20));
      }
      if (globalDetail?.tracks?.length) {
        this.homeGlobalTopTracks.set(globalDetail.tracks.slice(0, 20));
      }
      if (viralDetail?.tracks?.length) {
        this.homeViralTopTracks.set(viralDetail.tracks.slice(0, 16));
      }
      if (editorsDetail?.tracks?.length) {
        this.homeEditorsTopTracks.set(editorsDetail.tracks.slice(0, 16));
      }
      this.cdr.markForCheck();
    } catch {
    } finally {
      this.isLoadingHomeTopTracks = false;
    }
  }

  playTrackFromList(track: Track, list: Track[], index: number) {
    this.audioService.playTrack(track, list, false, index);
    this.showToast(`Воспроизведение: ${track.title}`);
  }

  playPopularTrack(track: Track, index: number) {
    const tracks = this.homeData()?.popular_tracks || [];
    this.audioService.playTrack(track, tracks, false, index);
    this.showToast(`Воспроизведение: ${track.title}`);
  }

  playAllPopularTracks() {
    const tracks = this.homeData()?.popular_tracks || [];
    if (tracks.length === 0) return;
    const startIdx = this.audioService.isShuffle() ? Math.floor(Math.random() * tracks.length) : 0;
    this.audioService.playTrack(tracks[startIdx], tracks, false, startIdx);
    this.showToast('Воспроизведение: Популярные песни');
  }

  toggleHomeTrackLibrary(track: Track) {
    const wasInLib = this.libraryService.isTrackInLibrary(track.id);
    this.libraryService.toggleTrackInLibrary(track);
    if (wasInLib) {
      this.showToast(`Трек "${track.title}" удален из медиатеки`);
    } else {
      this.showToast(`Трек "${track.title}" добавлен в медиатеку`);
    }
  }

  selectArtist(artist: ChartArtist) {
    this.openOnlineSearchWithQuery(artist.name);
  }

  selectAlbum(album: ReleaseItem) {
    this.openOnlineSearchWithQuery(`${album.title} ${album.artist}`);
  }

  async loadCharts() {
    this.isLoadingCharts.set(true);
    try {
      const res = await this.libraryService.getCharts();
      this.charts.set(res);
    } finally {
      this.isLoadingCharts.set(false);
      this.cdr.markForCheck();
    }
  }

  async openChart(chartId: string, pushHistory = true) {
    this.isLoadingChartDetail.set(true);
    this.selectedChart.set(null);
    if (pushHistory) {
      this.navService.pushOverlay('chart');
    }
    try {
      const detail = await this.libraryService.getChartDetail(chartId);
      this.selectedChart.set(detail);
    } finally {
      this.isLoadingChartDetail.set(false);
      this.cdr.markForCheck();
    }
  }

  backToChartsList() {
    this.selectedChart.set(null);
    if (this.navService.currentOverlay() === 'chart') {
      this.navService.closeOverlay('chart');
    }
    this.cdr.markForCheck();
  }

  playAllFromChart(chart: ChartDetail) {
    if (!chart || !chart.tracks || chart.tracks.length === 0) return;
    const startIdx = this.audioService.isShuffle() ? Math.floor(Math.random() * chart.tracks.length) : 0;
    this.audioService.playTrack(chart.tracks[startIdx], chart.tracks, false, startIdx);
    this.showToast(`Воспроизведение: ${chart.title}`);
  }

  playChartTrack(track: Track, chart: ChartDetail, index: number) {
    this.audioService.playTrack(track, chart.tracks, false, index);
    this.showToast(`Воспроизведение: ${track.title}`);
  }

  isChartTrackPlaying(track: Track): boolean {
    const cur = this.audioService.currentTrack();
    return !!cur && cur.id === track.id && this.audioService.isPlaying();
  }

  expandMobilePlayer() {
    this.isMobilePlayerMenuOpen.set(false);
    this.isMobilePlayerExpanded.set(true);
    this.navService.pushOverlay('player');
  }

  collapseMobilePlayer() {
    this.isMobilePlayerMenuOpen.set(false);
    this.isMobilePlayerExpanded.set(false);
    this.navService.closeOverlay('player');
  }

  setMobileHomeSegment(segment: 'music' | 'all' | 'radio') {
    this.isTopAvatarMenuOpen.set(false);
    this.isMobilePlayerMenuOpen.set(false);
    if (this.isMobilePlayerExpanded()) {
      this.isMobilePlayerExpanded.set(false);
    }
    if (this.lyricsService.isLyricsOpen()) {
      this.lyricsService.closeLyrics(false);
    }
    if (this.audioService.isVisualizerOpen()) {
      this.audioService.closeVisualizer(false);
    }
    if (this.isQueueDrawerOpen()) {
      this.isQueueDrawerOpen.set(false);
    }
    this.mobileHomeSegment.set(segment);
    this.selectedChart.set(null);
    this.navService.resetToTab('all');
    if (this.activeTab() !== 'all') {
      this.setView('all', undefined, false);
    } else {
      if (this.isProfileModalOpen()) {
        this.isProfileModalOpen.set(false);
      }
      if (segment !== 'radio' && !this.homeData()) {
        this.loadHomeData();
      }
      const mainEl = this.mainScrollContainerRef()?.nativeElement;
      if (mainEl) mainEl.scrollTop = 0;
      this.cdr.markForCheck();
    }
  }

  onMobileAvatarClick(event?: Event) {
    event?.stopPropagation();
    if (this.authService.isAuthenticated()) {
      this.isTopAvatarMenuOpen.update((v) => !v);
    } else {
      this.isTopAvatarMenuOpen.set(false);
      this.openAuthModal();
    }
  }

  closeTopAvatarMenu() {
    this.isTopAvatarMenuOpen.set(false);
  }

  @HostListener('document:click', ['$event'])
  onTopAvatarMenuOutsideClick(event: MouseEvent) {
    if (!this.isTopAvatarMenuOpen()) return;
    const target = event.target as HTMLElement | null;
    if (target && !target.closest('.m-topbar-avatar-wrap')) {
      this.closeTopAvatarMenu();
    }
  }

  handleTopMenuProfile() {
    this.closeTopAvatarMenu();
    this.openProfileModal();
  }

  handleTopMenuHistory() {
    this.closeTopAvatarMenu();
    this.openHistoryModal();
  }

  handleTopMenuImport() {
    this.closeTopAvatarMenu();
    this.isImportModalOpen.set(true);
  }

  handleTopMenuDownload() {
    this.closeTopAvatarMenu();
    this.installPwa();
  }

  handleTopMenuLogout() {
    this.closeTopAvatarMenu();
    this.audioService.resetSessionAudio();
    this.authService.logout();
    this.libraryService.onUserLoggedOut();
  }

  onMobileQuickTileClick(tile: { type: 'favorites' | 'playlist' | 'track'; id: string; track?: Track }) {
    if (tile.type === 'favorites') {
      this.setView('favorites');
    } else if (tile.type === 'playlist') {
      this.setView('playlist', tile.id);
    } else if (tile.track) {
      this.playPopularTrack(tile.track, 0);
    }
  }

  searchRecommendedTag(tag: string) {
    this.libraryService.searchQuery.set(tag);
    this.triggerOnlineSearch();
  }

  async downloadCurrentTrackMp3() {
    const cur = this.audioService.currentTrack();
    if (!cur || cur.isLiveStream) return;
    const rawUrl = this.audioService.formatStreamUrl(cur);
    if (!rawUrl) return;
    const safeName = `${cur.artist || 'Track'} - ${cur.title || 'audio'}`
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() + '.mp3';
    this.showToast(this.i18n.currentLang() === 'ru' ? 'Скачивание MP3...' : 'Downloading MP3...');
    try {
      const resp = await fetch(rawUrl, { mode: 'cors' });
      if (resp.ok) {
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = safeName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
        return;
      }
    } catch {}
    const a = document.createElement('a');
    a.href = rawUrl;
    a.download = safeName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  openQueueDrawer() {
    this.isQueueDrawerOpen.set(true);
    this.navService.pushOverlay('queue');
  }

  closeQueueDrawer() {
    this.isQueueDrawerOpen.set(false);
    this.navService.closeOverlay('queue');
  }

  toggleQueueDrawer() {
    if (this.isQueueDrawerOpen()) {
      this.closeQueueDrawer();
    } else {
      this.openQueueDrawer();
    }
  }

  openMobilePlaylists() {
    this.isMobilePlaylistsOpen.set(true);
    this.navService.pushOverlay('playlists');
  }

  closeMobilePlaylists() {
    this.isMobilePlaylistsOpen.set(false);
    this.navService.closeOverlay('playlists');
  }

  selectGenre(genre: string) {
    this.libraryService.selectedGenre.set(genre);
  }

  playTrack(track: Track) {
    if (this.isDraggingTrack()) {
      return;
    }
    if (this.audioService.currentTrack()?.id === track.id) {
      this.audioService.togglePlay();
      return;
    }
    this.audioService.playTrack(track, this.libraryService.filteredTracks());
  }

  toggleFavorite(track: Track, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.requireAuth('добавлять в избранное')) return;
    const isNowFav = this.libraryService.toggleFavorite(track.id, track);
    this.audioService.updateTrackFavoriteStatus(track.id, isNowFav, track);
    if (isNowFav) {
      this.recService.recordTrackLike(track);
      this.showToast('Добавлено в избранное');
    } else {
      this.showToast('Удалено из избранного');
    }
  }

  addToQueue(track: Track, event?: Event) {
    if (event) event.stopPropagation();
    this.audioService.addToQueue(track);
    this.showToast('Добавлено в очередь');
  }

  openAddToPlaylistModal(track: Track, event?: Event, pushHistory = true) {
    if (event) event.stopPropagation();
    if (!this.requireAuth('управлять плейлистами')) return;
    this.targetTrackForPlaylist.set(track);
    this.isAddToPlaylistModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('playlist-add');
    }
  }

  closeAddToPlaylistModal() {
    this.isAddToPlaylistModalOpen.set(false);
    this.navService.closeOverlay('playlist-add');
  }

  toggleTrackInPlaylistFromModal(playlist: Playlist) {
    const track = this.targetTrackForPlaylist();
    if (!track) return;
    this.libraryService.addTrackToLibrary({ ...track, playlistOnly: false });
    const isAdded = this.libraryService.toggleTrackInPlaylist(playlist.id, track.id);
    this.showToast(
      isAdded
        ? `Трек добавлен в "${playlist.title}"`
        : `Трек убран из "${playlist.title}"`
    );
  }

  deleteTrack(track: Track, event?: Event) {
    if (event) event.stopPropagation();

    if (this.activeTab() === 'playlist' && this.currentPlaylist()) {
      const pl = this.currentPlaylist()!;
      this.libraryService.removeTrackFromPlaylist(pl.id, track.id);
      this.showToast(`Трек убран из плейлиста "${pl.title}"`);
    } else {
      if (this.audioService.currentTrack()?.id === track.id) {
        this.audioService.stopPlayback();
      }
      this.libraryService.deleteTrack(track.id);
      this.showToast(`Трек "${track.title}" удален`);
    }
  }

  async refreshLibrary() {
    this.isRefreshingLibrary.set(true);
    try {
      await this.libraryService.syncWithBackendOnStartup();
      this.showToast('Медиатека обновлена');
    } catch {
      this.showToast('Не удалось обновить медиатеку');
    } finally {
      this.isRefreshingLibrary.set(false);
    }
  }

  clearAllLibraryTracks() {
    if (confirm('Вы действительно хотите удалить все треки из медиатеки?')) {
      this.libraryService.clearAllTracks();
      this.showToast('Медиатека очищена');
    }
  }

  async toggleOfflineTrack(track: Track, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.requireAuth('сохранять оффлайн')) return;
    if (track.isLiveStream) {
      this.showToast('Прямой эфир нельзя сохранить оффлайн');
      return;
    }

    if (this.offlineService.isTrackOffline(track.id)) {
      await this.offlineService.removeTrackOffline(track.id);
      this.libraryService.updateTrackOfflineStatus(track.id, false);
      this.showToast('Трек удалён из оффлайн-хранилища');
    } else {
      this.showToast('Загрузка трека в кэш...');
      const ok = await this.offlineService.saveTrackOffline(track);
      if (ok) {
        this.libraryService.addTrackToLibrary(track);
        this.libraryService.updateTrackOfflineStatus(track.id, true);
        this.showToast('Трек сохранён для оффлайн-прослушивания!');
      } else {
        this.showToast('Ошибка при загрузке трека');
      }
    }
  }

  async toggleSmartMix(mood: MixMood = this.recService.currentMood()) {
    const isCurrentlyActive = this.recService.isMixActive();
    const currentMood = this.recService.currentMood();

    if (isCurrentlyActive && currentMood === mood) {
      this.audioService.togglePlay();
      return;
    }

    if (isCurrentlyActive && currentMood !== mood) {
      this.audioService.setMixMood(mood);
      const moodNames: Record<MixMood, string> = {
        all: 'Все стили',
        energetic: 'Бодрый вайб',
        chill: 'Спокойный чилл',
        favorites: 'Только любимое',
      };
      this.showToast(`Режим волны: ${moodNames[mood]}`);
      return;
    }

    this.showToast('Запуск Моей Волны...');
    const ok = await this.audioService.startSmartMix(mood);
    if (!ok) {
      if (this.isPhoneScreen()) {
        this.showToast(this.i18n.currentLang() === 'ru' ? 'Не удалось запустить Мою Волну' : 'Could not start My Wave');
      } else {
        this.isQuickStartMixModalOpen.set(true);
      }
    }
  }

  async selectQuickStartVibe(vibe: 'phonk' | 'hiphop' | 'rock' | 'lofi' | 'pop' | 'indie') {
    this.recService.setQuickStartVibe(vibe);
    this.isQuickStartMixModalOpen.set(false);
    this.showToast('Подбираем треки под выбранный стиль...');
    const ok = await this.audioService.startSmartMix('all');
    if (ok) {
      this.showToast('Волна запущена!');
    }
  }

  openMixSettings(pushHistory = true) {
    if (this.isPhoneScreen()) return;
    if (!this.requireAuth('настраивать персональную Мою Волну')) return;
    this.isMixSettingsModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('mix-settings');
    }
  }

  closeMixSettings() {
    this.isMixSettingsModalOpen.set(false);
    this.navService.closeOverlay('mix-settings');
  }

  updateMixMood(mood: MixMood) {
    this.libraryService.setMixConfig({ mood });
    if (this.recService.isMixActive()) {
      this.audioService.setMixMood(mood);
    }
  }

  updateMixSource(source: MixSource) {
    this.libraryService.setMixConfig({ source });
    if (this.recService.isMixActive()) {
      this.audioService.applyMixFilterChange();
    }
  }

  updateMixLanguage(language: MixLanguage) {
    this.libraryService.setMixConfig({ language });
    if (this.recService.isMixActive()) {
      this.audioService.applyMixFilterChange();
    }
  }

  resetMixConfig() {
    this.libraryService.setMixConfig(DEFAULT_MIX_CONFIG);
    if (this.recService.isMixActive()) {
      this.audioService.applyMixFilterChange();
    }
    this.showToast('Параметры волны сброшены по умолчанию');
  }

  dislikeTrack(track: Track, event?: Event) {
    if (event) event.stopPropagation();
    if (!this.requireAuth('обучать персональные рекомендации')) return;
    if (!track) return;
    this.audioService.dislikeTrack(track);
    this.showToast(`Трек "${track.title}" скрыт и не будет звучать`);
  }

  dislikeCurrentTrack() {
    if (!this.requireAuth('обучать персональные рекомендации')) return;
    const cur = this.audioService.currentTrack();
    if (!cur) return;
    this.audioService.dislikeCurrentTrack();
    this.showToast(`Трек "${cur.title}" скрыт и не будет звучать`);
  }

  async triggerOnlineSearch() {
    const q = (this.libraryService.searchQuery() || this.modalSearchInput()).trim();
    if (!q) return;
    this.modalSearchInput.set(q);
    this.libraryService.searchQuery.set(q);
    this.setView('search');
    await this.libraryService.searchOnline(q);
  }

  openOnlineSearchWithQuery(query: string) {
    if (query.startsWith('http://') || query.startsWith('https://')) {
      this.youtubeUrlInput.set(query);
      this.openAddModalGuarded('youtube');
      this.extractYouTubeUrl();
      return;
    }
    this.modalSearchInput.set(query);
    this.libraryService.searchQuery.set(query);
    this.setView('search');
    this.triggerOnlineSearch();
  }

  playOnlineTrack(track: Track) {
    const results = this.libraryService.onlineSearchResults();
    const queue = results && results.length > 0 ? results : [track];
    const idx = queue.findIndex((t) => t.id === track.id);
    this.audioService.playTrack(track, queue, false, idx >= 0 ? idx : 0);
    this.showToast(`Воспроизведение: ${track.title}`);
  }

  addOnlineTrackToLib(track: Track) {
    this.libraryService.addTrackToLibrary(track);
    this.showToast(`Трек "${track.title}" добавлен в медиатеку`);
  }

  async extractYouTubeUrl() {
    const url = this.youtubeUrlInput().trim();
    if (!url) return;

    this.isExtractingUrl.set(true);
    this.extractError.set(null);
    this.extractedResult.set(null);

    try {
      const res = await this.libraryService.extractFromUrl(url);
      if ((!res.tracks || res.tracks.length === 0) && !res.mainVideo) {
        this.extractError.set('Не удалось извлечь аудио по этой ссылке. Проверьте URL.');
      } else {
        this.extractedResult.set(res);
        if (res.mainVideo && (res.isRadioMix || res.mainVideo.duration > 600 || res.tracks.length <= 1)) {
          this.extractMode.set('single');
        } else {
          this.extractMode.set('playlist');
        }
        this.selectedExtractedTrackIds.set(new Set(res.tracks.map((t) => t.id)));
      }
    } catch {
      this.extractError.set('Ошибка соединения с бэкендом. Убедитесь, что бэкенд запущен.');
    } finally {
      this.isExtractingUrl.set(false);
    }
  }

  addExtractedSingleTrack(playNow = true) {
    const data = this.extractedResult();
    const track = data?.mainVideo || data?.tracks[0];
    if (!track) return;

    this.libraryService.addTrackToLibrary(track);
    if (playNow) {
      this.audioService.playTrack(track, this.libraryService.tracks());
      this.showToast(`Воспроизведение: ${track.title}`);
    } else {
      this.showToast(`Трек «${track.title}» добавлен в медиатеку`);
    }

    this.closeAddModal();
    this.youtubeUrlInput.set('');
    this.extractedResult.set(null);
  }

  toggleSelectExtractedTrack(trackId: string) {
    this.selectedExtractedTrackIds.update((set) => {
      const next = new Set(set);
      if (next.has(trackId)) {
        next.delete(trackId);
      } else {
        next.add(trackId);
      }
      return next;
    });
  }

  toggleSelectAllExtractedTracks() {
    const data = this.extractedResult();
    if (!data) return;
    const allIds = data.tracks.map((t) => t.id);
    const current = this.selectedExtractedTrackIds();
    if (current.size === allIds.length) {
      this.selectedExtractedTrackIds.set(new Set());
    } else {
      this.selectedExtractedTrackIds.set(new Set(allIds));
    }
  }

  importAllExtractedTracks(onlySelected = false) {
    if (!this.requireAuth('импортировать плейлист')) return;
    const data = this.extractedResult();
    if (!data || data.tracks.length === 0) return;

    let tracksToImport = data.tracks;
    if (onlySelected) {
      const selected = this.selectedExtractedTrackIds();
      tracksToImport = data.tracks.filter((t) => selected.has(t.id));
    }

    if (tracksToImport.length === 0) {
      this.showToast('Выберите хотя бы один трек для импорта');
      return;
    }

    const title = data.playlistTitle || data.mainVideo?.title || 'YouTube Плейлист';
    const createdPl = this.libraryService.importPlaylist(title, tracksToImport);
    this.showToast(`Создан плейлист "${title}" (${tracksToImport.length} треков)`);
    this.closeAddModal();
    this.youtubeUrlInput.set('');
    this.extractedResult.set(null);
    this.setView('playlist', createdPl.id);
  }

  addExtractedTracksToLibraryOnly() {
    const data = this.extractedResult();
    if (!data || data.tracks.length === 0) return;

    const selected = this.selectedExtractedTrackIds();
    const tracksToAdd = selected.size > 0 ? data.tracks.filter((t) => selected.has(t.id)) : data.tracks;

    this.libraryService.addMultipleTracks(tracksToAdd);
    this.showToast(`Добавлено ${tracksToAdd.length} треков в медиатеку`);
    this.closeAddModal();
    this.youtubeUrlInput.set('');
    this.extractedResult.set(null);
  }

  playExtractedTrackNow(track: Track) {
    this.libraryService.addTrackToLibrary(track);
    this.audioService.playTrack(track, this.libraryService.tracks());
    this.showToast(`Воспроизведение: ${track.title}`);
  }

  async searchRadio() {
    const q = this.radioSearchInput().trim();
    if (!q) {
      this.radioSearchResults.set([]);
      return;
    }

    this.isSearchingRadio.set(true);
    try {
      const results = await this.libraryService.searchRadioBrowser(q);
      this.radioSearchResults.set(results);
    } catch {
      this.radioSearchResults.set([]);
    } finally {
      this.isSearchingRadio.set(false);
    }
  }

  playRadioStation(station: RadioStation) {
    const track = this.libraryService.createTrackFromStation(station);
    this.audioService.playTrack(track, [track]);
    this.showToast(`Радио: ${station.name}`);
  }

  addRadioStationToMyList(station: RadioStation) {
    if (!this.requireAuth('сохранять станции')) return;
    this.libraryService.addRadioStation({
      name: station.name,
      streamUrl: station.streamUrl,
      genre: station.genre,
      country: station.country,
      bitrate: station.bitrate,
    });
    this.showToast(`Станция "${station.name}" сохранена`);
  }

  deleteRadioStation(stationId: string) {
    if (!this.requireAuth('управлять радиостанциями')) return;
    this.libraryService.removeRadioStation(stationId);
    this.showToast('Радиостанция удалена');
  }

  resetRadioStations() {
    if (!this.requireAuth('управлять радиостанциями')) return;
    this.libraryService.resetDefaultStations();
    this.showToast('Список радиостанций сброшен по умолчанию');
  }

  saveCustomStationFromModal(payload: { name: string; url: string }) {
    if (!this.requireAuth('управлять радиостанциями')) return;
    const name = payload.name.trim();
    const url = payload.url.trim();
    if (!url) return;

    this.libraryService.addRadioStation({
      name: name || 'Мое радио',
      streamUrl: url,
      genre: this.newStationGenre().trim() || 'Custom',
    });

    this.isAddStationModalOpen.set(false);
    this.newStationName.set('');
    this.newStationUrl.set('');
    this.showToast(`Станция "${name || 'Мое радио'}" добавлена`);
  }

  saveCustomStation() {
    this.saveCustomStationFromModal({
      name: this.newStationName(),
      url: this.newStationUrl(),
    });
  }

  openCreatePlaylistModal(pushHistory = true) {
    if (!this.requireAuth('создавать плейлисты')) return;
    this.playlistTitleInput.set('');
    this.playlistDescInput.set('');
    this.playlistCoverInput.set('');
    this.isPlaylistModalOpen.set(true);
    if (pushHistory) {
      this.navService.pushOverlay('playlist-new');
    }
  }

  closeCreatePlaylistModal() {
    this.isPlaylistModalOpen.set(false);
    this.playlistCoverInput.set('');
    this.navService.closeOverlay('playlist-new');
  }

  readonly playlistCoverPresets: PlaylistCoverPreset[] = PLAYLIST_COVER_PRESETS;

  selectPlaylistCoverPreset(preset: PlaylistCoverPreset) {
    this.playlistCoverInput.set(preset.url);
  }

  async onPlaylistCoverSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      try {
        const dataUrl = await this.libraryService.resizeImageFile(file, 500, 0.85);
        this.playlistCoverInput.set(dataUrl);
      } catch {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            this.playlistCoverInput.set(reader.result);
          }
        };
        reader.readAsDataURL(file);
      }
    }
  }

  async onExistingPlaylistCoverUpload(pl: Playlist, event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      try {
        const dataUrl = await this.libraryService.resizeImageFile(file, 500, 0.85);
        this.libraryService.updatePlaylistCover(pl.id, dataUrl);
        this.showToast('Обложка плейлиста обновлена');
      } catch {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            this.libraryService.updatePlaylistCover(pl.id, reader.result);
            this.showToast('Обложка плейлиста обновлена');
          }
        };
        reader.readAsDataURL(file);
      }
    }
  }

  submitCreatePlaylist() {
    if (!this.requireAuth('создавать плейлисты')) return;
    const title = this.playlistTitleInput().trim();
    if (!title) return;

    const desc = this.playlistDescInput().trim();
    const cover = this.playlistCoverInput().trim() || undefined;
    const pl = this.libraryService.createPlaylist(title, desc, cover);
    this.closeCreatePlaylistModal();
    this.showToast(`Плейлист "${pl.title}" создан`);
    this.setView('playlist', pl.id);
  }

  deleteCurrentPlaylist() {
    if (!this.requireAuth('управлять плейлистами')) return;
    const pl = this.currentPlaylist();
    if (!pl) return;
    this.deletePlaylistById({ id: pl.id, title: pl.title });
  }

  deletePlaylistById(target: { id: string; title: string }) {
    if (!this.requireAuth('управлять плейлистами')) return;
    const msg =
      this.i18n.currentLang() === 'ru'
        ? `Удалить плейлист «${target.title}»?`
        : `Delete playlist "${target.title}"?`;
    if (typeof window !== 'undefined' && !window.confirm(msg)) return;
    this.libraryService.deletePlaylist(target.id);
    if (this.activeTab() === 'playlist' && this.libraryService.activePlaylistId() === target.id) {
      this.setView('library');
    }
    this.showToast(
      this.i18n.currentLang() === 'ru'
        ? `Плейлист «${target.title}» удален`
        : `Playlist "${target.title}" deleted`
    );
  }

  readonly draggedTrackId = signal<string | null>(null);
  readonly dragOverTrackId = signal<string | null>(null);
  readonly dragOverPosition = signal<'top' | 'bottom' | null>(null);
  readonly isDraggingTrack = signal<boolean>(false);

  onTrackDragStart(event: DragEvent, trackId: string) {
    if (this.activeTab() !== 'playlist') return;
    this.draggedTrackId.set(trackId);
    this.isDraggingTrack.set(true);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', trackId);
    }
  }

  onTrackDragOver(event: DragEvent, trackId: string) {
    if (this.activeTab() !== 'playlist') return;
    const fromId = this.draggedTrackId();
    if (!fromId || fromId === trackId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    const target = event.currentTarget as HTMLElement | null;
    if (target) {
      const rect = target.getBoundingClientRect();
      const relY = event.clientY - rect.top;
      const isTopHalf = relY < rect.height / 2;
      this.dragOverTrackId.set(trackId);
      this.dragOverPosition.set(isTopHalf ? 'top' : 'bottom');
    }
  }

  onTrackDragLeave(event: DragEvent, trackId: string) {
    if (this.dragOverTrackId() === trackId) {
      this.dragOverTrackId.set(null);
      this.dragOverPosition.set(null);
    }
  }

  onTrackDrop(event: DragEvent, dropTrackId: string) {
    if (this.activeTab() !== 'playlist') return;
    event.preventDefault();
    event.stopPropagation();
    const fromId = this.draggedTrackId();
    const currentPl = this.currentPlaylist();
    if (fromId && currentPl && fromId !== dropTrackId) {
      const position = this.dragOverPosition() === 'bottom' ? 'after' : 'before';
      this.libraryService.reorderTracksInPlaylist(currentPl.id, fromId, dropTrackId, position);
    }
    this.onTrackDragEnd();
  }

  onTrackDragEnd() {
    this.draggedTrackId.set(null);
    this.dragOverTrackId.set(null);
    this.dragOverPosition.set(null);
    const dragTimer = setTimeout(() => {
      this.isDraggingTrack.set(false);
    }, 80);
    this.pendingTimeouts.push(dragTimer);
  }

  toggleTrackInPlaylist(playlist: Playlist, track: Track) {
    const isAdded = this.libraryService.toggleTrackInPlaylist(playlist.id, track.id);
    this.showToast(
      isAdded
        ? `Трек добавлен в "${playlist.title}"`
        : `Трек убран из "${playlist.title}"`
    );
    this.activePlaylistPickerTrackId.set(null);
  }

  async submitUrlTrack() {
    const url = this.inputUrl().trim();
    const title = this.inputTitle().trim();
    const artist = this.inputArtist().trim();

    if (!url && !title) return;

    this.isUrlValidating.set(true);
    try {
      let track: Track;
      if (!url && title) {
        track = {
          id: 'manual-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
          title,
          artist: artist || 'Разные исполнители',
          album: 'Recro Music',
          duration: 0,
          audioUrl: `/api/stream?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
          genre: this.inputGenre() || 'Music',
          format: 'mp3',
          bitrate: '192 kbps',
          plays: 0,
          isFavorite: false,
          addedAt: new Date().toISOString().split('T')[0],
        };
        this.libraryService.addTrackToLibrary(track);
      } else {
        track = await this.libraryService.addStreamTrack(
          url,
          title || undefined,
          artist || undefined,
          this.inputGenre() || undefined,
          this.isLiveStreamCheckbox()
        );
      }

      this.showToast(`Трек "${track.title}" добавлен`);
      this.closeAddModal();
      this.inputUrl.set('');
      this.inputTitle.set('');
      this.inputArtist.set('');

      this.audioService.playTrack(track, this.libraryService.tracks());
      this.offlineService.saveTrackOffline(track);
    } catch {
      this.showToast('Ошибка при добавлении трека');
    } finally {
      this.isUrlValidating.set(false);
    }
  }

  addManualFromSearch() {
    const q = this.modalSearchInput().trim();
    if (!q) return;

    let title = q;
    let artist = 'Разные исполнители';
    if (q.includes(' - ')) {
      const parts = q.split(' - ');
      artist = parts[0].trim();
      title = parts.slice(1).join(' - ').trim();
    }

    const track: Track = {
      id: 'manual-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      title,
      artist,
      album: 'Recro Music',
      duration: 0,
      audioUrl: `/api/stream?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
      genre: 'Music',
      format: 'mp3',
      bitrate: '192 kbps',
      plays: 0,
      isFavorite: false,
      addedAt: new Date().toISOString().split('T')[0],
    };

    this.libraryService.addTrackToLibrary(track);
    this.audioService.playTrack(track, this.libraryService.tracks());
    this.offlineService.saveTrackOffline(track);
    this.showToast(`Трек "${track.title}" добавлен в медиатеку`);
    this.closeAddModal();
    this.modalSearchInput.set('');
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.prepareUpload(input.files[0]);
    }
  }

  onDragOver(e: DragEvent) {
    e.preventDefault();
    this.isDragging.set(true);
  }

  onDragLeave(e: DragEvent) {
    e.preventDefault();
    this.isDragging.set(false);
  }

  onDrop(e: DragEvent) {
    e.preventDefault();
    this.isDragging.set(false);
    if (e.dataTransfer && e.dataTransfer.files.length > 0) {
      this.prepareUpload(e.dataTransfer.files[0]);
    }
  }

  private prepareUpload(file: File) {
    this.uploadFile.set(file);
    this.uploadFileName.set(file.name);
    const cleanName = file.name.replace(/\.[^/.]+$/, '');
    if (cleanName.includes(' - ')) {
      const parts = cleanName.split(' - ');
      this.uploadArtist.set(parts[0].trim());
      this.uploadTitle.set(parts.slice(1).join(' - ').trim());
    } else {
      this.uploadTitle.set(cleanName);
      this.uploadArtist.set('Локальный файл');
    }
  }

  async submitUpload() {
    const file = this.uploadFile();
    if (!file) return;

    try {
      const track = await this.libraryService.addUploadedFile(
        file,
        this.uploadTitle() || undefined,
        this.uploadArtist() || undefined,
        this.uploadGenre() || undefined
      );

      this.showToast(`Файл "${track.title}" добавлен`);
      this.closeAddModal();
      this.uploadFile.set(null);
      this.uploadFileName.set('');

      this.audioService.playTrack(track, this.libraryService.tracks());
    } catch (err) {
      console.error('[App] Upload failed:', err);
      this.showToast('Не удалось загрузить аудиофайл');
    }
  }

  exportLibrary() {
    if (!this.requireAuth('экспортировать медиатеку')) return;
    this.libraryService.exportLibrary();
    this.showToast('Медиатека экспортирована в файл');
  }

  onBackupFileSelected(event: Event) {
    if (!this.requireAuth('импортировать бэкап')) return;
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      const file = input.files[0];
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const res = this.libraryService.importLibrary(reader.result as string);
          this.showToast(
            `Импортировано: ${res.tracksCount} треков, ${res.playlistsCount} плейлистов, ${res.stationsCount} радио`
          );
        } catch {
          this.showToast('Ошибка импорта: некорректный файл бэкапа');
        }
      };
      reader.readAsText(file);
      input.value = '';
    }
  }
}
