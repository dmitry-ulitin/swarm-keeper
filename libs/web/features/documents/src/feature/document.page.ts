import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  DestroyRef,
} from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { DateAdapter, provideNativeDateAdapter } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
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
import {
  type DocumentDetail,
  type DocumentPatch,
  DocumentsApi,
  DocumentsStore,
  codeOf,
  documentResource,
  errorKey,
  takenPersonId,
} from '../data-access';
import { MAX_LINKS, type PersonRef, PersonInput, TagInput, addPerson } from '../ui';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(documents.page.movedToPhotos, documents.page.trashed, documents.page.shared, documents.page.hidden, documents.page.undo, documents.page.failed, documents.page.saved)
 */

const UNDO_MS = 8000;
const SAY_MS = 6000;
const MAX_TITLE = 300;
const EARLIEST = new Date(1000, 0, 1);

interface Draft {
  title: string;
  date: Date | null;
}

/**
 * `/documents/:id`: the first page large, what the document is (title, date, tags, people), and
 * what may be done with it: download, open a PDF in the browser, edit, show to the family or make
 * private, move to photos, move to the trash.
 */
@Component({
  selector: 'sk-document-page',
  imports: [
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
  private readonly transloco = inject(TranslocoService);
  private readonly dates = inject(DateAdapter<Date>);
  protected readonly lang = inject(AppearanceService).lang;
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = inject(AuthService).personal;

  protected readonly resource = documentResource(() => this.id());
  protected readonly doc = computed(() =>
    this.resource.hasValue() ? this.resource.value() : null,
  );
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
  protected readonly original = computed(() => `/api/v1/assets/${this.id()}/original`);
  protected readonly preview = computed(() =>
    pictureUrl(this.id(), 'preview', this.doc()?.pictureVersion ?? 0),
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

  constructor() {
    // The header's Upload makes documents while this page is shown.
    this.hub.uploadDocumentsHere(inject(DestroyRef));
    effect(() => this.dates.setLocale(this.lang()));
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
      const updated = await this.api.update(this.id(), this.patch());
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
    const id = this.id();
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
            if (this.id() === id) this.patchDoc({ visibility: back });
            this.hub.notifyChanged();
          }),
      );
    });
  }

  protected async moveToPhotos(): Promise<void> {
    const id = this.id();
    await this.run(async () => {
      await this.api.setKind([id], 'photo');
      this.leave(id, 'documents.page.movedToPhotos', async () => {
        await this.api.setKind([id], 'document');
      });
    });
  }

  protected async remove(): Promise<void> {
    const id = this.id();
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
      this.snackBar.open(this.text(errorKey(error)), undefined, { duration: SAY_MS });
      // The document itself is gone (someone deleted it): show that, not a stale page.
      if (codeOf(error) === 'DOCUMENT_NOT_FOUND') this.resource.reload();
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
