import {
  Component,
  ChangeDetectionStrategy,
  inject,
  ElementRef,
  ViewChild,
  effect,
  HostListener,
  ViewEncapsulation,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { LyricsService, LyricLine } from '../../services/lyrics.service';
import { AudioService } from '../../services/audio.service';
import { LibraryService } from '../../services/library.service';
import { PipService } from '../../services/pip.service';
import { I18nService } from '../../services/i18n.service';
import { LiveBackgroundService } from '../../services/live-background.service';
import { LiveBackgroundComponent } from '../live-background/live-background.component';
import { WavySliderComponent } from '../wavy-slider/wavy-slider.component';

@Component({
  selector: 'app-lyrics-view',
  standalone: true,
  imports: [CommonModule, LiveBackgroundComponent, WavySliderComponent],
  templateUrl: './lyrics.component.html',
  styleUrl: './lyrics.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LyricsComponent {
  readonly lyricsService = inject(LyricsService);
  readonly audioService = inject(AudioService);
  readonly libraryService = inject(LibraryService);
  readonly pipService = inject(PipService);
  readonly i18n = inject(I18nService);
  readonly bgService = inject(LiveBackgroundService);

  readonly isPhoneScreen = signal<boolean>(typeof window !== 'undefined' ? window.innerWidth <= 768 : false);

  safeBgCoverUrl(raw: string | undefined | null): string | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const safe = encodeURI(trimmed).replace(/['"()\\]/g, (c) => `\\${c}`);
    return `url("${safe}")`;
  }

  @ViewChild('lyricsScrollContainer') scrollContainer?: ElementRef<HTMLDivElement>;

  @HostListener('window:resize')
  onLyricsViewportResize() {
    if (typeof window === 'undefined') return;
    const phone = window.innerWidth <= 768;
    if (this.isPhoneScreen() !== phone) {
      this.isPhoneScreen.set(phone);
    }
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      this.bgService.handleFileUpload(input.files[0]);
    }
  }

  onDropFile(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer?.files && event.dataTransfer.files[0]) {
      this.bgService.handleFileUpload(event.dataTransfer.files[0]);
    }
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
  }

  private lastScrolledIndex = -1;

  constructor() {
    // Автоскролл к активной строке караоке
    effect(() => {
      const activeIdx = this.lyricsService.activeLineIndex();
      const isLocked = this.lyricsService.isAutoScrollLocked();
      const isOpen = this.lyricsService.isLyricsOpen();

      if (isOpen && !isLocked) {
        requestAnimationFrame(() => this.scrollToActiveLine(activeIdx));
      }
    });

    // Сброс прокрутки при смене трека
    effect(() => {
      const track = this.audioService.currentTrack();
      if (track) {
        this.lastScrolledIndex = -1;
        if (this.scrollContainer?.nativeElement) {
          this.scrollContainer.nativeElement.scrollTop = 0;
        }
      }
    });
  }

  @HostListener('window:keydown', ['$event'])
  handleKeyDown(event: KeyboardEvent) {
    if (!this.lyricsService.isLyricsOpen()) return;

    // Do not trigger hotkeys if user is focused on an input or textarea
    const targetTag = (event.target as HTMLElement)?.tagName?.toLowerCase();
    if (targetTag === 'input' || targetTag === 'textarea') return;

    if (event.key === 'Escape') {
      this.lyricsService.closeLyrics();
    }
  }

  scrollToActiveLine(index: number) {
    if (!this.scrollContainer) return;
    const container = this.scrollContainer.nativeElement;

    // Во время вступительного проигрыша (до первой строчки вокала) держим прокрутку вверху
    if (index < 0) {
      if (this.lastScrolledIndex !== -1) {
        this.lastScrolledIndex = -1;
        container.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    if (index === this.lastScrolledIndex) return;

    const lineElement = container.querySelector(`[data-line-index="${index}"]`) as HTMLElement;

    if (lineElement) {
      this.lastScrolledIndex = index;

      // Стабильный расчет смещения элемента относительно контейнера, не подверженный гонкам промежуточных кадров
      let elTop = 0;
      let curr: HTMLElement | null = lineElement;
      while (curr && curr !== container) {
        elTop += curr.offsetTop;
        curr = curr.offsetParent as HTMLElement;
      }

      const targetScrollTop = elTop - (container.clientHeight / 2) + (lineElement.clientHeight / 2);

      container.scrollTo({
        top: Math.max(0, Math.round(targetScrollTop)),
        behavior: 'smooth',
      });
    }
  }

  onUserTouchScroll() {
    this.lyricsService.onUserScroll();
  }

  onLineClick(line: LyricLine) {
    if (line.startTime >= 0) {
      this.lyricsService.seekToLine(line);
    }
  }

  formatTime(seconds: number): string {
    if (isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  formatOffset(ms: number): string {
    const unit = this.i18n.currentLang() === 'ru' ? ' сек' : 's';
    if (!ms || ms === 0) return `0.0${unit}`;
    const s = (ms / 1000).toFixed(1);
    return ms > 0 ? `+${s}${unit}` : `${s}${unit}`;
  }

  // --- Scrubber state: preview при drag, seek только при отпускании ---
  readonly isScrubbing = signal<boolean>(false);
  readonly scrubTime = signal<number>(0);

  onScrubStart() {
    this.isScrubbing.set(true);
    this.scrubTime.set(this.audioService.currentTime());
  }

  onScrubberInput(val: number) {
    this.isScrubbing.set(true);
    this.scrubTime.set(val);
  }

  onScrubberChange(val: number) {
    this.isScrubbing.set(false);
    this.audioService.seek(val);
  }
  // ---------------------------------------------------------------------

  isCurrentFavorite(): boolean {
    const cur = this.audioService.currentTrack();
    return cur ? this.libraryService.isTrackFavorite(cur) : false;
  }

  toggleFavorite() {
    const cur = this.audioService.currentTrack();
    if (cur) {
      const isNowFav = this.libraryService.toggleFavorite(cur.id, cur);
      this.audioService.updateTrackFavoriteStatus(cur.id, isNowFav, cur);
      if (isNowFav) {
        this.audioService.recService.recordTrackLike(cur);
      }
    }
  }

  onCoverError(event: Event, track?: any) {
    this.libraryService.handleCoverError(event, track);
  }

  dislikeCurrentTrack() {
    this.audioService.dislikeCurrentTrack();
  }

  async downloadCurrentTrackMp3() {
    const cur = this.audioService.currentTrack();
    if (!cur || cur.isLiveStream) return;
    const rawUrl = this.audioService.formatStreamUrl(cur);
    if (!rawUrl) return;
    const safeName = `${cur.artist || 'Track'} - ${cur.title || 'audio'}`
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() + '.mp3';
    try {
      const resp = await fetch(rawUrl, { mode: 'cors' });
      if (resp.ok) {
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = safeName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
        return;
      }
    } catch {}
    const a = document.createElement('a');
    a.href = rawUrl;
    a.download = safeName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}
