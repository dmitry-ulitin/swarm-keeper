import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { formatInstant } from './viewer-format';

/** An album's open link, as the caller sees it (the API's `AlbumLink` fits). */
export interface SharedLink {
  /** Null for who may only close it. */
  url: string | null;
  openedAt: string;
  openedBy: string | null;
  /** Photos and videos friends do not see. */
  hidden: number;
}

export interface ShareAlbumData {
  visibility: 'private' | 'family';
  /** Nobody else is in the family: nothing here speaks of it. */
  personal: boolean;
  /** May open the link and replace it; closing it needs no more than to be here. */
  canOpen: boolean;
  /** Null while the album is not open. */
  link: SharedLink | null;
  actions: {
    open(): Promise<SharedLink>;
    replace(): Promise<SharedLink>;
    close(): Promise<void>;
  };
}

/** `LINK_NOT_FOUND`: somebody else closed the link meanwhile. */
function linkGone(error: unknown): boolean {
  return (error as { error?: { code?: unknown } } | null)?.error?.code === 'LINK_NOT_FOUND';
}

/**
 * Show to friends: says what opening means, then shows the link, which can be copied, replaced
 * and closed. One dialog: the question before replacing takes the place of the link.
 */
@Component({
  selector: 'sk-share-album-dialog',
  imports: [MatButtonModule, MatDialogModule, MatFormFieldModule, MatInputModule, TranslocoPipe],
  templateUrl: './share-album.dialog.html',
  styleUrl: './share-album.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShareAlbumDialog {
  protected readonly data = inject<ShareAlbumData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<ShareAlbumDialog>>(MatDialogRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly transloco = inject(TranslocoService);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');

  protected readonly link = signal(this.data.link);
  /** The question before replacing is shown. */
  protected readonly asking = signal(false);
  protected readonly busy = signal(false);
  protected readonly problem = signal<'gone' | 'failed' | null>(null);
  protected readonly copied = signal(false);
  /** Keys for the title: t(gallery.share.openTitle, gallery.share.action) */
  protected readonly title = computed(() =>
    this.link() ? 'gallery.share.openTitle' : 'gallery.share.action',
  );
  protected readonly opened = computed(() => {
    const link = this.link();
    return link && formatInstant(link.openedAt, this.transloco.getActiveLang());
  });

  protected open(): Promise<void> {
    return this.change(async () => this.link.set(await this.data.actions.open()));
  }

  protected ask(): void {
    this.problem.set(null);
    this.copied.set(false);
    this.asking.set(true);
    this.lead('share-keep');
  }

  /** While the link is being replaced the old one is not to be shown: it may be dead already. */
  protected keep(): void {
    if (this.busy()) return;
    this.problem.set(null);
    this.asking.set(false);
    this.lead('share-replace');
  }

  protected replace(): Promise<void> {
    return this.change(async () => {
      this.link.set(await this.data.actions.replace());
      this.asking.set(false);
    });
  }

  protected close(): Promise<void> {
    return this.change(async () => {
      await this.data.actions.close();
      this.ref.close();
    });
  }

  protected dismiss(): void {
    if (!this.busy()) this.ref.close();
  }

  /** Where the clipboard is refused, the link is left selected for copying by hand. */
  protected async copy(url: string): Promise<void> {
    this.copied.set(false);
    try {
      await navigator.clipboard.writeText(url);
      this.copied.set(true);
    } catch {
      const field = this.field()?.nativeElement;
      field?.focus();
      field?.select();
    }
  }

  /** One change at a time, and the dialog stays until its answer is in. */
  private async change(run: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.problem.set(null);
    this.copied.set(false);
    try {
      await run();
      this.lead(this.link()?.url ? 'share-copy' : 'share-done');
    } catch (error) {
      if (linkGone(error)) {
        this.link.set(null);
        this.asking.set(false);
        this.problem.set('gone');
        this.lead('share-cancel');
      } else {
        this.problem.set('failed');
      }
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
    }
  }

  /** The button pressed gave way to others: the focus goes to one of them. */
  private lead(to: string): void {
    afterNextRender(() => this.host.querySelector<HTMLElement>(`[data-test="${to}"]`)?.focus(), {
      injector: this.injector,
    });
  }
}
