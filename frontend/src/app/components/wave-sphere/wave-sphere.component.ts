import {
  Component,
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
}

@Component({
  selector: 'app-wave-sphere',
  standalone: true,
  template: `<canvas #canvas class="wave-sphere-canvas" width="600" height="600" aria-hidden="true"></canvas>`,
  styles: [`
    :host {
      position: absolute;
      top: 50%;
      left: 50%;
      width: 268px;
      height: 268px;
      transform: translate(-50%, -50%);
      pointer-events: none;
      z-index: 0;
      display: block;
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
  private beatPhase = 0;
  private rx = 0.38;
  private ry = 0.25;
  private burst = 0;
  private smoothSpeed = 0.002;
  private smoothBass = 0;
  private smoothMid = 0;
  private reducedMotion = false;
  private readonly freqData = new Uint8Array(64);

  private readonly geo80: GeoFace[];
  private readonly dust: DustPoint[];

  constructor() {
    this.geo80 = this.buildGeo();
    this.dust = Array.from({ length: 56 }, (_, i) => {
      const a = (i * 2.39996) % (Math.PI * 2);
      const elev = Math.acos(1 - (2 * (i + 0.5)) / 56);
      const r = 1.15 + ((i * 0.6180339) % 1) * 0.52;
      return {
        x: r * Math.sin(elev) * Math.cos(a),
        y: r * Math.sin(elev) * Math.sin(a),
        z: r * Math.cos(elev),
        s: 0.9 + ((i * 0.37) % 1) * 1.9,
        spd: 0.22 + ((i * 0.53) % 1) * 0.55,
      };
    });
  }

  ngAfterViewInit(): void {
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.renderFrame();
    if (!this.reducedMotion) {
      const tick = () => {
        this.renderFrame();
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }
  }

  ngOnChanges(): void {
    if (this.burstToken > 0) {
      this.burst = Math.min(1.0, this.burst + 0.55);
    }
  }

  ngOnDestroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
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

  private sampleAudioEnergy(bpm: number, rate: number): { bass: number; mid: number } {
    if (!this.isPlaying) return { bass: 0, mid: 0 };

    const hasFreq = this.audioService.getAudioFrequencyData(this.freqData);
    let bass = 0;
    let mid = 0;
    if (hasFreq) {
      for (let i = 0; i < 6; i++) bass += this.freqData[i];
      bass /= 6 * 255;
      for (let i = 6; i < 22; i++) mid += this.freqData[i];
      mid /= 16 * 255;
    }

    // Rhythmic BPM fallback when CORS stream blocks analyser data
    const effectiveBpm = Math.max(55, Math.min(200, bpm * rate));
    this.beatPhase += (effectiveBpm / 60) * 0.016 * Math.PI * 2;
    const synthBeat = Math.pow(Math.max(0, Math.sin(this.beatPhase * 0.5)), 4);
    if (bass < 0.04) {
      bass = synthBeat * 0.52;
      mid = (0.5 + 0.5 * Math.sin(this.beatPhase)) * 0.35;
    } else {
      bass = Math.min(1, bass * 1.25 + synthBeat * 0.14);
    }
    return { bass, mid };
  }

  private renderFrame(): void {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bpm = this.bpmService.currentBpm() || 118;
    const rate = Math.max(0.5, Math.min(2.0, this.audioService.playbackSpeed?.() || 1));
    const bpmFactor = Math.max(0.55, Math.min(1.65, bpm / 120));

    const { bass, mid } = this.sampleAudioEnergy(bpm, rate);
    // Fast punch on attack, smooth settle on decay
    this.smoothBass += (bass - this.smoothBass) * (bass > this.smoothBass ? 0.38 : 0.12);
    this.smoothMid += (mid - this.smoothMid) * (mid > this.smoothMid ? 0.25 : 0.1);

    const targetSpeed = this.isPlaying
      ? (0.0052 + this.smoothBass * 0.011) * bpmFactor * rate
      : 0.0018;
    this.smoothSpeed += (targetSpeed - this.smoothSpeed) * 0.08;

    this.ry += this.smoothSpeed;
    this.rx += this.smoothSpeed * 0.22;
    this.t += 0.016 * (this.isPlaying ? 0.85 * bpmFactor * rate : 0.45);
    this.burst *= 0.92;

    ctx.clearRect(0, 0, 600, 600);

    // Beat-reactive center glow
    const glowR = 230 + this.smoothBass * 55;
    const glowAlpha = this.isPlaying ? 0.1 + this.smoothBass * 0.2 : 0.06;
    const glow = ctx.createRadialGradient(300, 300, 20, 300, 300, glowR);
    glow.addColorStop(0, `rgba(255,255,255,${glowAlpha.toFixed(3)})`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 600, 600);

    // 3D Parallax Dust Field reacting to bass
    for (const p of this.dust) {
      const rp = this.rot(
        [p.x, p.y, p.z],
        this.rx * 0.55 + this.t * 0.07 * p.spd,
        this.ry * 0.55 + this.t * 0.11 * p.spd
      );
      const pp = this.proj(rp, 146 + this.smoothBass * 28 + this.burst * 32);
      const a = Math.max(0.06, (rp[2] + 1.5) * 0.22) * (this.isPlaying ? 1.05 + this.smoothBass * 0.6 : 0.72);
      ctx.beginPath();
      ctx.arc(pp[0], pp[1], p.s * pp[2] * (1 + this.smoothBass * 0.45), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${Math.min(0.95, a).toFixed(3)})`;
      ctx.fill();
    }

    // Inner counter-rotating geodesic lattice pulsing with mids
    const innerR = 96 + this.smoothMid * 22 + this.smoothBass * 10;
    for (const f of this.geo80) {
      if (f.seed > 0.55) continue;
      const rc = this.rot(f.c, -this.rx * 1.15, -this.ry * 1.3);
      if (rc[2] < -0.25) continue;
      const pp = f.pts.map((pt) => this.proj(this.rot(pt, -this.rx * 1.15, -this.ry * 1.3), innerR));
      ctx.beginPath();
      ctx.moveTo(pp[0][0], pp[0][1]);
      ctx.lineTo(pp[1][0], pp[1][1]);
      ctx.lineTo(pp[2][0], pp[2][1]);
      ctx.closePath();
      ctx.strokeStyle = `rgba(255,255,255,${(this.isPlaying ? 0.24 + this.smoothMid * 0.36 : 0.15).toFixed(3)})`;
      ctx.lineWidth = 1.05;
      ctx.stroke();
    }

    // Outer shattered glass shell punching outward on beats
    const expBase = (this.isPlaying ? 0.08 + this.smoothBass * 0.3 : 0.03) + this.burst * 0.28;
    const sorted = this.geo80
      .map((f) => {
        const rc = this.rot(f.c, this.rx, this.ry);
        const wave = Math.max(0, Math.sin(this.t * (this.isPlaying ? 2.6 : 1.1) + f.phase));
        const exp = expBase + wave * (this.isPlaying ? 0.1 + this.smoothBass * 0.12 : 0.04);
        const rpts = f.pts
          .map((pt) => this.rot(pt, this.rx, this.ry))
          .map((pt) => [pt[0] + rc[0] * exp, pt[1] + rc[1] * exp, pt[2] + rc[2] * exp]);
        return { rpts, z: rc[2] };
      })
      .sort((a, b) => a.z - b.z);

    for (const f of sorted) {
      const light = Math.max(0.05, Math.min(1, (f.z + 1) * 0.5));
      const pp = f.rpts.map((pt) => this.proj(pt, 152));
      ctx.beginPath();
      ctx.moveTo(pp[0][0], pp[0][1]);
      ctx.lineTo(pp[1][0], pp[1][1]);
      ctx.lineTo(pp[2][0], pp[2][1]);
      ctx.closePath();
      ctx.fillStyle = `rgba(255,255,255,${(light * (0.07 + this.smoothBass * 0.12)).toFixed(3)})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(255,255,255,${Math.min(1, 0.1 + light * (0.64 + this.smoothBass * 0.35)).toFixed(3)})`;
      ctx.lineWidth = this.isPlaying ? 1.25 + this.smoothBass * 0.9 : 1.0;
      ctx.stroke();
    }
  }
}
