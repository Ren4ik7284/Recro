import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../services/i18n.service';

@Component({
  selector: 'app-add-station-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './add-station-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddStationModalComponent {
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly closeModal = output<void>();
  readonly addStation = output<{ name: string; url: string }>();

  readonly stationName = signal<string>('');
  readonly stationUrl = signal<string>('');

  submit(): void {
    const url = this.stationUrl().trim();
    if (!url) return;
    this.addStation.emit({ name: this.stationName().trim(), url });
    this.stationName.set('');
    this.stationUrl.set('');
  }
}
