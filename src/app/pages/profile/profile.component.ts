import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PlayerService } from '../../services/player.service';

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="profile-container">
      <div class="profile-card">
        <div class="avatar-lg">R</div>
        <div class="profile-name">Recro User</div>
        <div class="profile-sub">Android • Dark Theme</div>
      </div>

      <div class="stats-row">
        <div class="stat-box">
          <div class="stat-val">{{ player.likedTracks().length }}</div>
          <div class="stat-label">Любимых</div>
        </div>
        <div class="stat-box">
          <div class="stat-val">{{ player.playlists().length }}</div>
          <div class="stat-label">Плейлистов</div>
        </div>
      </div>

      <div class="settings-list">
        <div class="setting-item" (click)="player.animatedBgEnabled.set(!player.animatedBgEnabled())">
          <div>
            <div class="setting-title">Анимированный фон плеера</div>
            <div class="setting-desc">Плавное свечение под обложкой трека</div>
          </div>
          <div class="toggle" [class.on]="player.animatedBgEnabled()">
            <div class="toggle-knob"></div>
          </div>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .profile-container {
      padding: 16px;
    }

    .profile-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 24px 16px;
      background: #18181a;
      border-radius: 16px;
      margin-bottom: 16px;
    }

    .avatar-lg {
      width: 72px;
      height: 72px;
      border-radius: 50%;
      background: #ffffff;
      color: #0d0d0d;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 28px;
      font-weight: 800;
      margin-bottom: 12px;
    }

    .profile-name {
      font-size: 18px;
      font-weight: 700;
    }

    .profile-sub {
      font-size: 13px;
      color: #8e8e93;
      margin-top: 4px;
    }

    .stats-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 20px;
    }

    .stat-box {
      background: #18181a;
      border-radius: 14px;
      padding: 16px;
      text-align: center;
    }

    .stat-val {
      font-size: 22px;
      font-weight: 800;
    }

    .stat-label {
      font-size: 12px;
      color: #8e8e93;
      margin-top: 4px;
    }

    .settings-list {
      background: #18181a;
      border-radius: 14px;
      padding: 4px 16px;
    }

    .setting-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 14px 0;
      cursor: pointer;
    }

    .setting-title {
      font-size: 15px;
      font-weight: 600;
    }

    .setting-desc {
      font-size: 12px;
      color: #8e8e93;
      margin-top: 2px;
    }

    .toggle {
      width: 46px;
      height: 26px;
      border-radius: 13px;
      background: #3a3a3c;
      padding: 2px;
      transition: background 0.2s ease;
      flex-shrink: 0;
    }

    .toggle.on {
      background: #4b7bec;
    }

    .toggle-knob {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: #ffffff;
      transition: transform 0.2s ease;
    }

    .toggle.on .toggle-knob {
      transform: translateX(20px);
    }
  `],
})
export class ProfileComponent {
  readonly player = inject(PlayerService);
}
