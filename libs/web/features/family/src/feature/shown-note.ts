import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import { FamilyApi, type Shown, codeOf } from '../data-access';

/**
 * Keys built in code, listed for transloco-keys-manager:
 * t(family.shown.photos, family.shown.documents, family.shown.albums, family.shown.joined,
 *   family.shown.failed)
 */

const KINDS = ['photos', 'documents', 'albums'] as const;

/**
 * In the invitation dialog of a personal archive: what the family already sees, which a newcomer
 * would see at once and nothing else on the screen tells, and a button that makes it private.
 * Empty when there is nothing to say; the invitation never waits for it.
 */
@Component({
  selector: 'sk-shown-note',
  imports: [MatButtonModule, TranslocoPipe],
  templateUrl: './shown-note.html',
  styleUrls: ['./family.scss', './shown-note.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status', tabindex: '-1' },
})
export class ShownNote {
  private readonly api = inject(FamilyApi);
  private readonly auth = inject(AuthService);
  private readonly transloco = inject(TranslocoService);
  private readonly lang = inject(AppearanceService).lang;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Null until it is known. */
  private readonly shown = signal<Shown | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly working = signal(false);
  protected readonly failure = signal<'joined' | 'failed' | null>(null);

  /** What there is, as a list in the interface language; null when there is nothing. */
  protected readonly what = computed(() => {
    const shown = this.shown();
    if (!shown) return null;
    const lang = this.lang();
    const parts = KINDS.filter((kind) => shown[kind] > 0).map((kind) =>
      this.transloco.translate(`family.shown.${kind}`, { count: shown[kind] }),
    );
    return parts.length > 0 ? new Intl.ListFormat(lang).format(parts) : null;
  });
  /** The person's own things in the trash that the family saw: owners and admins look there. */
  protected readonly trash = computed(() => this.shown()?.trash ?? 0);
  /** Once somebody has joined it is no longer one's own to take back. */
  protected readonly canHide = computed(
    () => this.shown()?.canHide === true && this.failure() !== 'joined',
  );
  protected readonly othersOnly = computed(
    () => this.what() !== null && this.shown()?.canHide === false,
  );
  /** The links for friends that making it private has closed. */
  protected readonly closedLinks = computed(() => this.shown()?.closedLinks ?? 0);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.shown.set(await this.api.shown());
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected async hide(): Promise<void> {
    if (this.working()) return;
    // The button may be gone afterwards, and the keyboard's place in the dialog with it.
    this.host.nativeElement.focus();
    this.working.set(true);
    this.failure.set(null);
    try {
      this.shown.set(await this.api.hideShown());
    } catch (error) {
      const joined = codeOf(error) === 'NOT_ALONE';
      this.failure.set(joined ? 'joined' : 'failed');
      if (joined) await this.auth.refresh();
    } finally {
      this.working.set(false);
    }
  }
}
