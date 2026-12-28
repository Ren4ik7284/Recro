import { Injectable, inject } from '@angular/core';
import { Playlist, Track } from '../models/track.model';
import { AuthService } from './auth.service';
import { LibraryService } from './library.service';

export interface ImportedTrack {
  title: string;
  artist: string;
  album?: string;
  duration: number;
  cover_url?: string;
}

export interface ImportedPlaylist {
  title: string;
  description?: string;
  cover_url?: string;
  tracks: ImportedTrack[];
}

export interface ImportPreview {
  source: string;
  favorites: ImportedTrack[];
  playlists: ImportedPlaylist[];
  stats: {
    total_tracks: number;
    total_favorites: number;
    total_playlists: number;
  };
}

export interface ImportApplyResult {
  addedTracks: number;
  skippedDuplicates: number;
  addedFavorites: number;
  createdPlaylists: number;
}

export const VK_EXPORT_SNIPPET = `(()=>{const dec=s=>{const t=document.createElement('textarea');t.innerHTML=s||'';return t.value.trim()};const items=[];document.querySelectorAll('[data-audio]').forEach(el=>{try{const a=JSON.parse(el.getAttribute('data-audio'));if(Array.isArray(a)&&a[3]&&a[4])items.push({title:dec(a[3]),artist:dec(a[4]),duration:Number(a[5])||0})}catch{}});if(!items.length){document.querySelectorAll('.audio_row,[class*="audio_row"],[data-testid*="audio-row"],[class*="AudioRow"]').forEach(r=>{const title=(r.querySelector('.audio_row__title_inner,.audio_row__title a,.audio_row__title,[class*="title"]')?.textContent||'').trim();const artist=(r.querySelector('.audio_row__performers,.audio_row__performer_title,[class*="artist"],[class*="performer"]')?.textContent||'').trim();if(title&&artist)items.push({title,artist,duration:0})})}if(!items.length){const lines=(document.body.innerText||'').split(/\\n+/).map(l=>l.trim()).filter(Boolean);for(let i=2;i<lines.length;i++){const m=lines[i].match(/^(\\d{1,2}):(\\d{2})$/);if(m){const title=lines[i-2],artist=lines[i-1];if(title&&artist&&title.length<120&&artist.length<120&&!/^\\d{1,2}:\\d{2}$/.test(title)&&!/^\\d{1,2}:\\d{2}$/.test(artist))items.push({title,artist,duration:Number(m[1])*60+Number(m[2])})}}}const seen=new Set();const tracks=items.filter(x=>{const k=(x.artist+'::'+x.title).toLowerCase();if(!x.title||!x.artist||seen.has(k))return false;seen.add(k);return true});if(!tracks.length){alert('VK Music: треки не найдены. Откройте страницу со списком «Моя музыка» и прокрутите её вниз.');return}const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({source:'vk',favorites:tracks,playlists:[]},null,2)],{type:'application/json'}));a.download='vk-music-export.json';a.click();console.log('Exported',tracks.length,'tracks');})()`;

@Injectable({ providedIn: 'root' })
export class ImportService {
  private readonly libraryService = inject(LibraryService);
  private readonly authService = inject(AuthService);

  normalizeKey(title: string, artist: string): string {
    const clean = (s: string) =>
      (s || '')
        .toLowerCase()
        .replace(/\(.*?(official|video|audio|lyrics|prod\.|feat\.|ft\.).*?\)/gi, '')
        .replace(/\[.*?\]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return `${clean(artist)}::${clean(title)}`;
  }

  private buildPreview(
    source: string,
    favorites: ImportedTrack[],
    playlists: ImportedPlaylist[]
  ): ImportPreview {
    const cleanFavs = this.dedupeTracks(favorites);
    const cleanPls = playlists
      .map((p) => ({
        ...p,
        title: (p.title || 'Импортированный плейлист').trim(),
        tracks: this.dedupeTracks(p.tracks),
      }))
      .filter((p) => p.tracks.length > 0);
    const plCount = cleanPls.reduce((sum, p) => sum + p.tracks.length, 0);
    return {
      source,
      favorites: cleanFavs,
      playlists: cleanPls,
      stats: {
        total_tracks: cleanFavs.length + plCount,
        total_favorites: cleanFavs.length,
        total_playlists: cleanPls.length,
      },
    };
  }

  private dedupeTracks(tracks: ImportedTrack[]): ImportedTrack[] {
    const seen = new Set<string>();
    const out: ImportedTrack[] = [];
    for (const t of tracks) {
      const title = (t.title || '').trim();
      const artist = (t.artist || '').trim();
      if (!title || !artist) continue;
      const key = this.normalizeKey(title, artist);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        title,
        artist,
        album: t.album?.trim() || undefined,
        duration: Number.isFinite(t.duration) && t.duration > 0 ? Math.round(t.duration) : 0,
        cover_url: t.cover_url?.trim() || undefined,
      });
    }
    return out;
  }

  countExistingDuplicates(preview: ImportPreview): number {
    const existing = new Set(
      this.libraryService.tracks().map((t) => this.normalizeKey(t.title, t.artist))
    );
    const uniqueIncoming = new Set<string>();
    for (const t of preview.favorites) uniqueIncoming.add(this.normalizeKey(t.title, t.artist));
    for (const p of preview.playlists) {
      for (const t of p.tracks) uniqueIncoming.add(this.normalizeKey(t.title, t.artist));
    }
    let dup = 0;
    for (const k of uniqueIncoming) {
      if (existing.has(k)) dup++;
    }
    return dup;
  }

  async importFromLink(url: string): Promise<{ ok: boolean; preview?: ImportPreview; error?: string }> {
    const clean = (url || '').trim();
    if (!clean) {
      return { ok: false, error: 'Вставьте ссылку на плейлист' };
    }
    const base = this.libraryService.getBackendUrl();
    try {
      const res = await fetch(`${base}/api/import/link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authService.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({ url: clean }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return { ok: false, error: data?.error || 'Не удалось прочитать плейлист по ссылке' };
      }
      return {
        ok: true,
        preview: this.buildPreview(data.source || 'link', data.favorites || [], data.playlists || []),
      };
    } catch {
      return { ok: false, error: 'Не удалось подключиться к серверу' };
    }
  }

  extractYandexToken(raw: string): string {
    const trimmed = (raw || '').trim();
    if (!trimmed) return '';
    const match = trimmed.match(/access_token=([^&\s#]+)/i);
    if (match && match[1]) {
      try {
        return decodeURIComponent(match[1]).trim();
      } catch {
        return match[1].trim();
      }
    }
    return trimmed;
  }

  async importYandexLibrary(tokenOrUrl: string): Promise<{ ok: boolean; preview?: ImportPreview; error?: string }> {
    const clean = this.extractYandexToken(tokenOrUrl);
    if (clean.length < 20) {
      return {
        ok: false,
        error: 'Вставьте всю ссылку из адресной строки Яндекса (с access_token=) или сам токен',
      };
    }
    const base = this.libraryService.getBackendUrl();
    try {
      const res = await fetch(`${base}/api/import/yandex`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authService.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({ token: clean }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        return { ok: false, error: data?.error || 'Не удалось импортировать медиатеку Яндекс.Музыки' };
      }
      return {
        ok: true,
        preview: this.buildPreview('yandex', data.favorites || [], data.playlists || []),
      };
    } catch {
      return { ok: false, error: 'Не удалось подключиться к серверу' };
    }
  }

  parsePlainTextList(text: string, playlistTitle = 'Импортированный список'): ImportPreview {
    const lines = (text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));

    const tracks: ImportedTrack[] = [];
    for (const line of lines) {
      const cleaned = line.replace(/^\d+[.)]\s*/, '');
      const match = cleaned.match(/^(.+?)\s+(?:[-–—])\s+(.+)$/);
      if (match) {
        const artist = match[1].trim();
        const title = match[2].trim();
        if (artist && title) {
          tracks.push({ artist, title, duration: 0 });
        }
      }
    }

    if (tracks.length === 0 && lines.length >= 3) {
      const durRe = /^(\d{1,2}):(\d{2})$/;
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(durRe);
        if (m && i >= 2) {
          const duration = Number(m[1]) * 60 + Number(m[2]);
          const artist = lines[i - 1].trim();
          const title = lines[i - 2].trim();
          if (title && artist && !durRe.test(title) && !durRe.test(artist)) {
            tracks.push({ title, artist, duration });
          }
        }
      }
    }

    return this.buildPreview(
      'text',
      [],
      tracks.length ? [{ title: playlistTitle, tracks }] : []
    );
  }

  parseM3u(content: string, playlistTitle: string): ImportPreview {
    const lines = (content || '').split(/\r?\n/);
    const tracks: ImportedTrack[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('#EXTINF:')) continue;
      const match = line.match(/^#EXTINF:(-?\d+(?:\.\d+)?)\s*,(.*)$/);
      if (!match) continue;
      const duration = Math.max(0, Number(match[1]) || 0);
      const label = match[2].trim();
      const parts = label.match(/^(.+?)\s+(?:[-–—])\s+(.+)$/);
      if (parts) {
        tracks.push({
          artist: parts[1].trim(),
          title: parts[2].trim(),
          duration,
        });
      }
    }
    return this.buildPreview(
      'm3u',
      [],
      tracks.length ? [{ title: playlistTitle, tracks }] : []
    );
  }

  parseCsv(content: string, fallbackPlaylistTitle: string): ImportPreview {
    const rows = this.parseCsvRows(content);
    if (rows.length < 2) {
      return this.buildPreview('csv', [], []);
    }
    const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/^\uFEFF/, ''));
    const findCol = (patterns: string[]) =>
      headers.findIndex((h) => patterns.some((p) => h === p || h.includes(p)));

    const titleIdx = findCol(['track name', 'track', 'title', 'название', 'трек', 'name']);
    const artistIdx = findCol(['artist name(s)', 'artist name', 'artist', 'артист', 'исполнитель']);
    const albumIdx = findCol(['album name', 'album', 'альбом']);
    const durIdx = findCol(['duration (ms)', 'duration_ms', 'duration', 'длительность']);
    const plIdx = findCol(['playlist name', 'playlist', 'плейлист']);

    if (titleIdx === -1 || artistIdx === -1) {
      return this.buildPreview('csv', [], []);
    }

    const isMs = durIdx !== -1 && (headers[durIdx].includes('ms') || headers[durIdx].includes('мс'));
    const groups = new Map<string, ImportedTrack[]>();

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const title = (r[titleIdx] || '').trim();
      const rawArtist = (r[artistIdx] || '').trim();
      if (!title || !rawArtist) continue;
      const artist = rawArtist.replace(/;/g, ', ');
      const album = albumIdx !== -1 ? (r[albumIdx] || '').trim() || undefined : undefined;
      let duration = 0;
      if (durIdx !== -1 && r[durIdx]) {
        const rawDur = r[durIdx].trim();
        if (rawDur.includes(':')) {
          const [m, s] = rawDur.split(':').map(Number);
          if (Number.isFinite(m) && Number.isFinite(s)) duration = m * 60 + s;
        } else {
          const n = Number(rawDur);
          if (Number.isFinite(n) && n > 0) duration = isMs || n > 10000 ? n / 1000 : n;
        }
      }
      const groupName =
        (plIdx !== -1 ? (r[plIdx] || '').trim() : '') || fallbackPlaylistTitle;
      const list = groups.get(groupName) || [];
      list.push({ title, artist, album, duration });
      groups.set(groupName, list);
    }

    const playlists: ImportedPlaylist[] = [];
    for (const [title, tracks] of groups.entries()) {
      playlists.push({ title, tracks });
    }
    return this.buildPreview('csv', [], playlists);
  }

  private parseCsvRows(text: string): string[][] {
    const firstLine = (text || '').split(/\r?\n/, 1)[0] || '';
    const delimiter = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === '"') {
        if (inQuotes && next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        row.push(field);
        field = '';
      } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
        if (ch === '\r' && next === '\n') i++;
        row.push(field);
        if (row.some((c) => c.trim().length > 0)) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
    }
    return rows;
  }

  parseJsonExport(raw: string, fallbackName: string): ImportPreview {
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      return this.buildPreview('json', [], []);
    }

    const favorites: ImportedTrack[] = [];
    const playlists: ImportedPlaylist[] = [];

    const mapTrackObj = (item: any): ImportedTrack | null => {
      if (!item || typeof item !== 'object') return null;
      const tr = item.track || item;
      const title = (tr.trackName || tr.title || tr.name || '').toString().trim();
      const artistRaw =
        tr.artistName ||
        tr.artist ||
        (Array.isArray(tr.artists)
          ? tr.artists.map((a: any) => (typeof a === 'string' ? a : a?.name || '')).filter(Boolean).join(', ')
          : '');
      const artist = artistRaw.toString().trim();
      if (!title || !artist) return null;
      const durMs = Number(tr.durationMs || tr.duration_ms || 0);
      const durSec = Number(tr.duration || 0);
      const duration = durMs > 0 ? durMs / 1000 : durSec > 10000 ? durSec / 1000 : durSec;
      return {
        title,
        artist,
        album: (tr.album || tr.albumName || '').toString().trim() || undefined,
        duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
        cover_url: (tr.cover_url || tr.coverUrl || '').toString().trim() || undefined,
      };
    };

    if (Array.isArray(data?.playlists)) {
      for (const pl of data.playlists) {
        const items = Array.isArray(pl?.items)
          ? pl.items
          : Array.isArray(pl?.tracks)
          ? pl.tracks
          : [];
        const tracks = items.map(mapTrackObj).filter((x: ImportedTrack | null): x is ImportedTrack => !!x);
        if (tracks.length > 0) {
          playlists.push({
            title: (pl.name || pl.title || fallbackName).toString().trim(),
            description: (pl.description || '').toString().trim() || undefined,
            cover_url: (pl.cover_url || pl.coverUrl || '').toString().trim() || undefined,
            tracks,
          });
        }
      }
    }

    if (Array.isArray(data?.favorites)) {
      for (const it of data.favorites) {
        const parsed = mapTrackObj(it);
        if (parsed) favorites.push(parsed);
      }
    }

    if (Array.isArray(data?.tracks)) {
      const target = data?.source === 'vk' || !data?.playlists ? favorites : null;
      const mapped = data.tracks
        .map(mapTrackObj)
        .filter((x: ImportedTrack | null): x is ImportedTrack => !!x);
      if (target) {
        target.push(...mapped);
      } else if (mapped.length > 0) {
        playlists.push({ title: fallbackName, tracks: mapped });
      }
    }

    if (Array.isArray(data)) {
      const mapped = data
        .map(mapTrackObj)
        .filter((x: ImportedTrack | null): x is ImportedTrack => !!x);
      if (mapped.length > 0) {
        playlists.push({ title: fallbackName, tracks: mapped });
      }
    }

    const source = typeof data?.source === 'string' ? data.source : 'json';
    return this.buildPreview(source, favorites, playlists);
  }

  async parseFiles(files: File[]): Promise<ImportPreview> {
    const favorites: ImportedTrack[] = [];
    const playlists: ImportedPlaylist[] = [];
    const sources = new Set<string>();

    for (const file of files) {
      if (file.size > 10 * 1024 * 1024) continue;
      const text = await file.text();
      const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Импорт';
      const lower = file.name.toLowerCase();

      let parsed: ImportPreview;
      if (lower.endsWith('.json')) {
        parsed = this.parseJsonExport(text, baseName);
      } else if (lower.endsWith('.csv')) {
        parsed = this.parseCsv(text, baseName);
      } else if (lower.endsWith('.m3u') || lower.endsWith('.m3u8')) {
        parsed = this.parseM3u(text, baseName);
      } else {
        parsed = this.parsePlainTextList(text, baseName);
      }
      if (parsed.stats.total_tracks > 0) {
        sources.add(parsed.source);
        favorites.push(...parsed.favorites);
        playlists.push(...parsed.playlists);
      }
    }

    const label = sources.size === 1 ? Array.from(sources)[0] : sources.size > 1 ? 'multi' : 'files';
    return this.buildPreview(label, favorites, playlists);
  }

  applyImport(
    preview: ImportPreview,
    selectedPlaylistIndices: Set<number>,
    includeFavorites: boolean
  ): ImportApplyResult {
    const baseUrl = this.libraryService.getBackendUrl();
    const existingTracks = [...this.libraryService.tracks()];
    const existingPlaylists = [...this.libraryService.playlists()];
    const byKey = new Map<string, number>();

    existingTracks.forEach((t, idx) => {
      byKey.set(this.normalizeKey(t.title, t.artist), idx);
    });

    let addedTracks = 0;
    let skippedDuplicates = 0;
    let addedFavorites = 0;
    let createdPlaylists = 0;
    const today = new Date().toISOString().split('T')[0];

    const ensureTrack = (imp: ImportedTrack, favorite: boolean, playlistOnly: boolean): Track => {
      const key = this.normalizeKey(imp.title, imp.artist);
      const existingIdx = byKey.get(key);
      if (existingIdx !== undefined) {
        skippedDuplicates++;
        const cur = existingTracks[existingIdx];
        if (favorite && !cur.isFavorite) {
          const updated = { ...cur, isFavorite: true };
          existingTracks[existingIdx] = updated;
          addedFavorites++;
          return updated;
        }
        return cur;
      }

      const id = `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const audioUrl = `${baseUrl}/api/stream?title=${encodeURIComponent(imp.title)}&artist=${encodeURIComponent(imp.artist)}&duration=${Math.round(imp.duration)}&id=${id}`;
      const newTrack: Track = {
        id,
        title: imp.title,
        artist: imp.artist,
        album: imp.album,
        duration: imp.duration,
        audioUrl,
        coverUrl: imp.cover_url ? this.libraryService.formatCoverUrl(imp.cover_url) : undefined,
        genre: '',
        format: 'mp3',
        bitrate: '192 kbps',
        plays: 0,
        isFavorite: favorite,
        addedAt: today,
        playlistOnly,
      };
      byKey.set(key, existingTracks.length);
      existingTracks.push(newTrack);
      addedTracks++;
      if (favorite) addedFavorites++;
      return newTrack;
    };

    if (includeFavorites) {
      for (const imp of preview.favorites) {
        ensureTrack(imp, true, false);
      }
    }

    preview.playlists.forEach((pl, idx) => {
      if (!selectedPlaylistIndices.has(idx)) return;
      const trackIds: string[] = [];
      for (const imp of pl.tracks) {
        const tr = ensureTrack(imp, false, false);
        if (!trackIds.includes(tr.id)) {
          trackIds.push(tr.id);
        }
      }
      if (trackIds.length > 0) {
        const title = pl.title.trim() || 'Импортированный плейлист';
        const newPl: Playlist = {
          id: `pl-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          title,
          description: pl.description || `Импортировано: ${trackIds.length} треков`,
          trackIds,
          coverText: title.slice(0, 2).toUpperCase(),
          coverUrl: pl.cover_url ? this.libraryService.formatCoverUrl(pl.cover_url) : undefined,
        };
        existingPlaylists.push(newPl);
        createdPlaylists++;
      }
    });

    this.libraryService.applyImportedBatch(existingTracks, existingPlaylists);
    return { addedTracks, skippedDuplicates, addedFavorites, createdPlaylists };
  }
}
