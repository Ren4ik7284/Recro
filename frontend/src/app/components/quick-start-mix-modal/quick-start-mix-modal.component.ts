import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output } from '@angular/core';
import { I18nService } from '../../services/i18n.service';

export type QuickStartVibe = 'phonk' | 'hiphop' | 'rock' | 'lofi' | 'pop' | 'indie';
export type QuickStartActionTab = 'file' | 'youtube' | 'search';

@Component({
  selector: 'app-quick-start-mix-modal',
  standalone: true,
  templateUrl: './quick-start-mix-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuickStartMixModalComponent {
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);

  readonly closeModal = output<void>();
  readonly openAddTab = output<QuickStartActionTab>();
  readonly selectVibe = output<QuickStartVibe>();
}
