import { Track } from '../models/track.model';
import { BUILTIN_DISLIKED_ARTISTS } from './library-defaults';

export function normalizeDislikePartPure(value: string): string {
  return value
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\b(feat|ft|prod|remix|slowed|reverb|official|video|audio|lyrics|live)\b\.?/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function isArtistDislikedPure(artist: string | undefined, dislikes: Set<string>): boolean {
  if (!artist) return false;
  const lower = artist.toLowerCase().trim();
  for (const b of BUILTIN_DISLIKED_ARTISTS) {
    if (lower.includes(b)) return true;
  }
  for (const entry of dislikes) {
    if (entry.startsWith('artist:')) {
      const art = entry.substring(7).trim().toLowerCase();
      if (art && (lower.includes(art) || art.includes(lower))) {
        return true;
      }
    }
  }
  return false;
}

export function buildDislikeKeysForTrack(trackId: string, trackObj: Track | undefined): string[] {
  const keys = [trackId];
  if (trackObj && trackObj.artist) {
    if (trackObj.title) {
      keys.push(`${trackObj.artist.trim().toLowerCase()}::${trackObj.title.trim().toLowerCase()}`);
      const normArt = normalizeDislikePartPure(trackObj.artist);
      const normTit = normalizeDislikePartPure(trackObj.title);
      if (normArt && normTit) {
        keys.push(`norm::${normArt}::${normTit}`);
      }
    }
    keys.push(`artist:${trackObj.artist.trim().toLowerCase()}`);
  }
  return keys;
}

export function isTrackDislikedPure(
  trackOrId: string | Track,
  dislikes: Set<string>,
  tracks: Track[]
): boolean {
  if (typeof trackOrId === 'string') {
    if (dislikes.has(trackOrId)) return true;
    const track = tracks.find((t) => t.id === trackOrId);
    if (track && track.artist && isArtistDislikedPure(track.artist, dislikes)) return true;
    return false;
  }
  if (dislikes.has(trackOrId.id)) return true;
  if (trackOrId.artist) {
    if (isArtistDislikedPure(trackOrId.artist, dislikes)) return true;
    if (trackOrId.title) {
      const key = `${trackOrId.artist.trim().toLowerCase()}::${trackOrId.title.trim().toLowerCase()}`;
      if (dislikes.has(key)) return true;
      const normArt = normalizeDislikePartPure(trackOrId.artist);
      const normTit = normalizeDislikePartPure(trackOrId.title);
      if (normArt && normTit && dislikes.has(`norm::${normArt}::${normTit}`)) return true;
      // Also catch legacy raw dislikes saved with suffixes like "(Official Video)" or "(feat. ...)"
      for (const entry of dislikes) {
        if (entry.startsWith('artist:') || entry.startsWith('norm::') || !entry.includes('::')) continue;
        const [rawA, rawT] = entry.split('::');
        if (rawA && rawT && normalizeDislikePartPure(rawA) === normArt && normalizeDislikePartPure(rawT) === normTit) {
          return true;
        }
      }
    }
  }
  return false;
}
