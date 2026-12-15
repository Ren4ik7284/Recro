import { Injectable, OnDestroy, inject, signal, effect, untracked } from '@angular/core';
import { AudioService } from './audio.service';
import { LibraryService } from './library.service';

@Injectable({
  providedIn: 'root',
})
export class BpmService implements OnDestroy {
  private readonly audioService = inject(AudioService);
  private readonly libraryService = inject(LibraryService);

  readonly currentBpm = signal<number | null>(null);
  readonly isDetecting = signal<boolean>(false);

  private beatIntervals: number[] = [];
  private lastBeatTime = 0;
  private energyHistory: number[] = [];
  private rafId: number | null = null;
  private currentTrackId: string | null = null;
  private detectStartTime = 0;
  private lastSampleTime = 0;
  private unavailableFrames = 0;
  private readonly freqData = new Uint8Array(32);

  constructor() {
    effect(() => {
      const playing = this.audioService.isPlaying();
      untracked(() => {
        if (playing && this.isDetecting() && this.rafId === null) {
          this.rafId = requestAnimationFrame(() => this.loopDetect());
        } else if (!playing && this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      });
    });
  }

  startDetectionForTrack(trackId: string, initialBpm?: number | null) {
    if (initialBpm && initialBpm >= 45 && initialBpm <= 240) {
      this.currentBpm.set(Math.round(initialBpm));
      this.currentTrackId = trackId;
      this.isDetecting.set(false);
      return;
    }

    this.currentTrackId = trackId;
    this.currentBpm.set(null);
    this.beatIntervals = [];
    this.lastBeatTime = 0;
    this.energyHistory = [];
    this.detectStartTime = performance.now();
    this.lastSampleTime = 0;
    this.unavailableFrames = 0;
    this.isDetecting.set(true);

    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.loopDetect();
  }

  stopDetection() {
    this.isDetecting.set(false);
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  ngOnDestroy() {
    this.stopDetection();
  }

  private loopDetect() {
    this.rafId = null;
    if (!this.isDetecting() || !this.audioService.isPlaying()) return;

    const now = performance.now();
    if (this.detectStartTime > 0 && now - this.detectStartTime > 25000) {
      this.stopDetection();
      return;
    }

    if (now - this.lastSampleTime >= 33) {
      this.lastSampleTime = now;

      if (!this.audioService.getAudioFrequencyData(this.freqData)) {
        this.unavailableFrames++;
        if (this.unavailableFrames >= 60) {
          // Stop spinning if WebAudio frequency data is unavailable (e.g., opaque stream)
          this.stopDetection();
          return;
        }
      } else {
        this.unavailableFrames = 0;
        // Focus on low frequencies / kick transients: bins 0, 1, 2 (~40Hz - 180Hz)
        const bassEnergy = (this.freqData[0] * 1.2 + this.freqData[1] * 1.5 + this.freqData[2] * 0.8) / 3.5;

        this.energyHistory.push(bassEnergy);
        if (this.energyHistory.length > 40) {
          this.energyHistory.shift();
        }

        let sum = 0;
        for (let i = 0; i < this.energyHistory.length; i++) {
          sum += this.energyHistory[i];
        }
        const avgEnergy = sum / this.energyHistory.length;
        // Peak detection: energy exceeds moving average by 30% and at least 260ms passed since last peak
        if (bassEnergy > 45 && bassEnergy > avgEnergy * 1.30 && (now - this.lastBeatTime > 260)) {
          if (this.lastBeatTime > 0) {
            const delta = now - this.lastBeatTime;
            // Valid musical tempo range: 270ms (~222 BPM) to 1200ms (50 BPM)
            if (delta >= 270 && delta <= 1200) {
              this.beatIntervals.push(delta);
              if (this.beatIntervals.length > 20) {
                this.beatIntervals.shift();
              }

              if (this.beatIntervals.length >= 8) {
                const bpm = this.calculateBpmFromIntervals(this.beatIntervals);
                if (bpm && bpm >= 60 && bpm <= 190) {
                  this.currentBpm.set(bpm);
                  if (this.beatIntervals.length >= 14) {
                    this.persistBpm(bpm);
                    this.stopDetection();
                    return;
                  }
                }
              }
            }
          }
          this.lastBeatTime = now;
        }
      }
    }

    this.rafId = requestAnimationFrame(() => this.loopDetect());
  }

  private calculateBpmFromIntervals(intervals: number[]): number | null {
    const bpms = intervals.map((dt) => 60000 / dt);
    // Normalize octave divisions into 70..165 range
    const normalized = bpms.map((b) => {
      let val = b;
      if (!val || val <= 0 || !isFinite(val)) return 120;
      let iters = 0;
      while (val < 68 && iters++ < 8) val *= 2;
      iters = 0;
      while (val > 170 && iters++ < 8) val /= 2;
      return Math.round(val);
    });

    const buckets = new Map<number, number>();
    for (const b of normalized) {
      let foundBucket: number | null = null;
      for (const bucket of buckets.keys()) {
        if (Math.abs(bucket - b) <= 2) {
          foundBucket = bucket;
          break;
        }
      }
      if (foundBucket !== null) {
        buckets.set(foundBucket, (buckets.get(foundBucket) || 0) + 1);
      } else {
        buckets.set(b, 1);
      }
    }

    let bestBpm = 0;
    let maxCount = 0;
    for (const [b, count] of buckets.entries()) {
      if (count > maxCount) {
        maxCount = count;
        bestBpm = b;
      }
    }

    return maxCount >= 4 ? Math.round(bestBpm) : null;
  }

  private async persistBpm(bpm: number) {
    const track = this.audioService.currentTrack();
    if (!track || track.id !== this.currentTrackId) return;

    track.bpm = bpm;
    const libTrack = this.libraryService.tracks().find((t) => t.id === track.id);
    if (libTrack) {
      libTrack.bpm = bpm;
    }

    if (!this.libraryService.authService.isAuthenticated()) return;

    try {
      const backendUrl = this.libraryService.getBackendUrl();
      await fetch(`${backendUrl}/api/track/meta`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.libraryService.authService.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({
          track_id: track.id,
          title: track.title,
          artist: track.artist,
          duration: track.duration,
          bpm,
        }),
      });
    } catch {}
  }
}
