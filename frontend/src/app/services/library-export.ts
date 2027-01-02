import { Track, Playlist, RadioStation } from '../models/track.model';

export function resizeImageFilePure(file: File, maxDimension = 500, quality = 0.85): Promise<string> {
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

export function buildLibraryBackupJson(
  tracks: Track[],
  playlists: Playlist[],
  radioStations: RadioStation[]
): string {
  const backupData = {
    version: 1,
    exportedAt: new Date().toISOString(),
    tracks: tracks.filter((t) => !t.audioUrl.startsWith('blob:')),
    playlists,
    radioStations,
  };
  return JSON.stringify(backupData, null, 2);
}

export function computeLibraryImportDiff(
  content: string,
  currentTracks: Track[],
  currentPlaylists: Playlist[],
  currentStations: RadioStation[]
): {
  newTracks: Track[];
  newPlaylists: Playlist[];
  newStations: RadioStation[];
} {
  let data: any;
  try {
    data = JSON.parse(content);
  } catch {
    throw new Error('Некорректный JSON файл бэкапа — не удалось разобрать файл');
  }
  if (!data || typeof data !== 'object') {
    throw new Error('Некорректный формат файла бэкапа');
  }

  const newTracks: Track[] = [];
  if (Array.isArray(data.tracks)) {
    const existingIds = new Set(currentTracks.map((x) => x.id));
    const existingUrls = new Set(currentTracks.map((x) => x.audioUrl).filter(Boolean));
    for (const t of data.tracks) {
      if (t && t.id && t.title && !existingIds.has(t.id) && (!t.audioUrl || !existingUrls.has(t.audioUrl))) {
        newTracks.push(t);
        existingIds.add(t.id);
        if (t.audioUrl) existingUrls.add(t.audioUrl);
      }
    }
  }

  const newPlaylists: Playlist[] = [];
  if (Array.isArray(data.playlists)) {
    for (const p of data.playlists) {
      if (p && p.id && p.title && !currentPlaylists.some((x) => x.id === p.id)) {
        newPlaylists.push(p);
      }
    }
  }

  const newStations: RadioStation[] = [];
  if (Array.isArray(data.radioStations)) {
    for (const s of data.radioStations) {
      if (s && s.id && s.name && s.streamUrl && !currentStations.some((x) => x.id === s.id || x.streamUrl === s.streamUrl)) {
        newStations.push(s);
      }
    }
  }

  return { newTracks, newPlaylists, newStations };
}
