import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ImportService } from './import.service';
import { LibraryService } from './library.service';
import { AuthService } from './auth.service';
import { Playlist, Track } from '../models/track.model';

describe('ImportService', () => {
  let service: ImportService;
  const tracksSig = signal<Track[]>([]);
  const playlistsSig = signal<Playlist[]>([]);

  const mockLibrary = {
    tracks: tracksSig,
    playlists: playlistsSig,
    getBackendUrl: () => 'https://example.test',
    formatCoverUrl: (u?: string) => u,
    applyImportedBatch: vi.fn((t: Track[], p: Playlist[]) => {
      tracksSig.set(t);
      playlistsSig.set(p);
    }),
  };

  beforeEach(() => {
    tracksSig.set([]);
    playlistsSig.set([]);
    mockLibrary.applyImportedBatch.mockClear();
    TestBed.configureTestingModule({
      providers: [
        ImportService,
        { provide: LibraryService, useValue: mockLibrary },
        { provide: AuthService, useValue: { getAuthHeaders: () => ({}) } },
      ],
    });
    service = TestBed.inject(ImportService);
  });

  it('parses Spotify-style CSV export with playlists and durations', () => {
    const csv = [
      'Track Name,Artist Name(s),Album Name,Duration (ms),Playlist Name',
      '"Believer","Imagine Dragons","Evolve",204346,"Gym"',
      '"Numb","Linkin Park","Meteora",187520,"Rock"',
    ].join('\n');

    const preview = service.parseCsv(csv, 'Fallback');
    expect(preview.stats.total_playlists).toBe(2);
    expect(preview.stats.total_tracks).toBe(2);
    expect(preview.playlists[0].title).toBe('Gym');
    expect(preview.playlists[0].tracks[0].duration).toBe(204);
  });

  it('parses Spotify YourLibrary.json and Playlist.json exports', () => {
    const yourLib = JSON.stringify({
      tracks: [{ track: 'Minor', artist: 'Miyagi', album: 'YAMAKASI' }],
    });
    const parsedLib = service.parseJsonExport(
      JSON.stringify({ tracks: [{ title: 'Minor', artist: 'Miyagi' }] }),
      'YourLibrary'
    );
    expect(parsedLib.favorites.length).toBe(1);
    expect(yourLib.length).toBeGreaterThan(0);

    const parsedPl = service.parseJsonExport(
      JSON.stringify({
        playlists: [
          {
            name: 'Night Drive',
            items: [{ track: { trackName: 'Blinding Lights', artistName: 'The Weeknd' } }],
          },
        ],
      }),
      'Playlist1'
    );
    expect(parsedPl.playlists.length).toBe(1);
    expect(parsedPl.playlists[0].title).toBe('Night Drive');
    expect(parsedPl.playlists[0].tracks[0].title).toBe('Blinding Lights');
  });

  it('parses plain text and M3U lists', () => {
    const txt = service.parsePlainTextList('1. Miyagi — Minor\nEminem - Lose Yourself\n# comment');
    expect(txt.stats.total_tracks).toBe(2);

    const m3u = service.parseM3u('#EXTM3U\n#EXTINF:210,Daft Punk - Instant Crush\nhttp://x/a.mp3', 'Mix');
    expect(m3u.stats.total_tracks).toBe(1);
    expect(m3u.playlists[0].tracks[0].duration).toBe(210);
  });

  it('deduplicates against existing library and applies in one batch', () => {
    tracksSig.set([
      {
        id: 'existing-1',
        title: 'Minor',
        artist: 'Miyagi',
        duration: 180,
        audioUrl: 'https://example.test/api/stream?id=1',
        genre: 'Rap',
        format: 'mp3',
        plays: 1,
        isFavorite: false,
        addedAt: '2026-01-01',
      },
    ]);

    const preview = {
      source: 'yandex',
      favorites: [
        { title: 'Minor', artist: 'Miyagi', duration: 180 },
        { title: 'Kosandra', artist: 'Miyagi', duration: 220 },
      ],
      playlists: [
        {
          title: 'Chill',
          tracks: [
            { title: 'Minor', artist: 'Miyagi', duration: 180 },
            { title: 'Kosandra', artist: 'Miyagi', duration: 220 },
          ],
        },
      ],
      stats: { total_tracks: 4, total_favorites: 2, total_playlists: 1 },
    };

    expect(service.countExistingDuplicates(preview)).toBe(1);

    const res = service.applyImport(preview, new Set([0]), true);
    expect(res.addedTracks).toBe(1);
    expect(res.addedFavorites).toBe(2);
    expect(res.createdPlaylists).toBe(1);
    expect(mockLibrary.applyImportedBatch).toHaveBeenCalledTimes(1);
    expect(tracksSig().find((t) => t.id === 'existing-1')?.isFavorite).toBe(true);
    expect(playlistsSig()[0].trackIds.length).toBe(2);
  });

  it('extracts Yandex OAuth token from pasted redirect URL or raw token', () => {
    const url =
      'https://music.yandex.ru/#access_token=y0_AgAAAAEXAMPLETOKEN123456&token_type=bearer&expires_in=31535645';
    expect(service.extractYandexToken(url)).toBe('y0_AgAAAAEXAMPLETOKEN123456');
    expect(service.extractYandexToken('  y0_RAWTOKEN1234567890  ')).toBe('y0_RAWTOKEN1234567890');
    expect(service.extractYandexToken('')).toBe('');
  });

  it('parses multiline browser copy-paste tracks with durations', () => {
    const raw = ['Minor', 'Miyagi & Andy Panda', '3:15', 'Terminal C', 'MACAN', '2:40'].join('\n');
    const preview = service.parsePlainTextList(raw, 'Browser Dump');
    expect(preview.stats.total_tracks).toBe(2);
    expect(preview.playlists[0].tracks[0]).toEqual({
      title: 'Minor',
      artist: 'Miyagi & Andy Panda',
      duration: 195,
    });
    expect(preview.playlists[0].tracks[1].duration).toBe(160);
  });
});
