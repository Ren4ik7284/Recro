import { Component, ChangeDetectionStrategy, inject, signal, computed, input, output, ElementRef, ViewChild, effect, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { LibraryService } from '../../services/library.service';
import { AudioService } from '../../services/audio.service';
import { NavigationService } from '../../services/navigation.service';
import { ProfileStatsService, BadgeItem } from '../../services/profile-stats.service';
import { PwaService } from '../../services/pwa.service';
import { ThemeService } from '../../services/theme.service';
import { I18nService } from '../../services/i18n.service';
import { Playlist } from '../../models/track.model';
import { 
  AVATAR_PRESETS, 
  BANNER_PRESETS, 
  AVATAR_FRAMES, 
  VIBE_PRESETS, 
  PLAYLIST_COVER_PRESETS,
  AvatarPreset, 
  BannerPreset, 
  AvatarFrame,
  PlaylistCoverPreset
} from './profile-presets';

export interface ReleaseItem {
  id: string;
  title: string;
  artist: string;
  cover_url?: string;
  track_count?: number;
  release_date?: string;
  is_playlist: boolean;
}

export interface ColoredTag {
  text: string;
  color: string;
}

export interface ProfileArtist {
  name: string;
  plays: number;
  coverUrl?: string;
  rank?: number;
  monthlyListeners?: string;
  dailyDiff?: string;
  peak?: string;
  spotifyId?: string;
}

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './profile.component.html',
  styleUrls: ['./profile.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfileComponent {
  readonly authService = inject(AuthService);
  readonly libraryService = inject(LibraryService);
  readonly audioService = inject(AudioService);
  readonly navService = inject(NavigationService);
  readonly statsService = inject(ProfileStatsService);
  readonly pwaService = inject(PwaService);
  readonly themeService = inject(ThemeService);
  readonly i18n = inject(I18nService);

  @ViewChild('carouselRef') carouselRef!: ElementRef<HTMLDivElement>;
  @ViewChild('releasesCarouselRef') releasesCarouselRef?: ElementRef<HTMLDivElement>;
  @ViewChild('avatarFileInput') avatarFileInput?: ElementRef<HTMLInputElement>;
  @ViewChild('bannerFileInput') bannerFileInput?: ElementRef<HTMLInputElement>;
  @ViewChild('playlistCoverInput') playlistCoverInput?: ElementRef<HTMLInputElement>;

  readonly newReleases = signal<ReleaseItem[]>([]);
  readonly isLoadingReleases = signal<boolean>(false);

  readonly showCloseButton = input<boolean>(false);
  readonly close = output<void>();
  readonly openPlaylist = output<string>();
  readonly createPlaylist = output<void>();
  readonly searchArtist = output<string>();

  readonly isSettingsOpen = signal<boolean>(false);
  readonly isAvatarModalOpen = signal<boolean>(false);
  readonly isBannerModalOpen = signal<boolean>(false);
  readonly isAddTagOpen = signal<boolean>(false);
  readonly isAchievementsModalOpen = signal<boolean>(false);
  readonly isEditPlaylistCoverOpen = signal<boolean>(false);
  readonly selectedPlaylistForCover = signal<Playlist | null>(null);
  readonly editPlaylistCoverUrl = signal<string>('');

  readonly newTagInput = signal<string>('');
  readonly selectedTagColor = signal<string>('#ffffff');
  readonly tagError = signal<string | null>(null);

  readonly editUsername = signal<string>('');
  readonly editAvatarUrl = signal<string>('');
  readonly editBannerUrl = signal<string>('');
  readonly editAvatarFrame = signal<string>('default');
  readonly editVibe = signal<string>('');

  readonly emailDraft = signal<string>('');
  readonly emailCodeInput = signal<string>('');
  readonly emailCodeSent = signal<boolean>(false);
  readonly emailCooldown = signal<number>(0);
  readonly isEmailBusy = signal<boolean>(false);
  readonly emailError = signal<string | null>(null);
  readonly emailSuccess = signal<string | null>(null);
  private emailCooldownTimer: ReturnType<typeof setInterval> | null = null;

  readonly avatarPresets: AvatarPreset[] = AVATAR_PRESETS;
  readonly bannerPresets: BannerPreset[] = BANNER_PRESETS;
  readonly avatarFrames: AvatarFrame[] = AVATAR_FRAMES;
  readonly vibePresets: string[] = VIBE_PRESETS;
  readonly playlistCoverPresets: PlaylistCoverPreset[] = PLAYLIST_COVER_PRESETS;

  readonly tagColorPresets: string[] = [
    '#ffffff',
    '#e4e4e7',
    '#71717a',
    '#fafafa',
    '#10b981',
    '#06b6d4',
    '#f59e0b',
    '#ef4444',
  ];

  private readonly STORAGE_TAGS_PREFIX = 'recro_profile_tags_colored_';

  // Loaded metadata
  readonly userTags = signal<ColoredTag[]>([]);
  readonly userVibe = signal<string>('');
  readonly selectedAvatarFrame = signal<string>('default');
  readonly profileToast = signal<string | null>(null);
  private profileToastTimeout: ReturnType<typeof setTimeout> | null = null;

  readonly isSavingAvatar = signal<boolean>(false);
  readonly isSavingBanner = signal<boolean>(false);

  readonly effectiveAvatar = computed<string>(() => {
    const user = this.authService.currentUser();
    if (user?.avatar_url) return user.avatar_url;
    const uid = user?.id || 'guest';
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(`recro_custom_avatar_${uid}`) || localStorage.getItem('recro_custom_avatar_guest');
      if (saved) return saved;
    }
    return '';
  });

  readonly effectiveBanner = computed<string>(() => {
    const user = this.authService.currentUser();
    if (user?.banner_url) return user.banner_url;
    const uid = user?.id || 'guest';
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(`recro_custom_banner_${uid}`) || localStorage.getItem('recro_custom_banner_guest');
      if (saved) return saved;
    }
    return '';
  });

  readonly effectiveUsername = computed<string>(() => {
    const user = this.authService.currentUser();
    if (user?.username && user.username !== 'Nickname') return user.username;
    const uid = user?.id || 'guest';
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(`recro_custom_username_${uid}`) || localStorage.getItem('recro_custom_username_guest');
      if (saved) return saved;
    }
    return user?.username || 'Nickname';
  });

  showProfileToast(msg: string) {
    if (this.profileToastTimeout) {
      clearTimeout(this.profileToastTimeout);
    }
    this.profileToast.set(msg);
    this.profileToastTimeout = setTimeout(() => {
      this.profileToast.set(null);
      this.profileToastTimeout = null;
    }, 2800);
  }

  downloadMedia(dataUrl: string, filename: string) {
    if (!dataUrl) return;
    try {
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      this.showProfileToast('Файл сохранён на устройство!');
    } catch {}
  }

  readonly userPlaylists = computed<Playlist[]>(() => this.libraryService.playlists());
  readonly pinnedPlaylists = computed<Playlist[]>(() => {
    const pins = this.statsService.pinnedPlaylistIds();
    return this.userPlaylists().filter((p) => pins.includes(p.id));
  });
  readonly otherPlaylists = computed<Playlist[]>(() => {
    const pins = this.statsService.pinnedPlaylistIds();
    return this.userPlaylists().filter((p) => !pins.includes(p.id));
  });

  readonly badges = computed<BadgeItem[]>(() => this.statsService.allBadges());
  readonly equippedBadgesList = computed<BadgeItem[]>(() => {
    return this.statsService.allBadges().filter((b) => b.equipped);
  });

  readonly historyArtists = signal<ProfileArtist[]>([]);
  readonly worldTopArtists = signal<ProfileArtist[]>([]);

  readonly topArtists = computed<ProfileArtist[]>(() => {
    return this.worldTopArtists();
  });
  readonly isRefreshingTopArtists = signal<boolean>(false);

  private readonly artistColorCache = new Map<string, string>();

  /**
   * Генерирует детерминированный HEX-цвет для артиста на основе хэша его имени.
   * Конвертируется в HSL с насыщенностью 76% и сбалансированной яркостью 60%,
   * обеспечивая идеальную видимость на темном фоне и красивый акцент.
   */
  getArtistColor(name: string): string {
    if (!name) return '#1ed760';
    const key = name.trim().toLowerCase();
    const cached = this.artistColorCache.get(key);
    if (cached) return cached;

    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash << 5) - hash + key.charCodeAt(i);
      hash |= 0;
    }

    const hue = Math.abs(hash) % 360;
    const hex = this.hslToHex(hue, 76, 60);
    this.artistColorCache.set(key, hex);
    return hex;
  }

  getArtistGlow(name: string): string {
    const hex = this.getArtistColor(name);
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, 0.38)`;
  }

  getArtistBorder(name: string): string {
    const hex = this.getArtistColor(name);
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, 0.65)`;
  }

  private hslToHex(h: number, s: number, l: number): string {
    const light = l / 100;
    const a = (s * Math.min(light, 1 - light)) / 100;
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      const color = light - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
      return Math.round(255 * color)
        .toString(16)
        .padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
  }

  formatListeners(val?: string): string {
    if (!val) return '';
    const cleaned = val.replace(/,/g, '').trim();
    const num = parseFloat(cleaned);
    if (isNaN(num)) return val;
    if (num >= 1_000_000) {
      return (num / 1_000_000).toFixed(1) + 'M';
    }
    if (num >= 1_000) {
      return (num / 1_000).toFixed(1) + 'K';
    }
    return val;
  }

  formatDiff(val?: string): string {
    if (!val) return '';
    const cleaned = val.replace(/,/g, '').trim();
    const num = parseFloat(cleaned);
    if (isNaN(num)) return val;
    const sign = num > 0 ? '+' : '';
    if (Math.abs(num) >= 1_000_000) {
      return `${sign}${(num / 1_000_000).toFixed(1)}M`;
    }
    if (Math.abs(num) >= 1_000) {
      return `${sign}${(num / 1_000).toFixed(1)}K`;
    }
    return `${sign}${num}`;
  }

  isPositiveDiff(val?: string): boolean {
    if (!val) return false;
    return val.trim().startsWith('+');
  }

  isNegativeDiff(val?: string): boolean {
    if (!val) return false;
    return val.trim().startsWith('-');
  }

  togglePin(playlistId: string, event: Event) {
    event.stopPropagation();
    this.statsService.togglePinPlaylist(playlistId);
  }

  isPinned(playlistId: string): boolean {
    return this.statsService.isPlaylistPinned(playlistId);
  }

  claimBadge(badgeId: string, event: Event) {
    event.stopPropagation();
    this.statsService.claimBadge(badgeId);
  }

  toggleBadgeEquip(badgeId: string, event: Event) {
    event.stopPropagation();
    this.statsService.toggleEquipBadge(badgeId);
  }

  constructor() {
    this.initProfileMetadata();
    this.fetchWorldTopArtists();

    // Cross-device auto sync: реактивно обновляем теги, вайб и рамку профиля при синхронизации
    effect(() => {
      const u = this.authService.currentUser();
      if (u) {
        this.initProfileMetadata();
      }
    });

    let releaseFetchSeq = 0;
    effect(() => {
      // Triggers initially and whenever library tracks change (without duplicate constructor fetch)
      const _ = this.libraryService.tracks();
      const seq = ++releaseFetchSeq;
      untracked(() => {
        if (seq === releaseFetchSeq) {
          this.fetchNewReleases();
        }
      });
    });
  }

  private initProfileMetadata() {
    const meta = this.getParsedProfileMeta();
    this.userTags.set(meta.tags);
    this.userVibe.set(meta.vibe);
    this.selectedAvatarFrame.set(meta.frame);
  }

  async refreshWorldTopArtists(force = false) {
    this.isRefreshingTopArtists.set(true);
    try {
      const top = await this.libraryService.getTopArtists(force);
      if (Array.isArray(top) && top.length > 0) {
        const mapped: ProfileArtist[] = top.map((item, idx) => ({
          name: item.name,
          plays: 0,
          coverUrl: item.picture,
          rank: item.position || idx + 1,
          monthlyListeners: item.monthly_listeners,
          dailyDiff: item.daily_diff,
          peak: item.peak,
          spotifyId: item.spotify_id,
        }));
        this.worldTopArtists.set(mapped);
      }
    } catch {} finally {
      this.isRefreshingTopArtists.set(false);
    }
  }

  private async fetchWorldTopArtists() {
    return this.refreshWorldTopArtists(false);
  }

  private getParsedProfileMeta(): { tags: ColoredTag[]; vibe: string; frame: string } {
    const user = this.authService.currentUser();
    const userId = user?.id || 'guest';
    let tags: ColoredTag[] = [];
    let vibe = '';
    let frame = 'default';

    if (typeof localStorage !== 'undefined') {
      try {
        vibe = localStorage.getItem(`recro_profile_vibe_${userId}`) || '';
        frame = localStorage.getItem(`recro_profile_frame_${userId}`) || 'default';
      } catch {}
    }

    if (user?.profile_tags) {
      try {
        const parsed = JSON.parse(user.profile_tags);
        if (Array.isArray(parsed)) {
          tags = this.normalizeTags(parsed);
        } else if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.tags)) {
            tags = this.normalizeTags(parsed.tags);
          }
          if (typeof parsed.vibe === 'string' && parsed.vibe.trim()) {
            vibe = parsed.vibe.trim();
          }
          if (typeof parsed.frame === 'string' && parsed.frame.trim()) {
            frame = parsed.frame.trim();
          }
        }
      } catch {}
    }

    if (tags.length === 0 && typeof localStorage !== 'undefined') {
      try {
        const key = `${this.STORAGE_TAGS_PREFIX}${userId}`;
        const saved = localStorage.getItem(key);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) tags = this.normalizeTags(parsed);
        }
      } catch {}
    }

    return { tags, vibe, frame };
  }

  private normalizeTags(list: any[]): ColoredTag[] {
    return list.map((item, idx) => {
      if (typeof item === 'string') {
        const defaultColor = this.tagColorPresets[idx % this.tagColorPresets.length];
        return { text: item, color: defaultColor };
      }
      return {
        text: item.text || 'Тег',
        color: item.color || '#ffffff',
      };
    });
  }

  private saveProfileCustomization(tags: ColoredTag[], vibe: string, frame: string) {
    const user = this.authService.currentUser();
    const userId = user?.id || 'guest';

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(`${this.STORAGE_TAGS_PREFIX}${userId}`, JSON.stringify(tags));
        localStorage.setItem(`recro_profile_vibe_${userId}`, vibe);
        localStorage.setItem(`recro_profile_frame_${userId}`, frame);
      } catch {}
    }

    let existingMeta: any = {};
    if (user?.profile_tags) {
      try {
        existingMeta = JSON.parse(user.profile_tags);
      } catch {}
    }

    const payloadObj = {
      ...existingMeta,
      tags,
      vibe,
      frame,
      pinnedPlaylists: this.statsService.pinnedPlaylistIds(),
    };

    const payloadStr = JSON.stringify(payloadObj);

    if (this.authService.isAuthenticated()) {
      this.authService.updateProfile({ profile_tags: payloadStr }, this.libraryService.getBackendUrl());
    }
  }

  getBannerStyle(banner?: string | null): string | null {
    if (!banner) return null;
    const trimmed = banner.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('linear-gradient') || trimmed.startsWith('radial-gradient')) {
      return `linear-gradient(180deg, rgba(15,15,18,0.2) 0%, rgba(15,15,18,0.85) 100%), ${trimmed}`;
    }
    return `linear-gradient(180deg, rgba(15,15,18,0.3) 0%, rgba(15,15,18,0.88) 100%), url('${trimmed}') center/cover no-repeat`;
  }

  getBannerPreviewStyle(banner?: string | null): string {
    if (!banner) return 'linear-gradient(135deg, #27272a 0%, #18181b 100%)';
    const trimmed = banner.trim();
    if (trimmed.startsWith('linear-gradient') || trimmed.startsWith('radial-gradient')) {
      return trimmed;
    }
    return `url('${trimmed}') center/cover no-repeat`;
  }

  openAchievementsModal() {
    this.isAchievementsModalOpen.set(true);
  }

  closeAchievementsModal() {
    this.isAchievementsModalOpen.set(false);
  }

  openSettings() {
    this.editUsername.set(this.effectiveUsername());
    this.editVibe.set(this.userVibe());
    this.isSettingsOpen.set(true);
  }

  closeSettings() {
    this.isSettingsOpen.set(false);
  }

  async saveSettings() {
    const name = this.editUsername().trim();
    const vibe = this.editVibe().trim();
    const user = this.authService.currentUser();
    const userId = user?.id || 'guest';

    this.userVibe.set(vibe);
    this.saveProfileCustomization(this.userTags(), vibe, this.selectedAvatarFrame());

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(`recro_custom_username_${userId}`, name || 'Nickname');
        localStorage.setItem('recro_custom_username_guest', name || 'Nickname');
      } catch {}
    }

    if (name) {
      await this.authService.updateProfile({
        username: name,
      }, this.libraryService.getBackendUrl());
    }

    this.showProfileToast('Настройки профиля сохранены!');
    this.closeSettings();
  }

  openAvatarModal() {
    this.editAvatarUrl.set(this.effectiveAvatar());
    this.editAvatarFrame.set(this.selectedAvatarFrame());
    this.isAvatarModalOpen.set(true);
  }

  closeAvatarModal() {
    this.isAvatarModalOpen.set(false);
  }

  selectAvatarPreset(preset: AvatarPreset) {
    this.editAvatarUrl.set(preset.url);
  }

  selectAvatarFrame(frameId: string) {
    this.editAvatarFrame.set(frameId);
  }

  async saveAvatar() {
    if (this.isSavingAvatar()) return;
    this.isSavingAvatar.set(true);

    try {
      const avatarToSave = this.editAvatarUrl().trim();
      const user = this.authService.currentUser();
      const userId = user?.id || 'guest';

      // 1. Save immediately to LocalStorage so it works instantly on this device
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(`recro_custom_avatar_${userId}`, avatarToSave);
          localStorage.setItem('recro_custom_avatar_guest', avatarToSave);
        } catch {}
      }

      // 2. Prepare frame and meta
      const newFrame = this.editAvatarFrame();
      this.selectedAvatarFrame.set(newFrame);
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(`recro_profile_frame_${userId}`, newFrame);
        } catch {}
      }

      let existingMeta: any = {};
      if (user?.profile_tags) {
        try {
          existingMeta = JSON.parse(user.profile_tags);
        } catch {}
      }

      const payloadObj = {
        ...existingMeta,
        tags: this.userTags(),
        vibe: this.userVibe(),
        frame: newFrame,
        pinnedPlaylists: this.statsService.pinnedPlaylistIds(),
      };

      // 3. Update profile state and server in ONE atomic update!
      await this.authService.updateProfile({
        avatar_url: avatarToSave ? avatarToSave : '',
        profile_tags: JSON.stringify(payloadObj),
      }, this.libraryService.getBackendUrl());

      this.showProfileToast('Аватар успешно сохранён!');
      this.closeAvatarModal();
    } catch (e) {
      console.error('[Profile] Error saving avatar:', e);
      this.showProfileToast('Ошибка сохранения аватара');
    } finally {
      this.isSavingAvatar.set(false);
    }
  }

  triggerAvatarFile() {
    this.avatarFileInput?.nativeElement?.click();
  }

  async onAvatarFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    if (!file.type.startsWith('image/')) return;

    try {
      const dataUrl = await this.resizeImage(file, 280, 0.80);
      this.editAvatarUrl.set(dataUrl);
    } catch {
      // Fallback to standard reader
      const reader = new FileReader();
      reader.onload = () => {
        this.editAvatarUrl.set(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
    input.value = '';
  }

  removeAvatar() {
    this.editAvatarUrl.set('');
  }

  openBannerModal() {
    this.editBannerUrl.set(this.effectiveBanner());
    this.isBannerModalOpen.set(true);
  }

  closeBannerModal() {
    this.isBannerModalOpen.set(false);
  }

  selectBannerPreset(preset: BannerPreset) {
    this.editBannerUrl.set(preset.gradient);
  }

  async saveBanner() {
    if (this.isSavingBanner()) return;
    this.isSavingBanner.set(true);

    try {
      const bannerToSave = this.editBannerUrl().trim();
      const user = this.authService.currentUser();
      const userId = user?.id || 'guest';

      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(`recro_custom_banner_${userId}`, bannerToSave);
          localStorage.setItem('recro_custom_banner_guest', bannerToSave);
        } catch {}
      }

      await this.authService.updateProfile({
        banner_url: bannerToSave ? bannerToSave : '',
      }, this.libraryService.getBackendUrl());

      this.showProfileToast('Баннер успешно сохранён!');
      this.closeBannerModal();
    } catch (e) {
      console.error('[Profile] Error saving banner:', e);
      this.showProfileToast('Ошибка сохранения баннера');
    } finally {
      this.isSavingBanner.set(false);
    }
  }

  triggerBannerFile() {
    this.bannerFileInput?.nativeElement?.click();
  }

  async onBannerFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    if (!file.type.startsWith('image/')) return;

    try {
      const dataUrl = await this.resizeImage(file, 1000, 0.78);
      this.editBannerUrl.set(dataUrl);
    } catch {
      const reader = new FileReader();
      reader.onload = () => {
        this.editBannerUrl.set(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
    input.value = '';
  }

  removeBanner() {
    this.editBannerUrl.set('');
  }

  private resizeImage(file: File, maxDimension: number, quality = 0.86): Promise<string> {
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

  openAddTag() {
    this.newTagInput.set('');
    this.selectedTagColor.set('#ffffff');
    this.tagError.set(null);
    this.isAddTagOpen.set(true);
  }

  closeAddTag() {
    this.isAddTagOpen.set(false);
    this.tagError.set(null);
  }

  selectTagColor(color: string) {
    this.selectedTagColor.set(color);
  }

  createTag() {
    const raw = this.newTagInput().trim();
    const sanitized = raw.replace(/[^\p{L}\p{N}\s\-_]/gu, '').trim();

    if (!sanitized) {
      this.tagError.set('Введите текст тега без спецсимволов и эмодзи');
      return;
    }

    if (sanitized.length > 20) {
      this.tagError.set('Длина тега не более 20 символов');
      return;
    }

    const current = this.userTags();
    if (current.some((t) => t.text.toLowerCase() === sanitized.toLowerCase())) {
      this.tagError.set('Такой тег уже добавлен');
      return;
    }

    const updated: ColoredTag[] = [...current, { text: sanitized, color: this.selectedTagColor() }];
    this.userTags.set(updated);
    this.saveProfileCustomization(updated, this.userVibe(), this.selectedAvatarFrame());
    this.closeAddTag();
  }

  removeTag(tagToRemove: ColoredTag, event: Event) {
    event.stopPropagation();
    const updated = this.userTags().filter((t) => t.text !== tagToRemove.text);
    this.userTags.set(updated);
    this.saveProfileCustomization(updated, this.userVibe(), this.selectedAvatarFrame());
  }

  selectVibePreset(vibe: string) {
    this.editVibe.set(vibe);
  }

  scrollCarousel(direction: 'left' | 'right') {
    if (!this.carouselRef?.nativeElement) return;
    const el = this.carouselRef.nativeElement;
    const step = 220;
    el.scrollBy({
      left: direction === 'left' ? -step : step,
      behavior: 'smooth',
    });
  }

  scrollReleasesCarousel(direction: 'left' | 'right') {
    if (!this.releasesCarouselRef?.nativeElement) return;
    const el = this.releasesCarouselRef.nativeElement;
    const step = 280;
    el.scrollBy({
      left: direction === 'left' ? -step : step,
      behavior: 'smooth',
    });
  }

  onReleasesWheel(event: WheelEvent) {
    if (!this.releasesCarouselRef?.nativeElement) return;
    const el = this.releasesCarouselRef.nativeElement;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      el.scrollLeft += event.deltaY;
      event.preventDefault();
    }
  }

  async fetchNewReleases() {
    this.isLoadingReleases.set(true);
    try {
      const tracks = this.libraryService.tracks();
      const artistScores = new Map<string, number>();

      for (const t of tracks) {
        if (!t.artist || this.libraryService.isArtistDisliked(t.artist)) continue;
        const art = t.artist.trim();
        const score = (t.plays || 1) + (t.isFavorite ? 5 : 0);
        artistScores.set(art, (artistScores.get(art) || 0) + score);
      }

      // Also include playback history to prioritize artists the user actively listens to
      try {
        const history = await this.libraryService.getHistory();
        for (const h of history) {
          if (!h.track_artist || this.libraryService.isArtistDisliked(h.track_artist)) continue;
          const art = h.track_artist.trim();
          artistScores.set(art, (artistScores.get(art) || 0) + 3);
        }
      } catch {}

      const sortedArtists = Array.from(artistScores.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([art]) => art);

      const query = sortedArtists.slice(0, 6).join(',');
      const backendUrl = this.libraryService.getBackendUrl();
      const res = await fetch(`${backendUrl}/api/new-releases?artists=${encodeURIComponent(query)}`, {
        signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(6000) : undefined,
      });
      if (res.ok) {
        const data: ReleaseItem[] = await res.json();
        this.newReleases.set(data);
      }
    } catch (e) {
      console.warn('Failed to fetch new releases:', e);
    } finally {
      this.isLoadingReleases.set(false);
    }
  }

  onReleaseClick(item: ReleaseItem) {
    this.searchArtist.emit(`${item.artist} ${item.title}`);
  }

  onArtistClick(artistName: string) {
    if (artistName && artistName !== 'Исполнитель') {
      this.searchArtist.emit(artistName);
    }
  }

  onPlaylistClick(playlistId: string) {
    this.openPlaylist.emit(playlistId);
  }

  openEditPlaylistCover(pl: Playlist, event: Event) {
    event.stopPropagation();
    this.selectedPlaylistForCover.set(pl);
    this.editPlaylistCoverUrl.set(pl.coverUrl || '');
    this.isEditPlaylistCoverOpen.set(true);
  }

  closeEditPlaylistCover() {
    this.isEditPlaylistCoverOpen.set(false);
    this.selectedPlaylistForCover.set(null);
  }

  selectPlaylistCoverPreset(preset: PlaylistCoverPreset) {
    this.editPlaylistCoverUrl.set(preset.url);
  }

  triggerPlaylistCoverFile() {
    this.playlistCoverInput?.nativeElement?.click();
  }

  async onPlaylistCoverFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    if (!file.type.startsWith('image/')) return;

    try {
      const dataUrl = await this.libraryService.resizeImageFile(file, 500, 0.85);
      this.editPlaylistCoverUrl.set(dataUrl);
    } catch {
      try {
        const fallback = await this.resizeImage(file, 500, 0.85);
        this.editPlaylistCoverUrl.set(fallback);
      } catch {
        const reader = new FileReader();
        reader.onload = () => {
          this.editPlaylistCoverUrl.set(reader.result as string);
        };
        reader.readAsDataURL(file);
      }
    }
    input.value = '';
  }

  removePlaylistCover() {
    this.editPlaylistCoverUrl.set('');
  }

  savePlaylistCover() {
    const pl = this.selectedPlaylistForCover();
    if (!pl) return;

    const cover = this.editPlaylistCoverUrl().trim();
    this.libraryService.updatePlaylistCover(pl.id, cover);
    this.closeEditPlaylistCover();
  }

  openDesktopDownload() {
    if (this.pwaService.isMobile()) {
      this.pwaService.openInstallModal();
    } else {
      this.pwaService.openInstallModal('linux');
    }
  }

  handleLogout() {
    this.stopEmailCooldown();
    this.audioService.resetSessionAudio();
    this.authService.logout();
    this.libraryService.onUserLoggedOut();
    if (this.showCloseButton()) {
      this.close.emit();
    }
  }

  private startEmailCooldown(seconds: number) {
    this.stopEmailCooldown();
    const initial = Math.max(1, Math.floor(seconds));
    this.emailCooldown.set(initial);
    this.emailCooldownTimer = setInterval(() => {
      const next = this.emailCooldown() - 1;
      if (next <= 0) {
        this.stopEmailCooldown();
      } else {
        this.emailCooldown.set(next);
      }
    }, 1000);
  }

  private stopEmailCooldown() {
    if (this.emailCooldownTimer) {
      clearInterval(this.emailCooldownTimer);
      this.emailCooldownTimer = null;
    }
    this.emailCooldown.set(0);
  }

  async saveProfileEmail() {
    const raw = this.emailDraft().trim().toLowerCase();
    this.emailError.set(null);
    this.emailSuccess.set(null);
    if (!raw || !raw.includes('@') || !raw.includes('.')) {
      this.emailError.set(
        this.i18n.currentLang() === 'ru'
          ? 'Укажите корректный email'
          : 'Enter a valid email address'
      );
      return;
    }
    this.isEmailBusy.set(true);
    try {
      const ok = await this.authService.updateProfile(
        { email: raw, email_verified: false },
        this.libraryService.getBackendUrl()
      );
      if (ok) {
        this.emailDraft.set('');
        this.emailCodeSent.set(false);
        this.emailCodeInput.set('');
        this.emailSuccess.set(
          this.i18n.currentLang() === 'ru'
            ? 'Email сохранён. Нажмите «Отправить код» для подтверждения.'
            : 'Email saved. Click "Send code" to verify.'
        );
      } else {
        this.emailError.set(
          this.i18n.currentLang() === 'ru'
            ? 'Не удалось сохранить email'
            : 'Failed to save email'
        );
      }
    } finally {
      this.isEmailBusy.set(false);
    }
  }

  async sendVerificationCode() {
    this.emailError.set(null);
    this.emailSuccess.set(null);
    this.isEmailBusy.set(true);
    try {
      const res = await this.authService.sendEmailVerificationCode(
        this.libraryService.getBackendUrl()
      );
      if (res.ok) {
        if (res.status === 'already_verified') {
          this.emailCodeSent.set(false);
          this.emailSuccess.set(
            this.i18n.currentLang() === 'ru'
              ? 'Email уже подтверждён'
              : 'Email is already verified'
          );
          return;
        }
        this.emailCodeSent.set(true);
        this.startEmailCooldown(res.cooldown_secs ?? 60);
        this.emailSuccess.set(
          this.i18n.currentLang() === 'ru'
            ? 'Код отправлен на вашу почту (проверьте «Входящие» и «Спам»)'
            : 'Code sent to your email (check Inbox and Spam)'
        );
      } else {
        if (res.retry_after_secs) {
          this.emailCodeSent.set(true);
          this.startEmailCooldown(res.retry_after_secs);
        }
        this.emailError.set(
          res.error ||
            (this.i18n.currentLang() === 'ru'
              ? 'Не удалось отправить код'
              : 'Failed to send code')
        );
      }
    } finally {
      this.isEmailBusy.set(false);
    }
  }

  async submitVerificationCode() {
    const code = this.emailCodeInput().replace(/\D/g, '').slice(0, 6);
    this.emailError.set(null);
    this.emailSuccess.set(null);
    if (code.length !== 6) {
      this.emailError.set(
        this.i18n.currentLang() === 'ru'
          ? 'Введите 6-значный код из письма'
          : 'Enter the 6-digit code from the email'
      );
      return;
    }
    this.isEmailBusy.set(true);
    try {
      const res = await this.authService.verifyEmailCode(
        code,
        this.libraryService.getBackendUrl()
      );
      if (res.ok) {
        this.stopEmailCooldown();
        this.emailCodeSent.set(false);
        this.emailCodeInput.set('');
        this.emailSuccess.set(
          this.i18n.currentLang() === 'ru'
            ? 'Почта успешно подтверждена!'
            : 'Email verified successfully!'
        );
      } else {
        this.emailError.set(
          res.error ||
            (this.i18n.currentLang() === 'ru'
              ? 'Неверный код'
              : 'Invalid code')
        );
      }
    } finally {
      this.isEmailBusy.set(false);
    }
  }
}
