import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  AfterViewInit,
  ViewChild,
  inject,
} from '@angular/core';
import { AudioService } from '../../services/audio.service';
import { BpmService } from '../../services/bpm.service';

interface GeoFace {
  pts: number[][];
  c: number[];
  seed: number;
  phase: number;
}

interface DustPoint {
  x: number;
  y: number;
  z: number;
  s: number;
  spd: number;
  scatterMult: number;
}

@Component({
  selector: 'app-wave-sphere',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #canvas class="wave-sphere-canvas" width="600" height="600" aria-hidden="true"></canvas>`,
  styles: [`
    :host {
      position: absolute;
      top: 50%;
      left: 50%;
      width: 300px;
      height: 300px;
      transform: translate(-50%, -50%);
      pointer-events: none;
      z-index: 0;
      display: block;
    }
    @media (min-width: 769px) {
      :host {
        width: 720px;
        height: 720px;
      }
    }
    .wave-sphere-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
  `],
})
export class WaveSphereComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('canvas') canvasRef?: ElementRef<HTMLCanvasElement>;
  @Input() isPlaying = false;
  @Input() burstToken = 0;

  private readonly audioService = inject(AudioService);
  private readonly bpmService = inject(BpmService);

  private rafId: number | null = null;
  private t = 0;
  private rx = 0.38;
  private ry = 0.25;
  private burst = 0;
  // 0 = tightly assembled almost-whole sphere (paused/idle)
  // 1 = scattered orbiting shards & particles (playing)
  private scatter = 0;
  private smoothSpeed = 0.0022;
  private reducedMotion = false;
  private lastDrawMs = 0;

  private readonly geo80: GeoFace[];
  private readonly dust: DustPoint[];

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      this.stopLoop();
    } else {
      this.startLoop();
    }
  };

  constructor() {
    this.geo80 = this.buildGeo();
    this.dust = Array.from({ length: 64 }, (_, i) => {
      const a = (i * 2.39996) % (Math.PI * 2);
      const elev = Math.acos(1 - (2 * (i + 0.5)) / 64);
      const r = 1.06 + ((i * 0.6180339) % 1) * 0.32;
      return {
        x: r * Math.sin(elev) * Math.cos(a),
        y: r * Math.sin(elev) * Math.sin(a),
        z: r * Math.cos(elev),
        s: 0.9 + ((i * 0.37) % 1) * 1.9,
        spd: 0.25 + ((i * 0.53) % 1) * 0.55,
        scatterMult: 0.35 + ((i * 0.71) % 1) * 0.55,
      };
    });
  }

  ngAfterViewInit(): void {
    this.scatter = this.isPlaying ? 1 : 0;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
    this.renderFrame();
    this.startLoop();
  }

  private startLoop(): void {
    if (this.reducedMotion || this.rafId !== null || typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const tick = (now: number) => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.rafId = null;
        return;
      }
      // Idle paused sphere gently rotates at ~20fps instead of burning 60fps
      const targetScatter = this.isPlaying ? 1 : 0;
      const isSettledIdle = !this.isPlaying && Math.abs(this.scatter - targetScatter) < 0.004 && this.burst < 0.005;
      const minInterval = isSettledIdle ? 50 : 0;
      if (minInterval === 0 || now - this.lastDrawMs >= minInterval) {
        this.lastDrawMs = now;
        this.renderFrame();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  ngOnChanges(): void {
    if (this.burstToken > 0) {
      this.burst = Math.min(0.65, this.burst + 0.35);
    }
  }

  ngOnDestroy(): void {
    this.stopLoop();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  private norm(v: number[]): number[] {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  private mid(a: number[], b: number[]): number[] {
    return this.norm([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
  }

  private buildGeo(): GeoFace[] {
    const phi = (1 + Math.sqrt(5)) / 2;
    const V = [
      [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
      [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
      [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
    ].map((v) => this.norm(v));
    const baseF = [
      [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
      [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
    ];
    const tris: number[][][] = [];
    for (const [i, j, k] of baseF) {
      const a = V[i];
      const b = V[j];
      const c = V[k];
      const ab = this.mid(a, b);
      const bc = this.mid(b, c);
      const ca = this.mid(c, a);
      tris.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    return tris.map((pts, idx) => ({
      pts,
      c: this.norm([
        (pts[0][0] + pts[1][0] + pts[2][0]) / 3,
        (pts[0][1] + pts[1][1] + pts[2][1]) / 3,
        (pts[0][2] + pts[1][2] + pts[2][2]) / 3,
      ]),
      seed: (idx * 1.6180339) % 1,
      phase: idx * 0.43,
    }));
  }

  private rot(v: number[], ax: number, ay: number): number[] {
    const [x, y, z] = v;
    const y1 = y * Math.cos(ax) - z * Math.sin(ax);
    const z1 = y * Math.sin(ax) + z * Math.cos(ax);
    const x2 = x * Math.cos(ay) + z1 * Math.sin(ay);
    const z2 = -x * Math.sin(ay) + z1 * Math.cos(ay);
    return [x2, y1, z2];
  }

  private proj(p: number[], R: number): number[] {
    const persp = 520 / (520 - p[2] * 145);
    return [300 + p[0] * R * persp, 300 + p[1] * R * persp, persp];
  }

  private renderFrame(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bpm = this.bpmService.currentBpm() || 118;
    const rate = Math.max(0.5, Math.min(2.0, this.audioService.playbackSpeed?.() || 1));
    const bpmFactor = Math.max(0.55, Math.min(1.65, bpm / 120));

    // Smoothly assemble when paused, scatter outward when playing
    const targetScatter = this.isPlaying ? 1 : 0;
    this.scatter += (targetScatter - this.scatter) * 0.045;

    // Gentle steady rotation scaled calmly by track speed when playing
    const targetSpeed = this.isPlaying ? 0.0055 * bpmFactor * rate : 0.0022;
    this.smoothSpeed += (targetSpeed - this.smoothSpeed) * 0.05;

    this.ry += this.smoothSpeed;
    this.rx += this.smoothSpeed * 0.22;
    this.t += 0.016 * (this.isPlaying ? 0.75 * bpmFactor * rate : 0.35);
    this.burst *= 0.93;

    ctx.clearRect(0, 0, 600, 600);

    // Subtle soft ambient halo
    const glow = ctx.createRadialGradient(300, 300, 24, 300, 300, 245);
    glow.addColorStop(0, `rgba(255,255,255,${(0.06 + this.scatter * 0.08).toFixed(3)})`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 600, 600);

    // 3D Orbiting Particles: pulled close on pause, scattered outward on play
    for (const p of this.dust) {
      const rp = this.rot(
        [p.x, p.y, p.z],
        this.rx * 0.55 + this.t * 0.14 * p.spd,
        this.ry * 0.65 + this.t * 0.22 * p.spd
      );
      const radius = 128 + (this.scatter * p.scatterMult + this.burst * 0.45) * 98;
      const pp = this.proj(rp, radius);
      const a = Math.max(0.06, (rp[2] + 1.5) * 0.22) * (0.42 + this.scatter * 0.62);
      ctx.beginPath();
      ctx.arc(pp[0], pp[1], p.s * pp[2] * (0.8 + this.scatter * 0.35), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${Math.min(0.92, a).toFixed(3)})`;
      ctx.fill();
    }

    // Inner counter-rotating geodesic lattice
    const innerR = 96 + this.scatter * 12;
    for (const f of this.geo80) {
      if (f.seed > 0.55) continue;
      const rc = this.rot(f.c, -this.rx * 1.1, -this.ry * 1.25);
      if (rc[2] < -0.25) continue;
      const pp = f.pts.map((pt) => this.proj(this.rot(pt, -this.rx * 1.1, -this.ry * 1.25), innerR));
      ctx.beginPath();
      ctx.moveTo(pp[0][0], pp[0][1]);
      ctx.lineTo(pp[1][0], pp[1][1]);
      ctx.lineTo(pp[2][0], pp[2][1]);
      ctx.closePath();
      ctx.strokeStyle = `rgba(255,255,255,${(0.14 + this.scatter * 0.2).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Outer 80-facet shell: almost whole sphere on pause -> scattered shards orbiting on play
    const sorted = this.geo80
      .map((f) => {
        const rc = this.rot(f.c, this.rx, this.ry);
        const drift = Math.sin(this.t * 1.4 + f.phase) * 0.06 * this.scatter;
        const spread = 0.02 + this.scatter * (0.16 + f.seed * 0.26) + drift + this.burst * (0.18 + f.seed * 0.22);
        const rpts = f.pts
          .map((pt) => this.rot(pt, this.rx, this.ry))
          .map((pt) => [pt[0] + rc[0] * spread, pt[1] + rc[1] * spread, pt[2] + rc[2] * spread]);
        return { rpts, z: rc[2] };
      })
      .sort((a, b) => a.z - b.z);

    for (const f of sorted) {
      const light = Math.max(0.05, Math.min(1, (f.z + 1) * 0.5));
      const pp = f.rpts.map((pt) => this.proj(pt, 146));
      ctx.beginPath();
      ctx.moveTo(pp[0][0], pp[0][1]);
      ctx.lineTo(pp[1][0], pp[1][1]);
      ctx.lineTo(pp[2][0], pp[2][1]);
      ctx.closePath();
      ctx.fillStyle = `rgba(255,255,255,${(light * (0.06 + this.scatter * 0.05)).toFixed(3)})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(255,255,255,${(0.12 + light * (0.58 + this.scatter * 0.22)).toFixed(3)})`;
      ctx.lineWidth = 1.0 + this.scatter * 0.35;
      ctx.stroke();
    }
  }
}
