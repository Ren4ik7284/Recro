export function formatCoverUrlPure(
  activeBase: string,
  coverUrl?: string,
  title?: string,
  artist?: string,
  width?: number
): string | undefined {
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const queryParams: string[] = [];
  if (title) queryParams.push(`title=${encodeURIComponent(title)}`);
  if (artist) queryParams.push(`artist=${encodeURIComponent(artist)}`);
  const glue = queryParams.length > 0 ? `&${queryParams.join('&')}` : '';
  const sizeParam = width ? `&w=${width}` : '';

  if (!coverUrl) {
    if (title) {
      return `${activeBase}/api/cover?title=${encodeURIComponent(title)}${artist ? `&artist=${encodeURIComponent(artist)}` : ''}${sizeParam}`;
    }
    return undefined;
  }
  if (coverUrl.startsWith('data:') || coverUrl.startsWith('blob:')) {
    return coverUrl;
  }
  if (coverUrl.includes('/api/cover')) {
    const idx = coverUrl.indexOf('/api/cover');
    let tail = coverUrl.slice(idx).replace(/([?&])w=\d+/g, '$1').replace(/[?&]$/, '').replace('?&', '?');
    if (width) {
      tail += `${tail.includes('?') ? '&' : '?'}w=${width}`;
    }
    return `${activeBase}${tail}`;
  }
  if (coverUrl.startsWith('/')) {
    return `${activeBase}${coverUrl}`;
  }
  if (
    width ||
    coverUrl.includes('ytimg.com') ||
    coverUrl.includes('sndcdn.com') ||
    coverUrl.includes('soundcloud.com') ||
    coverUrl.includes('spotifycdn.com') ||
    coverUrl.includes('scdn.co') ||
    coverUrl.includes('mzstatic.com') ||
    coverUrl.includes('dzcdn.net')
  ) {
    return `${activeBase}/api/cover?url=${encodeURIComponent(coverUrl)}${glue}${sizeParam}`;
  }
  if (isHttps && coverUrl.startsWith('http://')) {
    return coverUrl.replace(/^http:\/\//, 'https://');
  }
  return coverUrl;
}

export function getFallbackCoverUrlPure(
  activeBase: string,
  title?: string,
  artist?: string,
  width?: number
): string {
  const sizeParam = width ? `&w=${width}` : '';
  return `${activeBase}/api/cover?title=${encodeURIComponent(title || 'Track')}&artist=${encodeURIComponent(artist || 'Artist')}${sizeParam}`;
}
