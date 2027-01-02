import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../services/i18n.service';
import { PlaylistCoverPreset } from '../profile/profile-presets';

@Component({
  selector: 'app-create-playlist-modal',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './create-playlist-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CreatePlaylistModalComponent {
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly titleInput = input<string>('');
  readonly descInput = input<string>('');
  readonly coverInput = input<string>('');
  readonly coverPresets = input<PlaylistCoverPreset[]>([]);

  readonly titleInputChange = output<string>();
  readonly descInputChange = output<string>();
  readonly coverInputChange = output<string>();
  readonly coverFileSelected = output<Event>();
  readonly selectPreset = output<PlaylistCoverPreset>();
  readonly closeModal = output<void>();
  readonly submitPlaylist = output<void>();
}
