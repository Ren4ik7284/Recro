import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AudioService } from '../../services/audio.service';
import { I18nService } from '../../services/i18n.service';
import { Track } from '../../models/track.model';

@Component({
  selector: 'app-queue-drawer',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './queue-drawer.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QueueDrawerComponent {
  readonly audioService = inject(AudioService);
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly closeDrawer = output<void>();
  readonly dislike = output<{ track: Track; event: Event }>();

  readonly draggedQueueIndex = signal<number | null>(null);
  readonly dragOverQueueIndex = signal<number | null>(null);
  private touchStartIndex: number | null = null;

  formatTime(seconds: number): string {
    if (isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  onQueueDragStart(event: DragEvent, index: number): void {
    this.draggedQueueIndex.set(index);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
    }
  }

  onQueueDragOver(event: DragEvent, index: number): void {
    event.preventDefault();
    if (this.draggedQueueIndex() !== null && this.draggedQueueIndex() !== index) {
      this.dragOverQueueIndex.set(index);
    }
  }

  onQueueDragLeave(_event: DragEvent, index: number): void {
    if (this.dragOverQueueIndex() === index) {
      this.dragOverQueueIndex.set(null);
    }
  }

  onQueueDrop(event: DragEvent, targetIndex: number): void {
    event.preventDefault();
    const fromIndex = this.draggedQueueIndex();
    if (fromIndex !== null && fromIndex !== targetIndex) {
      this.audioService.moveQueueItem(fromIndex, targetIndex);
    }
    this.draggedQueueIndex.set(null);
    this.dragOverQueueIndex.set(null);
  }

  onQueueDragEnd(): void {
    this.draggedQueueIndex.set(null);
    this.dragOverQueueIndex.set(null);
  }

  onQueueTouchStart(_event: TouchEvent, index: number): void {
    this.touchStartIndex = index;
    this.draggedQueueIndex.set(index);
  }

  onQueueTouchMove(event: TouchEvent): void {
    if (this.touchStartIndex === null || !event.touches.length) return;
    event.preventDefault();
    const touch = event.touches[0];
    const el = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null;
    const item = el?.closest('.queue-item') as HTMLElement | null;
    if (item && item.dataset['index'] !== undefined) {
      const idx = parseInt(item.dataset['index'], 10);
      if (!isNaN(idx) && idx !== this.dragOverQueueIndex()) {
        this.dragOverQueueIndex.set(idx);
      }
    }
  }

  onQueueTouchEnd(): void {
    const from = this.touchStartIndex;
    const to = this.dragOverQueueIndex();
    if (from !== null && to !== null && from !== to) {
      this.audioService.moveQueueItem(from, to);
    }
    this.touchStartIndex = null;
    this.draggedQueueIndex.set(null);
    this.dragOverQueueIndex.set(null);
  }
}
