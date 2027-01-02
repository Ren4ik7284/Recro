import { HistoryItem, WrappedStats } from './auth.service';

export function readHistoryFromIdbPure(
  db: IDBDatabase | null,
  key: string
): Promise<HistoryItem[] | null> {
  if (!db) return Promise.resolve(null);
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

export function writeHistoryToIdbPure(
  db: IDBDatabase | null,
  key: string,
  list: HistoryItem[]
): Promise<void> {
  if (!db) return Promise.resolve();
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

export function deleteHistoryFromIdbPure(db: IDBDatabase | null, key: string): Promise<void> {
  if (!db) return Promise.resolve();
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

export function computeWrappedStatsPure(history: HistoryItem[], username: string): WrappedStats {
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
    const trackKey = h.track_id || `${h.track_artist} - ${h.track_title}`;
    const tEntry = trackCounts.get(trackKey);
    if (tEntry) {
      tEntry.count++;
    } else {
      trackCounts.set(trackKey, { item: h, count: 1 });
    }

    if (h.track_artist && h.track_artist.trim()) {
      const a = h.track_artist.trim();
      artistCounts.set(a, (artistCounts.get(a) || 0) + 1);
    }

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
    .map(([artist, plays]) => ({ artist, plays }));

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
