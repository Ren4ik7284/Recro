import {
  Component,
  ChangeDetectionStrategy,
  inject,
  ViewEncapsulation,
  HostListener,
  signal,
  computed,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { LiveBackgroundService } from '../../services/live-background.service';
import { I18nService } from '../../services/i18n.service';

@Component({
  selector: 'app-live-background-settings',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './live-background-settings.component.html',
  styleUrl: './live-background-settings.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LiveBackgroundSettingsComponent {
  readonly bgService = inject(LiveBackgroundService);
  readonly i18n = inject(I18nService);

  readonly isDraggingOver = signal<boolean>(false);

  readonly dimmerFillPercent = computed<number>(() => {
    return Math.min(100, Math.max(0, (this.bgService.dimmerLevel() / 85) * 100));
  });

  readonly blurFillPercent = computed<number>(() => {
    return Math.min(100, Math.max(0, (this.bgService.blurLevel() / 24) * 100));
  });

  @HostListener('window:keydown.escape')
  handleEscape() {
    if (this.bgService.isSettingsOpen()) {
      this.close();
    }
  }

  close() {
    this.isDraggingOver.set(false);
    this.bgService.closeSettings();
  }

  onPresetClick(presetId: string, fileInput: HTMLInputElement) {
    if (presetId === 'custom') {
      if (!this.bgService.customMediaUrl() || this.bgService.activePreset() === 'custom') {
        fileInput.click();
        return;
      }
    }
    this.bgService.setPreset(presetId);
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      this.bgService.handleFileUpload(input.files[0]);
      input.value = '';
    }
  }

  onDropFile(event: DragEvent) {
    event.preventDefault();
    this.isDraggingOver.set(false);
    if (event.dataTransfer?.files && event.dataTransfer.files[0]) {
      this.bgService.handleFileUpload(event.dataTransfer.files[0]);
    }
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
    if (!this.isDraggingOver()) {
      this.isDraggingOver.set(true);
    }
  }

  onDragLeave(event: DragEvent) {
    const target = event.currentTarget as HTMLElement | null;
    const related = event.relatedTarget as Node | null;
    if (!target || !related || !target.contains(related)) {
      this.isDraggingOver.set(false);
    }
  }

  onDimmerInput(value: string | number) {
    const num = Number(value);
    if (Number.isFinite(num)) {
      this.bgService.setDimmer(Math.max(0, Math.min(85, Math.round(num))));
    }
  }

  onBlurInput(value: string | number) {
    const num = Number(value);
    if (Number.isFinite(num)) {
      this.bgService.setBlur(Math.max(0, Math.min(24, Math.round(num))));
    }
  }
}
