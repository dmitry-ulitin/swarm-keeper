import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { TranslocoPipe } from '@jsverse/transloco';
import { UploadButton, UploadIndicator } from '@swarm-keeper/feature-upload';
import { AuthService, CanDirective } from '@swarm-keeper/web-core';

/** Which header section a URL belongs to: the timeline and its viewer, or the albums. */
export function navSection(url: string): 'photos' | 'albums' | null {
  const path = url.split(/[?#]/)[0] ?? '';
  if (path === '/' || path === '' || path.startsWith('/photos/')) return 'photos';
  if (path === '/albums' || path.startsWith('/albums/')) return 'albums';
  return null;
}

/** Every signed-in screen: the header with its sections and the user menu, the page below. */
@Component({
  selector: 'sk-shell',
  imports: [
    CanDirective,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    RouterLink,
    RouterOutlet,
    TranslocoPipe,
    UploadButton,
    UploadIndicator,
  ],
  templateUrl: './shell.html',
  styleUrl: './shell.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Shell {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );
  protected readonly section = computed(() => navSection(this.url()));

  protected readonly initial = computed(() =>
    (this.auth.user()?.name || this.auth.user()?.email || '').charAt(0).toUpperCase(),
  );

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/login');
  }
}
