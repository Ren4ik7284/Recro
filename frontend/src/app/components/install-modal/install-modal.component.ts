import { Component, ChangeDetectionStrategy, ViewEncapsulation, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PwaService } from '../../services/pwa.service';
import { I18nService } from '../../services/i18n.service';

@Component({
  selector: 'app-install-modal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './install-modal.component.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InstallModalComponent {
  readonly pwaService = inject(PwaService);
  readonly i18n = inject(I18nService);

  readonly isOpen = input<boolean>(false);
  readonly closeModal = output<void>();
  readonly notify = output<string>();

  readonly canInstallPwa = this.pwaService.canPromptInstall;
  readonly installPlatformTab = this.pwaService.activeInstallTab;

  readonly selectedLinuxDistro = signal<'pwa' | 'deb' | 'rpm' | 'appimage' | 'aur'>('pwa');
  readonly selectedWindowsDistro = signal<'setup' | 'portable' | 'pwa'>('setup');
  readonly selectedAndroidDistro = signal<'pwa' | 'apk'>('pwa');
  readonly selectedIosDistro = signal<'pwa' | 'ipa'>('pwa');

  private readonly windowsReleaseBase = 'https://github.com/Ren4ik7284/Recro/releases/latest/download';

  getDownloadButtonLabel(): string {
    const tab = this.installPlatformTab();
    const isRu = this.i18n.currentLang() === 'ru';
    if (tab === 'linux') {
      const distro = this.selectedLinuxDistro();
      if (distro === 'pwa') return isRu ? 'Установить в систему' : 'Install App';
      if (distro === 'aur') return 'yay -S recro-bin';
      if (distro === 'deb') return isRu ? 'Скачать .deb' : 'Download .deb';
      if (distro === 'rpm') return isRu ? 'Скачать .rpm' : 'Download .rpm';
      if (distro === 'appimage') return isRu ? 'Скачать AppImage' : 'Download AppImage';
    }
    if (tab === 'android') {
      const distro = this.selectedAndroidDistro();
      if (distro === 'pwa') {
        if (this.pwaService.isStandalone()) return isRu ? 'Уже установлено' : 'Already installed';
        return isRu ? 'Установить PWA на телефон' : 'Install PWA to Phone';
      }
      return isRu ? 'Скачать APK' : 'Download APK';
    }
    if (tab === 'ios') {
      const distro = this.selectedIosDistro();
      if (distro === 'pwa') {
        if (this.pwaService.isInAppBrowser()) {
          return isRu ? 'Скопировать ссылку для Safari' : 'Copy Link for Safari';
        }
        return isRu ? 'Понятно (Закрыть)' : 'Got It (Close)';
      }
      return isRu ? 'Скачать IPA' : 'Download IPA';
    }
    if (tab === 'windows') {
      const distro = this.selectedWindowsDistro();
      if (distro === 'setup') return isRu ? 'Скачать Setup (.exe)' : 'Download Setup (.exe)';
      if (distro === 'portable') return isRu ? 'Скачать Portable (.exe)' : 'Download Portable (.exe)';
      if (this.pwaService.isStandalone()) return isRu ? 'Уже установлено' : 'Already installed';
      return isRu ? 'Установить PWA' : 'Install PWA';
    }
    if (tab === 'macos') {
      if (this.pwaService.isStandalone()) return isRu ? 'Уже установлено' : 'Already installed';
      return isRu ? 'Установить PWA' : 'Install PWA';
    }
    return isRu ? 'Установить' : 'Install';
  }

  getInstallOrigin(): string {
    if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
      return window.location.origin.replace(/\/+$/, '');
    }
    return 'https://recro-player.vercel.app';
  }

  getLinuxInstallCommand(): string {
    return `curl -fsSL ${this.getInstallOrigin()}/install.sh | bash`;
  }

  downloadSelectedPackage(): void {
    const tab = this.installPlatformTab();
    if (tab === 'linux') {
      const distro = this.selectedLinuxDistro();
      if (distro === 'pwa') {
        if (this.canInstallPwa()) {
          this.pwaService.promptInstall();
        } else {
          this.copyInstallCommand(this.getLinuxInstallCommand());
          this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Команда установки скопирована в буфер обмена' : 'Install command copied to clipboard');
        }
      } else if (distro === 'deb') {
        this.triggerDownload('/recro.deb', 'recro.deb');
      } else if (distro === 'rpm') {
        this.triggerDownload('/recro.rpm', 'recro.rpm');
      } else if (distro === 'appimage') {
        this.triggerDownload('/recro.AppImage', 'recro.AppImage');
      } else if (distro === 'aur') {
        this.copyInstallCommand('yay -S recro-bin');
      }
    } else if (tab === 'android') {
      const distro = this.selectedAndroidDistro();
      if (distro === 'pwa') {
        if (this.canInstallPwa()) {
          this.pwaService.promptInstall();
        } else {
          this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Нажмите меню ⋮ в браузере → «Установить приложение»' : 'Tap menu ⋮ in browser → "Install app"');
        }
      } else {
        if (this.pwaService.isInAppBrowser()) {
          this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Встроенный браузер блокирует APK. Нажмите ⋮ вверху → «Открыть в Chrome»' : 'In-app browser blocks APK. Tap ⋮ → "Open in Chrome"');
        }
        this.triggerDownload('/recro.apk', 'recro.apk');
      }
    } else if (tab === 'ios') {
      const distro = this.selectedIosDistro();
      if (distro === 'pwa') {
        if (this.pwaService.isInAppBrowser()) {
          const currentUrl = typeof window !== 'undefined' ? window.location.origin : 'https://recro-player.ru';
          this.copyInstallCommand(currentUrl);
          this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Ссылка скопирована! Откройте её в Safari' : 'Link copied! Open it in Safari');
        } else {
          this.closeModal.emit();
          this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Нажмите значок «Поделиться» (⎋) внизу Safari → «На экран Домой»' : 'Tap Share (⎋) in Safari → "Add to Home Screen"');
        }
      } else {
        this.triggerDownload('/recro.ipa', 'recro.ipa');
      }
    } else if (tab === 'windows') {
      const distro = this.selectedWindowsDistro();
      if (distro === 'setup') {
        this.triggerDownload(`${this.windowsReleaseBase}/Recro-Setup.exe`, 'Recro-Setup.exe');
      } else if (distro === 'portable') {
        this.triggerDownload(`${this.windowsReleaseBase}/Recro-Portable.exe`, 'Recro-Portable.exe');
      } else if (this.canInstallPwa()) {
        this.pwaService.promptInstall();
      } else {
        this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Нажмите иконку установки в адресной строке браузера' : 'Click the install icon in your browser address bar');
      }
    } else if (tab === 'macos') {
      if (this.canInstallPwa()) {
        this.pwaService.promptInstall();
      } else {
        this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Нажмите иконку установки в адресной строке браузера' : 'Click the install icon in your browser address bar');
      }
    }
  }

  triggerDownload(url: string, filename: string): void {
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      this.notify.emit(this.i18n.currentLang() === 'ru' ? `Загрузка ${filename} началась` : `Downloading ${filename}...`);
    }
  }

  copyInstallCommand(cmd: string = this.getLinuxInstallCommand()): void {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(cmd).then(() => {
        this.notify.emit(this.i18n.currentLang() === 'ru' ? 'Команда скопирована! Вставьте в терминал.' : 'Command copied to clipboard!');
      }).catch(() => {
        this.notify.emit(cmd);
      });
    }
  }
}
