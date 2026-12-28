import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, firstValueFrom, map } from 'rxjs';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DownloadIndicator } from '@swarm-keeper/feature-downloads';
import { UNSENT_UPLOADS, UploadButton, UploadIndicator } from '@swarm-keeper/feature-upload';
import { AuthService, CanDirective, UnsavedChanges } from '@swarm-keeper/web-core';
import { ConfirmSwitchDialog, type ConfirmSwitchData } from './confirm-switch.dialog';
import { FamilySwitcher } from './family-switcher';
import { announceNewcomers } from './newcomers';

/** Coming back to the tab reads /me again when it is at least this old. */
const STALE_MS = 60_000;

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** Which header section a URL belongs to: the timeline with its viewer, years, months and the map, the albums, documents or people. */
export function navSection(url: string): 'photos' | 'albums' | 'documents' | 'people' | null {
  const path = url.split(/[?#]/)[0] ?? '';
  if (['', '/', '/years', '/months'].includes(path) || path.startsWith('/photos/')) return 'photos';
  if (under(path, '/map')) return 'photos';
  if (under(path, '/albums')) return 'albums';
  if (under(path, '/documents')) return 'documents';
  if (under(path, '/people')) return 'people';
  return null;
}

/** Pages made of photo tiles or album cards use the whole window; text and forms keep a column. */
export function isWide(url: string): boolean {
  const path = url.split(/[?#]/)[0] ?? '';
  return (
    ['photos', 'albums'].includes(navSection(url) ?? '') ||
    ['/trash', '/people/faces'].some((page) => under(path, page))
  );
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
    FamilySwitcher,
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
  private readonly snackBar = inject(MatSnackBar);
  private readonly dialog = inject(MatDialog);
  private readonly unsent = inject(UNSENT_UPLOADS);
  private readonly unsaved = inject(UnsavedChanges);
  private readonly transloco = inject(TranslocoService);
  private readonly bar = viewChild.required<ElementRef<HTMLElement>>('bar');

  /** The active family is changing: no page is shown until the new one is known. */
  protected readonly switching = signal(false);
  /** The session, and so the active family, is shared by the browser's tabs. */
  private readonly tabs = new BroadcastChannel('sk-family');
  /** Whose pages these are; a member count or a role may change under an open page, this may not. */
  private readonly account = computed(
    () => `${this.auth.user()?.id ?? ''} ${this.auth.activeFamily()?.id ?? ''}`,
  );
  private shown = untracked(this.account);

  constructor() {
    const document = inject(DOCUMENT);
    const root = document.documentElement;
    const destroyRef = inject(DestroyRef);
    this.tabs.onmessage = () => void this.reopen(() => this.auth.refresh());
    destroyRef.onDestroy(() => this.tabs.close());
    // Somebody may have joined the family meanwhile: the look and the member count follow /me.
    const back = () => {
      if (document.visibilityState === 'visible') void this.auth.refreshIfOlder(STALE_MS);
    };
    document.addEventListener('visibilitychange', back);
    destroyRef.onDestroy(() => document.removeEventListener('visibilitychange', back));
    // Any /me may find that the session ended or got another family (an invitation accepted in
    // another tab, a removal): the open page belongs to what was before.
    effect(() => {
      if (this.switching() || this.account() === this.shown) return;
      const signedIn = this.auth.user() !== null;
      untracked(() => void (signedIn ? this.reopen(async () => undefined) : this.askToSignIn()));
    });
    announceNewcomers({ url: this.url, switching: this.switching });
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

  protected async switchFamily(id: string): Promise<void> {
    if (!(await this.unsaved.mayLeave()) || !(await this.mayStopUploads(id))) return;
    return this.reopen(async () => {
      await this.auth.switchFamily(id);
      this.tabs.postMessage(id);
    });
  }

  /** A switch drops the files still uploading, so it asks first when there are any. */
  private async mayStopUploads(id: string): Promise<boolean> {
    const count = this.unsent();
    if (count === 0) return true;
    const family = this.auth.families().find((f) => f.id === id)?.name ?? '';
    const asked = this.dialog.open<ConfirmSwitchDialog, ConfirmSwitchData, boolean>(
      ConfirmSwitchDialog,
      { data: { family, count } },
    );
    return (await firstValueFrom(asked.afterClosed())) === true;
  }

  /** Changes the family with no page open, then opens the photos from the top. */
  private async reopen(change: () => Promise<void>): Promise<void> {
    this.switching.set(true);
    try {
      await change();
      await this.unsaved.leave(() => this.router.navigateByUrl('/'));
    } catch {
      this.snackBar.open(this.transloco.translate('shell.familySwitchFailed'), undefined, {
        duration: 6000,
      });
    } finally {
      this.settle();
    }
  }

  /** The session ended elsewhere: the page goes, and comes back after signing in. */
  private async askToSignIn(): Promise<void> {
    this.switching.set(true);
    try {
      const login = `/login?returnUrl=${encodeURIComponent(this.router.url)}`;
      await this.unsaved.leave(() => this.router.navigateByUrl(login));
    } finally {
      this.settle();
    }
  }

  protected async signOut(): Promise<void> {
    if (!(await this.unsaved.mayLeave())) return;
    await this.auth.signOut();
    this.switching.set(true);
    try {
      await this.unsaved.leave(() => this.router.navigateByUrl('/login'));
    } finally {
      this.settle();
    }
  }

  /** Pages may be shown again, those of whoever /me names now. */
  private settle(): void {
    this.shown = this.account();
    this.switching.set(false);
  }
}
