import { Injectable, signal, computed, OnDestroy } from '@angular/core';
import { HomeSegment, MainTab, Playlist, RadioStation, Track } from '../models/music.models';

@Injectable({
  providedIn: 'root',
})
export class PlayerService implements OnDestroy {
  readonly activeTab = signal<MainTab>('home');
  readonly homeSegment = signal<HomeSegment>('all');
  readonly isPlayerOpen = signal(false);
  readonly isLyricsOpen = signal(false);
  readonly animatedBgEnabled = signal(true);
  readonly dataSaverEnabled = signal(false);
  readonly normalizeVolume = signal(true);
  readonly autoplayEnabled = signal(true);
  readonly crossfadeSeconds = signal(4);

  readonly tracks = signal<Track[]>([
    {
      id: '1',
      title: 'No Gletcher Gang 2',
      artist: 'FRIENDLY THUG 52 NGG',
      album: 'Cristoforo Colombo',
      duration: 218,
      coverColor: '#2c3e50',
      accentColor: '#4b7bec',
      coverText: 'NGG2',
      liked: true,
      lyrics: [
        'Снова на бите, пятьдесят два на связи',
        'Мы делаем это чисто, без лишней грязи',
        'Улицы помнят каждый наш шаг',
        'Поднимаем флаг, не сдаёмся никак',
        '',
        'Ночной город светит огнями в окно',
        'Время идёт, но нам всё равно',
        'Музыка лечит, музыка ждёт',
        'Recro играет — и сердце поёт',
      ],
    },
    {
      id: '2',
      title: 'Whole Lotta Swag',
      artist: 'ALBLAK 52',
      album: 'Long Live 812',
      duration: 194,
      coverColor: '#3d2c2e',
      accentColor: '#e056fd',
      coverText: 'WLS',
      liked: false,
      lyrics: [
        'Whole lotta swag на мне сейчас',
        'Каждый новый трек попадает в чарт',
        'Питер на проводе, слышишь этот звук',
        'Вместе с нами весь этот круг',
      ],
    },
    {
      id: '3',
      title: 'Cristoforo Colombo',
      artist: 'FRIENDLY THUG 52 NGG',
      album: 'Cristoforo Colombo',
      duration: 205,
      coverColor: '#1e272e',
      accentColor: '#0fbcf9',
      coverText: 'CC',
      liked: true,
      lyrics: [
        'Открываем новые берега',
        'Впереди только чистая дорога',
        'Звук в наушниках качает до утра',
        'Это наша новая эра',
      ],
    },
    {
      id: '4',
      title: 'Положение',
      artist: 'Скриптонит',
      album: '2004',
      duration: 242,
      coverColor: '#2f3640',
      accentColor: '#fbc531',
      coverText: '2004',
      liked: true,
      lyrics: [
        'Я вижу всё, что происходит вокруг',
        'Мой старый бит — мой лучший друг',
        'Ночь опускается на тихий район',
        'Включаю плеер и ловлю этот тон',
      ],
    },
    {
      id: '5',
      title: 'Где нас нет',
      artist: 'Oxxxymiron',
      album: 'Горгород',
      duration: 265,
      coverColor: '#353b48',
      accentColor: '#e84118',
      coverText: 'ГНН',
      liked: false,
      lyrics: [
        'Там, где нас нет — горит рассвет',
        'И пусть пройдёт немало лет',
        'Мы всё равно найдём свой путь',
        'Главное — с него не свернуть',
      ],
    },
  ]);

  readonly radioStations = signal<RadioStation[]>([
    {
      id: 'r1',
      name: 'Маруся ФМ',
      genre: 'Поп / Танцевальная',
      frequency: '91.4 FM',
      coverColor: '#e84393',
      currentTrack: 'Сейчас в эфире: Топ-чарт',
    },
    {
      id: 'r2',
      name: 'Русское Радио',
      genre: 'Русские хиты',
      frequency: '105.7 FM',
      coverColor: '#d63031',
      currentTrack: 'Всё будет хорошо',
    },
    {
      id: 'r3',
      name: 'Европа Плюс',
      genre: 'Зарубежные хиты',
      frequency: '106.2 FM',
      coverColor: '#0984e3',
      currentTrack: 'EuroHit Top 40',
    },
  ]);

  readonly playlists = signal<Playlist[]>([
    {
      id: 'p1',
      title: 'Любимые треки',
      subtitle: 'Плейлист • Recro',
      trackCount: 3,
      coverColor: '#6c5ce7',
      tracks: [],
    },
    {
      id: 'p2',
      title: 'Ночной вайб',
      subtitle: 'Плейлист • 12 треков',
      trackCount: 12,
      coverColor: '#00b894',
      tracks: [],
    },
    {
      id: 'p3',
      title: 'В дорогу',
      subtitle: 'Плейлист • 24 трека',
      trackCount: 24,
      coverColor: '#e17055',
      tracks: [],
    },
  ]);

  readonly currentTrackIndex = signal(0);
  readonly currentTrack = computed(() => this.tracks()[this.currentTrackIndex()]);
  readonly isPlaying = signal(false);
  readonly currentTime = signal(54); // 0:54
  readonly shuffle = signal(false);
  readonly repeat = signal<'off' | 'all' | 'one'>('off');

  readonly progressPercent = computed(() => {
    const dur = this.currentTrack().duration;
    return dur > 0 ? Math.min(100, (this.currentTime() / dur) * 100) : 0;
  });

  readonly likedTracks = computed(() => this.tracks().filter((t) => t.liked));

  private timerId: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.startTimer();
  }

  ngOnDestroy(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
    }
  }

  private startTimer(): void {
    this.timerId = setInterval(() => {
      if (this.isPlaying()) {
        const next = this.currentTime() + 1;
        if (next >= this.currentTrack().duration) {
          if (this.repeat() === 'one') {
            this.currentTime.set(0);
          } else {
            this.nextTrack();
          }
        } else {
          this.currentTime.set(next);
        }
      }
    }, 1000);
  }

  setTab(tab: MainTab): void {
    this.activeTab.set(tab);
  }

  setHomeSegment(segment: HomeSegment): void {
    this.homeSegment.set(segment);
  }

  togglePlay(): void {
    this.isPlaying.update((v) => !v);
  }

  playTrack(track: Track): void {
    const idx = this.tracks().findIndex((t) => t.id === track.id);
    if (idx !== -1) {
      this.currentTrackIndex.set(idx);
      this.currentTime.set(0);
      this.isPlaying.set(true);
    }
  }

  nextTrack(): void {
    const list = this.tracks();
    if (this.shuffle()) {
      const nextIdx = Math.floor(Math.random() * list.length);
      this.currentTrackIndex.set(nextIdx);
    } else {
      this.currentTrackIndex.update((i) => (i + 1) % list.length);
    }
    this.currentTime.set(0);
    this.isPlaying.set(true);
  }

  prevTrack(): void {
    if (this.currentTime() > 3) {
      this.currentTime.set(0);
      return;
    }
    const list = this.tracks();
    this.currentTrackIndex.update((i) => (i - 1 + list.length) % list.length);
    this.currentTime.set(0);
    this.isPlaying.set(true);
  }

  seekTo(seconds: number): void {
    const dur = this.currentTrack().duration;
    this.currentTime.set(Math.max(0, Math.min(dur, seconds)));
  }

  toggleLike(trackId: string): void {
    this.tracks.update((list) =>
      list.map((t) => (t.id === trackId ? { ...t, liked: !t.liked } : t))
    );
  }

  toggleShuffle(): void {
    this.shuffle.update((v) => !v);
  }

  toggleRepeat(): void {
    this.repeat.update((v) => (v === 'off' ? 'all' : v === 'all' ? 'one' : 'off'));
  }

  openPlayer(): void {
    this.isPlayerOpen.set(true);
  }

  closePlayer(): void {
    this.isPlayerOpen.set(false);
    this.isLyricsOpen.set(false);
  }

  toggleLyrics(): void {
    this.isLyricsOpen.update((v) => !v);
  }

  createPlaylist(title: string): void {
    if (!title.trim()) return;
    const newPlaylist: Playlist = {
      id: 'p-' + Date.now(),
      title: title.trim(),
      subtitle: 'Плейлист • 0 треков',
      trackCount: 0,
      coverColor: '#3a3a3c',
      tracks: [],
    };
    this.playlists.update((list) => [newPlaylist, ...list]);
  }

  formatTime(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }
}
