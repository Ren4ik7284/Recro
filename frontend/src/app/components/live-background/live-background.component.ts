import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  ViewChild,
  inject,
  effect,
  OnDestroy,
  AfterViewInit,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { LiveBackgroundService } from '../../services/live-background.service';

@Component({
  selector: 'app-live-background',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './live-background.component.html',
  styleUrl: './live-background.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LiveBackgroundComponent implements AfterViewInit, OnDestroy {
  readonly bgService = inject(LiveBackgroundService);

  readonly isImageLoaded = signal<boolean>(false);
  readonly isVideoLoaded = signal<boolean>(false);

  private _canvasElement: HTMLCanvasElement | null = null;
  private currentRunningPreset: string | null = null;
  private lastTrackedUrl: string | null = null;
  private pendingPresetRafId: number | null = null;

  @ViewChild('proceduralCanvas') set proceduralCanvas(ref: ElementRef<HTMLCanvasElement> | undefined) {
    const el = ref?.nativeElement || null;
    if (el === this._canvasElement) return;
    this._canvasElement = el;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (el) {
      this.resizeCanvas();
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => {
          this.resizeCanvas();
        });
        this.resizeObserver.observe(el.parentElement || el);
      }
      this.setupAnimation(this.bgService.activePreset());
    } else {
      this.stopAnimation();
    }
  }

  get canvasRef(): ElementRef<HTMLCanvasElement> | undefined {
    return this._canvasElement ? new ElementRef(this._canvasElement) : undefined;
  }

  @ViewChild('bgImg') set bgImgRef(ref: ElementRef<HTMLImageElement> | undefined) {
    const img = ref?.nativeElement;
    if (img && img.complete && img.naturalWidth > 0) {
      this.onImageLoaded();
    }
  }

  @ViewChild('bgVideo') set bgVideoRef(ref: ElementRef<HTMLVideoElement> | undefined) {
    if (ref?.nativeElement) {
      this.onVideoReady(ref.nativeElement);
    }
  }

  onImageLoaded() {
    this.isImageLoaded.set(true);
    this.bgService.notifyBackgroundReady();
  }

  onVideoReady(video: HTMLVideoElement) {
    if (!video) return;
    this.silenceVideo(video);
    this.isVideoLoaded.set(true);
    this.bgService.notifyBackgroundReady();
    video.play().catch(() => {});
  }

  onMediaError() {
    this.bgService.notifyBackgroundReady();
  }

  silenceVideo(video: HTMLVideoElement) {
    if (!video) return;
    try {
      video.muted = true;
      video.defaultMuted = true;
      video.volume = 0;
      if ('audioTracks' in video && (video as any).audioTracks) {
        const tracks = (video as any).audioTracks;
        for (let i = 0; i < tracks.length; i++) {
          tracks[i].enabled = false;
        }
      }
    } catch {}
  }

  private animId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor() {
    effect(() => {
      const preset = this.bgService.activePreset();
      const url = this.bgService.customMediaUrl();

      // Сбрасываем флаг загрузки только при реальной смене URL
      if (url !== this.lastTrackedUrl) {
        this.lastTrackedUrl = url;
        this.isImageLoaded.set(false);
        this.isVideoLoaded.set(false);
      }

      // Перезапускаем процедурную анимацию только если сменился пресет
      if (typeof window !== 'undefined') {
        if (preset !== this.currentRunningPreset) {
          this.currentRunningPreset = preset;
          if (this.pendingPresetRafId !== null) {
            cancelAnimationFrame(this.pendingPresetRafId);
          }
          this.pendingPresetRafId = requestAnimationFrame(() => {
            this.pendingPresetRafId = null;
            this.setupAnimation(preset);
          });
        }
      }
    });
  }

  ngAfterViewInit() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this._canvasElement) {
      this.resizeCanvas();
      this.setupAnimation(this.bgService.activePreset());
    }
  }

  ngOnDestroy() {
    if (this.pendingPresetRafId !== null) {
      cancelAnimationFrame(this.pendingPresetRafId);
      this.pendingPresetRafId = null;
    }
    this.stopAnimation();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  private onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      this.stopAnimation();
    } else {
      this.setupAnimation(this.bgService.activePreset());
    }
  };

  private resizeCanvas() {
    const canvas = this._canvasElement;
    if (!canvas) return;
    const parent = canvas.parentElement;
    const vw = parent?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 800);
    const vh = parent?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 600);
    // Render procedural backgrounds at bounded internal resolution (~0.5x, max 640px) to reduce framebuffer memory
    const scale = Math.min(0.5, 640 / Math.max(1, vw));
    const w = Math.max(240, Math.round(vw * scale));
    const h = Math.max(140, Math.round(vh * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  private stopAnimation() {
    if (this.animId !== null) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
  }

  private setupAnimation(preset: string) {
    this.stopAnimation();
    if (!this._canvasElement) return;
    this.resizeCanvas();

    if (preset === 'grid') {
      this.startGridAnimation();
    } else if (preset === 'waves') {
      this.startWavesAnimation();
    } else if (preset === 'rain') {
      this.startRainAnimation();
    } else if (preset === 'stars') {
      this.startStarsAnimation();
    }
    this.bgService.notifyBackgroundReady();
  }

  private startProceduralLoop(preset: string, drawFrame: () => void) {
    const frameInterval = 1000 / 20;
    let lastDraw = 0;

    const loop = (now: number) => {
      if (this.bgService.activePreset() !== preset || (typeof document !== 'undefined' && document.hidden)) {
        this.animId = null;
        return;
      }
      if (now - lastDraw >= frameInterval) {
        lastDraw = now - ((now - lastDraw) % frameInterval);
        drawFrame();
      }
      this.animId = requestAnimationFrame(loop);
    };

    drawFrame();
    lastDraw = performance.now();
    this.animId = requestAnimationFrame(loop);
  }

  // 1. Минималистичная кибер-сетка (Grid)
  private startGridAnimation() {
    const canvas = this._canvasElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let offset = 0;
    const step = 48;

    this.startProceduralLoop('grid', () => {
      ctx.fillStyle = '#06080f';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.strokeStyle = 'rgba(6, 182, 212, 0.08)';
      ctx.lineWidth = 1;

      offset = (offset + 0.8) % step;

      // Горизонтальные линии
      for (let y = offset; y < canvas.height; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }

      // Вертикальные линии
      for (let x = offset; x < canvas.width; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
    });
  }

  // 2. Минималистичные волны (Waves)
  private startWavesAnimation() {
    const canvas = this._canvasElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let t = 0;
    const waves = [
      { amp: 35, freq: 0.005, speed: 1.0, color: 'rgba(139, 92, 246, 0.15)' },
      { amp: 25, freq: 0.008, speed: 1.5, color: 'rgba(56, 189, 248, 0.12)' },
      { amp: 45, freq: 0.003, speed: 0.7, color: 'rgba(99, 102, 241, 0.08)' },
    ];

    this.startProceduralLoop('waves', () => {
      ctx.fillStyle = '#090714';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      t += 0.03;

      for (const w of waves) {
        ctx.beginPath();
        ctx.moveTo(0, canvas.height);

        for (let x = 0; x <= canvas.width; x += 10) {
          const y = canvas.height * 0.55 + Math.sin(x * w.freq + t * w.speed) * w.amp;
          ctx.lineTo(x, y);
        }

        ctx.lineTo(canvas.width, canvas.height);
        ctx.closePath();
        ctx.fillStyle = w.color;
        ctx.fill();
      }
    });
  }

  // 3. Минималистичный ночной дождь (Rain)
  private startRainAnimation() {
    const canvas = this._canvasElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const count = 75;
    const drops = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      len: 12 + Math.random() * 18,
      speed: 10 + Math.random() * 10,
      opacity: 0.08 + Math.random() * 0.16,
    }));

    this.startProceduralLoop('rain', () => {
      ctx.fillStyle = '#050a12';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.lineWidth = 1;

      for (const d of drops) {
        ctx.strokeStyle = `rgba(56, 189, 248, ${d.opacity})`;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - 1, d.y + d.len);
        ctx.stroke();

        d.y += d.speed;
        d.x -= 0.8;

        if (d.y > canvas.height) {
          d.y = -d.len;
          d.x = Math.random() * canvas.width;
        }
      }
    });
  }

  // 4. Минималистичный дрейф частиц (Stars)
  private startStarsAnimation() {
    const canvas = this._canvasElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const count = 90;
    const stars = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: Math.random() * 1.5 + 0.5,
      speed: Math.random() * 0.4 + 0.1,
      alpha: Math.random() * 0.5 + 0.1,
    }));

    this.startProceduralLoop('stars', () => {
      ctx.fillStyle = '#05060a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (const s of stars) {
        ctx.fillStyle = `rgba(226, 232, 240, ${s.alpha})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();

        s.y -= s.speed;
        if (s.y < 0) {
          s.y = canvas.height;
          s.x = Math.random() * canvas.width;
        }
      }
    });
  }
}
