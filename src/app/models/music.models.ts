export type MainTab = 'home' | 'search' | 'library' | 'profile';
export type HomeSegment = 'music' | 'all' | 'radio';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number; // in seconds
  coverColor: string;
  accentColor: string;
  coverText: string;
  lyrics: string[];
  liked?: boolean;
}

export interface Playlist {
  id: string;
  title: string;
  subtitle: string;
  trackCount: number;
  coverColor: string;
  tracks: Track[];
}

export interface RadioStation {
  id: string;
  name: string;
  genre: string;
  frequency: string;
  coverColor: string;
  currentTrack: string;
}
