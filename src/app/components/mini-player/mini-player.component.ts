import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PlayerService } from '../../services/player.service';

@Component({
  selector: 'app-mini-player',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="mini-player" (click)="player.openPlayer()">
      <div class="mini-progress-bar">
        <div class="mini-progress-fill" [style.width.%]="player.progressPercent()"></div>
      </div>

      <div class="mini-content">
        <div class="mini-cover" [style.background]="player.currentTrack().coverColor">
          {{ player.currentTrack().coverText }}
        </div>

        <div class="mini-info">
          <div class="mini-title">{{ player.currentTrack().title }}</div>
          <div class="mini-artist">{{ player.currentTrack().artist }}</div>
        </div>

        <button
          class="mini-btn"
          (click)="$event.stopPropagation(); player.toggleLike(player.currentTrack().id)"
          aria-label="Нравится"
        >
          {{ player.currentTrack().liked ? '♥' : '⊕' }}
        </button>

        <button
          class="mini-btn play"
          (click)="$event.stopPropagation(); player.togglePlay()"
          aria-label="Воспроизвести или пауза"
        >
          @if (player.isPlaying()) {
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
              <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
            </svg>
          } @else {
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
              <path d="M8 5v14l11-7z"/>
            </svg>
          }
        </button>
      </div>
    </div>
  `,
  styles: [`
    .mini-player {
      position: relative;
      background: #1c1c1e;
      border-radius: 12px;
      margin: 0 10px 6px;
      overflow: hidden;
      cursor: pointer;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
    }

    .mini-progress-bar {
      height: 2px;
      background: rgba(255, 255, 255, 0.12);
      width: 100%;
    }

    .mini-progress-fill {
      height: 100%;
      background: #ffffff;
      transition: width 0.3s linear;
    }

    .mini-content {
      display: flex;
      align-items: center;
      padding: 8px 12px;
      gap: 10px;
    }

    .mini-cover {
      width: 38px;
      height: 38px;
      border-radius: 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 700;
      flex-shrink: 0;
    }

    .mini-info {
      flex: 1;
      min-width: 0;
    }

    .mini-title {
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .mini-artist {
      font-size: 11px;
      color: #8e8e93;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .mini-btn {
      background: none;
      border: none;
      color: #ffffff;
      font-size: 18px;
      padding: 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
  `],
})
export class MiniPlayerComponent {
  readonly player = inject(PlayerService);
}
