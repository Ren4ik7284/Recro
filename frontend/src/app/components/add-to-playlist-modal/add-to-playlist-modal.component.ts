import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LibraryService } from '../../services/library.service';
import { I18nService } from '../../services/i18n.service';
import { Playlist, Track } from '../../models/track.model';

@Component({
  selector: 'app-add-to-playlist-modal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './add-to-playlist-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddToPlaylistModalComponent {
  readonly libraryService = inject(LibraryService);
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly targetTrack = input<Track | null>(null);

  readonly closeModal = output<void>();
  readonly toggleTrack = output<Playlist>();
  readonly createNewPlaylist = output<void>();
}
