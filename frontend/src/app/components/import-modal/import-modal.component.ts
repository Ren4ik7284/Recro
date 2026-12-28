import {
  Component,
  ChangeDetectionStrategy,
  HostListener,
  inject,
  input,
  output,
  signal,
  computed,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ImportApplyResult,
  ImportPreview,
  ImportService,
  VK_EXPORT_SNIPPET,
} from '../../services/import.service';
import { I18nService } from '../../services/i18n.service';

type ImportSource = 'yandex' | 'spotify' | 'vk' | 'deezer' | 'files';
type ImportStep = 'pick' | 'input' | 'preview' | 'done';

@Component({
  selector: 'app-import-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './import-modal.component.html',
  styleUrls: ['./import-modal.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ImportModalComponent {
  readonly importService = inject(ImportService);
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly closeModal = output<void>();
  readonly notify = output<string>();

  readonly selectedSource = signal<ImportSource>('yandex');
  readonly step = signal<ImportStep>('pick');
  readonly isBusy = signal<boolean>(false);
  readonly isDragging = signal<boolean>(false);
  readonly errorMsg = signal<string | null>(null);

  readonly yandexMode = signal<'token' | 'link'>('token');
  readonly yandexToken = signal<string>('');
  readonly showYandexToken = signal<boolean>(false);
  readonly yandexUrl = signal<string>('');
  readonly yandexAuthUrl =
    'https://oauth.yandex.ru/authorize?response_type=token&client_id=23cabbbdc6cd418abb4b39c32c41195d';

  readonly linkUrl = signal<string>('');
  readonly plainText = signal<string>('');
  readonly snippetCopied = signal<boolean>(false);

  readonly preview = signal<ImportPreview | null>(null);
  readonly includeFavorites = signal<boolean>(true);
  readonly selectedPlaylistIndices = signal<Set<number>>(new Set());
  readonly result = signal<ImportApplyResult | null>(null);

  readonly duplicateCount = computed(() => {
    const p = this.preview();
    return p ? this.importService.countExistingDuplicates(p) : 0;
  });

  readonly selectedTrackCount = computed(() => {
    const p = this.preview();
    if (!p) return 0;
    let total = this.includeFavorites() ? p.favorites.length : 0;
    const selected = this.selectedPlaylistIndices();
    p.playlists.forEach((pl, idx) => {
      if (selected.has(idx)) total += pl.tracks.length;
    });
    return total;
  });

  readonly sampleTracks = computed(() => {
    const p = this.preview();
    if (!p) return [];
    const list = [...p.favorites, ...p.playlists.flatMap((pl) => pl.tracks)];
    return list.slice(0, 6);
  });

  readonly hasExtractedYandexToken = computed(() => /access_token=[^&\s#]+/i.test(this.yandexToken()));

  @HostListener('document:keydown.escape')
  onEscape() {
    if (this.isOpen()) this.close();
  }

  close() {
    this.yandexToken.set('');
    this.showYandexToken.set(false);
    this.errorMsg.set(null);
    this.step.set('pick');
    this.preview.set(null);
    this.result.set(null);
    this.closeModal.emit();
  }

  chooseSource(source: ImportSource) {
    this.selectedSource.set(source);
    this.errorMsg.set(null);
    this.linkUrl.set('');
    this.plainText.set('');
    this.step.set('input');
  }

  backToPick() {
    this.step.set('pick');
    this.errorMsg.set(null);
  }

  backToInput() {
    this.step.set('input');
    this.errorMsg.set(null);
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
    this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent) {
    event.preventDefault();
    this.isDragging.set(false);
  }

  async onDrop(event: DragEvent) {
    event.preventDefault();
    this.isDragging.set(false);
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      await this.handleFiles(Array.from(files));
    }
  }

  async onFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      await this.handleFiles(Array.from(input.files));
      input.value = '';
    }
  }

  private async handleFiles(files: File[]) {
    this.isBusy.set(true);
    this.errorMsg.set(null);
    try {
      const parsed = await this.importService.parseFiles(files);
      if (parsed.stats.total_tracks === 0) {
        this.errorMsg.set(
          this.i18n.currentLang() === 'ru'
            ? 'Не удалось найти треки в файлах. Поддерживаются CSV, JSON, M3U и TXT.'
            : 'No tracks found in files. Supported formats: CSV, JSON, M3U, TXT.'
        );
        return;
      }
      this.openPreview(parsed);
    } finally {
      this.isBusy.set(false);
    }
  }

  async submitYandex() {
    this.errorMsg.set(null);
    this.isBusy.set(true);
    try {
      if (this.yandexMode() === 'token') {
        const res = await this.importService.importYandexLibrary(this.yandexToken());
        this.yandexToken.set('');
        if (!res.ok || !res.preview) {
          this.errorMsg.set(res.error || 'Ошибка импорта из Яндекс.Музыки');
          return;
        }
        if (res.preview.stats.total_tracks === 0) {
          this.errorMsg.set(
            this.i18n.currentLang() === 'ru'
              ? 'В медиатеке Яндекс.Музыки не найдено доступных треков'
              : 'No tracks found in your Yandex Music library'
          );
          return;
        }
        this.openPreview(res.preview);
      } else {
        const res = await this.importService.importFromLink(this.yandexUrl());
        if (!res.ok || !res.preview) {
          this.errorMsg.set(res.error || 'Ошибка чтения плейлиста Яндекс.Музыки');
          return;
        }
        this.openPreview(res.preview);
      }
    } finally {
      this.isBusy.set(false);
    }
  }

  async submitLinkOrText() {
    this.errorMsg.set(null);
    const url = this.linkUrl().trim();
    const txt = this.plainText().trim();

    if (url) {
      this.isBusy.set(true);
      try {
        const res = await this.importService.importFromLink(url);
        if (!res.ok || !res.preview) {
          this.errorMsg.set(res.error || 'Не удалось загрузить плейлист по ссылке');
          return;
        }
        this.openPreview(res.preview);
      } finally {
        this.isBusy.set(false);
      }
      return;
    }

    if (txt) {
      const parsed = this.importService.parsePlainTextList(
        txt,
        this.i18n.currentLang() === 'ru' ? 'Импортированный список' : 'Imported List'
      );
      if (parsed.stats.total_tracks === 0) {
        this.errorMsg.set(
          this.i18n.currentLang() === 'ru'
            ? 'Укажите треки в формате «Артист - Название» или вставьте список из браузера'
            : 'Enter tracks as "Artist - Title" or paste a list from your browser'
        );
        return;
      }
      this.openPreview(parsed);
      return;
    }

    this.errorMsg.set(
      this.i18n.currentLang() === 'ru'
        ? 'Вставьте ссылку, загрузите файл или вставьте список треков'
        : 'Paste a URL, drop a file, or paste a track list'
    );
  }

  private openPreview(parsed: ImportPreview) {
    this.preview.set(parsed);
    this.includeFavorites.set(parsed.favorites.length > 0);
    this.selectedPlaylistIndices.set(new Set(parsed.playlists.map((_, i) => i)));
    this.step.set('preview');
  }

  togglePlaylist(index: number) {
    this.selectedPlaylistIndices.update((cur) => {
      const next = new Set(cur);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  confirmImport() {
    const p = this.preview();
    if (!p || this.selectedTrackCount() === 0) return;
    const summary = this.importService.applyImport(
      p,
      this.selectedPlaylistIndices(),
      this.includeFavorites()
    );
    this.result.set(summary);
    this.step.set('done');
    this.notify.emit(
      this.i18n.currentLang() === 'ru'
        ? `Перенесено: +${summary.addedTracks} треков, +${summary.createdPlaylists} плейлистов`
        : `Imported: +${summary.addedTracks} tracks, +${summary.createdPlaylists} playlists`
    );
  }

  copyVkSnippet() {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(VK_EXPORT_SNIPPET).then(() => {
        this.snippetCopied.set(true);
        setTimeout(() => this.snippetCopied.set(false), 2500);
      }).catch(() => {});
    }
  }

  formatDuration(sec: number): string {
    if (!sec || !Number.isFinite(sec)) return '--:--';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  getSelectedSourceTitle(): string {
    const ru = this.i18n.currentLang() === 'ru';
    switch (this.selectedSource()) {
      case 'yandex': return ru ? 'Яндекс.Музыка' : 'Yandex Music';
      case 'spotify': return 'Spotify';
      case 'vk': return ru ? 'VK Музыка' : 'VK Music';
      case 'deezer': return 'Deezer';
      case 'files': return ru ? 'Другой сервис / Файлы' : 'Other / Files';
    }
  }

  getSourceLabel(source: string): string {
    const map: Record<string, string> = {
      yandex: 'Яндекс.Музыка',
      spotify: 'Spotify',
      deezer: 'Deezer',
      vk: 'VK Музыка',
      csv: 'CSV',
      json: 'JSON',
      m3u: 'M3U',
      text: this.i18n.currentLang() === 'ru' ? 'Список' : 'Text list',
      multi: this.i18n.currentLang() === 'ru' ? 'Несколько файлов' : 'Multiple files',
    };
    return map[source] || source;
  }
}
