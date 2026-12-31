import { HttpErrorResponse } from '@angular/common/http';
import {
  DestroyRef,
  Injectable,
  type Signal,
  type WritableSignal,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import type { DocumentDetail } from '@swarm-keeper/api-client';
import { UploadHub, onAccountChange } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { DocumentsApi } from './documents-api';
import { codeOf, errorKey, paramsOf } from './errors';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(documents.pages.added, documents.pages.addedSome, documents.page.undo)
 */

const UNDO_MS = 8000;
const SAY_MS = 6000;
/** How often an uploaded picture is asked about until its preview is there, and for how long. */
const ASK_MS = 1000;
const GIVE_UP_MS = 10 * 60_000;

/** Pages put into the document `asked`, or not (`doc` null). Its id in `doc` may be another. */
export interface PagesAdded {
  asked: string;
  doc: DocumentDetail | null;
  error?: string;
}

/** A document's id, which may become another. */
type Target = WritableSignal<string>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Puts pictures into a document (A8d): those already there at once, files once they are uploaded
 * and have their previews. Lives in root: the page may be left meanwhile, and the pages are still
 * added, with a message. A closed tab ends it, and the pictures stay documents of their own.
 */
@Injectable({ providedIn: 'root' })
export class PageUploads {
  private readonly api = inject(DocumentsApi);
  private readonly hub = inject(UploadHub);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  private readonly listeners = new Set<(result: PagesAdded) => void>();
  /** The document each batch on its way is for. */
  private readonly waiting = signal<readonly Signal<string>[]>([]);
  /**
   * The documents of all batches, whose files may still come later, and of the last Undo. Each is
   * followed when its id changes; an id that a page asks for is the one it shows, and is taken as
   * it is.
   */
  private readonly targets = new Set<Target>();
  /** Batches are added one after another, in the order they were chosen. */
  private last: Promise<unknown> = Promise.resolve();
  /** Grows when another person or family is here: what waited is not theirs. */
  private session = 0;

  /** Documents that files are on their way into. */
  readonly adding = computed<ReadonlySet<string>>(
    () => new Set(this.waiting().map((target) => target())),
  );

  constructor() {
    onAccountChange(() => {
      this.session++;
      this.waiting.set([]);
      this.targets.clear();
      this.last = Promise.resolve();
    });
  }

  /** Hears of pages added or refused, until the caller's injection context is destroyed. */
  onDone(listener: (result: PagesAdded) => void): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  /** The document `from` has the id `to` from now on: what is on its way to it follows. */
  moved(from: string, to: string): void {
    for (const target of this.targets) if (target() === from) target.set(to);
  }

  /** Uploads `files` and puts them at the end of the document. */
  add(documentId: string, files: readonly File[]): void {
    if (files.length === 0) return;
    const { session } = this;
    const target = this.follow(documentId);
    // What failed to upload the upload queue tells itself, and it can be tried again there.
    const uploaded = this.hub.uploadPages(files, (id) => {
      if (session === this.session) this.queue(target, Promise.resolve([id]));
    });
    this.queue(target, uploaded);
  }

  /** Puts what was uploaded into the document, after the batches before it. */
  private queue(target: Target, uploaded: Promise<(string | null)[]>): void {
    const { session } = this;
    const batch = computed(() => target());
    this.waiting.update((all) => [...all, batch]);
    this.last = this.last
      .then(async () => {
        const ids = new Set((await uploaded).filter((id) => id !== null));
        for (const id of ids) await this.preview(id, session);
        if (ids.size > 0 && session === this.session) await this.put(target(), [...ids]);
      })
      .catch(() => undefined)
      .then(() => this.waiting.update((all) => all.filter((one) => one !== batch)));
  }

  private follow(documentId: string): Target {
    const target = signal(documentId);
    this.targets.add(target);
    return target;
  }

  /**
   * Puts pictures there already at the end of the document and says so, with an Undo. One that
   * cannot be a page does not hold up the others.
   */
  async put(asked: string, assetIds: readonly string[]): Promise<void> {
    const { session } = this;
    let left = [...assetIds];
    let refusal: unknown = null;
    while (left.length > 0) {
      try {
        const doc = await this.api.addPages(asked, left);
        if (session !== this.session) return;
        this.done(asked, doc);
        await this.sayAdded(doc.id, left, assetIds.length - left.length);
        return;
      } catch (error) {
        if (session !== this.session) return;
        refusal = error;
        const { id } = paramsOf(error);
        if (typeof id !== 'string' || !left.includes(id)) break;
        left = left.filter((one) => one !== id);
      }
    }
    if (!refusal) return;
    this.tell({ asked, doc: null, error: codeOf(refusal) });
    await this.sayError(refusal);
  }

  private async takeOut(asked: string, pageIds: readonly string[]): Promise<void> {
    try {
      this.done(asked, await this.api.takeOutPages(asked, pageIds));
    } catch (error) {
      this.tell({ asked, doc: null, error: codeOf(error) });
      await this.sayError(error);
    }
  }

  private done(asked: string, doc: DocumentDetail): void {
    this.moved(asked, doc.id);
    this.tell({ asked, doc });
    this.hub.notifyChanged();
  }

  private tell(result: PagesAdded): void {
    for (const listener of [...this.listeners]) listener(result);
  }

  /** Waits for a picture's preview. A photo is no document: the server tells if it is not ready. */
  private async preview(id: string, session: number): Promise<void> {
    const since = Date.now();
    while (session === this.session && Date.now() - since < GIVE_UP_MS) {
      try {
        if ((await this.api.get(id)).status !== 'processing') return;
      } catch (error) {
        if (error instanceof HttpErrorResponse && error.status === 404) return;
      }
      await sleep(ASK_MS);
    }
  }

  private async sayAdded(id: string, added: readonly string[], left: number): Promise<void> {
    const target = this.follow(id);
    const key = left > 0 ? 'documents.pages.addedSome' : 'documents.pages.added';
    const message = await this.text(key, { count: added.length, left });
    const shown = this.snackBar.open(message, await this.text('documents.page.undo'), {
      duration: UNDO_MS,
    });
    shown.afterDismissed().subscribe(() => this.targets.delete(target));
    shown.onAction().subscribe(() => void this.takeOut(target(), added));
  }

  private async sayError(error: unknown): Promise<void> {
    const message = await this.text(errorKey(error), paramsOf(error));
    this.snackBar.open(message, undefined, { duration: SAY_MS });
  }

  /** The documents' strings may not be there: the language can change on another page. */
  private async text(key: string, params?: Record<string, unknown>): Promise<string> {
    await firstValueFrom(this.transloco.selectTranslation('documents'));
    return this.transloco.translate(key, params);
  }
}
