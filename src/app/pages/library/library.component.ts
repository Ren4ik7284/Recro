import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlayerService } from '../../services/player.service';

@Component({
  selector: 'app-library',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="library-container">
      <div class="filter-bar">
        <div class="filter-pills">
          <button
            class="filter-pill"
            [class.active]="filter() === 'playlists'"
            (click)="filter.set('playlists')"
          >
            Плейлисты
          </button>
          <button
            class="filter-pill"
            [class.active]="filter() === 'liked'"
            (click)="filter.set('liked')"
          >
            Любимые
          </button>
        </div>
        <div class="filter-actions">
          <button class="icon-btn" (click)="showCreate.set(!showCreate())" aria-label="Создать плейлист">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
              <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/>
            </svg>
          </button>
        </div>
      </div>

      @if (showCreate()) {
        <div class="create-box">
          <input
            type="text"
            class="create-input"
            placeholder="Название плейлиста"
            [ngModel]="newTitle()"
            (ngModelChange)="newTitle.set($event)"
            (keyup.enter)="addPlaylist()"
          />
          <button class="create-btn" (click)="addPlaylist()">Создать</button>
        </div>
      }

      @if (filter() === 'playlists') {
        <div class="playlist-list">
          @for (pl of player.playlists(); track pl.id) {
            <div class="playlist-row" (click)="player.setTab('home')">
              <div class="playlist-cover" [style.background]="pl.coverColor">
                <span>♫</span>
              </div>
              <div class="playlist-info">
                <div class="playlist-title">{{ pl.title }}</div>
                <div class="playlist-sub">{{ pl.subtitle }}</div>
              </div>
            </div>
          }
        </div>
      } @else {
        <div class="playlist-list">
          @for (track of player.likedTracks(); track track.id) {
            <div class="playlist-row" (click)="player.playTrack(track)">
              <div class="playlist-cover" [style.background]="track.coverColor">
                <span>{{ track.coverText }}</span>
              </div>
              <div class="playlist-info">
                <div class="playlist-title">{{ track.title }}</div>
                <div class="playlist-sub">{{ track.artist }}</div>
              </div>
            </div>
          } @empty {
            <div class="empty-text">Нет любимых треков</div>
          }
        </div>
      }
    </div>
  `,
  styles: [`
    .library-container {
      padding: 8px 16px 24px;
    }

    .filter-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }

    .filter-pills {
      display: flex;
      gap: 8px;
    }

    .filter-pill {
      background: #2c2c2e;
      color: #d1d1d6;
      border: none;
      border-radius: 16px;
      padding: 6px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }

    .filter-pill.active {
      background: #ffffff;
      color: #0d0d0d;
    }

    .icon-btn {
      background: transparent;
      border: none;
      color: #ffffff;
      cursor: pointer;
      padding: 4px;
    }

    .create-box {
      display: flex;
      gap: 8px;
      margin-bottom: 16px;
    }

    .create-input {
      flex: 1;
      background: #1c1c1e;
      border: 1px solid #3a3a3c;
      border-radius: 10px;
      padding: 8px 12px;
      color: #ffffff;
      font-size: 14px;
      outline: none;
    }

    .create-btn {
      background: #ffffff;
      color: #0d0d0d;
      border: none;
      border-radius: 10px;
      padding: 8px 14px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
    }

    .playlist-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .playlist-row {
      display: flex;
      align-items: center;
      gap: 14px;
      cursor: pointer;
    }

    .playlist-cover {
      width: 56px;
      height: 56px;
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      font-weight: 700;
      flex-shrink: 0;
    }

    .playlist-title {
      font-size: 15px;
      font-weight: 600;
      margin-bottom: 2px;
    }

    .playlist-sub {
      font-size: 12px;
      color: #8e8e93;
    }

    .empty-text {
      text-align: center;
      color: #8e8e93;
      padding: 32px 0;
      font-size: 14px;
    }
  `],
})
export class LibraryComponent {
  readonly player = inject(PlayerService);
  readonly filter = signal<'playlists' | 'liked'>('playlists');
  readonly showCreate = signal(false);
  readonly newTitle = signal('');

  addPlaylist(): void {
    this.player.createPlaylist(this.newTitle());
    this.newTitle.set('');
    this.showCreate.set(false);
  }
}
