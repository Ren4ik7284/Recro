import { Track } from '../models/track.model';

export type LosslessScalingMode = 'studio' | 'spatial' | 'bass' | 'off';
export type AudioQuality = 'lossless' | 'high' | 'auto' | 'data_saver';

export function shuffleArrayPure<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function canUseCrossOriginUrl(url: string, backendUrl: string): boolean {
  if (!url || typeof window === 'undefined') return false;
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isMobile) return false;
  if (url.startsWith('blob:')) return true;

  if (
    url.startsWith('/') ||
    url.startsWith(window.location.origin) ||
    url.includes('/api/stream') ||
    url.includes('recro-player.ru') ||
    url.includes('80.87.202.157') ||
    url.includes('sslip.io')
  ) {
    return true;
  }
  if (backendUrl && url.startsWith(backendUrl)) {
    return true;
  }
  return false;
}

export function resolveEffectiveQualityPure(quality: AudioQuality): string | null {
  if (quality !== 'auto') return quality;
  if (typeof navigator !== 'undefined') {
    const conn = (navigator as any).connection;
    if (conn) {
      if (conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g' || conn.effectiveType === '3g') {
        return 'low';
      }
    }
  }
  return null;
}

export function formatStreamUrlPure(
  track: Track,
  rawActiveBase: string,
  effectiveQuality: string | null
): string {
  let playUrl = (track.audioUrl || '').trim();
  if (playUrl.startsWith('blob:')) return playUrl;
  let activeBase = rawActiveBase;

  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  if (isHttps) {
    if (activeBase.includes('node-home')) {
      activeBase = 'https://node-home.80.87.202.157.sslip.io';
    } else if (activeBase.includes('80.87.202.157')) {
      activeBase = 'https://recro.80.87.202.157.sslip.io';
    } else if (activeBase.includes('177.3.217.64')) {
      activeBase = 'https://recro-player.ru';
    } else if (activeBase.startsWith('http://') && !activeBase.includes('localhost') && !activeBase.includes('127.0.0.1')) {
      activeBase = activeBase.replace(/^http:\/\//, 'https://');
    }
  }

  if (!playUrl && track.title) {
    const cleanTitle = encodeURIComponent(track.title.replace(/\(.*?\)|\[.*?]/g, '').trim());
    const cleanArtist = encodeURIComponent((track.artist || '').replace(/\(.*?\)|\[.*?]/g, '').trim());
    const idParam = track.id && !track.id.startsWith('default-') && !track.id.startsWith('radio-') ? `&id=${encodeURIComponent(track.id)}` : '';
    playUrl = `${activeBase}/api/stream?title=${cleanTitle}&artist=${cleanArtist}${idParam}`;
  }
  if (!playUrl) return '';

  if (playUrl.includes('/api/stream')) {
    const streamIdx = playUrl.indexOf('/api/stream');
    playUrl = `${activeBase}${playUrl.slice(streamIdx)}`;
  } else if (
    playUrl.includes('youtube.com') ||
    playUrl.includes('youtu.be') ||
    playUrl.includes('soundcloud.com')
  ) {
    playUrl = `${activeBase}/api/stream?url=${encodeURIComponent(playUrl)}`;
  } else if (
    track.isLiveStream ||
    track.format === 'stream' ||
    track.id.startsWith('radio-') ||
    track.id.startsWith('default-')
  ) {
    const isDirectCorsRadio =
      playUrl.startsWith('https://') &&
      (playUrl.includes('hostingradio.ru') ||
        playUrl.includes('streamr.ru') ||
        playUrl.includes('somafm.com') ||
        playUrl.includes('vdfm.ru'));
    if (!isDirectCorsRadio) {
      playUrl = `${activeBase}/api/stream?url=${encodeURIComponent(playUrl)}&is_live=true`;
    }
  } else if (playUrl.startsWith('/')) {
    playUrl = `${activeBase}${playUrl}`;
  } else if (!playUrl.startsWith('http://') && !playUrl.startsWith('https://')) {
    playUrl = `${activeBase}/${playUrl}`;
  } else if (!playUrl.startsWith(activeBase)) {
    // External HTTP/HTTPS URLs (Deezer, VK, remote CDN) MUST be proxied through the backend
    // so browser CORS and hotlink protection never fail!
    playUrl = `${activeBase}/api/stream?url=${encodeURIComponent(playUrl)}`;
  }

  if (playUrl.includes('/api/stream')) {
    if (track.isLiveStream && !playUrl.includes('is_live=')) {
      const glue = playUrl.includes('?') ? '&' : '?';
      playUrl = `${playUrl}${glue}is_live=true`;
    }
    if (!playUrl.includes('title=') && track.title) {
      const glue = playUrl.includes('?') ? '&' : '?';
      playUrl = `${playUrl}${glue}title=${encodeURIComponent(track.title)}`;
    }
    if (!playUrl.includes('artist=') && track.artist) {
      const glue = playUrl.includes('?') ? '&' : '?';
      playUrl = `${playUrl}${glue}artist=${encodeURIComponent(track.artist)}`;
    }
    if (!playUrl.includes('quality=') && effectiveQuality) {
      const glue = playUrl.includes('?') ? '&' : '?';
      playUrl = `${playUrl}${glue}quality=${effectiveQuality}`;
    }
    if (!playUrl.includes('id=') && track.id && !track.id.startsWith('default-') && !track.id.startsWith('radio-')) {
      const glue = playUrl.includes('?') ? '&' : '?';
      playUrl = `${playUrl}${glue}id=${encodeURIComponent(track.id)}`;
    }
  }
  return playUrl;
}
