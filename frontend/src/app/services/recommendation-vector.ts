import { Track, MixMood } from '../models/track.model';
import {
  PHONK_REGEX,
  HIPHOP_REGEX,
  ROCK_REGEX,
  ELECTRONIC_REGEX,
  CHILL_REGEX,
  POP_REGEX,
  normalizeArtist,
  TasteVector,
} from './recommendation-helpers';

const HOODTRAP_ARTISTS = new Set([
  'onda andar', 'unda under', 'fortuna 812', '812', 'kristiee', 'kudokushi', 'odasu',
  'sh0tty', 'boogshi', 'villian', 'cynipal', 'ivycraft', 'locked23', 'snow strippers',
  'jaydes', 'sqwore', 'scally milano', 'uglystephan', 'shadowraze', 'zxcursed', 'dvrst',
  'aquakey', 'type_0', 'hateboyyyy557', 'dabbackwood', 'choppa', 'eryn martin', 'fakemink',
  'bladee', 'ecco2k', 'yung lean', 'black kray', 'sickboyrari', 'lots of hands',
  'chasingwhiterabbits', 'bones', 'xavier wulf', 'ghostemane', 'suicideboys', 'sxmpra',
  'kordhell', 'freddie dredd', 'crystal castles', 'pastel ghost',
]);

const ALT_ROCK_METAL_ARTISTS = new Set([
  'deftones', 'tool', 'katatonia', 'pantera', 'team sleep', 'crosses', 'loathe',
  'narrow head', 'hum', 'failure', 'a perfect circle', 'chevelle', 'alice in chains',
  'fleshwater', 'whirr', 'nothing', 'superheaven', 'title fight', 'nirvana', 'soundgarden',
  'korn', 'static-x', 'slipknot',
]);

const INDIE_POSTPUNK_ARTISTS = new Set([
  'автоспорт', 'cupsize', 'молчат дома', 'сироткин', 'перемотка', 'буерак', 'дурной вкус',
  'увула', 'где фантом', 'ssshhhiiittt', 'щенки', 'свидетельство о смерти', 'дайте танк',
]);

export function extractTrackVectorPure(track: Track): TasteVector {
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

  if (PHONK_REGEX.test(text) || (text.includes('bass') && !text.includes('bass guitar'))) {
    energy += 0.42;
    tempo += 0.25;
    electronic += 0.72;
    hiphop += 0.45;
    acoustic -= 0.25;
  }

  const normArt = normalizeArtist(track.artist);
  if (HOODTRAP_ARTISTS.has(normArt) || text.includes('hoodtrap') || text.includes('hyperpop') || text.includes('glitchcore')) {
    energy += 0.35;
    tempo += 0.22;
    electronic += 0.70;
    hiphop += 0.65;
    acoustic -= 0.20;
  }

  if (ALT_ROCK_METAL_ARTISTS.has(normArt) || text.includes('shoegaze') || text.includes('nu metal') || text.includes('alt metal')) {
    energy += 0.35;
    tempo += 0.20;
    rock += 0.88;
    electronic += 0.15;
  }

  if (INDIE_POSTPUNK_ARTISTS.has(normArt) || text.includes('post-punk') || text.includes('пост-панк') || text.includes('midwest emo')) {
    energy += 0.22;
    tempo += 0.15;
    rock += 0.80;
    acoustic += 0.25;
    chill += 0.25;
  }

  if (HIPHOP_REGEX.test(text)) {
    energy += 0.18;
    tempo += 0.1;
    hiphop += 0.75;
    electronic += 0.15;
  }

  if (ROCK_REGEX.test(text)) {
    energy += 0.32;
    tempo += 0.18;
    rock += 0.78;
    acoustic += 0.1;
  }

  if (ELECTRONIC_REGEX.test(text)) {
    energy += 0.3;
    tempo += 0.22;
    electronic += 0.78;
    acoustic -= 0.25;
  }

  if (CHILL_REGEX.test(text)) {
    energy -= 0.25;
    tempo -= 0.2;
    chill += 0.78;
    acoustic += 0.5;
  }

  if (POP_REGEX.test(text)) {
    pop += 0.68;
    energy += 0.08;
    acoustic += 0.05;
  }

  return {
    energy: Math.max(0.05, Math.min(0.98, energy)),
    tempo: Math.max(0.05, Math.min(0.98, tempo)),
    acoustic: Math.max(0.05, Math.min(0.98, acoustic)),
    hiphop: Math.max(0.05, Math.min(0.98, hiphop)),
    rock: Math.max(0.05, Math.min(0.98, rock)),
    electronic: Math.max(0.05, Math.min(0.98, electronic)),
    pop: Math.max(0.05, Math.min(0.98, pop)),
    chill: Math.max(0.05, Math.min(0.98, chill)),
  };
}

export function computeVectorNormPure(vec: TasteVector): number {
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

export function cosineSimilarityFastPure(a: TasteVector, normA: number, b: TasteVector): number {
  const dot =
    a.energy * b.energy +
    a.tempo * b.tempo +
    a.acoustic * b.acoustic +
    a.hiphop * b.hiphop +
    a.rock * b.rock +
    a.electronic * b.electronic +
    a.pop * b.pop +
    a.chill * b.chill;

  const normB = computeVectorNormPure(b);
  if (normA <= 0 || normB <= 0) return 0;
  return Math.max(0, Math.min(1, dot / (normA * normB)));
}

export function blendVectors(base: TasteVector, other: TasteVector, weight: number): void {
  const keep = 1 - weight;
  base.energy = base.energy * keep + other.energy * weight;
  base.tempo = base.tempo * keep + other.tempo * weight;
  base.acoustic = base.acoustic * keep + other.acoustic * weight;
  base.hiphop = base.hiphop * keep + other.hiphop * weight;
  base.rock = base.rock * keep + other.rock * weight;
  base.electronic = base.electronic * keep + other.electronic * weight;
  base.pop = base.pop * keep + other.pop * weight;
  base.chill = base.chill * keep + other.chill * weight;
}

export function applyMoodConstraintsToVector(base: TasteVector, mood: MixMood): TasteVector {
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

export function doesVectorMatchMoodPure(vec: TasteVector, mood: MixMood): boolean {
  if (mood === 'energetic') {
    return vec.energy >= 0.50 && vec.chill < 0.65;
  }
  if (mood === 'chill') {
    return vec.energy <= 0.62 && (vec.chill >= 0.35 || vec.acoustic >= 0.35);
  }
  return true;
}
