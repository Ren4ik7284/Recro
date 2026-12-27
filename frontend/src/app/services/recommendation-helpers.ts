import { Track, MixMood, MixLanguage } from '../models/track.model';

export type { MixMood };

export interface TasteVector {
  energy: number;     // 0 (ambient/soft) -> 1 (heavy bass/phonk/rock)
  tempo: number;      // 0 (slow <80 BPM) -> 1 (fast >140 BPM)
  acoustic: number;   // 0 (electronic/synthesized) -> 1 (live instruments/acoustic)
  hiphop: number;     // 0..1 weight
  rock: number;       // 0..1 weight
  electronic: number; // 0..1 weight
  pop: number;        // 0..1 weight
  chill: number;      // 0..1 weight
}

export const DEFAULT_TASTE_VECTOR: TasteVector = {
  energy: 0.5,
  tempo: 0.5,
  acoustic: 0.35,
  hiphop: 0.2,
  rock: 0.3,
  electronic: 0.3,
  pop: 0.3,
  chill: 0.3,
};

export const STARTER_MIX_TRACKS: Track[] = [
  // --- Russian / CIS Tracks ---
  {
    id: 'starter-ru-1',
    title: 'Полковнику никто не пишет',
    artist: 'Би-2',
    duration: 293,
    audioUrl: '/api/stream?title=%D0%9F%D0%BE%D0%BB%D0%BA%D0%BE%D0%B2%D0%BD%D0%B8%D0%BA%D1%83%20%D0%BD%D0%B8%D0%BA%D1%82%D0%BE%20%D0%BD%D0%B5%20%D0%BF%D0%B8%D1%88%D0%B5%D1%82&artist=%D0%91%D0%B8-2',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/44bb978e8749e1e2474fcf376f5f90bc/500x500.jpg',
    genre: 'Rock',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-2',
    title: 'Close Eyes',
    artist: 'DVRST',
    duration: 132,
    audioUrl: '/api/stream?title=Close%20Eyes&artist=DVRST',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/98bb1cb76241b714b13a7c642e13eb98/500x500.jpg',
    genre: 'Drift Phonk',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-3',
    title: 'Группа крови',
    artist: 'Кино',
    duration: 285,
    audioUrl: '/api/stream?title=%D0%93%D1%80%D1%83%D0%BF%D0%BF%D0%B0%20%D0%BA%D1%80%D0%BE%D0%B2%D0%B8&artist=%D0%9A%D0%B8%D0%BD%D0%BE',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/0bfa8c7161b9a1eb4019a5fa1c93a89a/500x500.jpg',
    genre: 'Rock',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-4',
    title: 'Кукла колдуна',
    artist: 'Король и Шут',
    duration: 203,
    audioUrl: '/api/stream?title=%D0%9A%D1%83%D0%BA%D0%BB%D0%B0%20%D0%BA%D0%BE%D0%BB%D0%B4%D1%83%D0%BD%D0%B0&artist=%D0%9A%D0%BE%D1%80%D0%BE%D0%BB%D1%8C%20%D0%B8%20%D0%A8%D1%83%D1%82',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/6ca17dfcb2e44e2fa8a1bf19544a04aa/500x500.jpg',
    genre: 'Punk Rock',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-5',
    title: 'Отпускай',
    artist: 'Три дня дождя',
    duration: 172,
    audioUrl: '/api/stream?title=%D0%9E%D1%82%D0%BF%D1%83%D1%81%D0%BA%D0%B0%D0%B9&artist=%D0%A2%D1%80%D0%B8%20%D0%B4%D0%BD%D1%8F%20%D0%B4%D0%BE%D0%B6%D0%B4%D1%8F',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/5f58c735d4cb680c10b7ee2e7fb7da58/500x500.jpg',
    genre: 'Rock / Alternative',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-6',
    title: 'Стрелы',
    artist: 'Markul, Тося Чайкина',
    duration: 168,
    audioUrl: '/api/stream?title=%D0%A1%D1%82%D1%80%D0%B5%D0%BB%D1%8B&artist=Markul%2C%20%D0%A2%D0%BE%D1%81%D1%8F%20%D0%A7%D0%B0%D0%B9%D0%BA%D0%B8%D0%BD%D0%B0',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/5c35b8026132d039537bc2c0e86b0337/500x500.jpg',
    genre: 'Pop / Rap',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-7',
    title: 'Выше домов',
    artist: 'Сироткин',
    duration: 215,
    audioUrl: '/api/stream?title=%D0%92%D1%8B%D1%88%D0%B5%20%D0%B4%D0%BE%D0%BC%D0%BE%D0%B2&artist=%D0%A1%D0%B8%D1%80%D0%BE%D1%82%D0%BA%D0%B8%D0%BD',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/98bb1cb76241b714b13a7c642e13eb98/500x500.jpg',
    genre: 'Indie / Pop',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-8',
    title: 'Судно (Борис Рыжий)',
    artist: 'Молчат Дома',
    duration: 141,
    audioUrl: '/api/stream?title=%D0%A1%D1%83%D0%B4%D0%BD%D0%BE%20(%D0%91%D0%BE%D1%80%D0%B8%D1%81%20%D0%A0%D1%8B%D0%B6%D0%B8%D0%B9)&artist=%D0%9C%D0%BE%D0%BB%D1%87%D0%B0%D1%82%20%D0%94%D0%BE%D0%BC%D0%B0',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/86a9a95782782e441ea636a0d241d7d2/500x500.jpg',
    genre: 'Post-Punk / Synthwave',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-9',
    title: 'Огней',
    artist: 'SALUKI',
    duration: 184,
    audioUrl: '/api/stream?title=%D0%9E%D0%B3%D0%BD%D0%B5%D0%B9&artist=SALUKI',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/36b856b377ee13dfbb74f9d452d3a827/500x500.jpg',
    genre: 'Hip-Hop / Alternative',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-10',
    title: 'Положение',
    artist: 'Скриптонит',
    duration: 283,
    audioUrl: '/api/stream?title=%D0%9F%D0%BE%D0%BB%D0%BE%D0%B6%D0%B5%D0%BD%D0%B8%D0%B5&artist=%D0%A1%D0%BA%D1%80%D0%B8%D0%BF%D1%82%D0%BE%D0%BD%D0%B8%D1%82',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/c7cb7efbb5a999bb57c3fcbfa5290b9b/500x500.jpg',
    genre: 'Hip-Hop / Rap',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-11',
    title: 'Life',
    artist: 'Zivert',
    duration: 188,
    audioUrl: '/api/stream?title=Life&artist=Zivert',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/c0f86a9f4c3cbcc898cfda034446dfc0/500x500.jpg',
    genre: 'Pop / Dance',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-ru-12',
    title: 'Я так соскучился',
    artist: 'Порнофильмы',
    duration: 213,
    audioUrl: '/api/stream?title=%D0%AF%20%D1%82%D0%B0%D0%BA%20%D1%81%D0%BE%D1%81%D0%BA%D1%83%D1%87%D0%B8%D0%BB%D1%81%D1%8F&artist=%D0%9F%D0%BE%D1%80%D0%BD%D0%BE%D1%84%D0%B8%D0%BB%D1%8C%D0%BC%D1%8B',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/88b8f2d5c3da49b380387431e33d0eb6/500x500.jpg',
    genre: 'Punk Rock',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },

  // --- Foreign / International Tracks (Alternative Metal / Shoegaze / Underground Phonk / Jerk) ---
  {
    id: 'starter-en-1',
    title: 'Change (In the House of Flies)',
    artist: 'Deftones',
    duration: 300,
    audioUrl: '/api/stream?title=Change%20(In%20the%20House%20of%20Flies)&artist=Deftones',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/98bb1cb76241b714b13a7c642e13eb98/500x500.jpg',
    genre: 'Alternative Metal / Shoegaze',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-2',
    title: 'Just Your Doll',
    artist: 'Snow Strippers',
    duration: 165,
    audioUrl: '/api/stream?title=Just%20Your%20Doll&artist=Snow%20Strippers',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/6c65b1cbca5aa2771b0292b3bafe6288/500x500.jpg',
    genre: 'Electronic / Jerk',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-3',
    title: 'Is It Really You?',
    artist: 'Loathe',
    duration: 288,
    audioUrl: '/api/stream?title=Is%20It%20Really%20You%3F&artist=Loathe',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/e00f95ecb2649666cfeb317f2be021a8/500x500.jpg',
    genre: 'Shoegaze / Alt-Metal',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-4',
    title: 'Ball',
    artist: 'Eryn Martin',
    duration: 172,
    audioUrl: '/api/stream?title=Ball&artist=Eryn%20Martin',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/6a7605d311394b3063fec65a19fb0962/500x500.jpg',
    genre: 'Ambient Trap',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-5',
    title: 'Murder In My Mind',
    artist: 'Kordhell',
    duration: 145,
    audioUrl: '/api/stream?title=Murder%20In%20My%20Mind&artist=Kordhell',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/4488b39c065f3775f0aee7bb059ee20a/500x500.jpg',
    genre: 'Drift Phonk',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-6',
    title: 'Suffocation',
    artist: 'Crystal Castles',
    duration: 242,
    audioUrl: '/api/stream?title=Suffocation&artist=Crystal%20Castles',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/03f0bbfb776269dfb48c0aee7144e54a/500x500.jpg',
    genre: 'Dark Electronic / Witch House',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-7',
    title: 'Be Quiet and Drive (Far Away)',
    artist: 'Deftones',
    duration: 212,
    audioUrl: '/api/stream?title=Be%20Quiet%20and%20Drive%20(Far%20Away)&artist=Deftones',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/4ee6246aa577ebaf16b25a388f72aa98/500x500.jpg',
    genre: 'Alternative Rock / Shoegaze',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-8',
    title: 'CtrlAltDelete',
    artist: 'Bones',
    duration: 156,
    audioUrl: '/api/stream?title=CtrlAltDelete&artist=Bones',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/d513725c4ef68ee410dfa6c7ecb1e5fe/500x500.jpg',
    genre: 'Cloud Rap / Underground',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-9',
    title: 'COWBELL WARRIOR!',
    artist: 'SXMPRA',
    duration: 110,
    audioUrl: '/api/stream?title=COWBELL%20WARRIOR!&artist=SXMPRA',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/1aaee19ceba8d88e612cbff0a6f44383/500x500.jpg',
    genre: 'Drift Phonk',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-10',
    title: 'Glimpse of Us',
    artist: 'Joji',
    duration: 233,
    audioUrl: '/api/stream?title=Glimpse%20of%20Us&artist=Joji',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/86a9a95782782e441ea636a0d241d7d2/500x500.jpg',
    genre: 'Lo-Fi / R&B',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-11',
    title: 'Ginseng Strip 2002',
    artist: 'Yung Lean',
    duration: 184,
    audioUrl: '/api/stream?title=Ginseng%20Strip%202002&artist=Yung%20Lean',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/7864aa9c80d5d5a71f005470d0879e60/500x500.jpg',
    genre: 'Cloud Rap / Underground',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'starter-en-12',
    title: 'Smells Like Teen Spirit',
    artist: 'Nirvana',
    duration: 301,
    audioUrl: '/api/stream?title=Smells%20Like%20Teen%20Spirit&artist=Nirvana',
    coverUrl: 'https://e-cdns-images.dzcdn.net/images/cover/8ee2f1c834a5d8ee9fb4d8b63e9f4d1e/500x500.jpg',
    genre: 'Grunge / Rock',
    format: 'mp3',
    plays: 0,
    isFavorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
  },
];

export interface PlayRecord {
  lastPlayed: number;   // timestamp in ms
  playCount24h: number; // plays within the last 24 hours
  history: number[];    // timestamps of plays within last 48 hours
}

export function normalizeArtist(artist?: string): string {
  if (!artist) return '';
  const cleaned = artist
    .toLowerCase()
    .split(/\s+(?:feat\.?|ft\.?|with|[xх]|&|при\s+уч(?:\.|астии)?|с\s+участием|фит\.?)\s+|[&,/]|\s+[-–—+]\s+/iu)[0]
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === 'madkid' || cleaned === 'мадкид' || cleaned === 'мадкидд') return 'madk1d';
  if (cleaned === 'капсайз' || cleaned === 'ккапсайз') return 'cupsize';
  if (cleaned === 'жанулька') return 'zhanulka';
  if (cleaned === 'унки') return 'unki';
  if (cleaned === 'виллиан' || cleaned === 'вильян' || cleaned === 'v llan' || cleaned === 'vlln') return 'villian';
  if (cleaned === 'фортуна 812') return 'fortuna 812';
  if (cleaned === 'темный принц') return 'тёмный принц';
  if (cleaned === 'аквакей') return 'aquakey';
  if (cleaned === 'онда андар' || cleaned === 'онда андер' || cleaned === 'ондаандар' || cleaned === 'унда ундер' || cleaned === 'onda andar' || cleaned === 'onda under') return 'unda under';
  if (cleaned === 'lil kid' || cleaned === 'lil kidd' || cleaned === 'lilkidd' || cleaned === 'лилкид' || cleaned === 'лилкидд' || cleaned === 'лил кид' || cleaned === 'лил кидд') return 'lil kidd';
  if (cleaned === 'бугши' || cleaned === 'boogshi') return 'boogshi';
  if (cleaned === 'сквор' || cleaned === 'скворе' || cleaned === 'sqwore') return 'sqwore';
  if (cleaned === 'автоспорт' || cleaned === 'avtosport') return 'автоспорт';
  if (cleaned === 'айвикрафт' || cleaned === 'ivycraft') return 'ivycraft';
  if (cleaned === 'кудокуши' || cleaned === 'kudokushi') return 'kudokushi';
  return cleaned;
}

export function extractAllArtists(artist?: string, title?: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (raw?: string) => {
    if (!raw) return;
    const cleaned = raw
      .replace(/\.(mp3|wav|flac|m4a|aac|ogg)$/i, ' ')
      .replace(/\(.*?\)|\[.*?]|{.*?}/g, ' ')
      .replace(/\b(prod|official|video|audio|lyrics|lyric|remastered|hd|hq|4k|visualizer|clip|клип|премьера|slowed|reverb|speed up|sped up|remix|part|mp3)\b.*/iu, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 2) {
      const lower = cleaned.toLowerCase();
      if (!seen.has(lower) && lower !== 'mp3' && lower !== 'part' && lower !== 'remix' && lower !== 'prod') {
        seen.add(lower);
        result.push(cleaned);
      }
    }
  };

  const splitPattern = /\s+(?:feat\.?|ft\.?|with|[xх]|&|при\s+уч(?:\.|астии)?|с\s+участием|фит\.?)\s+|[&,/]|\s+[-–—+]\s+/iu;

  if (artist && artist.trim()) {
    const parts = artist.split(splitPattern);
    for (const part of parts) {
      addCandidate(part);
    }
  }

  if (title && title.trim()) {
    // 1. Explicit feat markers in title (feat, ft, при уч, с участием, фит)
    const featMatches = title.match(/(?:feat\.?|ft\.?|при\s+уч(?:\.|астии)?|с\s+участием|фит\.?)\s+([^()\[\]\-,]+)/giu);
    if (featMatches) {
      for (const fm of featMatches) {
        const stripped = fm.replace(/^(?:feat\.?|ft\.?|при\s+уч(?:\.|астии)?|с\s+участием|фит\.?)\s+/iu, '');
        const parts = stripped.split(splitPattern);
        for (const part of parts) {
          addCandidate(part);
        }
      }
    }

    // 2. Title "х / x / &" co-artist (e.g. "Телепорт х Онда Андар", "Track & OtherArtist")
    const titleCollabMatches = title.match(/\s+[-–—xх&]\s+([^\(\)\[\]]+)/giu);
    if (titleCollabMatches) {
      for (const tcm of titleCollabMatches) {
        const stripped = tcm.replace(/^\s+[-–—xх&]\s+/iu, '');
        const parts = stripped.split(splitPattern);
        for (const part of parts) {
          addCandidate(part);
        }
      }
    }

    // 3. Parentheses co-artist: e.g. "(x Онда Андар)", "(онда андар)"
    const parenMatches = title.match(/\(([^)]+)\)|\[([^\]]+)\]/gu);
    if (parenMatches) {
      for (const pm of parenMatches) {
        const inner = pm.slice(1, -1).trim();
        if (/^(?:official|video|audio|lyrics|lyric|remastered|hd|hq|4k|visualizer|clip|клип|премьера|slowed|reverb|speed up|sped up|remix|part|prod)/i.test(inner)) {
          continue;
        }
        if (/^(?:feat\.?|ft\.?|при\s+уч(?:\.|астии)?|с\s+участием|фит\.?|[xх&])\s+/iu.test(inner)) {
          const stripped = inner.replace(/^(?:feat\.?|ft\.?|при\s+уч(?:\.|астии)?|с\s+участием|фит\.?|[xх&])\s+/iu, '');
          for (const p of stripped.split(splitPattern)) {
            addCandidate(p);
          }
        }
      }
    }
  }

  return result;
}

export function isCollaborationTrack(
  track: Track,
  seedArtists: string[]
): { isCollab: boolean; isDirectSeedFeat: boolean; coArtists: string[] } {
  const allArtists = extractAllArtists(track.artist, track.title);
  const normalizedAll = allArtists.map((a) => normalizeArtist(a)).filter(Boolean);
  const normalizedSeeds = seedArtists.map((a) => normalizeArtist(a)).filter(Boolean);

  const matchedSeed = normalizedAll.find((a) => normalizedSeeds.includes(a));
  const isDirectSeedFeat = Boolean(matchedSeed && normalizedAll.length > 1);
  const coArtists = normalizedAll.filter((a) => !normalizedSeeds.includes(a));

  return {
    isCollab: normalizedAll.length > 1,
    isDirectSeedFeat,
    coArtists,
  };
}

export const KNOWN_RUSSIAN_LATIN_ARTISTS = new Set<string>([
  'miyagi', 'andy panda', 'morgenshtern', 'kizaru', 'big baby tape', 'og buda',
  'macan', 'scally milano', 'uglystephan', 'mayot', 'soda luv', '163onmyneck',
  'oxxxymiron', 'markul', 'obladaet', 'saluki', 'boulevard depo', 'jeembo',
  'pharaoh', 'scriptonite', 'skryptonite', 'loqiemean', 'noize mc', 'anacondaz',
  'face', 'gone fludd', 'gone.fludd', 'flesh', 'lizer', 'thrill pill', 'platina',
  'dvrst', 'shadowraze', 'zxcursed', 'hikikomori kai',
  'kostromin', 'gidayyat', 'kambulat', 'the limba', 'jony',
  'hammali', 'navai', 'jah khalib', 'rauf', 'faik', 'mot', 'basta', 'noggano',
  'max korzh', 'feduk', 'eldzhey', 'allj', 'slava marlow', 'instasamka',
  'sqwoz bab', 'dava', 'dead blonde', 'gspd', 'cmh', 'dk', 'mzlff',
  'serebro', 'tatu', 'little big', 'ic3peak', 'shortparis', 'motorama',
  'molchat doma', 'ssshhhiiittt', 'buerak', 'plamenev', 'radio tapok',
  'pyrokinesis', 'stigmata', 'amatory', 'slot', 'louna', 'epidemia',
  'alblak 52', 'friendly thug', 'friendly thug 52 ngg', 'bushido zho', 'heronwater',
  'toxi$', 'toxis', 'kai angel', '9mice', 'viperr', 'icegergert', 'pepel nahudi',
  'aarne', 'lovv66', 'seemee', 'yungway', 'pinq', 'lil krystalll', 'lil krystall', 'white punk',
  'yanix', 'rocket', 't-fest', '104', 'truwer', 'niman', 'tumaniyo', 'i61',
  'grebz', 'thomas mraz', 'atl', 'horus', 'sirotkin', 'zoloto', 'green apelsin',
  'cream soda', 'poshlaya molly', 'tri dnya dozhdya', 'kosmonavtov net', 'smetana band',
  'dzhizus', 'mukka', 'playingtheangel', 'xcho', 'janaga', 'andro', 'elman',
  'gafur', 'toni', 'mona', 'klava coca', 'mary gu', 'dora', 'mia boyka',
  'zivert', 'mari kraimbrery', 'misha marvin', 'timati', 'egor kreed', 'hanna',
  'nyusha', 'iowa', 'pizza', 'aria', 'kipelov', 'wildways', 'neverlove',
  'zveri', 'lumen', 'splin', 'bi-2', 'zemfira', 'mumiy troll', 'ddt',
  'nautilus pompilius', 'sektor gaza', 'leningrad', 'mnogoznaal', 'nervy',
  'valentin strykalo', 'polnalyubvi', 'antoha mc', 'detsl', 'smoki mo', 'rem digga',
  'kaspiyskiy gruz', 'centr', 'kasta', 'bad balance', 'artik & asti', 'artik and asti',
  'anna asti', 'gayazovs brothers', 'gayazov$ brother$', 'intelligency', 'rsac',
  'shokk', 'schokk', 'endspiel', 'endshpil', 'polina gagarina', 'sergey lazarev',
  'dima bilan', 'maksim', 'glukoza', 'uma2rman', 'bravo', 'alisa', 'piknik',
  'agata kristi', 'krematoriy', 'akvarium', 'the hatters', 'kishlak', 'autizm',
  'autism', 'krec', 'vitya ak', 'ak-47', 'l\'one', 'lone', 'kavabanga', 'depo',
  'kolibri', 'pasosh', 'ploho', 'pompeya', 'tesla boy', 'manizha', 'kate nv',
  'enjoykin', '5\'nizza', 'sunsaay', 'sunsay', 'boombox', 'okean elzy', 'dakhabrakha',
  'onuka', 'the chemodan', 'brick bazuka', 'ou 74', 'triagrutrika', 'tgk', '100pro',
  'bicycles for afghanistan', 'glintshake', 'on-the-go', 'therr maitz', 'kedr livanskiy',
  'lyapis trubetskoy', 'brutto', 'vopli vidoplyasova', 'ramil',
  'madkid', 'madk1d', 'cupsize', 'zhanulka', 'unki', 'dakook', '13karat', 'polmateri',
  'aipfs', 'midix', 'serega pirat', 'fallen777angel', 'fortuna 812', 'doxxxelll', 'kristiee', 'bond s knopkoy',
  'villian', 'v!ll!an', 'aquakey', 'whole lotta swag', '4jaycard',
  'onda andar', 'unda under', 'ivycraft', 'kudokushi', 'odasu', 'sh0tty',
  'mapt0v', 'volhey', 'автоспорт', 'перемотка', 'буерак', 'дурной вкус',
  'увула', 'где фантом', 'где фантом?', 'ssshhhiiittt', 'ssshhhiiittt!',
  'щенки', 'свидетельство о смерти', 'конец солнечных дней', 'горемыка',
  'петля пристрастия', 'электрофорез', 'дайте танк', 'дайте танк (!)',
  'mirele', 'mirel', 'lil kidd', 'лилкидд', 'boogshi'
]);

export const KNOWN_FOREIGN_SCENE_ARTISTS = new Set<string>([
  'snow strippers', 'jaydes', 'crucify april', 'skullface', 'juicebox',
  'fakemink', 'chasingwhiterabbits', 'lots of hands', 'jades', 'nowayback', 'yom', 'cult member',
  'otuka', 'akkiemi', 'h4rtbrkr', 'sinister sane', 'laydownrot', 'auratoshi', 'duskydemise archive',
  'bbygirl', 'kempachii', 'locked23', 'cynipal', 'julia wolf', 'eryn martin',
  'bladee', 'ecco2k', 'yung lean', 'black kray', 'sickboyrari', 'keshore',
  'deftones', 'team sleep', 'crosses', 'loathe', 'narrow head', 'hum', 'failure',
  'katatonia', 'tool', 'a perfect circle', 'chevelle', 'alice in chains',
  'fleshwater', 'whirr', 'nothing', 'superheaven', 'title fight', 'pantera',
  'kordhell', 'sxmpra', 'freddie dredd', 'ghostemane', 'suicideboys', 'bones',
  'xavier wulf', 'lil peep', 'scarlxrd', 'pastel ghost', 'crystal castles',
  'sidewalks and skeletons', 'mr kitty', 'joji'
]);

export function isRussianArtist(artist?: string): boolean {
  if (!artist) return false;
  if (/[а-яё]/i.test(artist)) return true;

  const parts = extractAllArtists(artist);
  for (const part of parts) {
    if (/[а-яё]/i.test(part)) return true;
    const norm = normalizeArtist(part);
    if (!norm) continue;
    if (KNOWN_RUSSIAN_LATIN_ARTISTS.has(norm)) return true;
    for (const known of KNOWN_RUSSIAN_LATIN_ARTISTS) {
      if (norm === known || norm.startsWith(known + ' ') || norm.endsWith(' ' + known) || norm.includes(' ' + known + ' ')) {
        return true;
      }
    }
  }

  const norm = normalizeArtist(artist);
  if (!norm) return false;
  if (KNOWN_RUSSIAN_LATIN_ARTISTS.has(norm)) return true;
  for (const known of KNOWN_RUSSIAN_LATIN_ARTISTS) {
    if (norm === known || norm.startsWith(known + ' ') || norm.endsWith(' ' + known) || norm.includes(' ' + known + ' ')) {
      return true;
    }
  }
  return false;
}

export function isRussianTrack(track: { title?: string; artist?: string; genre?: string }): boolean {
  if (!track) return false;
  const rawTitle = track.title || '';
  const rawArtist = track.artist || '';

  if (/[а-яё]/i.test(rawArtist)) return true;
  if (isRussianArtist(rawArtist)) return true;

  const cleanTitle = rawTitle
    .replace(/\(.*?\)|\[.*?]|{.*?}/g, ' ')
    .replace(/\b(feat|ft|prod|official|video|audio|lyrics|lyric|remastered|hd|hq|4k|visualizer|clip|клип|премьера|концерт|перевод|субтитры|кавер|cover)\b.*/i, ' ')
    .trim();

  if (/[а-яё]/i.test(cleanTitle)) return true;

  return false;
}

export function resolveEffectiveLanguage(
  configuredLang: MixLanguage,
  currentTrack?: Track | null,
  isCyrillicLibrary: boolean = false
): MixLanguage {
  if (configuredLang === 'ru') return 'ru';
  if (configuredLang === 'en') return 'en';
  // If configured as 'all' (default), respect 'all' so multilingual & Latin-titled tracks by CIS/underground artists aren't blocked!
  return 'all';
}

export function isTrackLanguageMatch(track: { title?: string; artist?: string; genre?: string }, lang: MixLanguage): boolean {
  if (!track) return false;
  if (lang === 'all') return true;

  const isRu = isRussianTrack(track);

  if (lang === 'ru') {
    return isRu;
  }

  if (lang === 'en') {
    return !isRu;
  }

  return true;
}

export function normalizeTitle(title?: string): string {
  if (!title) return '';
  const cleaned = title
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?]|{.*?}/g, ' ')
    .replace(/\b(feat|ft|prod|official|video|audio|lyrics|lyric|remastered|hd|hq|4k|visualizer|clip|клип|премьера)\b.*/i, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === 'tamagotchi' || cleaned === 'tamagochi' || cleaned === 'тамакочи') return 'тамагочи';
  return cleaned;
}

export const PHONK_REGEX = /\b(phonk|drift|hardstyle|hyperpop|фонк|дрифт|hardbass)\b/i;
export const HIPHOP_REGEX = /\b(hip-?hop|rap|рэп|trap|трэп|drill|дрил|дриил|r&b|rnb|soul|соул)\b/i;
export const ROCK_REGEX = /\b(rock|metal|punk|рок|метал|guitar|grunge|alternative|core|hardcore|metalcore|рокеш)\b/i;
export const ELECTRONIC_REGEX = /\b(synth|synthwave|edm|house|dance|techno|club|dnb|drum\s*and\s*bass|trance|dubstep|электро)\b/i;
export const CHILL_REGEX = /\b(lo-?fi|chill|ambient|relax|sleep|piano|acoustic|акустика|лаборатория|calm|meditation|soft|лаунж)\b/i;
export const POP_REGEX = /\b(pop|поп|indie|инди|hit|k-?pop|vocal|вокал)\b/i;

export const JUNK_GENRES_REGEX = /\b(jazz|джаз|classical|классика|классическая|blues|блюз|chamber|orchestral|symphony|симфония|opera|опера|relaxing piano|sleep music|meditation|lounge bar|soothing piano|bossa nova|asmr|soundtrack|score|ambient rain|white noise|sleep aid|nature sounds|birds chirping|guided meditation)\b/i;
export const REGIONAL_SPAM_REGEX = /[\u0900-\u097F]|punjabi|hindi|bollywood|desi|bhangra|sidhu|haryanvi|tamil|telugu|[іїєґІЇЄҐ]|українськ|ukrainian|\bзсу\b/i;
export const BEDROOM_PRODUCER_REGEX = /\b(type beat|beat prod|instrumental|karaoke|караоке|минус|slowed|reverb|8d audio|bass boosted|nightcore|sped up|speed up|remake|guitar cover|кавер|1 hour|10 hours|hour mix|compilation|сборник|earrape|bass test|ringtone|rington|рингтон|тишина|audio test|sound effect|sound effects|sfx|skibidi|meme|parody|пародия|прикол|soundboard|tiktok mashup|tiktok version|clean version|censored version|vlog music|no copyright|royalty free|intro music|outro music)\b/i;

