import { Injectable, signal, computed } from '@angular/core';
import { resolveDefaultBackend } from '../models/cluster.config';

export interface UserInfo {
  id: string;
  username: string;
  email?: string;
  email_verified?: boolean;
  avatar_url?: string;
  banner_url?: string;
  profile_tags?: string;
  tags?: string[];
  role?: string;
}

export interface AuthConfigResponse {
  google_client_id?: string;
  google_auth_enabled: boolean;
}

export interface AuthResponse {
  token: string;
  user: UserInfo;
}

export type AuthSubmitResult =
  | { status: 'authenticated'; user: UserInfo }
  | {
      status: 'verification_required';
      user: UserInfo;
      verification_token: string;
      code_sent: boolean;
      cooldown_secs?: number;
      retry_after_secs?: number;
      email_error?: string;
    }
  | { status: 'error' };

export interface TopTrackItem {
  track_id: string;
  title: string;
  artist: string;
  cover_url?: string;
  plays: number;
}

export interface TopArtistItem {
  artist: string;
  plays: number;
}

export interface TopGenreItem {
  genre: string;
  plays: number;
  percentage: number;
}

export interface MusicPersonality {
  title: string;
  tag: string;
  description: string;
}

export interface WrappedStats {
  username: string;
  total_plays: number;
  total_minutes: number;
  unique_tracks: number;
  unique_artists: number;
  top_tracks: TopTrackItem[];
  top_artists: TopArtistItem[];
  top_genres: TopGenreItem[];
  personality: MusicPersonality;
}

export interface HistoryItem {
  id: number;
  track_id: string;
  track_title: string;
  track_artist: string;
  track_genre?: string;
  cover_url?: string;
  duration?: number;
  played_at: number;
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly TOKEN_STORAGE_KEY = 'signal_auth_jwt_token';
  private readonly USER_STORAGE_KEY = 'signal_auth_user_data';
  private readonly GOOGLE_CLIENT_ID_STORAGE_KEY = 'signal_google_client_id';

  readonly token = signal<string | null>(null);
  readonly currentUser = signal<UserInfo | null>(null);
  readonly pendingVerificationToken = signal<string | null>(null);
  readonly isAuthenticated = computed(() => !!this.currentUser() && this.currentUser()?.id !== 'guest');
  readonly isAuthLoading = signal<boolean>(false);
  readonly authError = signal<string | null>(null);

  readonly googleClientId = signal<string | null>('248976454900-cs1ni5j4idhdgs5e8docklsruqlrio3v.apps.googleusercontent.com');
  readonly isGoogleAuthEnabled = signal<boolean>(true);

  constructor() {
    this.restoreSession();
  }

  private setCookie(name: string, value: string, days = 365) {
    if (typeof document === 'undefined') return;
    try {
      const expires = new Date(Date.now() + days * 864e5).toUTCString();
      const secure = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax${secure}`;
    } catch {}
  }

  private getCookie(name: string): string | null {
    if (typeof document === 'undefined') return null;
    try {
      const matches = document.cookie.match(new RegExp('(?:^|; )' + encodeURIComponent(name).replace(/([.$?*|{}()[\]\\/+^])/g, '\\$1') + '=([^;]*)'));
      return matches ? decodeURIComponent(matches[1]) : null;
    } catch {
      return null;
    }
  }

  private deleteCookie(name: string) {
    if (typeof document === 'undefined') return;
    try {
      const secure = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${encodeURIComponent(name)}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax${secure}`;
    } catch {}
  }

  private persistSession(token: string, user: UserInfo) {
    this.pendingVerificationToken.set(null);
    this.token.set(token);
    this.currentUser.set(user);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.TOKEN_STORAGE_KEY, token);
        localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(user));
      } catch {}
    }
    this.deleteCookie('recro_jwt_token');
    this.deleteCookie('recro_user_data');
  }

  private clearAuthTokensOnly() {
    this.token.set(null);
    this.currentUser.set(null);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(this.TOKEN_STORAGE_KEY);
        localStorage.removeItem(this.USER_STORAGE_KEY);
      } catch {}
    }
    this.deleteCookie('recro_jwt_token');
    this.deleteCookie('recro_user_data');
  }

  clearPendingVerification() {
    this.pendingVerificationToken.set(null);
  }

  private getEmailVerifyAuthHeaders(): Record<string, string> {
    const pending = this.pendingVerificationToken();
    if (pending) {
      return { Authorization: `Bearer ${pending}` };
    }
    return this.getAuthHeaders();
  }

  private restoreSession() {
    let savedToken: string | null = null;
    let savedUserStr: string | null = null;

    if (typeof localStorage !== 'undefined') {
      try {
        savedToken = localStorage.getItem(this.TOKEN_STORAGE_KEY);
        savedUserStr = localStorage.getItem(this.USER_STORAGE_KEY);
      } catch {}
    }

    if (!savedToken) {
      savedToken = this.getCookie('recro_jwt_token');
    }
    if (!savedUserStr) {
      savedUserStr = this.getCookie('recro_user_data');
    }

    try {
      if (savedToken && savedUserStr) {
        const parsed: UserInfo = JSON.parse(savedUserStr);
        const uid = parsed.id || 'guest';
        if (uid !== 'guest') {
          this.token.set(savedToken);
        }
        if (typeof localStorage !== 'undefined') {
          parsed.avatar_url = parsed.avatar_url || localStorage.getItem(`recro_custom_avatar_${uid}`) || undefined;
          parsed.banner_url = parsed.banner_url || localStorage.getItem(`recro_custom_banner_${uid}`) || undefined;
        }
        this.currentUser.set(parsed);
      } else {
        if (savedToken && !savedUserStr) {
          try { localStorage.removeItem(this.TOKEN_STORAGE_KEY); } catch {}
          this.deleteCookie('recro_jwt_token');
        }
        if (typeof localStorage !== 'undefined') {
        const guestAvatar = localStorage.getItem('recro_custom_avatar_guest') || '';
        const guestBanner = localStorage.getItem('recro_custom_banner_guest') || '';
        const guestName = localStorage.getItem('recro_custom_username_guest') || '';
        if (guestAvatar || guestBanner || guestName) {
          this.currentUser.set({
            id: 'guest',
            username: guestName || 'Nickname',
            avatar_url: guestAvatar || undefined,
            banner_url: guestBanner || undefined,
          });
        }
        }
      }

      if (typeof localStorage !== 'undefined') {
        const savedGoogleId = localStorage.getItem(this.GOOGLE_CLIENT_ID_STORAGE_KEY);
        if (savedGoogleId) {
          this.googleClientId.set(savedGoogleId);
          this.isGoogleAuthEnabled.set(true);
        }
      }
    } catch {
    }

    if (typeof window !== 'undefined') {
      setTimeout(() => this.verifyRemoteSession(), 50);
    }
  }

  getAuthToken(): string | null {
    return this.token();
  }

  getAuthHeaders(): Record<string, string> {
    const t = this.token();
    if (!t) return {};
    return {
      Authorization: `Bearer ${t}`,
    };
  }

  hasWhitespace(str: string): boolean {
    return /\s/.test(str.trim());
  }

  isValidUsername(username: string): boolean {
    const clean = username.trim();
    if (this.hasWhitespace(clean)) return false;
    if (clean.length < 3 || clean.length > 30) return false;
    return /^[a-zA-Z0-9_-]+$/.test(clean);
  }

  isValidEmail(email: string): boolean {
    const clean = email.trim();
    if (!clean || clean.length > 254) return false;
    if (/\s/.test(clean)) return false;
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/.test(clean);
  }

  getPasswordValidationError(password: string, lang: 'ru' | 'en' = 'ru'): string | null {
    if (!password) {
      return lang === 'ru' ? 'Пароль обязателен для заполнения' : 'Password is required';
    }
    const len = Array.from(password).length;
    if (len < 6) {
      return lang === 'ru'
        ? 'Пароль должен содержать не менее 6 символов'
        : 'Password must be at least 6 characters';
    }
    if (len > 128) {
      return lang === 'ru'
        ? 'Пароль не должен превышать 128 символов'
        : 'Password must not exceed 128 characters';
    }
    if (!/\p{Lu}/u.test(password)) {
      return lang === 'ru'
        ? 'Пароль должен содержать хотя бы одну заглавную букву'
        : 'Password must contain at least one uppercase letter';
    }
    if (!/[^\p{L}\p{N}\s]/u.test(password)) {
      return lang === 'ru'
        ? 'Пароль должен содержать хотя бы один спецсимвол (!@#$%^&* и т.п.)'
        : 'Password must contain at least one special character (!@#$%^&*, etc.)';
    }
    return null;
  }

  isValidPassword(password: string): boolean {
    return this.getPasswordValidationError(password) === null;
  }

  private get defaultBackendUrl(): string {
    return resolveDefaultBackend();
  }

  private activeBackendUrl = '';

  setActiveBackendUrl(url: string) {
    if (url) {
      this.activeBackendUrl = url.trim().replace(/\/+$/, '');
    }
  }

  async verifyRemoteSession(backendUrl?: string) {
    if (backendUrl) this.setActiveBackendUrl(backendUrl);
    const base = this.getEffectiveBackendUrl(backendUrl);
    try {
      const res = await fetch(`${base}/api/auth/me`, {
        headers: this.getAuthHeaders(),
        credentials: 'include',
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const user: UserInfo = await res.json();
        const cur = this.currentUser();
        const uid = user.id || 'guest';
        const isGuest = uid === 'guest';
        const sameUser = cur && cur.id === uid;
        const localAvatar = typeof localStorage !== 'undefined'
          ? (localStorage.getItem(`recro_custom_avatar_${uid}`) || (isGuest ? localStorage.getItem('recro_custom_avatar_guest') : null))
          : null;
        const localBanner = typeof localStorage !== 'undefined'
          ? (localStorage.getItem(`recro_custom_banner_${uid}`) || (isGuest ? localStorage.getItem('recro_custom_banner_guest') : null))
          : null;
        const merged: UserInfo = {
          ...user,
          avatar_url: user.avatar_url || (sameUser ? cur?.avatar_url : undefined) || localAvatar || undefined,
          banner_url: user.banner_url || (sameUser ? cur?.banner_url : undefined) || localBanner || undefined,
        };
        this.currentUser.set(merged);
        try {
          localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(merged));
        } catch {}

        if ((!user.avatar_url && merged.avatar_url) || (!user.banner_url && merged.banner_url)) {
          this.updateProfile({
            avatar_url: merged.avatar_url,
            banner_url: merged.banner_url,
          }, base).catch(() => {});
        }
      } else if (res.status === 401) {
        const hadSession = Boolean(this.token() || this.currentUser());
        if (hadSession) {
          console.warn('[AuthService] /api/auth/me returned 401 on node, preserving local session.');
        }
      }
    } catch {}
  }

  private getEffectiveBackendUrl(backendUrl?: string): string {
    let base = (backendUrl || this.activeBackendUrl || '').trim().replace(/\/+$/, '');
    return base || this.defaultBackendUrl;
  }

  async login(backendUrl: string, login: string, password: string): Promise<AuthSubmitResult> {
    this.isAuthLoading.set(true);
    this.authError.set(null);

    const cleanLogin = login.trim();

    if (!cleanLogin) {
      this.authError.set('Введите имя пользователя или email');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    if (!password) {
      this.authError.set('Введите пароль');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    if (this.hasWhitespace(cleanLogin)) {
      this.authError.set('Логин или email не должен содержать пробелы');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    const base = this.getEffectiveBackendUrl(backendUrl);

    try {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ login: cleanLogin, password }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.user) {
        this.authError.set(data?.error || 'Ошибка входа в систему');
        return { status: 'error' };
      }

      if (data.status === 'verification_required' && data.verification_token) {
        this.clearAuthTokensOnly();
        this.pendingVerificationToken.set(data.verification_token);
        return {
          status: 'verification_required',
          user: data.user,
          verification_token: data.verification_token,
          code_sent: Boolean(data.code_sent),
          cooldown_secs: typeof data.cooldown_secs === 'number' ? data.cooldown_secs : undefined,
          retry_after_secs: typeof data.retry_after_secs === 'number' ? data.retry_after_secs : undefined,
          email_error: typeof data.email_error === 'string' ? data.email_error : undefined,
        };
      }

      if (!data.token) {
        this.authError.set(data?.error || 'Ошибка входа в систему');
        return { status: 'error' };
      }

      this.persistSession(data.token, data.user);
      return { status: 'authenticated', user: data.user };
    } catch {
      this.authError.set('Не удалось подключиться к серверу');
      return { status: 'error' };
    } finally {
      this.isAuthLoading.set(false);
    }
  }

  async register(backendUrl: string, username: string, password: string, email: string): Promise<AuthSubmitResult> {
    this.isAuthLoading.set(true);
    this.authError.set(null);

    const cleanUser = username.trim();
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!cleanUser) {
      this.authError.set('Введите имя пользователя');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    if (this.hasWhitespace(cleanUser)) {
      this.authError.set('Имя пользователя не должно содержать пробелы');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    if (!this.isValidUsername(cleanUser)) {
      this.authError.set('Имя пользователя должно быть от 3 до 30 символов (латиница, цифры, _ и -)');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    if (!cleanEmail) {
      this.authError.set('Введите email для регистрации и подтверждения аккаунта');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    if (!this.isValidEmail(cleanEmail)) {
      this.authError.set('Введите корректный email (например, name@gmail.com)');
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    const passwordErr = this.getPasswordValidationError(password);
    if (passwordErr) {
      this.authError.set(passwordErr);
      this.isAuthLoading.set(false);
      return { status: 'error' };
    }

    const base = this.getEffectiveBackendUrl(backendUrl);
    const payload = { username: cleanUser, password, email: cleanEmail };

    try {
      const res = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.user) {
        this.authError.set(data?.error || 'Ошибка регистрации');
        return { status: 'error' };
      }

      if (data.status === 'verification_required' && data.verification_token) {
        this.clearAuthTokensOnly();
        this.pendingVerificationToken.set(data.verification_token);
        return {
          status: 'verification_required',
          user: data.user,
          verification_token: data.verification_token,
          code_sent: Boolean(data.code_sent),
          cooldown_secs: typeof data.cooldown_secs === 'number' ? data.cooldown_secs : undefined,
          retry_after_secs: typeof data.retry_after_secs === 'number' ? data.retry_after_secs : undefined,
          email_error: typeof data.email_error === 'string' ? data.email_error : undefined,
        };
      }

      if (!data.token) {
        this.authError.set(data?.error || 'Ошибка регистрации');
        return { status: 'error' };
      }

      this.persistSession(data.token, data.user);
      return { status: 'authenticated', user: data.user };
    } catch {
      this.authError.set('Не удалось подключиться к серверу');
      return { status: 'error' };
    } finally {
      this.isAuthLoading.set(false);
    }
  }

  async fetchAuthConfig(backendUrl: string): Promise<void> {
    const base = this.getEffectiveBackendUrl(backendUrl);
    try {
      const res = await fetch(`${base}/api/auth/config`);
      if (res.ok) {
        const data: AuthConfigResponse = await res.json();
        if (data.google_client_id) {
          this.googleClientId.set(data.google_client_id);
          this.isGoogleAuthEnabled.set(true);
        } else {
          const localId = localStorage.getItem(this.GOOGLE_CLIENT_ID_STORAGE_KEY);
          if (localId) {
            this.googleClientId.set(localId);
            this.isGoogleAuthEnabled.set(true);
          }
        }
      }
    } catch {
    }
  }

  setCustomGoogleClientId(clientId: string | null) {
    if (clientId && clientId.trim()) {
      const clean = clientId.trim();
      this.googleClientId.set(clean);
      this.isGoogleAuthEnabled.set(true);
      try {
        localStorage.setItem(this.GOOGLE_CLIENT_ID_STORAGE_KEY, clean);
      } catch {}
    } else {
      this.googleClientId.set(null);
      this.isGoogleAuthEnabled.set(false);
      try {
        localStorage.removeItem(this.GOOGLE_CLIENT_ID_STORAGE_KEY);
      } catch {}
    }
  }

  async loginWithGoogle(
    backendUrl: string,
    credential: string,
    mode: 'login' | 'register' = 'login'
  ): Promise<{ ok: boolean; code?: string; isNewUser?: boolean }> {
    this.isAuthLoading.set(true);
    this.authError.set(null);

    const base = this.getEffectiveBackendUrl(backendUrl);

    try {
      const res = await fetch(`${base}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ credential, mode }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token || !data?.user) {
        this.authError.set(data?.error || 'Ошибка входа через Google');
        return { ok: false, code: typeof data?.code === 'string' ? data.code : undefined };
      }

      this.persistSession(data.token, data.user);
      return { ok: true, isNewUser: Boolean(data.is_new_user) };
    } catch {
      this.authError.set('Не удалось подключиться к серверу для авторизации через Google');
      return { ok: false };
    } finally {
      this.isAuthLoading.set(false);
    }
  }

  async sendEmailVerificationCode(backendUrl?: string): Promise<{
    ok: boolean;
    status?: string;
    httpStatus?: number;
    error?: string;
    cooldown_secs?: number;
    retry_after_secs?: number;
  }> {
    const base = this.getEffectiveBackendUrl(backendUrl);
    try {
      const res = await fetch(`${base}/api/auth/email/send-code`, {
        method: 'POST',
        headers: {
          ...this.getEmailVerifyAuthHeaders(),
        },
        credentials: 'include',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          error: data?.error || 'Не удалось отправить код подтверждения',
          retry_after_secs: typeof data?.retry_after_secs === 'number' ? data.retry_after_secs : undefined,
        };
      }
      if (data?.status === 'already_verified') {
        const cur = this.currentUser();
        if (cur) {
          const updated: UserInfo = { ...cur, email_verified: true };
          this.currentUser.set(updated);
          if (typeof localStorage !== 'undefined') {
            try {
              localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(updated));
            } catch {}
          }
        }
      }
      return {
        ok: true,
        status: data?.status,
        cooldown_secs: typeof data?.cooldown_secs === 'number' ? data.cooldown_secs : 60,
      };
    } catch {
      return {
        ok: false,
        error: 'Не удалось подключиться к серверу для отправки кода',
      };
    }
  }

  async verifyEmailCode(code: string, backendUrl?: string): Promise<{
    ok: boolean;
    httpStatus?: number;
    error?: string;
    user?: UserInfo;
  }> {
    const base = this.getEffectiveBackendUrl(backendUrl);
    const hadPendingToken = Boolean(this.pendingVerificationToken());
    try {
      const res = await fetch(`${base}/api/auth/email/verify-code`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.getEmailVerifyAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          error: data?.error || 'Неверный код подтверждения',
        };
      }
      const user: UserInfo | undefined = data?.user;
      if (data?.token && user) {
        this.persistSession(data.token, { ...user, email_verified: true });
      } else if (hadPendingToken) {
        return {
          ok: false,
          error: 'Сервер не вернул токен сессии после подтверждения. Попробуйте войти.',
        };
      } else if (user) {
        const cur = this.currentUser();
        const merged: UserInfo = { ...(cur || {}), ...user, email_verified: true };
        this.currentUser.set(merged);
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(merged));
          } catch {}
        }
      } else {
        const cur = this.currentUser();
        if (cur) {
          const updated: UserInfo = { ...cur, email_verified: true };
          this.currentUser.set(updated);
          if (typeof localStorage !== 'undefined') {
            try {
              localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(updated));
            } catch {}
          }
        }
      }
      return { ok: true, user };
    } catch {
      return {
        ok: false,
        error: 'Не удалось подключиться к серверу для проверки кода',
      };
    }
  }

  async updateProfile(partial: Partial<UserInfo>, backendUrl?: string): Promise<boolean> {
    const cur = this.currentUser() || {
      id: 'guest',
      username: 'Nickname',
    };
    const updated: UserInfo = { ...cur, ...partial };
    this.currentUser.set(updated);
    const uid = updated.id || 'guest';

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(updated));
        if (partial.avatar_url !== undefined) {
          localStorage.setItem(`recro_custom_avatar_${uid}`, partial.avatar_url || '');
        }
        if (partial.banner_url !== undefined) {
          localStorage.setItem(`recro_custom_banner_${uid}`, partial.banner_url || '');
        }
        if (partial.username !== undefined) {
          localStorage.setItem(`recro_custom_username_${uid}`, partial.username || '');
        }
      } catch {}
    }
    this.deleteCookie('recro_user_data');

    const targetBackend = backendUrl || this.activeBackendUrl;
    if (targetBackend && uid !== 'guest') {
      try {
        const res = await fetch(`${targetBackend}/api/auth/profile`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.getAuthHeaders(),
          },
          credentials: 'include',
          body: JSON.stringify({
            username: partial.username,
            email: partial.email,
            avatar_url: partial.avatar_url,
            banner_url: partial.banner_url,
            profile_tags: partial.profile_tags,
          }),
        });
        if (res.ok) {
          const serverUser: UserInfo = await res.json();
          const latestCur = this.currentUser() || updated;
          const merged: UserInfo = {
            ...latestCur,
            ...serverUser,
            profile_tags: latestCur.profile_tags || serverUser.profile_tags,
            avatar_url: serverUser.avatar_url || partial.avatar_url || latestCur.avatar_url,
            banner_url: serverUser.banner_url || partial.banner_url || latestCur.banner_url,
          };
          this.currentUser.set(merged);
          try {
            localStorage.setItem(this.USER_STORAGE_KEY, JSON.stringify(merged));
          } catch {}
          return true;
        } else if (res.status === 401) {
          console.warn('[AuthService] /api/auth/profile returned 401 on node, preserving local session.');
          return false;
        } else {
          const errData = await res.json().catch(() => null);
          if (errData?.error) {
            this.authError.set(errData.error);
          }
          return false;
        }
      } catch {}
    }
    return true;
  }

  async updateProfileCustomization(updater: (meta: any) => any, backendUrl?: string): Promise<boolean> {
    const user = this.currentUser();
    if (!user || user.id === 'guest') return false;
    let meta: any = {};
    if (user.profile_tags) {
      try {
        meta = JSON.parse(user.profile_tags);
      } catch {}
    }
    const updated = updater(meta);
    const tagsStr = JSON.stringify(updated);
    return this.updateProfile({ profile_tags: tagsStr }, backendUrl);
  }

  async requestPasswordReset(
    backendUrl: string,
    email: string
  ): Promise<{
    ok: boolean;
    message?: string;
    error?: string;
    cooldown_secs?: number;
    expires_in_secs?: number;
    httpStatus?: number;
  }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!this.isValidEmail(cleanEmail)) {
      return { ok: false, error: 'Введите корректный email' };
    }
    const base = this.getEffectiveBackendUrl(backendUrl);
    try {
      const res = await fetch(`${base}/api/auth/password/forgot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          error: data?.error || 'Не удалось отправить код для сброса пароля',
        };
      }
      return {
        ok: true,
        message: data?.message,
        cooldown_secs: typeof data?.cooldown_secs === 'number' ? data.cooldown_secs : 60,
        expires_in_secs: typeof data?.expires_in_secs === 'number' ? data.expires_in_secs : 600,
      };
    } catch {
      return { ok: false, error: 'Не удалось подключиться к серверу' };
    }
  }

  async confirmPasswordReset(
    backendUrl: string,
    email: string,
    code: string,
    newPassword: string,
    confirmPassword: string
  ): Promise<{
    ok: boolean;
    message?: string;
    error?: string;
    httpStatus?: number;
    remaining_attempts?: number;
  }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanCode = (code || '').trim();
    if (!this.isValidEmail(cleanEmail)) {
      return { ok: false, error: 'Введите корректный email' };
    }
    if (!/^\d{6}$/.test(cleanCode)) {
      return { ok: false, error: 'Введите 6-значный код из письма' };
    }
    const passwordErr = this.getPasswordValidationError(newPassword);
    if (passwordErr) {
      return { ok: false, error: passwordErr };
    }
    if (newPassword !== confirmPassword) {
      return { ok: false, error: 'Пароли не совпадают' };
    }
    const base = this.getEffectiveBackendUrl(backendUrl);
    try {
      const res = await fetch(`${base}/api/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          email: cleanEmail,
          code: cleanCode,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: res.status,
          error: data?.error || 'Неверный или просроченный код сброса пароля',
          remaining_attempts: typeof data?.remaining_attempts === 'number' ? data.remaining_attempts : undefined,
        };
      }
      this.pendingVerificationToken.set(null);
      this.clearAuthTokensOnly();
      return { ok: true, message: data?.message };
    } catch {
      return { ok: false, error: 'Не удалось подключиться к серверу' };
    }
  }

  logout() {
    this.clearSession(true);
  }

  private clearSession(callBackend = true) {
    const authHeaders = this.getAuthHeaders();
    this.pendingVerificationToken.set(null);
    this.clearAuthTokensOnly();
    if (callBackend && typeof window !== 'undefined') {
      fetch(`${this.getEffectiveBackendUrl()}/api/auth/logout`, {
        method: 'POST',
        headers: authHeaders,
        credentials: 'include',
      }).catch(() => {});
    }
  }
}
