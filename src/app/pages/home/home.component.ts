import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PlayerService } from '../../services/player.service';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="home-container">
      <!-- Segment: ВСЁ (Моя волна + Любимые треки + Чарты) -->
      @if (player.homeSegment() === 'all') {
        <section class="wave-hero">
          <div class="wave-glow" [class.active]="player.isPlaying()"></div>
          <h1 class="wave-title">Моя волна</h1>
          <div class="wave-controls">
            <button class="wave-nav-btn" (click)="player.prevTrack()" aria-label="Предыдущий">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/>
              </svg>
            </button>
            <button class="wave-play-btn" (click)="player.togglePlay()" aria-label="Воспроизвести">
              @if (player.isPlaying()) {
                <svg viewBox="0 0 24 24" width="28" height="28" fill="#0d0d0d">
                  <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
                </svg>
              } @else {
                <svg viewBox="0 0 24 24" width="28" height="28" fill="#0d0d0d">
                  <path d="M8 5v14l11-7z"/>
                </svg>
              }
            </button>
            <button class="wave-nav-btn" (click)="player.nextTrack()" aria-label="Следующий">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/>
              </svg>
            </button>
          </div>

          <div class="wave-now-playing" (click)="player.openPlayer()">
            <span class="pill-dot"></span>
            <span class="wave-track-text">
              {{ player.currentTrack().artist }} — {{ player.currentTrack().title }}
            </span>
            <button
              class="heart-btn"
              (click)="$event.stopPropagation(); player.toggleLike(player.currentTrack().id)"
            >
              {{ player.currentTrack().liked ? '♥' : '♡' }}
            </button>
          </div>
        </section>

        <section class="quick-grid">
          <div class="quick-card" (click)="player.setTab('library')">
            <div class="quick-thumb" style="background: linear-gradient(135deg, #6c5ce7, #a29bfe);">♥</div>
            <span>Любимые треки</span>
          </div>
          @for (track of player.tracks().slice(0, 5); track track.id) {
            <div class="quick-card" (click)="player.playTrack(track)">
              <div class="quick-thumb" [style.background]="track.coverColor">{{ track.coverText }}</div>
              <span class="truncate">{{ track.title }}</span>
            </div>
          }
        </section>

        <section class="charts-section">
          <h2 class="section-title center">Чарты</h2>
          <div class="charts-row">
            @for (track of player.tracks().slice(0, 3); track track.id) {
              <div class="chart-circle-card" (click)="player.playTrack(track)">
                <div class="chart-circle" [style.background]="track.coverColor">
                  <span>{{ track.coverText }}</span>
                </div>
                <div class="chart-label truncate">{{ track.title }}</div>
              </div>
            }
          </div>
        </section>

        <section class="moods-section">
          <h2 class="section-title">Подборки и настроения</h2>
          <div class="moods-grid">
            <div class="mood-card" style="background: linear-gradient(135deg, #2d3436, #4b7bec);" (click)="player.playTrack(player.tracks()[0])">
              <div class="mood-title">Ночной город</div>
              <div class="mood-sub">32 трека</div>
            </div>
            <div class="mood-card" style="background: linear-gradient(135deg, #2c2c54, #6c5ce7);" (click)="player.playTrack(player.tracks()[1])">
              <div class="mood-title">В дорогу</div>
              <div class="mood-sub">24 трека</div>
            </div>
            <div class="mood-card" style="background: linear-gradient(135deg, #3d2c2e, #e056fd);" (click)="player.playTrack(player.tracks()[2])">
              <div class="mood-title">Хип-хоп 52</div>
              <div class="mood-sub">18 треков</div>
            </div>
            <div class="mood-card" style="background: linear-gradient(135deg, #1e272e, #00b894);" (click)="player.playTrack(player.tracks()[3])">
              <div class="mood-title">Чиллаут</div>
              <div class="mood-sub">40 треков</div>
            </div>
          </div>
        </section>
      }

      <!-- Segment: МУЗЫКА (Новинки, Похоже на..., Недавно) -->
      @if (player.homeSegment() === 'music') {
        <section class="music-section">
          <h2 class="section-title center">Новинки</h2>
          <div class="cards-grid-3">
            @for (track of player.tracks().slice(0, 3); track track.id) {
              <div class="square-card" (click)="player.playTrack(track)">
                <div class="square-cover" [style.background]="track.coverColor">
                  <span>{{ track.coverText }}</span>
                </div>
                <div class="card-title truncate">{{ track.title }}</div>
                <div class="card-sub truncate">{{ track.artist }}</div>
              </div>
            }
          </div>
        </section>

        <section class="music-section">
          <div class="section-kicker">Похоже на</div>
          <h2 class="section-title center">Whole Lotta Swag</h2>
          <div class="cards-grid-3">
            @for (track of player.tracks().slice(2, 5); track track.id) {
              <div class="square-card" (click)="player.playTrack(track)">
                <div class="square-cover" [style.background]="track.coverColor">
                  <span>{{ track.coverText }}</span>
                </div>
                <div class="card-title truncate">{{ track.title }}</div>
                <div class="card-sub truncate">{{ track.artist }}</div>
              </div>
            }
          </div>
        </section>

        <section class="music-section">
          <div class="section-header-row">
            <h2 class="section-title">Недавно</h2>
            <span class="see-all">Показать все</span>
          </div>
          <div class="horizontal-scroll">
            @for (track of player.tracks(); track track.id) {
              <div class="mini-square-card" (click)="player.playTrack(track)">
                <div class="mini-square-cover" [style.background]="track.coverColor">
                  <span>{{ track.coverText }}</span>
                </div>
                <div class="card-title truncate">{{ track.title }}</div>
              </div>
            }
          </div>
        </section>
      }

      <!-- Segment: РАДИО -->
      @if (player.homeSegment() === 'radio') {
        <section class="radio-list">
          @for (station of player.radioStations(); track station.id) {
            <div class="radio-item" (click)="player.togglePlay()">
              <div class="radio-cover" [style.background]="station.coverColor">
                <span>FM</span>
              </div>
              <div class="radio-info">
                <div class="radio-name">{{ station.name }}</div>
                <div class="radio-sub">{{ station.currentTrack }} • {{ station.frequency }}</div>
              </div>
            </div>
          }
        </section>
      }
    </div>
  `,
  styles: [`
    .home-container {
      padding: 8px 16px 24px;
    }

    .wave-hero {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 28px 12px 20px;
      border-radius: 24px;
      overflow: hidden;
    }

    .wave-glow {
      position: absolute;
      inset: -20%;
      background: radial-gradient(circle at 50% 45%, rgba(255, 255, 255, 0.08), transparent 65%);
      pointer-events: none;
      transition: opacity 0.4s ease;
    }

    .wave-glow.active {
      animation: pulseGlow 4s ease-in-out infinite;
    }

    @keyframes pulseGlow {
      0%, 100% { transform: scale(1); opacity: 0.7; }
      50% { transform: scale(1.15); opacity: 1; }
    }

    .wave-title {
      font-size: 30px;
      font-weight: 800;
      margin: 0 0 18px;
      letter-spacing: -0.5px;
      z-index: 1;
    }

    .wave-controls {
      display: flex;
      align-items: center;
      gap: 20px;
      z-index: 1;
      margin-bottom: 18px;
    }

    .wave-nav-btn {
      background: transparent;
      border: none;
      color: #b3b3b3;
      padding: 8px;
      cursor: pointer;
    }

    .wave-play-btn {
      width: 60px;
      height: 60px;
      border-radius: 50%;
      background: #ffffff;
      border: none;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      box-shadow: 0 6px 20px rgba(255, 255, 255, 0.15);
    }

    .wave-now-playing {
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(255, 255, 255, 0.08);
      padding: 8px 14px;
      border-radius: 20px;
      max-width: 100%;
      z-index: 1;
      cursor: pointer;
    }

    .pill-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #4b7bec;
      flex-shrink: 0;
    }

    .wave-track-text {
      font-size: 13px;
      color: #e5e5ea;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .heart-btn {
      background: none;
      border: none;
      color: #ffffff;
      font-size: 16px;
      cursor: pointer;
      padding: 0 2px;
    }

    .quick-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-top: 12px;
    }

    .quick-card {
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 12px;
      overflow: hidden;
      padding-right: 10px;
      cursor: pointer;
      height: 54px;
      font-size: 13px;
      font-weight: 600;
      transition: transform 0.15s ease, background 0.2s ease;
    }

    .quick-card:active {
      transform: scale(0.97);
      background: rgba(255, 255, 255, 0.1);
    }

    .quick-thumb {
      width: 52px;
      height: 52px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 12px;
      flex-shrink: 0;
    }

    .charts-section {
      margin-top: 24px;
    }

    .section-title {
      font-size: 16px;
      font-weight: 700;
      margin: 0 0 12px;
    }

    .section-title.center {
      text-align: center;
    }

    .section-kicker {
      text-align: center;
      font-size: 11px;
      color: #8e8e93;
      margin-bottom: 2px;
    }

    .charts-row {
      display: flex;
      justify-content: space-around;
      gap: 12px;
    }

    .chart-circle-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      width: 96px;
      cursor: pointer;
    }

    .chart-circle {
      width: 88px;
      height: 88px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 16px;
      margin-bottom: 8px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    }

    .chart-label {
      font-size: 12px;
      color: #d1d1d6;
      text-align: center;
      width: 100%;
    }

    .moods-section {
      margin-top: 24px;
    }

    .moods-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .mood-card {
      border-radius: 14px;
      padding: 16px 14px;
      min-height: 76px;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      cursor: pointer;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
      transition: transform 0.15s ease;
    }

    .mood-card:active {
      transform: scale(0.97);
    }

    .mood-title {
      font-size: 14px;
      font-weight: 700;
    }

    .mood-sub {
      font-size: 11px;
      color: rgba(255, 255, 255, 0.75);
      margin-top: 2px;
    }

    .music-section {
      margin-bottom: 24px;
    }

    .cards-grid-3 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }

    .square-card {
      cursor: pointer;
    }

    .square-cover {
      aspect-ratio: 1;
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 16px;
      margin-bottom: 6px;
    }

    .card-title {
      font-size: 12px;
      font-weight: 600;
      color: #ffffff;
    }

    .card-sub {
      font-size: 11px;
      color: #8e8e93;
    }

    .section-header-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin-bottom: 10px;
    }

    .see-all {
      font-size: 12px;
      color: #8e8e93;
    }

    .horizontal-scroll {
      display: flex;
      gap: 12px;
      overflow-x: auto;
      padding-bottom: 4px;
    }

    .mini-square-card {
      width: 84px;
      flex-shrink: 0;
      cursor: pointer;
    }

    .mini-square-cover {
      width: 84px;
      height: 84px;
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 14px;
      margin-bottom: 6px;
    }

    .radio-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-top: 8px;
    }

    .radio-item {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 8px;
      border-radius: 12px;
      background: #18181a;
      cursor: pointer;
    }

    .radio-cover {
      width: 56px;
      height: 56px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 15px;
      flex-shrink: 0;
    }

    .radio-name {
      font-size: 15px;
      font-weight: 700;
      margin-bottom: 4px;
    }

    .radio-sub {
      font-size: 12px;
      color: #8e8e93;
    }

    .truncate {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `],
})
export class HomeComponent {
  readonly player = inject(PlayerService);
}
