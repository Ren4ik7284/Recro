import { Injectable, signal, computed, inject, effect, untracked } from '@angular/core';
import { Track, MixConfig, MixMood, MixSource, MixLanguage } from '../models/track.model';
import { LibraryService } from './library.service';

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

const PHONK_REGEX = /\b(phonk|drift|hardstyle|hyperpop|фонк|дрифт|hardbass)\b/i;
const HIPHOP_REGEX = /\b(hip-?hop|rap|рэп|trap|трэп|drill|дрил|дриил|r&b|rnb|soul|соул)\b/i;
const ROCK_REGEX = /\b(rock|metal|punk|рок|метал|guitar|grunge|alternative|core|hardcore|metalcore|рокеш)\b/i;
const ELECTRONIC_REGEX = /\b(synth|synthwave|edm|house|dance|techno|club|dnb|drum\s*and\s*bass|trance|dubstep|электро)\b/i;
const CHILL_REGEX = /\b(lo-?fi|chill|ambient|relax|sleep|piano|acoustic|акустика|лаборатория|calm|meditation|soft|лаунж)\b/i;
const POP_REGEX = /\b(pop|поп|indie|инди|hit|k-?pop|vocal|вокал)\b/i;

export const JUNK_GENRES_REGEX = /\b(jazz|джаз|classical|классика|классическая|blues|блюз|chamber|orchestral|symphony|симфония|opera|опера|relaxing piano|sleep music|meditation|lounge bar|soothing piano|bossa nova|asmr|soundtrack|score|ambient rain|white noise|sleep aid|nature sounds|birds chirping|guided meditation)\b/i;
export const REGIONAL_SPAM_REGEX = /[\u0900-\u097F]|punjabi|hindi|bollywood|desi|bhangra|sidhu|haryanvi|tamil|telugu|[іїєґІЇЄҐ]|українськ|ukrainian|\bзсу\b/i;
export const BEDROOM_PRODUCER_REGEX = /\b(type beat|beat prod|instrumental|karaoke|караоке|минус|slowed|reverb|8d audio|bass boosted|nightcore|sped up|speed up|remake|guitar cover|кавер|1 hour|10 hours|hour mix|compilation|сборник|earrape|bass test|ringtone|rington|рингтон|тишина|audio test|sound effect|sound effects|sfx|skibidi|meme|parody|пародия|прикол|soundboard|tiktok mashup|tiktok version|clean version|censored version|vlog music|no copyright|royalty free|intro music|outro music)\b/i;

@Injectable({
  providedIn: 'root',
})
export class RecommendationService {
  private readonly libraryService = inject(LibraryService);

  private readonly STORAGE_KEY_TASTE = 'recro_taste_vector_v1';

  private get STORAGE_KEY_RECENT_PLAYS(): string {
    return `signal_recent_plays_${this.libraryService.getStorageUserId()}`;
  }

  private get STORAGE_KEY_RECENT_TITLES(): string {
    return `signal_recent_titles_${this.libraryService.getStorageUserId()}`;
  }

  private get STORAGE_KEY_RECENT_STARTERS(): string {
    return `signal_recent_starters_${this.libraryService.getStorageUserId()}`;
  }

  private get STORAGE_KEY_RECENT_STARTER_ARTISTS(): string {
    return `signal_recent_starter_artists_${this.libraryService.getStorageUserId()}`;
  }

  readonly isMixActive = signal<boolean>(false);
  readonly mixConfig = this.libraryService.mixConfig;
  readonly currentMood = computed<MixMood>(() => this.libraryService.mixConfig().mood);
  readonly isFetchingDiscovery = signal<boolean>(false);

  // User Taste Vector in reactive state
  readonly tasteVector = signal<TasteVector>(this.loadSavedTasteVector());

  // Recent starter history (persisted) to guarantee the first track is never the same across starts and sessions
  private recentStarterIds: string[] = [];
  private recentStarterArtists: string[] = [];

  // Persistent play records to prevent repetition across sessions and days
  // Map of trackId -> PlayRecord
  private readonly recentPlays = new Map<string, PlayRecord>();

  // Normalized artist::title -> PlayRecord to prevent hearing alternate uploads or repeated tracks today
  private readonly recentTitles = new Map<string, PlayRecord>();

  // In-memory cache for track feature vectors to prevent repeated regex and string operations
  private readonly vectorCache = new Map<string, TasteVector>();

  // Disliked tracks (delegated to LibraryService with cloud sync)
  readonly dislikedTrackIds = this.libraryService.dislikedTrackIds;

  // Active mix session history to strictly eliminate any track or alternate version repeat
  private readonly sessionPlayedIds = new Set<string>();
  private readonly sessionPlayedKeys = new Set<string>();
  private onlineDiscoveryPool: Track[] = [];
  private artistSeedOffset = Math.floor(Math.random() * 50);
  private activeDiscoveryFetch: Promise<Track[]> | null = null;

  clearDiscoveryBuffer(): void {
    this.onlineDiscoveryPool = [];
  }

  getBufferedDiscoveries(lang?: MixLanguage, limit = 6): Track[] {
    if (this.onlineDiscoveryPool.length === 0) return [];
    let pool = this.onlineDiscoveryPool.filter(
      (t) => !this.isSessionDuplicate(t) && !this.isDisliked(t) && !this.isLibraryTrack(t)
    );
    if (lang && lang !== 'all') {
      pool = pool.filter((t) => isTrackLanguageMatch(t, lang));
    }

    // Strict artist diversity: max 1 track per artist in any discovery batch!
    const diverse: Track[] = [];
    const seenArtists = new Set<string>();
    const seenTitles = new Set<string>();

    for (const t of pool) {
      if (diverse.length >= limit) break;
      const art = normalizeArtist(t.artist);
      const title = normalizeTitle(t.title);
      if (art && seenArtists.has(art)) continue;
      if (title && seenTitles.has(title)) continue;

      diverse.push(t);
      if (art) seenArtists.add(art);
      if (title) seenTitles.add(title);
    }

    // Remove returned discoveries from buffer so they don't cycle
    const chosenIds = new Set(diverse.map((t) => t.id));
    this.onlineDiscoveryPool = this.onlineDiscoveryPool.filter((t) => !chosenIds.has(t.id));

    return diverse;
  }

  private prewarmTimer: any = null;

  schedulePrewarmDiscovery(delayMs = 1200): void {
    if (this.prewarmTimer) clearTimeout(this.prewarmTimer);
    this.prewarmTimer = setTimeout(() => {
      this.prewarmOnlineDiscovery();
    }, delayMs);
  }

  async prewarmOnlineDiscovery(): Promise<void> {
    if (this.onlineDiscoveryPool.length >= 6 || this.isFetchingDiscovery()) return;
    if (!this.libraryService.isBackendOnline() || this.libraryService.isClusterInOfflineCooldown()) return;
    try {
      const needed = 8 - this.onlineDiscoveryPool.length;
      await this.fetchOnlineDiscoveryTracks(needed, new Set(), new Set(), null);
    } catch {}
  }

  getEffectiveLanguage(currentTrack?: Track | null): MixLanguage {
    return resolveEffectiveLanguage(
      this.libraryService.mixConfig().language,
      currentTrack,
      this.isCyrillicUserLibrary()
    );
  }

  isStarterTrack(track: Track | null | undefined): boolean {
    return !!track && typeof track.id === 'string' && track.id.startsWith('starter-');
  }

  isSessionDuplicate(track: Track): boolean {
    if (!track) return false;
    if (this.sessionPlayedIds.has(track.id)) return true;
    const key = this.getTitleKey(track);
    if (key && this.sessionPlayedKeys.has(key)) return true;
    if (track.audioUrl && this.sessionPlayedKeys.has(track.audioUrl)) return true;
    return false;
  }

  private cachedLibIndexKey: {
    tracksRef: Track[] | null;
    playlistsRef: any;
    dislikedRef: Set<string> | null;
    idSet: Set<string>;
    urlSet: Set<string>;
    titleKeySet: Set<string>;
    normalized: { normTit: string; normArt: string; artists: string[] }[];
  } | null = null;

  private getLibraryLookupIndex() {
    const libTracks = this.libraryService.tracks();
    const playlists = typeof this.libraryService.playlists === 'function' ? this.libraryService.playlists() : [];
    const disliked = typeof this.libraryService.dislikedTrackIds === 'function' ? this.libraryService.dislikedTrackIds() : null;

    if (
      this.cachedLibIndexKey &&
      this.cachedLibIndexKey.tracksRef === libTracks &&
      this.cachedLibIndexKey.playlistsRef === playlists &&
      this.cachedLibIndexKey.dislikedRef === disliked
    ) {
      return this.cachedLibIndexKey;
    }

    const localCandidates = this.getAllLocalCandidates();
    const map = new Map<string, Track>();
    for (const t of libTracks) map.set(t.id, t);
    for (const t of localCandidates) map.set(t.id, t);

    const idSet = new Set<string>();
    const urlSet = new Set<string>();
    const titleKeySet = new Set<string>();
    const normalized: { normTit: string; normArt: string; artists: string[] }[] = [];

    for (const t of map.values()) {
      if (t.id) idSet.add(t.id);
      if (t.audioUrl && t.audioUrl.length > 10) urlSet.add(t.audioUrl);
      const key = this.getTitleKey(t);
      if (key) titleKeySet.add(key);

      const normTit = normalizeTitle(t.title);
      if (normTit) {
        normalized.push({
          normTit,
          normArt: normalizeArtist(t.artist),
          artists: extractAllArtists(t.artist, t.title).map((a) => a.toLowerCase()),
        });
      }
    }

    this.cachedLibIndexKey = {
      tracksRef: libTracks,
      playlistsRef: playlists,
      dislikedRef: disliked,
      idSet,
      urlSet,
      titleKeySet,
      normalized,
    };
    return this.cachedLibIndexKey;
  }

  isLibraryTrack(track: Track): boolean {
    if (!track) return false;
    const idx = this.getLibraryLookupIndex();
    if (idx.idSet.size === 0 && idx.normalized.length === 0) return false;

    // 1. Direct ID match
    if (track.id && idx.idSet.has(track.id)) return true;

    // 2. Direct audio URL match (full valid url)
    if (track.audioUrl && track.audioUrl.length > 10 && idx.urlSet.has(track.audioUrl)) return true;

    // 3. Exact artist::title key match
    const trackKey = this.getTitleKey(track);
    if (trackKey && idx.titleKeySet.has(trackKey)) return true;

    // 4. Robust title & artist normalization matching (catches remixes, re-uploads, official video versions)
    const trackNormTit = normalizeTitle(track.title);
    if (!trackNormTit) return false;
    const trackNormArt = normalizeArtist(track.artist);
    const trackArtists = extractAllArtists(track.artist, track.title).map((a) => a.toLowerCase());

    const VERSION_SUFFIX_REGEX = /^(remix|acoustic|live|slowed|reverb|instrumental|vip|edit|speed up|deluxe|version|radio edit|club mix|extended)$/i;

    function isTitleDuplicate(t1: string, t2: string): boolean {
      if (t1 === t2) return true;
      if (t1.startsWith(t2 + ' ')) {
        const suffix = t1.slice(t2.length).trim();
        if (VERSION_SUFFIX_REGEX.test(suffix)) return true;
      }
      if (t2.startsWith(t1 + ' ')) {
        const suffix = t2.slice(t1.length).trim();
        if (VERSION_SUFFIX_REGEX.test(suffix)) return true;
      }
      return false;
    }

    for (const local of idx.normalized) {
      if (!isTitleDuplicate(trackNormTit, local.normTit)) continue;

      if (trackNormArt && local.normArt) {
        if (trackNormArt === local.normArt || trackNormArt.includes(local.normArt) || local.normArt.includes(trackNormArt)) {
          return true;
        }
      }

      const hasArtistOverlap = trackArtists.some((ta) =>
        local.artists.some((la) => ta === la || (ta.length >= 3 && la.length >= 3 && (ta.includes(la) || la.includes(ta))))
      );
      if (hasArtistOverlap) {
        return true;
      }
    }

    return false;
  }

  registerSessionPlayed(track: Track): void {
    if (!track || track.isLiveStream) return;
    this.sessionPlayedIds.add(track.id);
    const key = this.getTitleKey(track);
    if (key) {
      this.sessionPlayedKeys.add(key);
    }
    if (track.audioUrl) {
      this.sessionPlayedKeys.add(track.audioUrl);
    }
    if (this.sessionPlayedIds.size > 1000) {
      const firstId = this.sessionPlayedIds.keys().next().value;
      if (firstId !== undefined) this.sessionPlayedIds.delete(firstId);
    }
    if (this.sessionPlayedKeys.size > 1000) {
      const firstKey = this.sessionPlayedKeys.keys().next().value;
      if (firstKey !== undefined) this.sessionPlayedKeys.delete(firstKey);
    }
  }

  getSessionPlayedIds(): Set<string> {
    return new Set(this.sessionPlayedIds);
  }

  resetSessionHistory(): void {
    this.sessionPlayedIds.clear();
    this.sessionPlayedKeys.clear();
  }

  private lastCalibratedLibraryKey = '';
  private pendingTasteCalibration = false;
  private hasSyncedHistory = false;

  constructor() {
    this.loadSavedRecentPlays();
    this.loadSavedRecentStarters();
    this.cleanupOldPlays();

    // Defer heavy taste calibration and discovery prewarm until Wave is actually used
    effect(() => {
      const tracks = this.libraryService.tracks();
      untracked(() => {
        if (tracks.length > 0) {
          const libKey = `${tracks.length}:${tracks[0]?.id || ''}:${tracks[tracks.length - 1]?.id || ''}`;
          if (libKey !== this.lastCalibratedLibraryKey) {
            this.pendingTasteCalibration = true;
          }
        }
      });
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('recro:user-session-changed', () => {
        if (this.prewarmTimer) {
          clearTimeout(this.prewarmTimer);
          this.prewarmTimer = null;
        }
        this.cachedArtistStatsCtx = null;
        this.vectorCache.clear();
        this.recentPlays.clear();
        this.recentTitles.clear();
        this.onlineDiscoveryPool = [];
        this.lastCalibratedLibraryKey = '';
        this.pendingTasteCalibration = false;
        this.hasSyncedHistory = false;
        this.resetMixSession();
        this.loadSavedRecentPlays();
        this.loadSavedRecentStarters();
      });
    }
  }

  private ensureWaveInitialized(syncHistory = true): void {
    const tracks = this.libraryService.tracks();
    if (tracks.length > 0) {
      const libKey = `${tracks.length}:${tracks[0]?.id || ''}:${tracks[tracks.length - 1]?.id || ''}`;
      if (this.pendingTasteCalibration || libKey !== this.lastCalibratedLibraryKey) {
        this.lastCalibratedLibraryKey = libKey;
        this.pendingTasteCalibration = false;
        this.calibrateTasteFromLibrary();
      }
    }
    if (syncHistory && !this.hasSyncedHistory) {
      this.hasSyncedHistory = true;
      this.syncWithListeningHistory().catch(() => {});
    }
  }

  setMixMood(mood: MixMood) {
    this.libraryService.setMixConfig({ mood });
  }

  resetMixSession() {
    if (this.prewarmTimer) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    this.isMixActive.set(false);
    this.isFetchingDiscovery.set(false);
    this.onlineDiscoveryPool = [];
    this.vectorCache.clear();
    this.resetSessionHistory();
  }

  updateConfig(partial: Partial<MixConfig>) {
    this.libraryService.setMixConfig(partial);
  }

  private loadSavedTasteVector(): TasteVector {
    const cloudVec = this.libraryService.mixConfig()?.tasteVector;
    if (cloudVec && typeof cloudVec === 'object') {
      return { ...DEFAULT_TASTE_VECTOR, ...cloudVec };
    }
    if (typeof localStorage === 'undefined') return { ...DEFAULT_TASTE_VECTOR };
    try {
      const saved = localStorage.getItem(this.STORAGE_KEY_TASTE);
      if (saved) {
        return { ...DEFAULT_TASTE_VECTOR, ...JSON.parse(saved) };
      }
    } catch {}
    return { ...DEFAULT_TASTE_VECTOR };
  }

  private saveTasteVector(vec: TasteVector) {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(this.STORAGE_KEY_TASTE, JSON.stringify(vec));
    } catch {}
  }

  private loadSavedRecentPlays() {
    if (typeof localStorage === 'undefined') return;
    try {
      const now = Date.now();
      const cutoff48h = now - 48 * 60 * 60 * 1000;
      const cutoff24h = now - 24 * 60 * 60 * 1000;

      // 1. Load trackId records
      const rawPlays = localStorage.getItem(this.STORAGE_KEY_RECENT_PLAYS);
      if (rawPlays) {
        const parsed = JSON.parse(rawPlays);
        for (const [id, record] of Object.entries(parsed as Record<string, any>)) {
          const rawHistory: number[] = Array.isArray(record.history)
            ? record.history
            : typeof record.lastPlayed === 'number'
            ? [record.lastPlayed]
            : [];
          const validHistory = rawHistory.filter((ts) => ts > cutoff48h);
          if (validHistory.length > 0) {
            const last = Math.max(...validHistory);
            const count24h = validHistory.filter((ts) => ts > cutoff24h).length;
            this.recentPlays.set(id, {
              lastPlayed: last,
              playCount24h: count24h,
              history: validHistory,
            });
          }
        }
      }

      // 2. Load normalized title::artist records
      const rawTitles = localStorage.getItem(this.STORAGE_KEY_RECENT_TITLES);
      if (rawTitles) {
        const parsed = JSON.parse(rawTitles);
        for (const [key, record] of Object.entries(parsed as Record<string, any>)) {
          const rawHistory: number[] = Array.isArray(record.history)
            ? record.history
            : typeof record.lastPlayed === 'number'
            ? [record.lastPlayed]
            : [];
          const validHistory = rawHistory.filter((ts) => ts > cutoff48h);
          if (validHistory.length > 0) {
            const last = Math.max(...validHistory);
            const count24h = validHistory.filter((ts) => ts > cutoff24h).length;
            this.recentTitles.set(key, {
              lastPlayed: last,
              playCount24h: count24h,
              history: validHistory,
            });
          }
        }
      }
    } catch {}
  }

  private saveRecentPlays() {
    if (typeof localStorage === 'undefined') return;
    try {
      const playsObj: Record<string, PlayRecord> = {};
      for (const [id, rec] of this.recentPlays.entries()) {
        playsObj[id] = rec;
      }
      localStorage.setItem(this.STORAGE_KEY_RECENT_PLAYS, JSON.stringify(playsObj));

      const titlesObj: Record<string, PlayRecord> = {};
      for (const [key, rec] of this.recentTitles.entries()) {
        titlesObj[key] = rec;
      }
      localStorage.setItem(this.STORAGE_KEY_RECENT_TITLES, JSON.stringify(titlesObj));
    } catch {}
  }

  private loadSavedRecentStarters() {
    if (typeof localStorage === 'undefined') return;
    try {
      const rawIds = localStorage.getItem(this.STORAGE_KEY_RECENT_STARTERS);
      if (rawIds) {
        const parsed = JSON.parse(rawIds);
        if (Array.isArray(parsed)) {
          this.recentStarterIds = parsed.filter((id) => typeof id === 'string').slice(0, 50);
        }
      }
      const rawArtists = localStorage.getItem(this.STORAGE_KEY_RECENT_STARTER_ARTISTS);
      if (rawArtists) {
        const parsed = JSON.parse(rawArtists);
        if (Array.isArray(parsed)) {
          this.recentStarterArtists = parsed.filter((a) => typeof a === 'string').slice(0, 30);
        }
      }
    } catch {}
  }

  private saveRecentStarters() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(this.STORAGE_KEY_RECENT_STARTERS, JSON.stringify(this.recentStarterIds.slice(0, 50)));
      localStorage.setItem(this.STORAGE_KEY_RECENT_STARTER_ARTISTS, JSON.stringify(this.recentStarterArtists.slice(0, 30)));
    } catch {}
  }

  recordStarterUsed(track: Track | null | undefined): void {
    if (!track) return;
    this.recordTrackStarted(track);
    this.registerSessionPlayed(track);

    if (track.id) {
      this.recentStarterIds = [track.id, ...this.recentStarterIds.filter((id) => id !== track.id)].slice(0, 50);
    }

    const primaryArtist = normalizeArtist(track.artist);
    if (primaryArtist) {
      this.recentStarterArtists = [primaryArtist, ...this.recentStarterArtists.filter((a) => a !== primaryArtist)].slice(0, 30);
    }

    this.saveRecentStarters();
  }

  isRecentStarter(track: Track | null | undefined, lookback = 30): boolean {
    if (!track) return false;
    const window = this.recentStarterIds.slice(0, lookback);
    if (track.id && window.includes(track.id)) return true;
    const titleKey = this.getTitleKey(track);
    if (titleKey && window.some((id) => id.includes(titleKey))) return true;
    return false;
  }

  isRecentStarterArtist(artist?: string | null, lookback = 12): boolean {
    if (!artist) return false;
    const norm = normalizeArtist(artist);
    if (!norm) return false;
    const window = this.recentStarterArtists.slice(0, lookback);
    return window.includes(norm);
  }

  getRecentStarterIds(): Set<string> {
    return new Set(this.recentStarterIds);
  }

  getRecentStarterArtists(): Set<string> {
    return new Set(this.recentStarterArtists);
  }

  private cleanupOldPlays() {
    const now = Date.now();
    const cutoff48h = now - 48 * 60 * 60 * 1000;
    const cutoff24h = now - 24 * 60 * 60 * 1000;
    let changed = false;

    for (const [id, rec] of this.recentPlays.entries()) {
      const validHistory = rec.history.filter((t) => t > cutoff48h);
      if (validHistory.length === 0) {
        this.recentPlays.delete(id);
        changed = true;
      } else {
        const count24h = validHistory.filter((t) => t > cutoff24h).length;
        if (validHistory.length !== rec.history.length || count24h !== rec.playCount24h) {
          rec.history = validHistory;
          rec.playCount24h = count24h;
          rec.lastPlayed = Math.max(...validHistory);
          changed = true;
        }
      }
    }

    for (const [key, rec] of this.recentTitles.entries()) {
      const validHistory = rec.history.filter((t) => t > cutoff48h);
      if (validHistory.length === 0) {
        this.recentTitles.delete(key);
        changed = true;
      } else {
        const count24h = validHistory.filter((t) => t > cutoff24h).length;
        if (validHistory.length !== rec.history.length || count24h !== rec.playCount24h) {
          rec.history = validHistory;
          rec.playCount24h = count24h;
          rec.lastPlayed = Math.max(...validHistory);
          changed = true;
        }
      }
    }

    if (changed) {
      this.saveRecentPlays();
    }
  }

  /**
   * Syncs with backend listening history on app startup so play fatigue survives
   * browser storage resets or multi-tab usage.
   */
  async syncWithListeningHistory() {
    try {
      const history = await this.libraryService.getHistory();
      if (!history || history.length === 0) return;
      const now = Date.now();
      const cutoff48h = now - 48 * 60 * 60 * 1000;
      const cutoff24h = now - 24 * 60 * 60 * 1000;
      let changed = false;

      for (const item of history) {
        const playedMs = item.played_at * 1000;
        if (now - playedMs > cutoff48h) continue;

        // 1. By ID
        const existing = this.recentPlays.get(item.track_id);
        if (!existing) {
          this.recentPlays.set(item.track_id, {
            lastPlayed: playedMs,
            playCount24h: playedMs > cutoff24h ? 1 : 0,
            history: [playedMs],
          });
          changed = true;
        } else if (!existing.history.includes(playedMs)) {
          const hist = [...existing.history, playedMs].sort((a, b) => a - b);
          existing.history = hist;
          existing.lastPlayed = Math.max(...hist);
          existing.playCount24h = hist.filter((t) => t > cutoff24h).length;
          changed = true;
        }

        // 2. By Normalized Title & Artist
        const titleKey = this.getTitleKeyFromStrings(item.track_artist, item.track_title);
        if (titleKey) {
          const exTitle = this.recentTitles.get(titleKey);
          if (!exTitle) {
            this.recentTitles.set(titleKey, {
              lastPlayed: playedMs,
              playCount24h: playedMs > cutoff24h ? 1 : 0,
              history: [playedMs],
            });
            changed = true;
          } else if (!exTitle.history.includes(playedMs)) {
            const hist = [...exTitle.history, playedMs].sort((a, b) => a - b);
            exTitle.history = hist;
            exTitle.lastPlayed = Math.max(...hist);
            exTitle.playCount24h = hist.filter((t) => t > cutoff24h).length;
            changed = true;
          }
        }
      }

      if (changed) {
        this.saveRecentPlays();
      }
    } catch {}
  }

  private getTitleKey(track: Track): string {
    return this.getTitleKeyFromStrings(track.artist, track.title);
  }

  private getTitleKeyFromStrings(artist?: string, title?: string): string {
    const art = normalizeArtist(artist);
    const tit = normalizeTitle(title);
    if (!art || !tit) return '';
    return `${art}::${tit}`;
  }

  /**
   * Auto-calibrates the user's taste vector from their actual collection and favorites,
   * so the mix naturally respects their true vibe (Rock, Phonk, Rap, Indie, etc.).
   */
  calibrateTasteFromLibrary() {
    const tracks = this.getAllLocalCandidates();
    if (tracks.length === 0) return;

    let totalWeight = 0;
    let sumEnergy = 0;
    let sumTempo = 0;
    let sumAcoustic = 0;
    let sumHiphop = 0;
    let sumRock = 0;
    let sumElectronic = 0;
    let sumPop = 0;
    let sumChill = 0;

    for (const t of tracks) {
      const vec = this.extractTrackVector(t);
      let weight = 1.0;
      if (t.isFavorite) weight += 3.5;
      if (t.plays && t.plays > 0) weight += Math.min(5, t.plays * 0.6);

      sumEnergy += vec.energy * weight;
      sumTempo += vec.tempo * weight;
      sumAcoustic += vec.acoustic * weight;
      sumHiphop += vec.hiphop * weight;
      sumRock += vec.rock * weight;
      sumElectronic += vec.electronic * weight;
      sumPop += vec.pop * weight;
      sumChill += vec.chill * weight;
      totalWeight += weight;
    }

    if (totalWeight > 0) {
      const calibrated: TasteVector = {
        energy: Math.max(0.05, Math.min(0.98, sumEnergy / totalWeight)),
        tempo: Math.max(0.05, Math.min(0.98, sumTempo / totalWeight)),
        acoustic: Math.max(0.05, Math.min(0.98, sumAcoustic / totalWeight)),
        hiphop: Math.max(0.05, Math.min(0.98, sumHiphop / totalWeight)),
        rock: Math.max(0.05, Math.min(0.98, sumRock / totalWeight)),
        electronic: Math.max(0.05, Math.min(0.98, sumElectronic / totalWeight)),
        pop: Math.max(0.05, Math.min(0.98, sumPop / totalWeight)),
        chill: Math.max(0.05, Math.min(0.98, sumChill / totalWeight)),
      };

      const cur = this.tasteVector();
      const diff =
        Math.abs(cur.energy - calibrated.energy) +
        Math.abs(cur.tempo - calibrated.tempo) +
        Math.abs(cur.acoustic - calibrated.acoustic) +
        Math.abs(cur.hiphop - calibrated.hiphop) +
        Math.abs(cur.rock - calibrated.rock) +
        Math.abs(cur.electronic - calibrated.electronic) +
        Math.abs(cur.pop - calibrated.pop) +
        Math.abs(cur.chill - calibrated.chill);

      if (diff > 0.04) {
        this.tasteVector.set(calibrated);
        this.saveTasteVector(calibrated);
      }
    }
  }

  /**
   * Record when a track starts playing.
   * Immediately activates cooldown fatigue to avoid repetition if the user listens for only 30-60s.
   */
  recordTrackStarted(track: Track) {
    if (!track || track.isLiveStream) return;
    const now = Date.now();
    const cutoff48h = now - 48 * 60 * 60 * 1000;
    const cutoff24h = now - 24 * 60 * 60 * 1000;

    // 1. By Track ID
    const existing = this.recentPlays.get(track.id);
    const validHistory = existing
      ? existing.history.filter((t) => t > cutoff48h)
      : [];
    validHistory.push(now);

    const count24h = validHistory.filter((t) => t > cutoff24h).length;
    this.recentPlays.set(track.id, {
      lastPlayed: now,
      playCount24h: count24h,
      history: validHistory,
    });

    // 2. By Normalized Title & Artist
    const titleKey = this.getTitleKey(track);
    if (titleKey) {
      const existingTitle = this.recentTitles.get(titleKey);
      const titleHist = existingTitle
        ? existingTitle.history.filter((t) => t > cutoff48h)
        : [];
      titleHist.push(now);
      const titleCount24h = titleHist.filter((t) => t > cutoff24h).length;

      this.recentTitles.set(titleKey, {
        lastPlayed: now,
        playCount24h: titleCount24h,
        history: titleHist,
      });

      if (this.recentTitles.size > 300) {
        const firstKey = this.recentTitles.keys().next().value;
        if (firstKey !== undefined) this.recentTitles.delete(firstKey);
      }
    }

    this.saveRecentPlays();
  }

  /**
   * Checks if a track (or alternate version of the same track) was played recently.
   */
  isRecentlyPlayed(track: Track | string, minutesThreshold = 45): boolean {
    const now = Date.now();
    const msThreshold = minutesThreshold * 60 * 1000;

    if (typeof track === 'string') {
      const rec = this.recentPlays.get(track);
      return !!(rec && now - rec.lastPlayed < msThreshold);
    }

    const recId = this.recentPlays.get(track.id);
    if (recId && now - recId.lastPlayed < msThreshold) {
      return true;
    }

    const titleKey = this.getTitleKey(track);
    if (titleKey) {
      const recTitle = this.recentTitles.get(titleKey);
      if (recTitle && now - recTitle.lastPlayed < msThreshold) {
        return true;
      }
    }

    return false;
  }

  /**
   * Generates a normalized 8-dimensional music feature vector for a track.
   * Multi-label additive extraction: supports hybrid genres (e.g. pop-rock, lofi-hiphop)
   * with high-speed in-memory LRU caching.
   */
  extractTrackVector(track: Track): TasteVector {
    const cached = this.vectorCache.get(track.id);
    if (cached) return cached;

    const genre = (track.genre || '').toLowerCase();
    const title = (track.title || '').toLowerCase();
    const artist = (track.artist || '').toLowerCase();
    const album = (track.album || '').toLowerCase();
    const text = `${genre} ${genre} ${title} ${artist} ${album}`;

    let energy = 0.5;
    let tempo = 0.5;
    let acoustic = 0.3;
    let hiphop = 0.1;
    let rock = 0.1;
    let electronic = 0.1;
    let pop = 0.1;
    let chill = 0.1;

    // Phonk / Trap / Hardstyle / Heavy Bass / Hyperpop
    if (PHONK_REGEX.test(text) || (text.includes('bass') && !text.includes('bass guitar'))) {
      energy += 0.42;
      tempo += 0.25;
      electronic += 0.72;
      hiphop += 0.45;
      acoustic -= 0.25;
    }

    const normArt = normalizeArtist(track.artist);
    // Underground Hoodtrap / Jerk / Hyperpop / Soundcloud rap
    const HOODTRAP_ARTISTS = new Set([
      'onda andar', 'unda under', 'fortuna 812', '812', 'kristiee', 'kudokushi', 'odasu',
      'sh0tty', 'boogshi', 'villian', 'cynipal', 'ivycraft', 'locked23', 'snow strippers',
      'jaydes', 'sqwore', 'scally milano', 'uglystephan', 'shadowraze', 'zxcursed', 'dvrst',
      'aquakey', 'type_0', 'hateboyyyy557', 'dabbackwood', 'choppa', 'eryn martin', 'fakemink',
      'bladee', 'ecco2k', 'yung lean', 'black kray', 'sickboyrari', 'lots of hands',
      'chasingwhiterabbits', 'bones', 'xavier wulf', 'ghostemane', 'suicideboys', 'sxmpra',
      'kordhell', 'freddie dredd', 'crystal castles', 'pastel ghost'
    ]);
    if (HOODTRAP_ARTISTS.has(normArt) || text.includes('hoodtrap') || text.includes('hyperpop') || text.includes('glitchcore')) {
      energy += 0.35;
      tempo += 0.22;
      electronic += 0.70;
      hiphop += 0.65;
      acoustic -= 0.20;
    }

    // Alternative Metal / Nu Metal / Shoegaze / Dark Rock
    const ALT_ROCK_METAL_ARTISTS = new Set([
      'deftones', 'tool', 'katatonia', 'pantera', 'team sleep', 'crosses', 'loathe',
      'narrow head', 'hum', 'failure', 'a perfect circle', 'chevelle', 'alice in chains',
      'fleshwater', 'whirr', 'nothing', 'superheaven', 'title fight', 'nirvana', 'soundgarden',
      'korn', 'static-x', 'slipknot'
    ]);
    if (ALT_ROCK_METAL_ARTISTS.has(normArt) || text.includes('shoegaze') || text.includes('nu metal') || text.includes('alt metal')) {
      energy += 0.35;
      tempo += 0.20;
      rock += 0.88;
      electronic += 0.15;
    }

    // Post-Punk / Russian Indie / Midwest Emo / Alt Rock
    const INDIE_POSTPUNK_ARTISTS = new Set([
      'автоспорт', 'cupsize', 'молчат дома', 'сироткин', 'перемотка', 'буерак', 'дурной вкус',
      'увула', 'где фантом', 'ssshhhiiittt', 'щенки', 'свидетельство о смерти', 'дайте танк'
    ]);
    if (INDIE_POSTPUNK_ARTISTS.has(normArt) || text.includes('post-punk') || text.includes('пост-панк') || text.includes('midwest emo')) {
      energy += 0.22;
      tempo += 0.15;
      rock += 0.80;
      acoustic += 0.25;
      chill += 0.25;
    }

    // Hip-Hop / Rap / Drill / Trap / RnB / Soul
    if (HIPHOP_REGEX.test(text)) {
      energy += 0.18;
      tempo += 0.1;
      hiphop += 0.75;
      electronic += 0.15;
    }

    // Rock / Metal / Punk / Alternative / Grunge / Guitar
    if (ROCK_REGEX.test(text)) {
      energy += 0.32;
      tempo += 0.18;
      rock += 0.78;
      acoustic += 0.1;
    }

    // Electronic / Synthwave / EDM / House / Techno / DnB / Club / Trance
    if (ELECTRONIC_REGEX.test(text)) {
      energy += 0.3;
      tempo += 0.22;
      electronic += 0.78;
      acoustic -= 0.25;
    }

    // Chill / Lo-Fi / Ambient / Relax / Acoustic / Piano / Soft
    if (CHILL_REGEX.test(text)) {
      energy -= 0.25;
      tempo -= 0.2;
      chill += 0.78;
      acoustic += 0.5;
    }

    // Pop / Indie / Vocal / K-pop
    if (POP_REGEX.test(text)) {
      pop += 0.68;
      energy += 0.08;
      acoustic += 0.05;
    }

    const vector: TasteVector = {
      energy: Math.max(0.05, Math.min(0.98, energy)),
      tempo: Math.max(0.05, Math.min(0.98, tempo)),
      acoustic: Math.max(0.05, Math.min(0.98, acoustic)),
      hiphop: Math.max(0.05, Math.min(0.98, hiphop)),
      rock: Math.max(0.05, Math.min(0.98, rock)),
      electronic: Math.max(0.05, Math.min(0.98, electronic)),
      pop: Math.max(0.05, Math.min(0.98, pop)),
      chill: Math.max(0.05, Math.min(0.98, chill)),
    };

    if (this.vectorCache.size >= 400) {
      const firstKey = this.vectorCache.keys().next().value;
      if (firstKey !== undefined) this.vectorCache.delete(firstKey);
    }
    this.vectorCache.set(track.id, vector);

    return vector;
  }

  /**
   * Precomputes Euclidean L2 norm of a feature vector
   */
  computeVectorNorm(vec: TasteVector): number {
    return Math.sqrt(
      vec.energy * vec.energy +
      vec.tempo * vec.tempo +
      vec.acoustic * vec.acoustic +
      vec.hiphop * vec.hiphop +
      vec.rock * vec.rock +
      vec.electronic * vec.electronic +
      vec.pop * vec.pop +
      vec.chill * vec.chill
    );
  }

  /**
   * High-performance unrolled cosine similarity: cos(theta) in range [-1, 1], normalized to [0, 1].
   */
  cosineSimilarityFast(a: TasteVector, normA: number, b: TasteVector): number {
    const dot =
      a.energy * b.energy +
      a.tempo * b.tempo +
      a.acoustic * b.acoustic +
      a.hiphop * b.hiphop +
      a.rock * b.rock +
      a.electronic * b.electronic +
      a.pop * b.pop +
      a.chill * b.chill;

    const normB = Math.sqrt(
      b.energy * b.energy +
      b.tempo * b.tempo +
      b.acoustic * b.acoustic +
      b.hiphop * b.hiphop +
      b.rock * b.rock +
      b.electronic * b.electronic +
      b.pop * b.pop +
      b.chill * b.chill
    );

    if (normA <= 0 || normB <= 0) return 0;
    const cos = dot / (normA * normB);
    return Math.max(0, Math.min(1, cos));
  }

  /**
   * Record when user completes a track (>80% played). Soft positive drift.
   */
  recordTrackCompletion(track: Track) {
    if (track.isLiveStream) return;
    this.recordTrackStarted(track);

    const tVec = this.extractTrackVector(track);
    const cur = this.tasteVector();
    const updated: TasteVector = {
      energy: cur.energy * 0.9 + tVec.energy * 0.1,
      tempo: cur.tempo * 0.9 + tVec.tempo * 0.1,
      acoustic: cur.acoustic * 0.9 + tVec.acoustic * 0.1,
      hiphop: cur.hiphop * 0.9 + tVec.hiphop * 0.1,
      rock: cur.rock * 0.9 + tVec.rock * 0.1,
      electronic: cur.electronic * 0.9 + tVec.electronic * 0.1,
      pop: cur.pop * 0.9 + tVec.pop * 0.1,
      chill: cur.chill * 0.9 + tVec.chill * 0.1,
    };
    this.tasteVector.set(updated);
    this.saveTasteVector(updated);
  }

  /**
   * Record when user likes/favorites a track. Strong positive reinforcement.
   */
  recordTrackLike(track: Track) {
    if (track.isLiveStream) return;
    const tVec = this.extractTrackVector(track);
    const cur = this.tasteVector();
    const updated: TasteVector = {
      energy: cur.energy * 0.8 + tVec.energy * 0.2,
      tempo: cur.tempo * 0.8 + tVec.tempo * 0.2,
      acoustic: cur.acoustic * 0.8 + tVec.acoustic * 0.2,
      hiphop: cur.hiphop * 0.8 + tVec.hiphop * 0.2,
      rock: cur.rock * 0.8 + tVec.rock * 0.2,
      electronic: cur.electronic * 0.8 + tVec.electronic * 0.2,
      pop: cur.pop * 0.8 + tVec.pop * 0.2,
      chill: cur.chill * 0.8 + tVec.chill * 0.2,
    };
    this.tasteVector.set(updated);
    this.saveTasteVector(updated);
  }

  /**
   * Record when user skips a track quickly (<15s).
   */
  recordTrackSkip(track: Track) {
    if (track.isLiveStream) return;
    this.recordTrackStarted(track);

    const tVec = this.extractTrackVector(track);
    const cur = this.tasteVector();

    let newEnergy = cur.energy;
    if (tVec.energy > 0.7) newEnergy = Math.max(0.1, cur.energy - 0.04);
    else if (tVec.energy < 0.3) newEnergy = Math.min(0.9, cur.energy + 0.04);

    let newTempo = cur.tempo;
    if (tVec.tempo > 0.7) newTempo = Math.max(0.1, cur.tempo - 0.04);
    else if (tVec.tempo < 0.3) newTempo = Math.min(0.9, cur.tempo + 0.04);

    let newAcoustic = cur.acoustic;
    if (tVec.acoustic > 0.7) newAcoustic = Math.max(0.1, cur.acoustic - 0.04);
    else if (tVec.acoustic < 0.3) newAcoustic = Math.min(0.9, cur.acoustic + 0.04);

    const updated: TasteVector = {
      energy: newEnergy,
      tempo: newTempo,
      acoustic: newAcoustic,
      hiphop: Math.max(0.05, cur.hiphop - (tVec.hiphop > 0.4 ? tVec.hiphop * 0.05 : 0)),
      rock: Math.max(0.05, cur.rock - (tVec.rock > 0.4 ? tVec.rock * 0.05 : 0)),
      electronic: Math.max(0.05, cur.electronic - (tVec.electronic > 0.4 ? tVec.electronic * 0.05 : 0)),
      pop: Math.max(0.05, cur.pop - (tVec.pop > 0.4 ? tVec.pop * 0.05 : 0)),
      chill: Math.max(0.05, cur.chill - (tVec.chill > 0.4 ? tVec.chill * 0.05 : 0)),
    };

    this.tasteVector.set(updated);
    this.saveTasteVector(updated);
  }

  dislikeTrack(trackOrId: string | Track) {
    this.libraryService.dislikeTrack(trackOrId);
  }

  isDisliked(trackOrId: string | Track): boolean {
    return this.libraryService.isDisliked(trackOrId);
  }

  getAllLocalCandidates(): Track[] {
    const allTracks = this.libraryService.tracks();
    const tracksById = new Map<string, Track>(allTracks.map((t) => [t.id, t]));
    const result = new Map<string, Track>();

    for (const t of allTracks) {
      if (!t.isLiveStream && !this.isDisliked(t) && !this.libraryService.isArtistDisliked(t.artist)) {
        result.set(t.id, t);
      }
    }

    for (const pl of this.libraryService.playlists()) {
      for (const tId of pl.trackIds) {
        if (result.has(tId)) continue;
        const found = tracksById.get(tId);
        if (found && !found.isLiveStream && !this.isDisliked(found) && !this.libraryService.isArtistDisliked(found.artist)) {
          result.set(found.id, found);
        }
      }
    }

    return Array.from(result.values());
  }

  hasUserAffinityForJunk(): boolean {
    const lib = this.getAllLocalCandidates();
    return lib.some((t) => JUNK_GENRES_REGEX.test(`${t.genre} ${t.title} ${t.artist}`));
  }

  isCyrillicUserLibrary(): boolean {
    const lib = this.getAllLocalCandidates();
    if (lib.length === 0) return false;
    const ruCount = lib.filter((t) => /[а-яё]/i.test(`${t.title} ${t.artist}`)).length;
    return (ruCount / lib.length) >= 0.20;
  }

  getTargetVectorForMood(mood: MixMood, currentTrack?: Track | null): TasteVector {
    const base = { ...this.tasteVector() };

    if (currentTrack && !currentTrack.isLiveStream) {
      const curVec = this.extractTrackVector(currentTrack);
      base.energy = base.energy * 0.55 + curVec.energy * 0.45;
      base.tempo = base.tempo * 0.55 + curVec.tempo * 0.45;
      base.acoustic = base.acoustic * 0.55 + curVec.acoustic * 0.45;
      base.hiphop = base.hiphop * 0.55 + curVec.hiphop * 0.45;
      base.rock = base.rock * 0.55 + curVec.rock * 0.45;
      base.electronic = base.electronic * 0.55 + curVec.electronic * 0.45;
      base.pop = base.pop * 0.55 + curVec.pop * 0.45;
      base.chill = base.chill * 0.55 + curVec.chill * 0.45;
    }

    // Explicit mood parameters strictly dominate the final target vector:
    if (mood === 'energetic') {
      base.energy = Math.max(base.energy, 0.88);
      base.tempo = Math.max(base.tempo, 0.78);
      base.chill = Math.min(base.chill, 0.15);
      base.rock = Math.max(base.rock, 0.55);
      base.electronic = Math.max(base.electronic, 0.55);
    } else if (mood === 'chill') {
      base.energy = Math.min(base.energy, 0.30);
      base.tempo = Math.min(base.tempo, 0.40);
      base.chill = Math.max(base.chill, 0.88);
      base.acoustic = Math.max(base.acoustic, 0.70);
    }

    return base;
  }

  doesTrackMatchMood(track: Track, mood: MixMood): boolean {
    if (!track) return false;
    if (mood === 'all' || mood === 'favorites') return true;
    const vec = this.extractTrackVector(track);
    if (mood === 'energetic') {
      return vec.energy >= 0.50 && vec.chill < 0.65;
    }
    if (mood === 'chill') {
      return vec.energy <= 0.62 && (vec.chill >= 0.35 || vec.acoustic >= 0.35);
    }
    return true;
  }

  /**
   * Scores a track candidate using:
   * - Cosine feature similarity (0..55 pts)
   * - Favorite bonus (+15 pts)
   * - Unplayed library rediscovery bonus (+10 pts)
   * - Strict primary artist anti-clustering (-100 pts back-to-back, -45 pts recent)
   * - Progressive cooldown fatigue penalty (-250 / -90 / -45 / -20 pts)
   * - Daily frequency cap penalty (-20 to -150 pts if played multiple times today)
   */
  private cachedArtistStatsCtx: {
    key: string;
    hasJunkAffinity: boolean;
    artistStats: Map<string, { weight: number; hasCollabLib: boolean }>;
  } | null = null;

  private getPrecomputedScoringContext() {
    const userCandidates = this.getAllLocalCandidates();
    const len = userCandidates.length;
    const key = `${len}:${userCandidates[0]?.id || ''}:${userCandidates[len - 1]?.id || ''}:${this.libraryService.getStorageUserId()}`;
    if (this.cachedArtistStatsCtx && this.cachedArtistStatsCtx.key === key) {
      return this.cachedArtistStatsCtx;
    }

    const artistStats = new Map<string, { weight: number; hasCollabLib: boolean }>();
    let hasJunkAffinity = false;

    for (const libTrack of userCandidates) {
      if (!hasJunkAffinity && JUNK_GENRES_REGEX.test(`${libTrack.genre} ${libTrack.title} ${libTrack.artist}`)) {
        hasJunkAffinity = true;
      }
      const libArtists = extractAllArtists(libTrack.artist, libTrack.title)
        .map((a) => normalizeArtist(a))
        .filter(Boolean);
      if (libArtists.length === 0) continue;

      const weight = (libTrack.isFavorite ? 18 : 6) + Math.min(12, (libTrack.plays || 0) * 1.5);
      const isCollab = libArtists.length > 1;
      for (const la of libArtists) {
        const existing = artistStats.get(la);
        if (existing) {
          if (weight > existing.weight) existing.weight = weight;
          if (isCollab) existing.hasCollabLib = true;
        } else {
          artistStats.set(la, { weight, hasCollabLib: isCollab });
        }
      }
    }

    this.cachedArtistStatsCtx = { key, hasJunkAffinity, artistStats };
    return this.cachedArtistStatsCtx;
  }

  scoreTrack(
    track: Track,
    mood: MixMood,
    targetVec: TasteVector,
    targetNorm: number,
    currentTrack?: Track | null,
    recentArtists?: Set<string>,
    poolSize?: number,
    precomputedCtx?: { hasJunkAffinity: boolean; artistStats: Map<string, { weight: number; hasCollabLib: boolean }> }
  ): number {
    if (this.isDisliked(track)) return -9999;
    if (this.libraryService.isArtistDisliked(track.artist)) return -9999;

    const scoringCtx = precomputedCtx || this.getPrecomputedScoringContext();

    // Strict Junk/Incompatible Genre Rejector (Classical, Quiet Jazz, Ambient Sleep)
    if (!scoringCtx.hasJunkAffinity && JUNK_GENRES_REGEX.test(`${track.genre} ${track.title} ${track.artist} ${track.album || ''}`)) {
      return -9999;
    }

    if (mood === 'favorites' && !track.isFavorite) {
      return -9999;
    }

    const availablePool = poolSize ?? 50;

    // Fatigue lookup across BOTH track.id and normalized title::artist
    const titleKey = this.getTitleKey(track);
    const titleRec = titleKey ? this.recentTitles.get(titleKey) : undefined;
    const playRec = this.recentPlays.get(track.id);

    const playsToday = Math.max(playRec?.playCount24h ?? 0, titleRec?.playCount24h ?? 0);
    const lastPlayedTime = Math.max(playRec?.lastPlayed ?? 0, titleRec?.lastPlayed ?? 0) || undefined;
    const now = Date.now();

    // 1. HARD DAY CAP:
    // Если трек уже звучал 2 или более раз сегодня — строго запрещаем ставить его в 3-й раз!
    if (playsToday >= 2 && availablePool >= 8) {
      return -9999;
    }

    // 2. HARD SESSION COOLDOWN:
    // Если трек играл менее 2.5 часов (150 мин) назад — строгий запрет на повтор при наличии других треков
    if (lastPlayedTime) {
      const minutesAgo = (now - lastPlayedTime) / (1000 * 60);
      if (minutesAgo < 150 && availablePool >= 10) {
        return -9999;
      }
      if (minutesAgo < 45) {
        return -9999;
      }
    }

    const trackVec = this.extractTrackVector(track);
    const similarity = this.cosineSimilarityFast(targetVec, targetNorm, trackVec);

    // Если сходство с вайбом пользователя слишком низкое (< 0.40), полностью отвергаем
    if (similarity < 0.40) {
      return -9999;
    }

    let score = similarity * 60; // 0..60 очков за соответствие вкусовому профилю

    // Explicit user affinity
    if (track.isFavorite) {
      score += 10;
    }

    // Freshness & Rediscovery bonus:
    // Умеренный бонус свежести, не подавляющий разнообразие волны
    if (!lastPlayedTime || playsToday === 0) {
      if (!playRec && (!track.plays || track.plays === 0)) {
        score += 8;
      } else {
        score += 5;
      }
    }

    // Небольшой случайный джиттер для избежания детерминированного зацикливания одних и тех же треков
    score += (Math.random() - 0.5) * 6;

    // Штраф за повторное воспроизведение сегодня (2-й раз за день)
    if (playsToday === 1) {
      score -= 90;
    }

    // Мягкий штраф за недавнее воспроизведение (от 2.5 до 12 часов)
    if (lastPlayedTime) {
      const minutesAgo = (now - lastPlayedTime) / (1000 * 60);
      if (minutesAgo < 360) {
        score -= 75;
      } else if (minutesAgo < 720) {
        score -= 30;
      }
    }

    const effectiveLang = this.getEffectiveLanguage(currentTrack);
    const matches = isTrackLanguageMatch(track, effectiveLang);
    if (!matches) {
      return -99999;
    }
    score += 40;

    // Artist Diversity & Anti-clustering Penalty
    const primaryArt = normalizeArtist(track.artist);
    const curPrimaryArt = normalizeArtist(currentTrack?.artist);

    if (primaryArt && curPrimaryArt && primaryArt === curPrimaryArt) {
      score -= 150;
    } else if (recentArtists && primaryArt) {
      for (const recent of recentArtists) {
        if (normalizeArtist(recent) === primaryArt) {
          score -= 55;
          break;
        }
      }
    }

    const trackArtists = extractAllArtists(track.artist, track.title).map((a) => normalizeArtist(a));
    const artistStats = scoringCtx.artistStats;
    let hasCollabWithFavorites = false;
    let maxArtistPlayWeight = 0;

    for (const ta of trackArtists) {
      if (!ta) continue;
      const stat = artistStats.get(ta);
      if (stat) {
        if (stat.weight > maxArtistPlayWeight) {
          maxArtistPlayWeight = stat.weight;
        }
        if (trackArtists.length > 1 || stat.hasCollabLib) {
          hasCollabWithFavorites = true;
        }
      }
    }

    if (maxArtistPlayWeight > 0) {
      score += maxArtistPlayWeight;
    }
    if (hasCollabWithFavorites) {
      score += 15;
    }

    // BPM / Tempo Continuity
    if (currentTrack?.bpm && track.bpm && currentTrack.bpm > 40 && track.bpm > 40) {
      const bpmDiff = Math.abs(currentTrack.bpm - track.bpm);
      if (bpmDiff <= 6) {
        score += 12;
      } else if (bpmDiff <= 14) {
        score += 5;
      } else if (bpmDiff > 35) {
        score -= 15;
      }
    }

    return score;
  }

  /**
   * Selects N next tracks using Efraimidis-Spirakis Algorithm (A-Res) for weighted random sampling
   * with guaranteed artist diversity and session cooldowns.
   */
  pickNextTracks(
    count: number,
    excludeIds: Set<string> = new Set(),
    currentTrack?: Track | null,
    recentArtists: Set<string> = new Set()
  ): Track[] {
    this.ensureWaveInitialized(true);
    const allLocal = this.getAllLocalCandidates();
    const mood = this.currentMood();
    const effectiveLang = this.getEffectiveLanguage(currentTrack);

    const validCandidates = allLocal.filter((t) => {
      if (this.isDisliked(t) || this.libraryService.isArtistDisliked(t.artist)) return false;
      if (mood === 'favorites' && !t.isFavorite) return false;
      if (!isTrackLanguageMatch(t, effectiveLang)) return false;
      return true;
    });

    if (validCandidates.length === 0) return [];

    let available = validCandidates.filter((t) => !excludeIds.has(t.id) && !this.isSessionDuplicate(t));
    if (available.length === 0) {
      available = validCandidates.filter((t) => !excludeIds.has(t.id));
    }
    if (available.length === 0) {
      available = validCandidates;
    }

    const targetVec = this.getTargetVectorForMood(mood, currentTrack);
    const targetNorm = this.computeVectorNorm(targetVec);

    const contextArtists = new Set<string>();
    if (currentTrack?.artist) {
      const curArt = normalizeArtist(currentTrack.artist);
      if (curArt) contextArtists.add(curArt);
    }
    for (const art of recentArtists) {
      const norm = normalizeArtist(art);
      if (norm) contextArtists.add(norm);
    }

    const scoringCtx = this.getPrecomputedScoringContext();
    const scored = available
      .map((track) => ({
        track,
        score: this.scoreTrack(track, mood, targetVec, targetNorm, currentTrack, contextArtists, available.length, scoringCtx),
      }))
      .filter((item) => item.score > -5000);

    if (scored.length === 0) {
      return available.slice(0, count);
    }

    // Строгий приоритет свежести: если в библиотеке достаточно свежих треков (score > -100),
    // полностью исключаем треки, уже игравшие сегодня!
    let eligible = scored;
    const freshCandidates = scored.filter((item) => item.score > -100);
    if (freshCandidates.length >= count) {
      eligible = freshCandidates;
    }

    let minScore = eligible[0].score;
    for (let i = 1; i < eligible.length; i++) {
      if (eligible[i].score < minScore) minScore = eligible[i].score;
    }
    const baseShift = minScore <= 0 ? Math.abs(minScore) + 5 : 0;

    // Efraimidis-Spirakis Weighted Reservoir Sampling with sharpened power curve:
    const weightedItems = eligible.map((item) => {
      const normalizedScore = Math.max(0.1, item.score + baseShift);
      const weight = Math.pow(normalizedScore, 2.2);
      const r = Math.max(1e-10, Math.random());
      const key = Math.log(r) / weight;
      return { track: item.track, key };
    });

    weightedItems.sort((a, b) => b.key - a.key);

    const selected: Track[] = [];
    const usedIds = new Set<string>();
    const pickedArtists = new Set<string>(contextArtists);

    // Pass 1: Select top weighted candidates with STRICT artist diversity
    for (const item of weightedItems) {
      if (selected.length >= count) break;
      const art = normalizeArtist(item.track.artist);
      if (!usedIds.has(item.track.id)) {
        if (!art || !pickedArtists.has(art)) {
          selected.push(item.track);
          usedIds.add(item.track.id);
          if (art) pickedArtists.add(art);
        }
      }
    }

    // Pass 2: If available unique artists in library were fewer than count,
    // fill remaining slots while strictly preventing consecutive duplicate artists
    if (selected.length < count) {
      for (const item of weightedItems) {
        if (selected.length >= count) break;
        if (!usedIds.has(item.track.id)) {
          const art = normalizeArtist(item.track.artist);
          const lastSelectedArt = selected.length > 0 ? normalizeArtist(selected[selected.length - 1].artist) : null;
          if (!art || art !== lastSelectedArt) {
            selected.push(item.track);
            usedIds.add(item.track.id);
          }
        }
      }
    }

    // Emergency Pass 3: If candidate pool has only 1 artist total
    if (selected.length < count) {
      for (const item of weightedItems) {
        if (selected.length >= count) break;
        if (!usedIds.has(item.track.id)) {
          selected.push(item.track);
          usedIds.add(item.track.id);
        }
      }
    }

    return selected;
  }

  /**
   * Generates diverse discovery queries based on mood, language, and user taste.
   * Prioritizes SoundCloud charts, trending CIS rap/trap/phonk/rock, and artist top hits.
   * NEVER queries "плейлист" or "playlist" to avoid returning long mix videos or junk compilations!
   */
  private getDiscoveryQueries(mood: MixMood, lang: MixLanguage, userTopArtists: string[], userTaste: TasteVector): string[] {
    const queries: string[] = [];

    // Filter seed artists by requested language
    const langFilteredArtists = userTopArtists.filter((artist) => {
      if (lang === 'all') return true;
      const isRu = isRussianArtist(artist);
      return lang === 'ru' ? isRu : !isRu;
    });

    if (langFilteredArtists.length > 0) {
      const shuffledSeeds = [...langFilteredArtists].sort(() => 0.5 - Math.random());
      for (const artist of shuffledSeeds.slice(0, 4)) {
        if (lang === 'ru') {
          queries.push(
            `${artist} хиты`,
            `${artist} топ`,
            `${artist}`
          );
        } else if (lang === 'en') {
          queries.push(
            `${artist} top tracks`,
            `${artist} hits`,
            `${artist}`
          );
        } else {
          queries.push(
            `${artist} хиты`,
            `${artist} top hits`,
            `${artist}`
          );
        }
      }
    } else {
      // Fallback seed artists if user library lacks artists in the requested language
      const defaultRuArtists = mood === 'energetic'
        ? ['Кино', 'Король и Шут', 'DVRST', 'Би-2', 'Shortparis', 'Три дня дождя', 'Порнофильмы']
        : mood === 'chill'
        ? ['Сироткин', 'Молчат Дома', 'Скриптонит', 'polnalyubvi', 'Моя Мишель', 'Zivert']
        : ['Кино', 'Би-2', 'Король и Шут', 'Скриптонит', 'SALUKI', 'Сироткин', 'Молчат Дома'];
      const defaultEnArtists = mood === 'energetic'
        ? ['Deftones', 'Snow Strippers', 'Loathe', 'Kordhell', 'Bones', 'SXMPRA', 'Ghostemane', 'TOOL', 'Pantera']
        : mood === 'chill'
        ? ['Crystal Castles', 'Team Sleep', 'Katatonia', 'Eryn Martin', 'Bladee', 'Yung Lean', 'Whirr', 'Joji']
        : ['Deftones', 'Snow Strippers', 'Katatonia', 'TOOL', 'Jaydes', 'Loathe', 'Yung Lean', 'Bones', 'Pantera'];

      const seedList = lang === 'ru' ? defaultRuArtists : lang === 'en' ? defaultEnArtists : [...defaultRuArtists.slice(0, 2), ...defaultEnArtists.slice(0, 2)];
      for (const artist of seedList) {
        if (lang === 'ru') {
          queries.push(`${artist} хиты`, `${artist}`);
        } else {
          queries.push(`${artist} hits`, `${artist}`);
        }
      }
    }

    const ruQueries: string[] = [];
    const enQueries: string[] = [];

    // Mood & genre specific queries
    if (mood === 'energetic') {
      ruQueries.push('бодрый русский рэп', 'энергичный рок', 'дрифт фонк', 'русский фонк');
      enQueries.push('drift phonk', 'alternative metal', 'hard rock', 'underground trap');
    } else if (mood === 'chill') {
      ruQueries.push('спокойная русская музыка', 'русский лоуфай', 'русский инди поп', 'русский пост-панк');
      enQueries.push('chill beats lofi', 'shoegaze dreampop', 'dark ambient synth', 'cloud rap chill');
    }

    if (userTaste.hiphop > 0.40) {
      ruQueries.push('русский рэп хиты', 'хип хоп новинки');
      enQueries.push('underground rap soundcloud', 'cloud rap', 'hoodtrap');
    }
    if (userTaste.electronic > 0.40) {
      ruQueries.push('русская электронная музыка', 'фонк новинки');
      enQueries.push('drift phonk hits', 'witch house electronic', 'dark synthwave');
    }
    if (userTaste.rock > 0.40) {
      ruQueries.push('русский рок хиты', 'русский пост панк', 'альтернативный рок');
      enQueries.push('alternative metal shoegaze', 'dark rock', 'nu metal', 'grunge');
    }
    if (userTaste.pop > 0.40) {
      ruQueries.push('русские поп хиты', 'русская инди музыка');
      enQueries.push('indie shoegaze', 'dream pop', 'alt pop underground');
    }

    if (ruQueries.length === 0) ruQueries.push('русские хиты', 'русский инди рок', 'русский рэп');
    if (enQueries.length === 0) enQueries.push('alternative metal', 'underground cloud rap', 'drift phonk');

    if (lang === 'ru') {
      queries.push(...ruQueries);
    } else if (lang === 'en') {
      queries.push(...enQueries);
    } else {
      queries.push(...ruQueries, ...enQueries);
    }

    return queries;
  }

  /**
   * Discovery Engine: Fetches online tracks matching current mood and user taste.
   * GUARANTEES mutually distinct artists across discovery batches,
   * integrates SoundCloud charts and artist discovery,
   * strictly filters classical/jazz/ambient unless present in user library,
   * rejects playlists/compilations,
   * and enforces strict taste vector cosine similarity!
   */
  async fetchOnlineDiscoveryTracks(
    count = 3,
    excludeIds: Set<string> = new Set(),
    excludeArtists: Set<string> = new Set(),
    seedTrack: Track | null = null
  ): Promise<Track[]> {
    if (this.activeDiscoveryFetch) {
      try {
        await this.activeDiscoveryFetch;
      } catch {}
    }

    const fetchPromise = this.doFetchOnlineDiscoveryTracks(count, excludeIds, excludeArtists, seedTrack);
    this.activeDiscoveryFetch = fetchPromise;
    try {
      return await fetchPromise;
    } finally {
      if (this.activeDiscoveryFetch === fetchPromise) {
        this.activeDiscoveryFetch = null;
      }
    }
  }

  private async doFetchOnlineDiscoveryTracks(
    count = 3,
    excludeIds: Set<string> = new Set(),
    excludeArtists: Set<string> = new Set(),
    seedTrack: Track | null = null
  ): Promise<Track[]> {
    this.ensureWaveInitialized(true);
    this.isFetchingDiscovery.set(true);

    try {
      const candidates = this.getAllLocalCandidates();
      const mood = this.currentMood();
      const effectiveLang = this.getEffectiveLanguage(seedTrack);

      const langFilteredCandidates = candidates.filter((t) => isTrackLanguageMatch(t, effectiveLang));
      const isStarter = this.isStarterTrack(seedTrack);
      const favCandidates = langFilteredCandidates.filter((t) => t.isFavorite && !this.libraryService.isArtistDisliked(t.artist));
      const pool = favCandidates.length > 0 ? favCandidates : langFilteredCandidates;

      let effectiveSeed = (seedTrack && !isStarter && isTrackLanguageMatch(seedTrack, effectiveLang))
        ? seedTrack
        : (pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : null);

      if (!effectiveSeed) {
        const langStarters = this.getStarterCandidates(mood, 10, effectiveLang);
        if (langStarters.length > 0) {
          effectiveSeed = langStarters[Math.floor(Math.random() * langStarters.length)];
        }
      }

      const targetVec = this.getTargetVectorForMood(mood, effectiveSeed);
      const targetNorm = this.computeVectorNorm(targetVec);

      const seedVec = effectiveSeed ? this.extractTrackVector(effectiveSeed) : null;
      const seedNorm = seedVec ? this.computeVectorNorm(seedVec) : 0;
      const seedArtists = effectiveSeed ? extractAllArtists(effectiveSeed.artist, effectiveSeed.title) : [];
      const primarySeedArtist = seedArtists[0] || effectiveSeed?.artist || '';

      // ALWAYS strictly exclude all library and playlist tracks from recommendations
      for (const t of candidates) {
        excludeIds.add(t.id);
      }

      const selectedTracks: Track[] = [];
      const seenArtists = new Set<string>();
      for (const a of excludeArtists) {
        const norm = normalizeArtist(a);
        if (norm) seenArtists.add(norm);
      }
      const seenTitles = new Set<string>();

      const PLAYLIST_NOISE_REGEX = /\b(playlist|плейлист|full album|альбом целиком|сборник|микс|1 hour|10 hours|hour mix|compilation|type beat)\b/i;
      const hasJunkAffinity = this.hasUserAffinityForJunk();

      const dominantGenre = targetVec.hiphop >= 0.4 ? 'rap'
        : targetVec.electronic >= 0.5 ? 'phonk'
        : targetVec.rock >= 0.45 ? 'rock'
        : targetVec.pop >= 0.45 ? 'pop'
        : undefined;

      const remainingBuffer: Track[] = [];
      for (const t of this.onlineDiscoveryPool) {
        if (!t || !t.id || !t.title || !t.artist) continue;
        if (excludeIds.has(t.id) || this.isDisliked(t) || this.isSessionDuplicate(t)) continue;
        if (this.isLibraryTrack(t)) continue;
        if (!isTrackLanguageMatch(t, effectiveLang)) continue;
        const art = normalizeArtist(t.artist);
        const title = normalizeTitle(t.title);
        if (art && seenArtists.has(art)) continue;
        if (title && seenTitles.has(title)) continue;
        if (this.isRecentlyPlayed(t, 60)) continue;

        if (selectedTracks.length < count) {
          selectedTracks.push(t);
          excludeIds.add(t.id);
          if (art) seenArtists.add(art);
          if (title) seenTitles.add(title);
        } else {
          remainingBuffer.push(t);
        }
      }
      this.onlineDiscoveryPool = remainingBuffer;

      if (selectedTracks.length >= count) {
        return selectedTracks.slice(0, count);
      }

      const topArtistsMap = new Map<string, number>();
      for (const t of candidates) {
        const arts = extractAllArtists(t.artist, t.title);
        const weight = (t.isFavorite ? 5 : 1) + (t.plays ? Math.min(5, t.plays) : 0);
        for (const a of arts) {
          const normA = normalizeArtist(a);
          if (normA && normA.length > 1) {
            topArtistsMap.set(normA, (topArtistsMap.get(normA) || 0) + weight);
          }
        }
      }

      const seedGenre = effectiveSeed?.genre || dominantGenre;

      const allUserTopArtists = Array.from(topArtistsMap.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name)
        .filter((a) => !this.libraryService.isArtistDisliked(a));

      let sampledArtists: string[] = [];
      const queried = new Set<string>();
      if (primarySeedArtist) queried.add(normalizeArtist(primarySeedArtist));

      const fallbackEnScene = ['Deftones', 'Snow Strippers', 'Loathe', 'Katatonia', 'TOOL', 'Jaydes', 'Bones', 'Yung Lean', 'Crystal Castles', 'Eryn Martin', 'Pantera'];

      if (effectiveLang === 'ru') {
        const ruArtists = allUserTopArtists.filter((a) => isRussianArtist(a));
        const list = ruArtists.length > 0 ? ruArtists : allUserTopArtists;
        if (list.length > 0) {
          this.artistSeedOffset = (this.artistSeedOffset + 2) % list.length;
          for (let i = 0; i < Math.min(4, list.length); i++) {
            sampledArtists.push(list[(this.artistSeedOffset + i) % list.length]);
          }
        }
      } else if (effectiveLang === 'en') {
        const enArtists = allUserTopArtists.filter((a) => !isRussianArtist(a));
        const list = enArtists.length > 0 ? enArtists : fallbackEnScene;
        this.artistSeedOffset = (this.artistSeedOffset + 2) % list.length;
        for (let i = 0; i < Math.min(4, list.length); i++) {
          sampledArtists.push(list[(this.artistSeedOffset + i) % list.length]);
        }
      } else {
        // 'all': ensure BOTH Russian taste and matching English/foreign underground & alt-rock taste are queried!
        const ruArtists = allUserTopArtists.filter((a) => isRussianArtist(a));
        const enArtists = allUserTopArtists.filter((a) => !isRussianArtist(a));
        const activeEnList = enArtists.length > 0 ? enArtists : fallbackEnScene;

        if (ruArtists.length > 0) {
          this.artistSeedOffset = (this.artistSeedOffset + 1) % ruArtists.length;
          for (let i = 0; i < Math.min(2, ruArtists.length); i++) {
            sampledArtists.push(ruArtists[(this.artistSeedOffset + i) % ruArtists.length]);
          }
        }
        for (let i = 0; i < Math.min(2, activeEnList.length); i++) {
          const idx = (Math.floor(Math.random() * activeEnList.length) + i) % activeEnList.length;
          sampledArtists.push(activeEnList[idx]);
        }
      }

      const favTracks = langFilteredCandidates.filter((t) => t.isFavorite && !this.libraryService.isArtistDisliked(t.artist));
      const shuffledFavSamples = favTracks.length > 0
        ? [...favTracks].sort(() => 0.5 - Math.random()).slice(0, 2)
        : [];

      let rawCandidates: Track[] = [];
      const discoverFn = (this.libraryService as any).discoverWave;
      if (typeof discoverFn === 'function') {
        const dislikedArtists: string[] = [];
        for (const entry of this.libraryService.dislikedTrackIds()) {
          if (entry.startsWith('artist:')) {
            dislikedArtists.push(entry.slice(7));
          }
        }
        rawCandidates = await discoverFn.call(this.libraryService, {
          seed_title: effectiveSeed?.title || undefined,
          seed_artist: primarySeedArtist || undefined,
          artists: sampledArtists.filter((a) => normalizeArtist(a) !== normalizeArtist(primarySeedArtist)),
          favorite_samples: shuffledFavSamples
            .filter((f) => f.title && f.artist)
            .map((f) => ({ title: f.title, artist: f.artist })),
          genre: seedGenre,
          language: effectiveLang,
          exclude_ids: Array.from(excludeIds).slice(0, 200),
          disliked_artists: dislikedArtists,
          limit: 28,
        }).catch(() => [] as Track[]);
      }

      if (rawCandidates.length === 0) {
        const tasks: Promise<Track[]>[] = [];

        if (primarySeedArtist) {
          if (effectiveSeed?.title) {
            tasks.push(
              this.libraryService.getSimilarTracks(effectiveSeed.title, primarySeedArtist, 15, seedGenre).catch(() => [] as Track[])
            );
          }
          tasks.push(
            this.libraryService.getRecommendations(primarySeedArtist, dominantGenre, 15, undefined, seedGenre).catch(() => [] as Track[])
          );
        }

        if (sampledArtists.length > 0) {
          for (const art of sampledArtists) {
            if (tasks.length >= 4) break;
            const normA = normalizeArtist(art);
            if (normA && !queried.has(normA) && !seenArtists.has(normA)) {
              queried.add(normA);
              tasks.push(
                this.libraryService.getRecommendations(art, dominantGenre, 15, undefined, dominantGenre).catch(() => [] as Track[])
              );
            }
          }
        } else if (candidates.length === 0 && tasks.length < 4) {
          const curatedRu = (mood === 'energetic'
            ? ['Shortparis', 'Oxxxymiron', 'Хаски', 'SALUKI', 'DVRST', 'The Hatters', 'Noize MC']
            : mood === 'chill'
            ? ['Сироткин', 'Молчат Дома', 'Скриптонит', 'polnalyubvi', 'Моя Мишель', 'Zivert', 'Mnogoznaal']
            : ['Скриптонит', 'SALUKI', 'Три дня дождя', 'Сироткин', 'Молчат Дома', 'polnalyubvi', 'Oxxxymiron']
          ).filter((a) => !this.libraryService.isArtistDisliked(a));
          const curatedEn = (mood === 'energetic'
            ? ['Deftones', 'Snow Strippers', 'Loathe', 'Kordhell', 'Bones', 'SXMPRA', 'Ghostemane', 'Narrow Head', 'Pantera', 'TOOL']
            : mood === 'chill'
            ? ['Crystal Castles', 'Team Sleep', 'Katatonia', 'Eryn Martin', 'Bladee', 'Yung Lean', 'Whirr', 'Joji']
            : ['Deftones', 'Snow Strippers', 'Katatonia', 'TOOL', 'Jaydes', 'Loathe', 'Yung Lean', 'Bones', 'Team Sleep']
          ).filter((a) => !this.libraryService.isArtistDisliked(a));
          const curated = effectiveLang === 'ru' ? curatedRu : curatedEn;
          const art = curated[Math.floor(Math.random() * curated.length)];
          if (art && (!primarySeedArtist || normalizeArtist(art) !== normalizeArtist(primarySeedArtist))) {
            tasks.push(
              this.libraryService.getRecommendations(art, dominantGenre, 15, undefined, dominantGenre).catch(() => [] as Track[])
            );
          }
        }

        if (tasks.length < 4 && shuffledFavSamples.length > 0 && typeof this.libraryService.getSimilarTracks === 'function') {
          const sampleFav = shuffledFavSamples[0];
          if (sampleFav.title && sampleFav.artist) {
            tasks.push(
              this.libraryService.getSimilarTracks(sampleFav.title, sampleFav.artist, 15, sampleFav.genre || dominantGenre).catch(() => [] as Track[])
            );
          }
        }

        const results = await Promise.all(tasks);
        rawCandidates = results.flat();
      }
      const scoredCandidates: { track: Track; sim: number }[] = [];
      const activeSceneArtists = new Set<string>();
      const userFavoriteArtistsList = Array.from(topArtistsMap.keys());

      for (const t of rawCandidates) {
        if (!t || !t.id || !t.audioUrl?.trim() || !t.title?.trim() || !t.artist?.trim()) continue;
        if (excludeIds.has(t.id) || this.isDisliked(t) || this.libraryService.isArtistDisliked(t.artist) || this.isSessionDuplicate(t)) continue;
        if (this.isLibraryTrack(t)) continue;

        const candArtists = extractAllArtists(t.artist, t.title).map((a) => normalizeArtist(a));
        const isUserArtistCircle = candArtists.some((a) => a && userFavoriteArtistsList.includes(a));

        if (!isUserArtistCircle && !isTrackLanguageMatch(t, effectiveLang)) continue;
        if (t.duration > 0 && (t.duration < 50 || t.duration > 500)) continue;

        const textKey = `${t.genre || ''} ${t.title} ${t.artist}`;
        if (PLAYLIST_NOISE_REGEX.test(textKey) || BEDROOM_PRODUCER_REGEX.test(textKey)) continue;
        if (REGIONAL_SPAM_REGEX.test(textKey)) continue;
        if (!hasJunkAffinity && JUNK_GENRES_REGEX.test(textKey)) continue;

        const normTitle = normalizeTitle(t.title);
        if (normTitle && seenTitles.has(normTitle)) continue;
        if (this.isRecentlyPlayed(t, 60)) continue;

        let artistAffinityBonus = 0;
        let isDirectCircleMatch = false;
        for (const [topArt, weight] of topArtistsMap.entries()) {
          if (candArtists.includes(topArt)) {
            isDirectCircleMatch = true;
            // Strong affinity bonus: ensures user's favorite artists and scene are prioritized!
            artistAffinityBonus = Math.max(artistAffinityBonus, 0.16 + Math.min(0.12, weight * 0.025));
            if (candArtists.length > 1) {
              artistAffinityBonus += 0.08;
            }
          }
        }

        // Collaboration & feat detection across ALL user's favorite artists:
        const collabWithSeed = isCollaborationTrack(t, seedArtists);
        const collabWithAnyFavorite = isCollaborationTrack(t, userFavoriteArtistsList);
        let collabBonus = 0;
        if (collabWithSeed.isDirectSeedFeat || collabWithAnyFavorite.isDirectSeedFeat) {
          isDirectCircleMatch = true;
          // Massive boost for direct features with any favorite artist
          collabBonus = 0.35;
          for (const ca of [...collabWithSeed.coArtists, ...collabWithAnyFavorite.coArtists]) {
            if (ca) activeSceneArtists.add(ca);
          }
        } else if (
          collabWithSeed.coArtists.some((a) => activeSceneArtists.has(a)) ||
          candArtists.some((a) => activeSceneArtists.has(a)) ||
          collabWithAnyFavorite.coArtists.some((a) => activeSceneArtists.has(a))
        ) {
          // Track from an artist collaborating within the same circle/scene
          isDirectCircleMatch = true;
          collabBonus = 0.20;
        }

        // Penalty if this artist is already present in recentArtists or seenArtists
        if (candArtists.some((a) => a && (seenArtists.has(a) || this.isRecentlyPlayed(t, 240)))) {
          artistAffinityBonus -= 0.35;
        }

        const trackVec = this.extractTrackVector(t);
        // Explicit mood enforcement:
        if (mood === 'energetic') {
          if (trackVec.energy < 0.52 || (trackVec.chill > 0.60 && trackVec.energy < 0.65)) continue;
        } else if (mood === 'chill') {
          if (trackVec.energy > 0.65 || (trackVec.chill < 0.35 && trackVec.acoustic < 0.35)) continue;
        }

        // Style-based similarity: compare sonic profile to seed track & mood/taste target (independent of text genre)
        let styleSim: number;
        if (seedVec && seedNorm > 0) {
          const directSeedSim = this.cosineSimilarityFast(seedVec, seedNorm, trackVec);
          const targetSim = this.cosineSimilarityFast(targetVec, targetNorm, trackVec);
          styleSim = directSeedSim * 0.55 + targetSim * 0.45;
        } else {
          styleSim = this.cosineSimilarityFast(targetVec, targetNorm, trackVec);
        }

        let sim = styleSim + artistAffinityBonus + collabBonus;

        // Taste alignment threshold: preserves high musical relevance without dropping valid discovery tracks
        if (collabWithSeed.isDirectSeedFeat || collabWithAnyFavorite.isDirectSeedFeat || isDirectCircleMatch) {
          if (sim < 0.32) continue;
        } else {
          if (sim < 0.40) continue;
        }

        scoredCandidates.push({ track: t, sim });
      }

      // Balanced jittered ranking: prioritizes high taste similarity and favorite artist affinity,
      // while subtle jitter ensures fresh, non-repetitive track order
      const rankedCandidates = scoredCandidates
        .map((item) => {
          const jitter = (Math.random() - 0.5) * 0.12;
          return { track: item.track, finalScore: item.sim + jitter };
        })
        .sort((a, b) => b.finalScore - a.finalScore);

      const bufferPool: Track[] = [];
      const bufferArtistCounts = new Map<string, number>();

      for (const item of rankedCandidates) {
        const t = item.track;
        const art = normalizeArtist(t.artist);
        const title = normalizeTitle(t.title);

        if (selectedTracks.length < count) {
          if (art && seenArtists.has(art)) {
            const countForArt = bufferArtistCounts.get(art) || 0;
            if (countForArt < 2) {
              bufferPool.push(t);
              bufferArtistCounts.set(art, countForArt + 1);
            }
            continue;
          }
          if (title && seenTitles.has(title)) {
            continue;
          }
          selectedTracks.push(t);
          excludeIds.add(t.id);
          if (art) seenArtists.add(art);
          if (title) seenTitles.add(title);
        } else {
          // In discovery pool, limit any artist to maximum 2 tracks to guarantee variety
          if (art) {
            const countForArt = bufferArtistCounts.get(art) || 0;
            if (countForArt >= 2) continue;
            bufferArtistCounts.set(art, countForArt + 1);
          }
          bufferPool.push(t);
        }
      }

      // If strict diversity was starving the quota, fill remaining slots from buffer without duplicate titles or duplicate artists
      if (selectedTracks.length < count && bufferPool.length > 0) {
        for (const t of bufferPool) {
          if (selectedTracks.length >= count) break;
          const art = normalizeArtist(t.artist);
          const title = normalizeTitle(t.title);
          if (!excludeIds.has(t.id) && (!title || !seenTitles.has(title)) && (!art || !seenArtists.has(art))) {
            selectedTracks.push(t);
            excludeIds.add(t.id);
            if (art) seenArtists.add(art);
            if (title) seenTitles.add(title);
          }
        }
      }

      // Shuffle bufferPool so the same artist never bunches up next to each other
      for (let i = bufferPool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bufferPool[i], bufferPool[j]] = [bufferPool[j], bufferPool[i]];
      }
      this.onlineDiscoveryPool = bufferPool.slice(0, 60);

      // Only fall back to starter mix tracks if the user has a completely empty library (first-time user)
      if (selectedTracks.length < count && candidates.length === 0) {
        const starters = this.getStarterCandidates(mood, count * 3, effectiveLang);
        for (const st of starters) {
          if (selectedTracks.length >= count) break;
          const art = normalizeArtist(st.artist);
          const title = normalizeTitle(st.title);
          if (!excludeIds.has(st.id) && !this.isSessionDuplicate(st) && !this.isLibraryTrack(st) && (!art || !seenArtists.has(art)) && (!title || !seenTitles.has(title))) {
            selectedTracks.push(st);
            excludeIds.add(st.id);
            if (art) seenArtists.add(art);
            if (title) seenTitles.add(title);
          }
        }
      }

      return selectedTracks.slice(0, count);
    } catch {
      return [];
    } finally {
      this.isFetchingDiscovery.set(false);
    }
  }

  /**
   * Intelligently selects a starter track for "Моя Волна" / Smart Mix that is GUARANTEED to be diverse
   * and different from recent sessions, avoiding repeating the first track over and over.
   *
   * When the user's library is small (< 8 unique non-disliked artists), discovery tracks and
   * curated starters are mixed in to prevent the same library track from starting every session.
   */
  pickDiverseStarterTrack(
    mood: MixMood = this.currentMood(),
    effectiveLang: MixLanguage = this.getEffectiveLanguage(null)
  ): Track | null {
    const localCandidates = this.getAllLocalCandidates();
    const source = this.mixConfig().source;

    // 1. If library is available and mode is balanced or library_only: pick from user library
    if ((source === 'balanced' || source === 'library_only') && localCandidates.length > 0) {
      const valid = localCandidates.filter((t) => {
        if (this.isDisliked(t) || this.libraryService.isArtistDisliked(t.artist)) return false;
        const isFav = t.isFavorite || (typeof this.libraryService?.isTrackFavorite === 'function' && this.libraryService.isTrackFavorite(t));
        if (mood === 'favorites' && !isFav) return false;
        if (!isTrackLanguageMatch(t, effectiveLang)) return false;
        if (!this.doesTrackMatchMood(t, mood)) return false;
        return true;
      });

      if (valid.length > 0) {
        const picked = this.pickFromLibraryPool(valid);
        if (picked) return picked;
        // If all valid tracks in library were recently used as starters, pick the least recent one
        const nonRecent = valid.filter((t) => !this.isRecentStarter(t, 1));
        const pool = nonRecent.length > 0 ? nonRecent : valid;
        return pool[Math.floor(Math.random() * pool.length)];
      }
    }

    // 2. Online Discovery Buffer: If pre-buffered discovery tracks exist
    const buffered = this.getBufferedDiscoveries(effectiveLang, 10)
      .filter((t) => !this.isLibraryTrack(t) && !this.isDisliked(t));
    if (buffered.length > 0) {
      const freshBuffered = buffered.filter((t) =>
        !this.isRecentStarter(t, 25) &&
        !this.isRecentStarterArtist(t.artist, 10) &&
        !this.isRecentlyPlayed(t, 120)
      );
      const pool = freshBuffered.length > 0 ? freshBuffered : buffered;
      return pool[Math.floor(Math.random() * pool.length)];
    }

    // 3. Fallback: Curated STARTER_MIX_TRACKS if discovery buffer was empty
    const starters = this.getStarterCandidates(mood, 15, effectiveLang)
      .filter((t) => !this.isLibraryTrack(t));
    if (starters.length > 0) {
      const freshStarters = starters.filter((t) =>
        !this.isRecentStarter(t, 20) &&
        !this.isRecentStarterArtist(t.artist, 8) &&
        !this.isRecentlyPlayed(t, 240)
      );
      const candidateStarters = freshStarters.length > 0 ? freshStarters : starters;
      return candidateStarters[Math.floor(Math.random() * candidateStarters.length)];
    }

    return null;
  }

  /**
   * Internal helper: picks a diverse track from a pre-filtered library pool,
   * respecting recent starter history, artist cooldowns, and play fatigue.
   */
  private pickFromLibraryPool(valid: Track[]): Track | null {
    // Pass 1: Strict freshness - not a recent starter (last 25), not a recent starter artist (last 10),
    // not played in the last 4 hours (240 min), not session duplicate
    let strictPool = valid.filter((t) =>
      !this.isRecentStarter(t, 25) &&
      !this.isRecentStarterArtist(t.artist, 10) &&
      !this.isRecentlyPlayed(t, 240) &&
      !this.isSessionDuplicate(t)
    );

    // Pass 2: Relax artist cooldown if strictPool is too small
    if (strictPool.length === 0) {
      strictPool = valid.filter((t) =>
        !this.isRecentStarter(t, 15) &&
        !this.isRecentlyPlayed(t, 90) &&
        !this.isSessionDuplicate(t)
      );
    }

    // Pass 3: Exclude only the last 3 starters and anything played in last 30 minutes
    if (strictPool.length === 0) {
      strictPool = valid.filter((t) =>
        !this.isRecentStarter(t, 3) &&
        !this.isRecentlyPlayed(t, 30)
      );
    }

    // Pass 4: Fallback to any valid track not being the immediate last starter
    if (strictPool.length === 0) {
      const lastStarterId = this.recentStarterIds[0];
      strictPool = valid.filter((t) => t.id !== lastStarterId);
      if (strictPool.length === 0) strictPool = valid;
    }

    if (strictPool.length > 0) {
      const shuffled = [...strictPool];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const favs = shuffled.filter((t) => t.isFavorite || (typeof this.libraryService?.isTrackFavorite === 'function' && this.libraryService.isTrackFavorite(t)));
      const pickFrom = favs.length > 0 && Math.random() < 0.65 ? favs : shuffled;
      return pickFrom[Math.floor(Math.random() * pickFrom.length)];
    }

    return null;
  }

  getStarterCandidates(mood: MixMood = 'all', count = 5, lang: MixLanguage = this.libraryService.mixConfig().language): Track[] {
    let pool = STARTER_MIX_TRACKS.filter(
      (t) => !this.isDisliked(t) && !this.libraryService.isArtistDisliked(t.artist)
    );
    if (lang && lang !== 'all') {
      pool = pool.filter((t) => isTrackLanguageMatch(t, lang));
    }
    if (mood === 'energetic') {
      pool = pool.filter((t) => t.genre.includes('Rock') || t.genre.includes('Rap') || t.genre.includes('Trap') || t.genre.includes('Phonk') || t.genre.includes('Alternative') || t.genre.includes('Synthpop') || t.genre.includes('Dance'));
    } else if (mood === 'chill') {
      pool = pool.filter((t) => (t.genre.includes('Hip-Hop') || t.genre.includes('Pop') || t.genre.includes('Lo-Fi') || t.genre.includes('Indie') || t.genre.includes('Post-Punk') || t.genre.includes('Acoustic') || t.genre.includes('Ambient')) && !t.genre.includes('Viral'));
    }
    const nonLibrary = pool.filter((t) => !this.isLibraryTrack(t));
    const activePool = nonLibrary.length > 0 ? nonLibrary : pool;
    const unplayed = activePool.filter((t) => !this.isSessionDuplicate(t));
    const candidatePool = unplayed.length >= count ? unplayed : (unplayed.length > 0 ? unplayed : activePool);

    // True Fisher-Yates shuffle
    const shuffled = [...candidatePool];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    // Strict priority: exclude recent starters (last 20) and recent starter artists (last 8)
    const freshNonStarters = shuffled.filter(
      (t) => !this.isRecentStarter(t, 20) && !this.isRecentStarterArtist(t.artist, 8) && !this.isRecentlyPlayed(t, 1440)
    );
    if (freshNonStarters.length >= count) {
      return freshNonStarters.slice(0, count).map((t) => ({ ...t }));
    }

    // Deprioritize tracks played recently across 48 hours (2880 mins) so starter track NEVER repeats daily!
    const fresh48h = shuffled.filter((t) => !this.isRecentlyPlayed(t, 2880) && !this.isRecentStarter(t, 10));
    if (fresh48h.length >= count) {
      return fresh48h.slice(0, count).map((t) => ({ ...t }));
    }

    const fresh24h = shuffled.filter((t) => !this.isRecentlyPlayed(t, 1440) && !this.isRecentStarter(t, 3));
    if (fresh24h.length >= count) {
      return fresh24h.slice(0, count).map((t) => ({ ...t }));
    }

    // If all starters were played recently, pick the least recently played tracks with random jitter:
    const sortedByOldest = [...shuffled].sort((a, b) => {
      const recA = this.recentPlays.get(a.id)?.lastPlayed || 0;
      const recB = this.recentPlays.get(b.id)?.lastPlayed || 0;
      return (recA - recB) + (Math.random() - 0.5) * 60000;
    });

    return sortedByOldest.slice(0, count).map((t) => ({ ...t }));
  }

  /**
   * Sets user taste explicitly from quick-start vibes (Cold start)
   */
  setQuickStartVibe(vibe: 'phonk' | 'hiphop' | 'rock' | 'lofi' | 'pop' | 'indie') {
    let vec: TasteVector = { ...DEFAULT_TASTE_VECTOR };
    switch (vibe) {
      case 'phonk':
        vec = { energy: 0.95, tempo: 0.8, acoustic: 0.05, hiphop: 0.8, rock: 0.3, electronic: 0.95, pop: 0.2, chill: 0.1 };
        break;
      case 'hiphop':
        vec = { energy: 0.75, tempo: 0.65, acoustic: 0.2, hiphop: 0.95, rock: 0.2, electronic: 0.5, pop: 0.4, chill: 0.3 };
        break;
      case 'rock':
        vec = { energy: 0.9, tempo: 0.75, acoustic: 0.4, hiphop: 0.1, rock: 0.95, electronic: 0.2, pop: 0.3, chill: 0.1 };
        break;
      case 'lofi':
        vec = { energy: 0.25, tempo: 0.35, acoustic: 0.85, hiphop: 0.4, rock: 0.05, electronic: 0.2, pop: 0.2, chill: 0.95 };
        break;
      case 'pop':
        vec = { energy: 0.7, tempo: 0.6, acoustic: 0.3, hiphop: 0.3, rock: 0.2, electronic: 0.4, pop: 0.95, chill: 0.4 };
        break;
      case 'indie':
        vec = { energy: 0.55, tempo: 0.5, acoustic: 0.65, hiphop: 0.2, rock: 0.6, electronic: 0.3, pop: 0.6, chill: 0.7 };
        break;
    }
    this.tasteVector.set(vec);
    this.saveTasteVector(vec);
  }
}
