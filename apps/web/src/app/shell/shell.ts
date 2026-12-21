import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { TranslocoPipe } from '@jsverse/transloco';
import { DownloadIndicator } from '@swarm-keeper/feature-downloads';
import { UploadButton, UploadIndicator } from '@swarm-keeper/feature-upload';
import { AuthService, CanDirective } from '@swarm-keeper/web-core';

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** Which header section a URL belongs to: the timeline and its viewer, the albums, or documents. */
export function navSection(url: string): 'photos' | 'albums' | 'documents' | null {
  const path = url.split(/[?#]/)[0] ?? '';
  if (path === '/' || path === '' || path.startsWith('/photos/')) return 'photos';
  if (under(path, '/albums')) return 'albums';
  if (under(path, '/documents') || under(path, '/people')) return 'documents';
  return null;
}

/** Pages made of photo tiles or album cards use the whole window; text and forms keep a column. */
export function isWide(url: string): boolean {
  const path = url.split(/[?#]/)[0] ?? '';
  return ['photos', 'albums'].includes(navSection(url) ?? '') || under(path, '/trash');
}

/**
 * Every signed-in screen: the header with its sections and the user menu, the page below. The
 * header stays at the top while the page scrolls; its height (it wraps on narrow screens and grows
 * in large mode) goes to `--shell-bar-h` on the root, so the pages' own sticky bars stop under it.
 */
@Component({
  selector: 'sk-shell',
  imports: [
    DownloadIndicator,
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
  private readonly bar = viewChild.required<ElementRef<HTMLElement>>('bar');

  constructor() {
    const root = inject(DOCUMENT).documentElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const bar = this.bar().nativeElement;
      const resize = new ResizeObserver(() =>
        root.style.setProperty('--shell-bar-h', `${bar.offsetHeight}px`),
      );
      resize.observe(bar);
      destroyRef.onDestroy(() => {
        resize.disconnect();
        root.style.removeProperty('--shell-bar-h');
      });
    });
  }

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );
  protected readonly section = computed(() => navSection(this.url()));

  protected readonly wide = computed(() => isWide(this.url()));

  protected readonly initial = computed(() =>
    (this.auth.user()?.name || this.auth.user()?.email || '').charAt(0).toUpperCase(),
  );

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/login');
  }
}
