import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlayerService } from '../../services/player.service';

@Component({
  selector: 'app-search',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="search-container">
      <div class="search-input-wrap">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="#8e8e93">
          <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
        </svg>
        <input
          type="text"
          class="search-input"
          placeholder="Что сегодня слушаешь?"
          [ngModel]="query()"
          (ngModelChange)="query.set($event)"
        />
        @if (query()) {
          <button class="clear-btn" (click)="query.set('')">✕</button>
        }
      </div>

      <div class="tags-section">
        <div class="tags-label">Рекомендуем</div>
        <div class="tags-row">
          @for (tag of tags; track tag) {
            <button class="tag-pill" (click)="query.set(tag)">{{ tag }}</button>
          }
        </div>
      </div>

      <div class="results-list">
        @for (track of filteredTracks(); track track.id) {
          <div class="track-row" (click)="player.playTrack(track)">
            <div class="track-thumb" [style.background]="track.coverColor">{{ track.coverText }}</div>
            <div class="track-meta">
              <div class="track-title">{{ track.title }}</div>
              <div class="track-artist">{{ track.artist }}</div>
            </div>
            <button
              class="like-btn"
              (click)="$event.stopPropagation(); player.toggleLike(track.id)"
            >
              {{ track.liked ? '♥' : '♡' }}
            </button>
          </div>
        } @empty {
          <div class="empty-state">Ничего не найдено по запросу «{{ query() }}»</div>
        }
      </div>
    </div>
  `,
  styles: [`
    .search-container {
      padding: 8px 16px 24px;
    }

    .search-input-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      background: #ffffff;
      border-radius: 12px;
      padding: 10px 14px;
    }

    .search-input {
      flex: 1;
      border: none;
      outline: none;
      background: transparent;
      color: #0d0d0d;
      font-size: 15px;
      font-weight: 500;
    }

    .search-input::placeholder {
      color: #8e8e93;
    }

    .clear-btn {
      background: none;
      border: none;
      color: #636366;
      font-size: 14px;
      cursor: pointer;
    }

    .tags-section {
      margin-top: 14px;
    }

    .tags-label {
      font-size: 12px;
      color: #8e8e93;
      margin-bottom: 8px;
    }

    .tags-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .tag-pill {
      background: #2c2c2e;
      color: #e5e5ea;
      border: none;
      border-radius: 14px;
      padding: 6px 12px;
      font-size: 12px;
      cursor: pointer;
    }

    .results-list {
      margin-top: 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .track-row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 6px 4px;
      cursor: pointer;
    }

    .track-thumb {
      width: 46px;
      height: 46px;
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 12px;
      flex-shrink: 0;
    }

    .track-meta {
      flex: 1;
      min-width: 0;
    }

    .track-title {
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .track-artist {
      font-size: 12px;
      color: #8e8e93;
    }

    .like-btn {
      background: none;
      border: none;
      color: #ffffff;
      font-size: 18px;
      cursor: pointer;
      padding: 4px 8px;
    }

    .empty-state {
      text-align: center;
      color: #8e8e93;
      padding: 32px 0;
      font-size: 14px;
    }
  `],
})
export class SearchComponent {
  readonly player = inject(PlayerService);
  readonly query = signal('');
  readonly tags = ['52 NGG', 'ALBLAK', 'Скриптонит', 'Хиты', 'Ночной вайб'];

  readonly filteredTracks = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (!q) return this.player.tracks();
    return this.player
      .tracks()
      .filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q)
      );
  });
}
