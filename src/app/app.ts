import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PlayerService } from './services/player.service';
import { HomeComponent } from './pages/home/home.component';
import { SearchComponent } from './pages/search/search.component';
import { LibraryComponent } from './pages/library/library.component';
import { ProfileComponent } from './pages/profile/profile.component';
import { MiniPlayerComponent } from './components/mini-player/mini-player.component';
import { FullPlayerComponent } from './components/full-player/full-player.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    HomeComponent,
    SearchComponent,
    LibraryComponent,
    ProfileComponent,
    MiniPlayerComponent,
    FullPlayerComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  readonly player = inject(PlayerService);
}
