import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  resource,
  signal,
  untracked,
} from '@angular/core';
import { FormField, email, form, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthService, PeopleApi } from '@swarm-keeper/web-core';
import { codeOf, errorKey, inviteRoles } from '../data-access';
import { ShownNote } from './shown-note';

/**
 * t(family.roleHints.owner, family.roleHints.admin, family.roleHints.member, family.roleHints.viewer, family.languages.en, family.languages.ru)
 */

const LANGS = ['en', 'ru'] as const;

type People = Awaited<ReturnType<PeopleApi['list']>>;

/** Whose card it can be: the living who have no account. */
const freeOf = ({ people }: People) =>
  people.filter((person) => person.userId === null && person.deathDate === null);

export interface InviteDialogData {
  /** The card to start with; null for a new one. */
  personId: string | null;
}

/**
 * Invites a person by email with one role; the email goes out in the chosen language. They get
 * the chosen card, or a new one.
 */
@Component({
  selector: 'sk-invite-dialog',
  imports: [
    FormField,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    ShownNote,
    TranslocoPipe,
  ],
  templateUrl: './invite.dialog.html',
  styleUrl: './family.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InviteDialog {
  private readonly auth = inject(AuthService);
  private readonly ref = inject(MatDialogRef<InviteDialog, boolean>);
  private readonly peopleApi = inject(PeopleApi);
  private readonly data = inject<InviteDialogData>(MAT_DIALOG_DATA);

  /**
   * Alone when the dialog opened: what the family already sees is said, and stays said if somebody
   * joins meanwhile.
   */
  protected readonly alone = this.auth.personal();
  protected readonly langs = LANGS;
  protected readonly roles = computed(() => inviteRoles(this.auth.role()));
  protected readonly busy = signal(false);
  protected readonly errorKey = signal<string | null>(null);

  private reading: Promise<People> | null = null;
  protected readonly people = resource({ loader: () => (this.reading = this.peopleApi.list()) });
  protected readonly free = computed(() =>
    this.people.hasValue() ? freeOf(this.people.value()) : [],
  );
  /** The card the dialog was opened for, until the list that has it is there. */
  private wanted = this.data.personId;

  protected readonly model = signal({
    email: '',
    role: 'member',
    locale: this.auth.user()?.locale === 'ru' ? 'ru' : 'en',
    personId: '',
  });
  protected readonly inviteForm = form(this.model, (path) => {
    required(path.email);
    email(path.email);
    required(path.role);
    required(path.locale);
  });

  constructor() {
    // The choice is one of those in the list: a card taken meanwhile falls back to a new one.
    effect(() => {
      if (!this.people.hasValue()) return;
      const free = this.free();
      untracked(() => {
        const chosen = this.wanted ?? this.model().personId;
        this.wanted = null;
        const personId = free.some((person) => person.id === chosen) ? chosen : '';
        this.model.update((value) => ({ ...value, personId }));
      });
    });
  }

  /**
   * Waits for the list when the dialog was opened for a card: sent at once, the invitation would
   * leave it out. False when the list fails meanwhile, so that the note about it is seen first.
   */
  private async listed(): Promise<boolean> {
    const wanted = this.wanted;
    if (wanted === null || !this.people.isLoading()) return true;
    try {
      const free = freeOf(await this.reading!);
      const personId = free.some((person) => person.id === wanted) ? wanted : '';
      this.model.update((value) => ({ ...value, personId }));
      return true;
    } catch {
      return false;
    }
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.inviteForm().valid()) return;
    if (this.busy()) return;
    this.busy.set(true);
    this.errorKey.set(null);
    try {
      if (!(await this.listed())) return;
      const { email: address, role, locale, personId } = this.model();
      await this.auth.invite({
        email: address.trim(),
        role,
        locale,
        ...(personId ? { personId } : {}),
      });
      this.ref.close(true);
    } catch (error) {
      const code = codeOf(error);
      this.errorKey.set(errorKey(code));
      if (code === 'PERSON_NOT_FREE') this.people.reload();
    } finally {
      this.busy.set(false);
    }
  }
}
