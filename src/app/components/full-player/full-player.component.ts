import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PlayerService } from '../../services/player.service';

@Component({
  selector: 'app-full-player',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="full-player-overlay">
      <!-- Animated ambient background -->
      @if (player.animatedBgEnabled()) {
        <div
          class="ambient-bg"
          [class.playing]="player.isPlaying()"
          [style.--accent]="player.currentTrack().accentColor"
        ></div>
      }

      <div class="player-shell">
        <!-- Top Header -->
        <header class="player-header">
          <button class="header-btn" (click)="player.closePlayer()" aria-label="Свернуть">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
              <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/>
            </svg>
          </button>

          @if (player.isLyricsOpen()) {
            <div class="header-track-info">
              <div class="header-title">{{ player.currentTrack().title }}</div>
              <div class="header-artist">{{ player.currentTrack().artist }}</div>
            </div>
          } @else {
            <div class="header-pill">Recro</div>
          }

          <button class="header-btn" (click)="player.toggleLyrics()" aria-label="Текст или опции">
            @if (player.isLyricsOpen()) {
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
                <path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/>
              </svg>
            } @else {
              <span>•••</span>
            }
          </button>
        </header>

        <!-- Main View: Cover OR Lyrics -->
        @if (!player.isLyricsOpen()) {
          <div class="cover-stage">
            <div
              class="album-art"
              [style.background]="'linear-gradient(145deg, ' + player.currentTrack().coverColor + ', ' + player.currentTrack().accentColor + ')'"
            >
              <span class="art-text">{{ player.currentTrack().coverText }}</span>
            </div>
          </div>

          <div class="track-details">
            <h2 class="track-title">{{ player.currentTrack().title }}</h2>
            <p class="track-artist">{{ player.currentTrack().artist }}</p>
          </div>
        } @else {
          <div class="lyrics-card">
            <div class="lyrics-scroll">
              @for (line of player.currentTrack().lyrics; track $index) {
                <p class="lyric-line" [class.empty]="!line">{{ line || ' ' }}</p>
              }
            </div>
          </div>
        }

        <!-- Progress Slider -->
        <div class="progress-section">
          <input
            type="range"
            class="seek-slider"
            min="0"
            [max]="player.currentTrack().duration"
            [value]="player.currentTime()"
            (input)="onSeek($event)"
          />
          <div class="time-row">
            <span>{{ player.formatTime(player.currentTime()) }}</span>
            <span>{{ player.formatTime(player.currentTrack().duration) }}</span>
          </div>
        </div>

        <!-- Playback Controls -->
        <div class="controls-row">
          <button
            class="ctrl-btn"
            (click)="player.toggleLike(player.currentTrack().id)"
            aria-label="Нравится"
          >
            {{ player.currentTrack().liked ? '♥' : '♡' }}
          </button>

          <button class="ctrl-btn" (click)="player.prevTrack()" aria-label="Предыдущий">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
              <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/>
            </svg>
          </button>

          <button class="play-circle-btn" (click)="player.togglePlay()" aria-label="Пауза или старт">
            @if (player.isPlaying()) {
              <svg viewBox="0 0 24 24" width="32" height="32" fill="#0d0d0d">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
              </svg>
            } @else {
              <svg viewBox="0 0 24 24" width="32" height="32" fill="#0d0d0d">
                <path d="M8 5v14l11-7z"/>
              </svg>
            }
          </button>

          <button class="ctrl-btn" (click)="player.nextTrack()" aria-label="Следующий">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
              <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/>
            </svg>
          </button>

          <button class="ctrl-btn" (click)="player.toggleLyrics()" [class.active]="player.isLyricsOpen()" aria-label="Текст трека">
            T
          </button>
        </div>

        <!-- Bottom Action Bar (No Sleep Timer!) -->
        @if (!player.isLyricsOpen()) {
          <div class="bottom-actions">
            <button
              class="action-btn"
              [class.active]="player.repeat() !== 'off'"
              (click)="player.toggleRepeat()"
              aria-label="Повтор"
            >
              ↻{{ player.repeat() === 'one' ? '1' : '' }}
            </button>
            <button class="action-btn" (click)="player.toggleLyrics()" aria-label="Текст">
              Текст
            </button>
            <button
              class="action-btn"
              [class.active]="player.shuffle()"
              (click)="player.toggleShuffle()"
              aria-label="Перемешать"
            >
              ⇄
            </button>
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    .full-player-overlay {
      position: fixed;
      inset: 0;
      z-index: 100;
      background: #0d0d0d;
      display: flex;
      justify-content: center;
      overflow: hidden;
    }

    .ambient-bg {
      position: absolute;
      inset: -30%;
      background: radial-gradient(circle at 50% 30%, var(--accent, #4b7bec), transparent 65%);
      opacity: 0.35;
      filter: blur(50px);
      pointer-events: none;
      transition: background 0.8s ease;
    }

    .ambient-bg.playing {
      animation: ambientFloat 8s ease-in-out infinite alternate;
    }

    @keyframes ambientFloat {
      0% { transform: translate(-5%, -5%) scale(1); opacity: 0.35; }
      100% { transform: translate(5%, 8%) scale(1.15); opacity: 0.5; }
    }

    .player-shell {
      position: relative;
      width: 100%;
      max-width: 440px;
      height: 100%;
      display: flex;
      flex-direction: column;
      padding: 16px 22px 28px;
      box-sizing: border-box;
      z-index: 1;
    }

    .player-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
    }

    .header-btn {
      background: rgba(255, 255, 255, 0.1);
      border: none;
      color: #ffffff;
      width: 36px;
      height: 36px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }

    .header-pill {
      background: rgba(255, 255, 255, 0.1);
      padding: 4px 14px;
      border-radius: 14px;
      font-size: 12px;
      font-weight: 600;
    }

    .header-track-info {
      text-align: center;
      flex: 1;
      padding: 0 12px;
      min-width: 0;
    }

    .header-title {
      font-size: 14px;
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .header-artist {
      font-size: 11px;
      color: #b3b3b3;
    }

    .cover-stage {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 12px 0;
    }

    .album-art {
      width: 100%;
      max-width: 320px;
      aspect-ratio: 1;
      border-radius: 22px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65);
      border: 1px solid rgba(255, 255, 255, 0.12);
      transition: transform 0.4s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .art-text {
      font-size: 42px;
      font-weight: 800;
      letter-spacing: 2px;
      color: rgba(255, 255, 255, 0.85);
    }

    .track-details {
      text-align: center;
      margin-bottom: 18px;
    }

    .track-title {
      font-size: 20px;
      font-weight: 700;
      margin: 0 0 4px;
    }

    .track-artist {
      font-size: 13px;
      color: #b3b3b3;
      margin: 0;
    }

    .lyrics-card {
      flex: 1;
      border: 1px solid rgba(255, 255, 255, 0.15);
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.04);
      padding: 20px;
      margin-bottom: 18px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .lyrics-scroll {
      overflow-y: auto;
      flex: 1;
      text-align: center;
    }

    .lyric-line {
      font-size: 17px;
      line-height: 1.6;
      font-weight: 600;
      color: #f2f2f7;
      margin: 0 0 8px;
    }

    .lyric-line.empty {
      height: 14px;
    }

    .progress-section {
      margin-bottom: 16px;
    }

    .seek-slider {
      width: 100%;
      accent-color: #ffffff;
      cursor: pointer;
    }

    .time-row {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: #8e8e93;
      margin-top: 4px;
    }

    .controls-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 8px;
      margin-bottom: 18px;
    }

    .ctrl-btn {
      background: none;
      border: none;
      color: #d1d1d6;
      font-size: 20px;
      font-weight: 700;
      cursor: pointer;
      padding: 8px;
    }

    .ctrl-btn.active {
      color: #4b7bec;
    }

    .play-circle-btn {
      width: 66px;
      height: 66px;
      border-radius: 50%;
      background: #ffffff;
      border: none;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      box-shadow: 0 6px 20px rgba(255, 255, 255, 0.2);
    }

    .bottom-actions {
      display: flex;
      justify-content: space-around;
      align-items: center;
      background: rgba(255, 255, 255, 0.08);
      border-radius: 16px;
      padding: 10px 16px;
    }

    .action-btn {
      background: none;
      border: none;
      color: #b3b3b3;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }

    .action-btn.active {
      color: #ffffff;
    }
  `],
})
export class FullPlayerComponent {
  readonly player = inject(PlayerService);

  onSeek(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.player.seekTo(Number(target.value));
  }
}
