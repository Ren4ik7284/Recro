import { Track, Playlist, RadioStation } from '../models/track.model';

export function mergeTrackListsPure(
localTracks: Track[],
cloudTracks: Track[],
deletedIds: Set<string>
): { merged: Track[]; hasNewLocal: boolean } {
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

  const mergedMap = new Map<string, Track>();
  const titleArtistMap = new Map<string, string>();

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

export function mergePlaylistListsPure(local: Playlist[], cloud: Playlist[]): { mergedPlaylists: Playlist[]; hasNewLocalPlaylists: boolean } {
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

export function sanitizeStationsPure(stations: RadioStation[], defaultRadioStations: RadioStation[]): RadioStation[] {
  if (!Array.isArray(stations) || stations.length === 0) {
    return [...defaultRadioStations];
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

  for (const def of defaultRadioStations) {
    const existing = sanitized.find((s) => s.id === def.id || (s.name && s.name.toLowerCase() === def.name.toLowerCase()));
    if (!existing) {
      sanitized.push(def);
    } else if (!existing.favicon && def.favicon) {
      existing.favicon = def.favicon;
    }
  }

  return sanitized;
}

export function sanitizeTracksPure(tracks: Track[], backendUrl: string): Track[] {
  if (!Array.isArray(tracks)) return [];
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
      if (audioUrl.includes('80.87.202.157') && !audioUrl.includes('node-home')) {
        audioUrl = audioUrl.replace(/https?:\/\/(recro\.)?80\.87\.202\.157(\.sslip\.io)?(:3000|:8085)?/, 'https://recro-player.vercel.app');
      } else if (audioUrl.includes('177.3.217.64')) {
        audioUrl = audioUrl.replace(/https?:\/\/(recro\.)?177\.3\.217\.64(\.sslip\.io)?(:3000|:8085)?/, 'https://recro-player.vercel.app');
      } else if (audioUrl.includes('recro-player.ru')) {
        audioUrl = audioUrl.replace(/https?:\/\/(api\.|www\.)?recro-player\.ru/, 'https://recro-player.vercel.app');
      } else if (audioUrl.startsWith('http://') && !audioUrl.includes('localhost') && !audioUrl.includes('127.0.0.1')) {
        audioUrl = audioUrl.replace(/^http:\/\//, 'https://');
      }

      if (coverUrl) {
        if (coverUrl.includes('80.87.202.157') && !coverUrl.includes('node-home')) {
          coverUrl = coverUrl.replace(/https?:\/\/(recro\.)?80\.87\.202\.157(\.sslip\.io)?(:3000|:8085)?/, 'https://recro-player.vercel.app');
        } else if (coverUrl.includes('177.3.217.64')) {
          coverUrl = coverUrl.replace(/https?:\/\/(recro\.)?177\.3\.217\.64(\.sslip\.io)?(:3000|:8085)?/, 'https://recro-player.vercel.app');
        } else if (coverUrl.includes('recro-player.ru')) {
          coverUrl = coverUrl.replace(/https?:\/\/(api\.|www\.)?recro-player\.ru/, 'https://recro-player.vercel.app');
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
