import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormField, form, maxLength, validate } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  type MayLeave,
  PeopleApi,
  UnsavedChanges,
} from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import {
  type PersonCard,
  type PersonInput,
  cardResource,
  codeOf,
  errorKey,
  paramsOf,
} from '../data-access';
import {
  CardGone,
  type ContactDraft,
  ContactRows,
  LeaveFormDialog,
  PartialDateInput,
  contactError,
  contactsOf,
  draftsOf,
} from '../ui';

const MAX_NAME = 200;
const MAX_NAME_PART = 100;
const MAX_NOTE = 5000;
const TEXTS = ['surname', 'firstName', 'middleName', 'birthSurname', 'note'] as const;
const DATES = ['birthDate', 'deathDate'] as const;

type Draft = Record<'name' | (typeof TEXTS)[number], string> &
  Record<(typeof DATES)[number], string | null>;

const draftOf = (card: PersonCard | null): Draft => ({
  name: card?.name ?? '',
  surname: card?.surname ?? '',
  firstName: card?.firstName ?? '',
  middleName: card?.middleName ?? '',
  birthSurname: card?.birthSurname ?? '',
  birthDate: card?.birthDate ?? null,
  deathDate: card?.deathDate ?? null,
  note: card?.note ?? '',
});

/** Whether `death` is before `birth`, as far as both are known: by the parts they share. */
function endsBefore(death: string, birth: string): boolean {
  if (birth.startsWith('--')) return false;
  const known = Math.min(death.length, birth.length);
  return death.slice(0, known) < birth.slice(0, known);
}

/** `/people/new` and `/people/:id/edit`: the whole card in one form with one Save. */
@Component({
  selector: 'sk-card-form-page',
  imports: [
    CardGone,
    ContactRows,
    FormField,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    PartialDateInput,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './card-form.page.html',
  styleUrl: './card-form.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:beforeunload)': 'warn($event)' },
})
export class CardFormPage implements MayLeave {
  /** The route's `:id`; none for a new card. */
  readonly id = input<string>();

  private readonly api = inject(PeopleApi);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  protected readonly lang = inject(AppearanceService).lang;
  private readonly nameField = viewChild<ElementRef<HTMLElement>>('nameField');

  private readonly contactRows = viewChild(ContactRows);

  protected readonly resource = cardResource(this.id);
  /** The card the form was filled from. */
  protected readonly base = signal<PersonCard | null>(null);
  protected readonly ready = computed(() => !this.id() || this.base() !== null);
  protected readonly gone = computed(() => {
    const error = this.resource.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });

  protected readonly maxNote = MAX_NOTE;
  protected readonly draft = signal<Draft>(draftOf(null));
  protected readonly cardForm = form(this.draft, (path) => {
    validate(path.name, ({ value }) => (value().trim() ? null : { kind: 'required' }));
    maxLength(path.name, MAX_NAME);
    for (const part of ['surname', 'firstName', 'middleName', 'birthSurname'] as const) {
      maxLength(path[part], MAX_NAME_PART);
    }
    maxLength(path.note, MAX_NOTE);
    validate(path.deathDate, ({ value, valueOf }) => {
      const [birth, death] = [valueOf(path.birthDate), value()];
      return birth && death && endsBefore(death, birth) ? { kind: 'beforeBirth' } : null;
    });
  });
  protected readonly contacts = signal<ContactDraft[]>([]);

  protected readonly busy = signal(false);
  /** Save was pressed: every error is pointed out from then on. */
  protected readonly tried = signal(false);
  /** Someone else has saved the card since the form was filled. */
  protected readonly stale = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The name the server refused, and who has it. */
  private readonly refusedName = signal<{ name: string; id: string } | null>(null);
  /** The contact the server refused, as it was. */
  private readonly refusedContact = signal<ContactDraft | null>(null);
  private saved = false;

  protected readonly takenBy = computed(() => {
    const refused = this.refusedName();
    return refused && refused.name === this.draft().name.trim() ? refused.id : null;
  });
  protected readonly nameMissing = computed(() => {
    const name = this.cardForm.name();
    return name.touched() && name.errors().some((e) => e.kind === 'required');
  });
  protected readonly contactErrors = computed(() => {
    const refused = this.refusedContact();
    const errors: Record<number, string> = {};
    this.contacts().forEach((row, i) => {
      const same = refused?.id === row.id && refused.value === row.value;
      const error = contactError(row) ?? (same ? 'people.contacts.errors.refused' : null);
      if (error) errors[i] = error;
    });
    return errors;
  });

  /** Only what is not as on the card; for a new card, what is filled in. */
  private readonly patch = computed<PersonInput>(() => {
    const draft = this.draft();
    const base = this.base();
    const patch: PersonInput = {};
    if (draft.name.trim() !== (base?.name ?? '')) patch.name = draft.name.trim();
    for (const field of TEXTS) {
      const text = draft[field].trim() || null;
      if (text !== (base?.[field] ?? null)) patch[field] = text;
    }
    for (const field of DATES) {
      if (draft[field] !== (base?.[field] ?? null)) patch[field] = draft[field];
    }
    const { contacts } = this.filled();
    const had = contactsOf(draftsOf(base?.contacts ?? []), this.words()).contacts;
    if (JSON.stringify(contacts) !== JSON.stringify(had)) patch.contacts = contacts;
    return patch;
  });
  /** A date that cannot be read is a change too, though the form has no value for it. */
  protected readonly changed = computed(
    () =>
      Object.keys(this.patch()).length > 0 ||
      DATES.some((field) => this.cardForm[field]().errors().length > 0),
  );

  constructor() {
    inject(UnsavedChanges).hold(this);
    effect(() => {
      const card = this.resource.hasValue() ? this.resource.value() : undefined;
      if (card && this.id()) untracked(() => this.fill(card));
    });
    afterNextRender(() => {
      if (this.id()) return;
      if (this.canAdd()) this.nameField()?.nativeElement.focus();
      else this.turnAway();
    });
  }

  async mayLeave(): Promise<boolean> {
    if (this.saved || !this.changed()) return true;
    return (await firstValueFrom(this.dialog.open(LeaveFormDialog).afterClosed())) === true;
  }

  protected warn(event: Event): void {
    if (!this.saved && this.changed()) event.preventDefault();
  }

  protected reload(): void {
    this.resource.reload();
  }

  protected async save(event?: Event): Promise<void> {
    event?.preventDefault();
    if (this.busy() || this.stale() || !this.changed()) return;
    this.tried.set(true);
    this.error.set(null);
    this.cardForm().markAsTouched();
    if (this.cardForm().invalid()) {
      this.cardForm().errorSummary()[0]?.fieldTree().focusBoundControl();
      return;
    }
    if (this.toWrongContact()) return;
    this.busy.set(true);
    const { rows } = this.filled();
    const rowsThen = this.contacts();
    try {
      const card = await this.send();
      this.saved = true;
      await this.router.navigate(['/people', card.id], { replaceUrl: true });
    } catch (error) {
      this.refused(error, (sent) => rowsThen[rows[sent] ?? -1]);
    } finally {
      this.busy.set(false);
    }
  }

  private send(): Promise<PersonCard> {
    const patch = this.patch();
    const base = this.base();
    return base
      ? this.api.update(base.id, { ...patch, version: base.version })
      : this.api.create({ ...patch, name: this.draft().name.trim() });
  }

  /** Says what the server did not accept, where it can be corrected. */
  private refused(error: unknown, rowOf: (sent: number) => ContactDraft | undefined): void {
    const code = codeOf(error);
    const params = paramsOf(error);
    if (code === 'PERSON_CHANGED') {
      this.stale.set(true);
      return;
    }
    if (code === 'PERSON_NAME_TAKEN' && typeof params['id'] === 'string') {
      this.refusedName.set({ name: this.draft().name.trim(), id: params['id'] });
      this.nameField()?.nativeElement.focus();
      return;
    }
    const sent = /^contacts\.(\d+)\b/.exec(String(params['field'] ?? ''))?.[1];
    const row = sent === undefined ? undefined : rowOf(Number(sent));
    if (row) {
      this.refusedContact.set(row);
      this.toWrongContact();
    } else this.error.set(errorKey(error));
  }

  /** Leads to the first contact that is wrong, if any. */
  private toWrongContact(): boolean {
    const [first] = Object.keys(this.contactErrors());
    if (first === undefined) return false;
    this.contactRows()?.focusValue(Number(first));
    return true;
  }

  /** The contacts to send, and the rows they come from. */
  private readonly filled = computed(() => contactsOf(this.contacts(), this.words()));

  /** The ready-made labels as the interface writes them now. */
  private words() {
    this.lang();
    // Built at runtime: read as whole keys, the keys check would look for them outside the scope.
    const word = (type: 'mobile' | 'home' | 'work') =>
      this.transloco.translate(`people.types.${type}`);
    return { mobile: word('mobile'), home: word('home'), work: word('work') };
  }

  private fill(card: PersonCard): void {
    if (!this.canAdd() && card.account?.userId !== this.auth.user()?.id) {
      this.turnAway();
      return;
    }
    this.base.set(card);
    // Also clears a date that was typed but could not be read.
    this.cardForm().reset(draftOf(card));
    this.contacts.set(draftsOf(card.contacts));
    this.tried.set(false);
    this.stale.set(false);
    this.error.set(null);
  }

  private canAdd(): boolean {
    return this.auth.permissions().includes('asset:create');
  }

  private turnAway(): void {
    void this.router.navigateByUrl('/people', { replaceUrl: true });
  }
}
