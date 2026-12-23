import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LibraryService } from '../../services/library.service';
import { I18nService } from '../../services/i18n.service';
import { HistoryItem } from '../../services/auth.service';

@Component({
  selector: 'app-history-modal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './history-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HistoryModalComponent {
  readonly libraryService = inject(LibraryService);
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly isLoading = input<boolean>(false);
  readonly items = input<HistoryItem[]>([]);

  readonly closeModal = output<void>();
  readonly clearHistory = output<void>();
  readonly playItem = output<HistoryItem>();

  formatCover(url?: string, title?: string, artist?: string, width?: number): string | undefined {
    return this.libraryService.formatCoverUrl(url, title, artist, width) || url;
  }

  formatHistoryDate(timestampSecs: number): string {
    if (!timestampSecs) return '';
    const isRu = this.i18n.currentLang() === 'ru';
    const date = new Date(timestampSecs * 1000);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return isRu ? 'Только что' : 'Just now';
    if (diffMins < 60) return isRu ? `${diffMins} мин назад` : `${diffMins}m ago`;

    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return isRu ? `${diffHours} ч назад` : `${diffHours}h ago`;

    return date.toLocaleDateString(isRu ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
}
