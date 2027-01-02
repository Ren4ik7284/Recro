import { Track } from '../models/track.model';

export function resolveAbsoluteMediaUrl(
  url: string | null | undefined,
  origin: string,
  activeBase: string,
  isHttps: boolean,
  rejectLocalSchemes = false
): string {
  const fallback = `${origin}/icons/icon-512.png`;
  if (!url || typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  if (!trimmed) return fallback;
  if (rejectLocalSchemes && (trimmed.startsWith('blob:') || trimmed.startsWith('data:'))) {
    return fallback;
  }
  if (isHttps && trimmed.startsWith('http://')) {
    const apiCover = `/api/cover?url=${encodeURIComponent(trimmed)}`;
    return activeBase.startsWith('http') ? `${activeBase}${apiCover}` : `${origin}${apiCover}`;
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return trimmed;
  if (trimmed.startsWith('/api/')) {
    return activeBase.startsWith('http') ? `${activeBase}${trimmed}` : `${origin}${trimmed}`;
  }
  return `${origin}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

export function notifyAndroidMediaBridge(
  track: Track | null,
  isPlaying: boolean,
  activeBase: string,
  currentTimeSec: number,
  durationSec: number
): void {
  if (typeof window === 'undefined') return;
  const bridge = (window as any).AndroidMediaBridge;
  if (!bridge) return;
  try {
    if (!track) {
      bridge.clearMediaSession();
      return;
    }
    const isHttps = window.location.protocol === 'https:';
    const coverUrl = resolveAbsoluteMediaUrl(track.coverUrl, window.location.origin, activeBase, isHttps, false);
    const posMs = Math.max(0, Math.round((currentTimeSec || 0) * 1000));
    const durMs = Math.max(0, Math.round((durationSec || 0) * 1000));
    bridge.updateMediaSession(track.title || 'Recro Track', track.artist || 'Recro', coverUrl, isPlaying, posMs, durMs);
  } catch (e) {
    console.warn('[AudioService] AndroidMediaBridge error:', e);
  }
}

export function updateBrowserMediaMetadata(
  track: Track,
  activeBase: string,
  sizedCoverUrl?: string
): void {
  if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
  const title = (track.title || 'Recro Track').trim();
  const artist = (track.artist || 'Recro').trim();
  const album = (track.album || 'Recro Music').trim();
  try {
    const origin = window.location.origin;
    const isHttps = window.location.protocol === 'https:';
    const cover = resolveAbsoluteMediaUrl(sizedCoverUrl || track.coverUrl, origin, activeBase, isHttps, true);
    const isDefault = cover.endsWith('/icons/icon-512.png');
    const artwork: MediaImage[] = [];
    if (!isDefault) {
      artwork.push(
        { src: cover, sizes: '512x512' },
        { src: cover, sizes: '256x256' },
        { src: cover, sizes: '128x128' },
      );
    }
    artwork.push(
      { src: `${origin}/icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
      { src: `${origin}/icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
    );

    navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album, artwork });
    if (typeof document !== 'undefined') {
      document.title = `${title} • ${artist} | Recro`;
    }
  } catch {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Recro Music' });
    } catch {}
  }
}
