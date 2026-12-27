import {
  Component,
  ChangeDetectionStrategy,
  inject,
  ViewEncapsulation,
  computed,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { TimerService } from '../../services/timer.service';
import { LibraryService } from '../../services/library.service';
import { AudioService } from '../../services/audio.service';
import { I18nService } from '../../services/i18n.service';

@Component({
  selector: 'app-sleep-timer-modal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './sleep-timer-modal.component.html',
  styleUrl: './sleep-timer-modal.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SleepTimerModalComponent {
  readonly timerService = inject(TimerService);
  readonly libraryService = inject(LibraryService);
  readonly audioService = inject(AudioService);
  readonly i18n = inject(I18nService);

  readonly presetMinutes = [15, 25, 30, 45, 60, 90];
  readonly skeletonRows = [1, 2, 3, 4];

  readonly sliderFillPercent = computed<number>(() => {
    const mins = this.timerService.targetMinutes();
    return Math.min(100, Math.max(0, ((mins - 5) / 115) * 100));
  });

  readonly finishTimeLabel = computed<string>(() => {
    const targetMs = Date.now() + this.timerService.targetMinutes() * 60_000;
    const d = new Date(targetMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  });

  readonly accuracyLabel = computed<string>(() => {
    const diff = this.timerService.previewDifferenceSec();
    const isRu = this.i18n.currentLang() === 'ru';
    if (Math.abs(diff) <= 5) {
      return isRu ? 'Точно' : 'Exact';
    }
    const sign = diff > 0 ? '+' : '';
    return `${sign}${diff} ${this.i18n.t('timer.sec')}`;
  });

  get timerMoods() {
    return this.timerService.localizedMoods();
  }

  onMinutesSliderInput(value: string | number) {
    const num = Number(value);
    if (Number.isFinite(num)) {
      this.timerService.setTargetMinutes(num);
    }
  }

  formatTime(seconds: number): string {
    if (isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }
}
