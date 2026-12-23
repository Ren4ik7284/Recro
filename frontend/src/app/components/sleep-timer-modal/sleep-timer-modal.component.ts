import { Component, ChangeDetectionStrategy, inject, ViewEncapsulation } from '@angular/core';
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

  get timerMoods() {
    return this.timerService.localizedMoods();
  }

  formatTime(seconds: number): string {
    if (isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }
}
