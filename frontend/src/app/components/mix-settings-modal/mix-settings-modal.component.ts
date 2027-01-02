import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output } from '@angular/core';
import { I18nService } from '../../services/i18n.service';
import { RecommendationService } from '../../services/recommendation.service';
import { MixMood, MixSource, MixLanguage } from '../../models/track.model';

@Component({
  selector: 'app-mix-settings-modal',
  standalone: true,
  templateUrl: './mix-settings-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MixSettingsModalComponent {
  readonly i18n = inject(I18nService);
  readonly recService = inject(RecommendationService);

  readonly isOpen = input<boolean>(false);

  readonly closeModal = output<void>();
  readonly moodChange = output<MixMood>();
  readonly sourceChange = output<MixSource>();
  readonly languageChange = output<MixLanguage>();
  readonly resetConfig = output<void>();
}
