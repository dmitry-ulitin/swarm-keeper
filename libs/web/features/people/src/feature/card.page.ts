import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService, PeopleApi } from '@swarm-keeper/web-core';
import { PersonAvatar, PhotoTile } from '@swarm-keeper/web-ui';
import { firstValueFrom } from 'rxjs';
import { type PersonCard, cardResource, errorKey, latestPhotosResource } from '../data-access';
import {
  CardGone,
  ConfirmPersonDeleteDialog,
  type ConfirmPersonDeleteData,
  contactHref,
  formatPartialDate,
  fullName,
} from '../ui';
import { AccountDialog, type AccountDialogData } from './account.dialog';

/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(people.kinds.phone, people.kinds.email, people.kinds.messenger, people.kinds.address, people.kinds.link, people.types.mobile, people.types.home, people.types.work, people.roles.owner, people.roles.admin, people.roles.member, people.roles.viewer)
 */

const SAY_MS = 6000;
/** The latest photos a card shows. */
const LATEST = 4;

/** `/people/:id`: everything the family wrote down about a person, and what may be done with it. */
@Component({
  selector: 'sk-card-page',
  imports: [
    CardGone,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    PersonAvatar,
    PhotoTile,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './card.page.html',
  styleUrl: './card.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CardPage {
  /** The route's `:id`. */
  readonly id = input.required<string>();

  private readonly api = inject(PeopleApi);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  protected readonly lang = inject(AppearanceService).lang;

  protected readonly resource = cardResource(this.id);
  protected readonly card = computed(() =>
    this.resource.hasValue() ? this.resource.value() : null,
  );
  protected readonly gone = computed(() => {
    const error = this.resource.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });
  protected readonly busy = signal(false);

  protected readonly full = computed(() => {
    const card = this.card();
    const full = card ? fullName(card, this.lang()) : '';
    return full === card?.name ? '' : full;
  });
  protected readonly dates = computed(() => {
    const card = this.card();
    const say = (value: string | null | undefined) =>
      value ? formatPartialDate(value, this.lang()) : null;
    return { born: say(card?.birthDate), died: say(card?.deathDate) };
  });
  protected readonly contacts = computed(() =>
    (this.card()?.contacts ?? []).map((contact) => ({
      value: contact.value,
      href: contactHref(contact),
      page: contact.kind === 'link',
      /** One's own label is shown as typed; the others are keys. */
      label: contact.label ?? null,
      key: contact.type ? `people.types.${contact.type}` : `people.kinds.${contact.kind}`,
    })),
  );
  /** Nothing but the shown name, and maybe an account: not even a photo. */
  protected readonly bare = computed(() => {
    const card = this.card();
    return (
      !!card &&
      card.photoCount === 0 &&
      card.contacts.length === 0 &&
      ![
        card.surname,
        card.firstName,
        card.middleName,
        card.birthSurname,
        card.birthDate,
        card.deathDate,
        card.note,
      ].some(Boolean)
    );
  });

  /** Asked for only when there are some, and once for a person, however often the card changes. */
  private readonly pictured = computed(() => {
    const card = this.card();
    return card && card.photoCount > 0 ? card.id : undefined;
  });
  private readonly latest = latestPhotosResource(this.pictured, LATEST);
  protected readonly photos = computed(() =>
    this.latest.hasValue() ? this.latest.value().items : [],
  );
  /** Places held for the photos while they load. */
  protected readonly places = computed(() =>
    this.latest.isLoading()
      ? Array.from({ length: Math.min(this.card()?.photoCount ?? 0, LATEST) }, (_, i) => i)
      : [],
  );
  /** Alone in the archive nothing is told of who sees what. */
  protected readonly personal = this.auth.personal;

  protected readonly canEdit = computed(
    () => this.can('asset:create') || this.card()?.account?.userId === this.auth.user()?.id,
  );
  /** The server asks owners and admins with a password for 2FA before these. */
  private readonly trusted = computed(() => !this.auth.twoFactorRequired());
  protected readonly canDelete = computed(
    () => this.trusted() && this.can('asset:manage') && !this.card()?.account,
  );
  protected readonly canChange = computed(() => this.trusted() && this.can('member:update'));
  protected readonly canInvite = computed(
    () => this.trusted() && this.can('invitation:create') && !this.card()?.account,
  );
  /** Whose card it is, or that it is nobody's to those who can change that. */
  protected readonly showAccount = computed(() => {
    const card = this.card();
    if (card?.account) return true;
    return !card?.deathDate && (this.canChange() || this.canInvite());
  });

  protected async changeAccount(card: PersonCard): Promise<void> {
    const data: AccountDialogData = { card };
    const ref = this.dialog.open<AccountDialog, AccountDialogData, PersonCard | undefined>(
      AccountDialog,
      { data },
    );
    const changed = await firstValueFrom(ref.afterClosed());
    if (!changed) return;
    this.resource.set(changed);
    // The caller's own card may be another one now.
    await this.auth.refresh();
  }

  protected async remove(card: PersonCard): Promise<void> {
    const data: ConfirmPersonDeleteData = {
      name: card.name,
      documents: card.documentCount,
      photos: card.photoCount,
    };
    const ref = this.dialog.open(ConfirmPersonDeleteDialog, { data });
    if ((await firstValueFrom(ref.afterClosed())) !== true || this.busy()) return;
    this.busy.set(true);
    try {
      await this.api.remove(card.id);
      await this.router.navigateByUrl('/people');
    } catch (error) {
      this.snackBar.open(this.transloco.translate(errorKey(error)), undefined, {
        duration: SAY_MS,
      });
      this.resource.reload();
    } finally {
      this.busy.set(false);
    }
  }

  private can(permission: string): boolean {
    return this.auth.permissions().includes(permission);
  }
}
