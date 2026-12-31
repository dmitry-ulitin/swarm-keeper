import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  DestroyRef,
} from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { DateAdapter, provideNativeDateAdapter } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  PeopleApi,
  AppearanceService,
  AuthService,
  type PictureChange,
  PictureChanges,
  PictureTurns,
  TagsApi,
  UploadHub,
} from '@swarm-keeper/web-core';
import {
  FileSizePipe,
  LocaleDateAdapter,
  fromIsoDate,
  pictureUrl,
  toIsoDate,
} from '@swarm-keeper/web-ui';
import { firstValueFrom } from 'rxjs';
import {
  type DocumentDetail,
  type DocumentPatch,
  DocumentsApi,
  DocumentsStore,
  PageUploads,
  codeOf,
  documentResource,
  errorKey,
  paramsOf,
  takenPersonId,
} from '../data-access';
import {
  AddPages,
  ConfirmShowPageDialog,
  ConfirmSplitDialog,
  MAX_LINKS,
  type PersonRef,
  PersonInput,
  TagInput,
  addPerson,
} from '../ui';
import {
  ChooseDocumentsDialog,
  type ChooseDocumentsData,
  type ChosenDocument,
} from './choose-documents.dialog';
import { DocumentPages } from './document-pages';
import { turnedTo } from './turned';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(documents.page.movedToPhotos, documents.page.trashed, documents.page.shared, documents.page.hidden, documents.page.undo, documents.page.failed, documents.page.saved)
 * t(documents.page.turnFailed, documents.retry)
 * t(documents.pages.takenOut, documents.pages.splitDone)
 */

const UNDO_MS = 8000;
const SAY_MS = 6000;
const MAX_TITLE = 300;
/** How often a document whose PDF is made, or whose pages are read, is asked about. */
const ASK_MS = 1000;
/** The same after `SOON_MS`. */
const ASK_LATER_MS = 5000;
const SOON_MS = 30_000;
const RELOADS = new Set(['DOCUMENT_NOT_FOUND', 'PAGES_CHANGED', 'NOT_FOUND']);
const EARLIEST = new Date(1000, 0, 1);

interface Draft {
  title: string;
  date: Date | null;
}

/**
 * `/documents/:id`: the first page large, what the document is (title, date, tags, people), and
 * what may be done with it: download, open a PDF in the browser, turn an image, edit, show to the family or make
 * private, move to photos, move to the trash. A document of several pages shows them all, and its
 * download is the PDF made of them; `:id` may then be a page's, and the address is put right.
 */
@Component({
  selector: 'sk-document-page',
  imports: [
    AddPages,
    DocumentPages,
    FileSizePipe,
    FormField,
    MatButtonModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    PersonInput,
    RouterLink,
    TagInput,
    TranslocoPipe,
  ],
  // Typed dates follow the interface language (31.12.1931 or 12/31/1931).
  providers: [provideNativeDateAdapter(), { provide: DateAdapter, useClass: LocaleDateAdapter }],
  templateUrl: './document.page.html',
  styleUrl: './document.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentPage {
  /** The route's `:id`. */
  readonly id = input.required<string>();

  private readonly api = inject(DocumentsApi);
  private readonly peopleApi = inject(PeopleApi);
  private readonly tagsApi = inject(TagsApi);
  /** The list behind this page, when the page opened from it. */
  private readonly list = inject(DocumentsStore, { optional: true });
  private readonly hub = inject(UploadHub);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly dialog = inject(MatDialog);
  private readonly transloco = inject(TranslocoService);
  private readonly dates = inject(DateAdapter<Date>);
  private readonly turns = inject(PictureTurns);
  private readonly uploads = inject(PageUploads);
  protected readonly lang = inject(AppearanceService).lang;
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = inject(AuthService).personal;

  protected readonly resource = documentResource(() => this.id());
  /** The document of the address just put in place, until it is read by that address. */
  private readonly kept = signal<DocumentDetail | null>(null);
  protected readonly doc = computed(() => {
    if (this.resource.hasValue()) return this.resource.value();
    const kept = this.kept();
    return kept?.id === this.id() && !this.resource.error() ? kept : null;
  });
  /** The document's own id: the address may have a page's. */
  private readonly docId = computed(() => this.doc()?.id ?? this.id());
  protected readonly notFound = computed(() => {
    const error = this.resource.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });

  protected readonly isPdf = computed(() => this.doc()?.mime === 'application/pdf');
  /** Whether the text was read for search: a line key and its params, and the 100-page cap. */
  protected readonly textLine = computed(() => {
    const doc = this.doc();
    const text = doc?.text;
    if (!doc || !text?.status) return null;
    if (text.status !== 'ready') return { key: `documents.page.text.${text.status}`, params: {} };
    const found = text.pagesWithText ?? 0;
    if (found === 0) return { key: 'documents.page.text.none', params: {} };
    if (doc.mime !== 'application/pdf') return { key: 'documents.page.text.found', params: {} };
    const read = text.pagesRead ?? 0;
    const total = doc.pageCount ?? read;
    return {
      key: 'documents.page.text.onPages',
      params: { count: found },
      partial: read < total ? { read, total } : null,
    };
  });
  /** The uploaded file. */
  protected readonly original = computed(() => `/api/v1/assets/${this.docId()}/original`);
  /** What Download gives: a picture as shown, at full size. */
  protected readonly file = computed(() => {
    const doc = this.doc();
    return doc?.edits ? pictureUrl(doc.id, 'file', doc.pictureVersion) : this.original();
  });
  /** An image with its preview, for whoever may edit the document. */
  protected readonly canTurn = computed(() => {
    const doc = this.doc();
    return !!doc?.edits && doc.canEdit && doc.status === 'ready';
  });
  /** Until the turned copy is there, the picture is turned on the screen. */
  protected readonly turning = computed(() => {
    const pictures = this.doc()?.pages?.map((page) => page.id) ?? [this.docId()];
    return pictures.some((id) => this.turns.angle(id) > 0 || this.turns.busy(id));
  });
  protected readonly turned = computed(() =>
    turnedTo(this.turns.angle(this.docId()), this.doc()?.edits),
  );
  /** The PDF of the pages: also while one is being turned, the PDF there is has it as it was. */
  protected readonly pdf = computed(() => {
    const doc = this.doc();
    return doc?.pages && this.turning() ? 'making' : (doc?.pdf ?? null);
  });
  /** There is a file to download and to open. */
  protected readonly fileReady = computed(
    () => !this.turning() && (this.pdf() === null || this.pdf() === 'ready'),
  );
  protected readonly preview = computed(() =>
    pictureUrl(this.docId(), 'preview', this.doc()?.pictureVersion ?? 0),
  );
  protected readonly date = computed(() => {
    const date = this.doc()?.date;
    return date
      ? new Intl.DateTimeFormat(this.lang(), { dateStyle: 'long', timeZone: 'UTC' }).format(
          new Date(`${date}T00:00:00Z`),
        )
      : null;
  });

  protected peopleNames(doc: DocumentDetail): string {
    return doc.people.map((p) => p.name).join(', ');
  }

  /** Files are on their way into this document. */
  protected readonly adding = computed(() => this.uploads.adding().has(this.docId()));
  private readonly addPages = viewChild(AddPages);

  /** Grows with every change shown: what was asked before it is out of date. */
  private changes = 0;
  /** Something of the pages is still being made; the number tells one wait from the next. */
  private readonly waitsSince = signal(0);
  private readonly waits = computed(() => {
    const doc = this.doc();
    return !!doc?.pages && (doc.pdf === 'making' || doc.text.status === 'pending');
  });

  /** A request is under way: the actions wait for it. */
  protected readonly busy = signal(false);
  protected readonly editing = signal(false);
  protected readonly today = new Date();
  protected readonly earliest = EARLIEST;
  protected readonly draft = signal<Draft>({ title: '', date: null });
  protected readonly draftForm = form(this.draft, (path) => {
    required(path.title);
    maxLength(path.title, MAX_TITLE);
  });
  protected readonly draftTags = signal<string[]>([]);
  protected readonly draftPeople = signal<PersonRef[]>([]);
  protected readonly tagSuggestions = signal<string[]>([]);
  protected readonly people = signal<PersonRef[]>([]);

  /** Only what changed goes to the server. */
  private readonly patch = computed<DocumentPatch>(() => {
    const doc = this.doc();
    if (!doc) return {};
    const { title, date } = this.draft();
    const patch: DocumentPatch = {};
    if (title.trim() !== doc.title) patch.title = title.trim();
    const day = date && this.dates.isValid(date) ? toIsoDate(date) : null;
    if (day !== doc.date) patch.date = day;
    if (!sameList(this.draftTags(), doc.tags)) patch.tagNames = this.draftTags();
    const ids = this.draftPeople().map((p) => p.id);
    if (
      !sameList(
        ids,
        doc.people.map((p) => p.id),
      )
    )
      patch.personIds = ids;
    return patch;
  });
  /**
   * The text last typed in the date field. Material hands the form no date (null) for text it
   * cannot read, the same as for an empty field; this tells the two apart.
   */
  private readonly typedDate = signal('');
  /** The title field was left: an empty title is pointed out from then on. */
  protected readonly titleTouched = signal(false);
  protected readonly dateInvalid = computed(() => {
    const date = this.draft().date;
    if (date === null) return this.typedDate().trim() !== '';
    return !this.dates.isValid(date) || date > this.today || date < EARLIEST;
  });
  /** t(documents.page.titleRequired, documents.page.titleTooLong) */
  protected readonly titleError = computed(() => {
    const title = this.draft().title.trim();
    if (!title) return 'documents.page.titleRequired';
    return title.length > MAX_TITLE ? 'documents.page.titleTooLong' : null;
  });
  protected readonly canSave = computed(() => {
    const title = this.draft().title.trim();
    return (
      title.length > 0 &&
      title.length <= MAX_TITLE &&
      !this.dateInvalid() &&
      Object.keys(this.patch()).length > 0 &&
      !this.busy()
    );
  });

  /** The page is gone; an Undo may still come. */
  private left = false;

  constructor() {
    // The header's Upload makes documents while this page is shown.
    this.hub.uploadDocumentsHere(inject(DestroyRef));
    effect(() => this.dates.setLocale(this.lang()));
    // Asked for earlier, or by somebody else.
    effect(() => {
      const doc = this.doc();
      const { id, edits } = doc ?? {};
      if (id && edits) untracked(() => this.turns.follow(id, edits));
    });
    // The turn of a document that is left is not lost.
    effect((onCleanup) => {
      const id = this.id();
      onCleanup(() => this.turns.flush(id));
    });
    // Opened by a page's id, or a change gave the document another: its own address, in place.
    const address = computed(() => {
      const id = this.doc()?.id;
      return id && id !== this.id() ? `/documents/${id}` : null;
    });
    effect(() => {
      const url = address();
      if (!url) return;
      untracked(() => this.kept.set(this.doc()));
      void this.router.navigateByUrl(url, { replaceUrl: true });
    });
    effect((onCleanup) => {
      this.waitsSince();
      if (this.waits()) onCleanup(this.askAgain());
    });
    inject(DestroyRef).onDestroy(() => (this.left = true));
    this.uploads.onDone(({ asked, doc, error }) => {
      if (this.docId() !== asked) return;
      if (doc) this.changed(doc);
      else if (error && RELOADS.has(error)) this.resource.reload();
    });
    inject(PictureChanges).listen((change) => void this.takePicture(change));
    this.turns.onFailed((id) => {
      this.snackBar
        .open(this.text('documents.page.turnFailed'), this.text('documents.retry'), {
          duration: UNDO_MS,
        })
        .onAction()
        .subscribe(() => this.turns.retry(id));
    });
  }

  /** 90° clockwise, for everyone who sees the document. */
  protected turn(): void {
    const doc = this.doc();
    if (doc?.edits && this.canTurn()) this.turns.press(doc.id, doc.edits);
  }

  /** The turned picture at once; then what is known of its file, and of its text, read again. */
  private async takePicture({ id, edits }: PictureChange): Promise<void> {
    const { pictureVersion } = edits;
    const pages = this.doc()?.pages;
    if (pages?.some((page) => page.id === id)) {
      this.changed({
        pages: pages.map((page) => (page.id === id ? { ...page, edits, pictureVersion } : page)),
        pdf: 'making',
      });
      await this.readAgain();
      return;
    }
    if (this.doc()?.id !== id) return;
    this.patchDoc({ edits, pictureVersion });
    const answer = await this.api.get(id).catch(() => null);
    const doc = this.doc();
    if (doc?.id !== id || doc.pictureVersion !== pictureVersion) return;
    if (answer?.pictureVersion !== pictureVersion) return;
    const { mime, size, text } = answer;
    this.patchDoc({ mime, size, text });
  }

  /** Asks about the document every second, later every five, until the answer is a stop. */
  private askAgain(): () => void {
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const next = () => {
      const pause = Date.now() - since < SOON_MS ? ASK_MS : ASK_LATER_MS;
      timer = setTimeout(() => {
        void this.readAgain().then(() => {
          if (!stopped) next();
        });
      }, pause);
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  /** The document as it is now, unless it changed here meanwhile or is being edited. */
  private async readAgain(): Promise<void> {
    const [id, before] = [this.docId(), this.changes];
    let answer: DocumentDetail;
    try {
      answer = await this.api.get(id);
    } catch (error) {
      if (codeOf(error) === 'DOCUMENT_NOT_FOUND' && this.docId() === id) this.resource.reload();
      return;
    }
    if (this.docId() !== id || this.changes !== before || this.busy() || this.editing()) return;
    this.resource.set(answer);
  }

  protected async movePage({ id, by }: { id: string; by: -1 | 1 }): Promise<void> {
    const doc = this.doc();
    const order = doc?.pages?.map((page) => page.id) ?? [];
    const from = order.indexOf(id);
    const other = order[from + by];
    if (!doc || from < 0 || !other) return;
    order[from + by] = id;
    order[from] = other;
    await this.run(async () => {
      this.show(doc.id, await this.api.orderPages(doc.id, order));
    });
  }

  /** The page goes back to where it was, with an Undo that puts it into its place again. */
  protected async takeOutPage(pageId: string): Promise<void> {
    const doc = this.doc();
    const number = doc?.pages?.find((page) => page.id === pageId)?.number;
    if (!doc || !number) return;
    await this.run(async () => {
      const { id } = this.show(doc.id, await this.api.takeOutPage(doc.id, pageId));
      this.offerUndo('documents.pages.takenOut', () =>
        this.run(async () => {
          this.show(id, await this.api.addPages(id, [pageId], number));
        }),
      );
    });
  }

  /** Files are chosen once it is clear who will see them. */
  protected async uploadPages(): Promise<void> {
    if (await this.mayShow(true)) this.addPages()?.pick();
  }

  protected addFiles(files: File[]): void {
    this.uploads.add(this.docId(), files);
  }

  protected async choosePages(): Promise<void> {
    const id = this.docId();
    const chosen = await firstValueFrom(
      this.dialog
        .open<ChooseDocumentsDialog, ChooseDocumentsData, ChosenDocument[]>(ChooseDocumentsDialog, {
          data: { except: id },
          panelClass: 'sk-full-dialog',
          // Not the field, whose keyboard would cover the list on a phone.
          autoFocus: 'dialog',
        })
        .afterClosed(),
    );
    if (!chosen?.length) return;
    if (!(await this.mayShow(chosen.some((one) => one.visibility === 'private')))) return;
    await this.run(() =>
      this.uploads.put(
        id,
        chosen.map((one) => one.id),
      ),
    );
  }

  /** A document the family sees shows it every page: asked before a private picture becomes one. */
  private async mayShow(someArePrivate: boolean): Promise<boolean> {
    if (!someArePrivate || this.personal() || this.doc()?.visibility !== 'family') return true;
    const asked = this.dialog.open(ConfirmShowPageDialog).afterClosed();
    return (await firstValueFrom(asked)) === true;
  }

  protected async retryPdf(): Promise<void> {
    const id = this.docId();
    await this.run(async () => {
      this.show(id, await this.api.retryPdf(id));
    });
  }

  /** Every page goes back to where it was; what was written about the document is lost. */
  protected async split(): Promise<void> {
    const id = this.docId();
    if ((await firstValueFrom(this.dialog.open(ConfirmSplitDialog).afterClosed())) !== true) return;
    await this.run(async () => {
      await this.api.split(id);
      this.list?.removeLocally([id]);
      this.hub.notifyChanged();
      this.snackBar.open(this.text('documents.pages.splitDone'), undefined, { duration: SAY_MS });
      void this.router.navigateByUrl('/documents');
    });
  }

  /** The answer to a change of document `id`, which may have another id now; not if it was left. */
  private show(id: string, answer: DocumentDetail): DocumentDetail {
    this.uploads.moved(id, answer.id);
    if (!this.left && this.docId() === id) this.changed(answer);
    this.hub.notifyChanged();
    return answer;
  }

  /** A change shown at once: answers asked for before it are dropped, waiting starts afresh. */
  private changed(change: Partial<DocumentDetail>): void {
    this.changes++;
    this.waitsSince.set(this.changes);
    this.patchDoc(change);
  }

  protected onDateInput(event: Event): void {
    this.typedDate.set((event.target as HTMLInputElement).value);
  }

  protected edit(): void {
    const doc = this.doc();
    if (!doc?.canEdit) return;
    this.typedDate.set('');
    this.titleTouched.set(false);
    this.draft.set({ title: doc.title, date: doc.date ? fromIsoDate(doc.date) : null });
    this.draftTags.set(doc.tags);
    this.draftPeople.set(doc.people);
    this.editing.set(true);
    this.tagsApi
      .list()
      .then((list) => this.tagSuggestions.set(list.tags.map((t) => t.name)))
      .catch(() => undefined);
    this.peopleApi
      .list()
      .then((list) => this.people.set(list.people.map(({ id, name }) => ({ id, name }))))
      .catch(() => undefined);
  }

  protected cancel(): void {
    this.editing.set(false);
  }

  protected async save(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.canSave()) return;
    await this.run(async () => {
      const updated = await this.api.update(this.docId(), this.patch());
      this.resource.set(updated);
      this.editing.set(false);
      this.hub.notifyChanged();
    });
  }

  /** Adds a person typed in the people field, then names them on the document. */
  protected async createPerson(name: string): Promise<void> {
    if (this.draftPeople().length >= MAX_LINKS) return;
    await this.run(async () => {
      let ref: PersonRef;
      try {
        const person = await this.peopleApi.create({ name: name });
        ref = { id: person.id, name: person.name };
        this.people.update((list) => [...list, ref]);
      } catch (error) {
        // Someone else has just added that name: name them instead.
        const id = takenPersonId(error);
        if (!id) throw error;
        const list = (await this.peopleApi.list()).people.map(({ id, name }) => ({ id, name }));
        this.people.set(list);
        const holder = list.find((p) => p.id === id);
        if (!holder) throw error;
        ref = holder;
      }
      this.draftPeople.update((list) => addPerson(list, ref));
    });
  }

  protected async setVisibility(visibility: 'private' | 'family'): Promise<void> {
    const id = this.docId();
    await this.run(async () => {
      const { changed } = await this.api.setVisibility([id], visibility);
      if (changed.length === 0) return;
      this.patchDoc({ visibility });
      this.hub.notifyChanged();
      const back = visibility === 'family' ? 'private' : 'family';
      this.offerUndo(
        visibility === 'family' ? 'documents.page.shared' : 'documents.page.hidden',
        () =>
          this.run(async () => {
            await this.api.setVisibility([id], back);
            if (this.docId() === id) this.patchDoc({ visibility: back });
            this.hub.notifyChanged();
          }),
      );
    });
  }

  protected async moveToPhotos(): Promise<void> {
    const id = this.docId();
    await this.run(async () => {
      await this.api.setKind([id], 'photo');
      this.leave(id, 'documents.page.movedToPhotos', async () => {
        await this.api.setKind([id], 'document');
      });
    });
  }

  protected async remove(): Promise<void> {
    const id = this.docId();
    await this.run(async () => {
      await this.api.trash([id]);
      this.leave(id, 'documents.page.trashed', async () => {
        await this.api.restore([id]);
      });
    });
  }

  /** The document left the list: back to it, with an Undo that brings the document back. */
  private leave(id: string, message: string, undo: () => Promise<void>): void {
    this.list?.removeLocally([id]);
    this.hub.notifyChanged();
    this.offerUndo(message, () =>
      this.run(async () => {
        await undo();
        this.hub.notifyChanged();
      }),
    );
    void this.router.navigateByUrl('/documents');
  }

  private offerUndo(message: string, undo: () => Promise<void>): void {
    this.snackBar
      .open(this.text(message), this.text('documents.page.undo'), { duration: UNDO_MS })
      .onAction()
      .subscribe(() => void undo());
  }

  private patchDoc(change: Partial<DocumentDetail>): void {
    const doc = this.doc();
    if (doc) this.resource.set({ ...doc, ...change });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
    } catch (error) {
      this.snackBar.open(this.text(errorKey(error), paramsOf(error)), undefined, {
        duration: SAY_MS,
      });
      // The document itself is gone (someone deleted it): show that, not a stale page.
      // Its pages are others by now (another tab, somebody else): show them as they are.
      if (RELOADS.has(codeOf(error))) this.resource.reload();
    } finally {
      this.busy.set(false);
    }
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
