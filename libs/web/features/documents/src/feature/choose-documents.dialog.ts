import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthService } from '@swarm-keeper/web-core';
import { loadNearEnd, pictureUrl } from '@swarm-keeper/web-ui';
import { type DocumentSummary, DocumentsApi } from '../data-access';

/** Typing settles this long before the list is asked again. */
const SEARCH_MS = 300;

export interface ChooseDocumentsData {
  /** The document the pages are for: it is not offered. */
  except: string;
}
export type ChosenDocument = Pick<DocumentSummary, 'id' | 'visibility'>;

/**
 * One's own documents of one picture, to make pages of: closes with those chosen, in the order they
 * were chosen, or with nothing.
 */
@Component({
  selector: 'sk-choose-documents-dialog',
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslocoPipe,
  ],
  templateUrl: './choose-documents.dialog.html',
  styleUrl: './choose-documents.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChooseDocumentsDialog {
  private readonly api = inject(DocumentsApi);
  private readonly data = inject<ChooseDocumentsData>(MAT_DIALOG_DATA);
  private readonly ref =
    inject<MatDialogRef<ChooseDocumentsDialog, ChosenDocument[]>>(MatDialogRef);
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = inject(AuthService).personal;

  protected readonly query = signal('');
  protected readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly nextCursor = signal<string | null>(null);
  private readonly items = signal<readonly DocumentSummary[]>([]);
  protected readonly chosen = signal<readonly ChosenDocument[]>([]);
  protected readonly options = computed(() => {
    const chosen = new Set(this.chosen().map(({ id }) => id));
    return this.items()
      .filter(({ id }) => id !== this.data.except)
      .map((doc) => ({
        doc,
        chosen: chosen.has(doc.id),
        thumb: doc.status === 'ready' ? pictureUrl(doc.id, 'thumb', doc.pictureVersion, 256) : null,
      }));
  });
  /** t(documents.pages.chooseDialog.empty, documents.pages.chooseDialog.nothing) */
  protected readonly nothing = computed(() => {
    if (this.status() !== 'ready' || this.options().length > 0 || this.nextCursor()) return null;
    return this.query()
      ? 'documents.pages.chooseDialog.nothing'
      : 'documents.pages.chooseDialog.empty';
  });

  private readonly sentinel = viewChild('sentinel', { read: ElementRef<HTMLElement> });
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** An answer to an earlier search is dropped. */
  private generation = 0;

  constructor() {
    void this.load(null);
    loadNearEnd({ sentinel: this.sentinel, items: this.items, loadMore: () => this.more() });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  protected search(value: string): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.query.set(value.trim());
      this.generation++;
      void this.load(null);
    }, SEARCH_MS);
  }

  protected more(): void {
    if (this.status() === 'ready' && this.nextCursor()) void this.load(this.nextCursor());
  }

  /** What did not come: the first page, or the next. */
  protected retry(): void {
    void this.load(this.nextCursor());
  }

  protected toggle({ id, visibility }: DocumentSummary): void {
    this.chosen.update((all) =>
      all.some((one) => one.id === id)
        ? all.filter((one) => one.id !== id)
        : [...all, { id, visibility }],
    );
  }

  protected add(): void {
    this.ref.close([...this.chosen()]);
  }

  private async load(cursor: string | null): Promise<void> {
    const mine = this.generation;
    this.status.set('loading');
    if (!cursor) this.nextCursor.set(null);
    try {
      const page = await this.api.joinable(this.query(), cursor);
      if (mine !== this.generation) return;
      this.items.update((items) => (cursor ? [...items, ...page.items] : page.items));
      this.nextCursor.set(page.nextCursor);
      this.status.set('ready');
    } catch {
      if (mine === this.generation) this.status.set('error');
    }
  }
}
