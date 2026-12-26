import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  resource,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import type { FamilyMember } from '../data-access';
import { AppearanceService, AuthService, type InvitationRow } from '@swarm-keeper/web-core';
import type { FamilyRole } from '@swarm-keeper/permissions';
import { firstValueFrom } from 'rxjs';
import { FamilyApi, MembersApi, canManage, codeOf, errorKey, isExpired } from '../data-access';
import { RoleBadge } from '../ui';
import { ConfirmDialog, type ConfirmDialogData } from './confirm.dialog';
import { FamilyNameDialog, type FamilyNameDialogData } from './family-name.dialog';
import { InviteDialog, type InviteDialogData } from './invite.dialog';
import { LeaveDialog, type LeaveDialogData } from './leave.dialog';
import { RoleDialog, type RoleDialogData } from './role.dialog';

/**
 * Keys passed to dialogs and snack-bars, listed for transloco-keys-manager:
 * t(family.invitations.cancelTitle, family.invitations.cancelText, family.invitations.cancelConfirm, family.invitations.keep, family.invitations.resent, family.invitations.cancelled, family.dialog.sent, family.members.roleChanged, family.members.removeTitle, family.members.removeText, family.members.removeConfirm, family.members.removed, family.dialog.cancel, family.invitations.lang.en, family.invitations.lang.ru, family.leave.done, family.roles.owner, family.roles.admin, family.roles.member, family.roles.viewer, family.rename.done)
 */

/**
 * `/settings/family`: the active family's name, your role, its members (everyone sees them),
 * pending invitations and member actions (owners and admins), and leaving it. While the caller is
 * alone in it: the name and the invitations only.
 */
@Component({
  selector: 'sk-family-page',
  imports: [MatButtonModule, MatIconModule, MatMenuModule, RoleBadge, RouterLink, TranslocoPipe],
  templateUrl: './family.page.html',
  styleUrls: ['./family.scss', './family.page.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyPage {
  protected readonly auth = inject(AuthService);
  private readonly appearance = inject(AppearanceService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  private readonly api = inject(MembersApi);
  private readonly familyApi = inject(FamilyApi);
  private readonly router = inject(Router);

  /** `?invite=<card>`: somebody's card asks to invite them with it. */
  readonly invite = input<string>();

  protected readonly family = computed(() => this.auth.activeFamily());
  /** The family when there are others in it: alone, there is nobody to list and none to leave. */
  protected readonly shared = computed(() => (this.auth.personal() ? null : this.family()));
  /** Invitations and member actions: owners and admins. */
  protected readonly canInvite = computed(() => this.can('invitation:create'));
  protected readonly canRename = computed(() => this.can('organization:update'));

  // Each resource waits for an active family: with none there is nothing to ask for.
  protected readonly members = resource({
    params: () => this.shared()?.id,
    loader: () => this.familyApi.list(),
  });
  protected readonly allInvitations = resource({
    // Only those who may invite may list invitations; for others the server says 403.
    params: () => (this.canInvite() ? this.family()?.id : undefined),
    loader: () => this.auth.listInvitations(),
  });
  protected readonly preview = resource({
    params: () => this.shared()?.id,
    loader: () => this.familyApi.leavePreview(),
  });
  protected readonly invitations = computed(() =>
    // value() throws in the error state: read it only when there is one.
    (this.allInvitations.hasValue() ? this.allInvitations.value() : []).filter(
      (row) => row.status === 'pending',
    ),
  );

  /** Without the required 2FA the server refuses every change: hide them, show the way. */
  protected readonly blocked = computed(() => this.auth.twoFactorRequired());
  private readonly dateFormat = computed(
    () => new Intl.DateTimeFormat(this.appearance.lang(), { dateStyle: 'medium' }),
  );

  protected date(value: string): string {
    return this.dateFormat().format(new Date(value));
  }

  protected isSelf(member: FamilyMember): boolean {
    return member.userId === this.auth.user()?.id;
  }

  protected manageable(member: FamilyMember): boolean {
    const userId = this.auth.user()?.id ?? '';
    return canManage({ userId, role: this.auth.role() }, member);
  }

  protected expired(row: InvitationRow): boolean {
    return isExpired(row);
  }

  protected async openInvite(personId: string | null = null): Promise<void> {
    const data: InviteDialogData = { personId };
    const sent = await firstValueFrom(
      // The field, not the first button: the note above it may have one that hides photos.
      this.dialog.open(InviteDialog, { data, autoFocus: 'input' }).afterClosed(),
    );
    if (!sent) return;
    await this.say('family.dialog.sent');
    this.allInvitations.reload();
  }

  protected async resend(row: InvitationRow): Promise<void> {
    try {
      await this.auth.resendInvitation(row);
      await this.say('family.invitations.resent');
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
    }
    this.allInvitations.reload();
  }

  protected async cancel(row: InvitationRow): Promise<void> {
    const data: ConfirmDialogData = {
      titleKey: 'family.invitations.cancelTitle',
      textKey: 'family.invitations.cancelText',
      confirmKey: 'family.invitations.cancelConfirm',
      cancelKey: 'family.invitations.keep',
    };
    const confirmed = await firstValueFrom(this.dialog.open(ConfirmDialog, { data }).afterClosed());
    if (!confirmed) return;
    try {
      await this.auth.cancelInvitation(row.id);
      await this.say('family.invitations.cancelled');
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
    }
    this.allInvitations.reload();
  }

  protected async changeRole(member: FamilyMember): Promise<void> {
    const data: RoleDialogData = {
      name: member.name,
      current: member.role as FamilyRole,
      actorRole: this.auth.role(),
    };
    const role = await firstValueFrom(
      this.dialog
        .open<RoleDialog, RoleDialogData, FamilyRole | undefined>(RoleDialog, { data })
        .afterClosed(),
    );
    if (!role || role === member.role) return;
    try {
      await this.api.setRole(member.id, role);
      const roleName = await this.text(`family.roles.${role}`);
      await this.say('family.members.roleChanged', { name: member.name, role: roleName });
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
    }
    this.members.reload();
  }

  /** After a danger confirmation: access ends, private files go in 30 days, an email goes out. */
  protected async remove(member: FamilyMember): Promise<void> {
    const data: ConfirmDialogData = {
      titleKey: 'family.members.removeTitle',
      textKey: 'family.members.removeText',
      confirmKey: 'family.members.removeConfirm',
      cancelKey: 'family.dialog.cancel',
      params: { name: member.name },
      danger: true,
    };
    const confirmed = await firstValueFrom(this.dialog.open(ConfirmDialog, { data }).afterClosed());
    if (!confirmed) return;
    try {
      await this.api.remove(member.id);
      await this.say('family.members.removed', { name: member.name });
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
    }
    this.members.reload();
  }

  protected async rename(): Promise<void> {
    const family = this.family();
    if (!family) return;
    const data: FamilyNameDialogData = { name: family.name };
    const name = await firstValueFrom(
      this.dialog
        .open<FamilyNameDialog, FamilyNameDialogData, string | undefined>(FamilyNameDialog, {
          data,
          autoFocus: 'first-tabbable',
        })
        .afterClosed(),
    );
    if (!name) return;
    try {
      const renamed = await this.familyApi.rename(name);
      // The header and the family switcher read the name from /me.
      await this.auth.refresh();
      await this.say('family.rename.done', { name: renamed.name });
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
    }
  }

  /** After a danger confirmation: access ends, private files go in 30 days, an email goes out. */
  protected async leave(): Promise<void> {
    const family = this.family();
    const preview = this.preview.hasValue() ? this.preview.value() : null;
    if (!family || !preview) return;
    const data: LeaveDialogData = {
      family: family.name,
      privateFiles: preview.privateFiles,
      filesDeleteAt: preview.filesDeleteAt,
    };
    const confirmed = await firstValueFrom(this.dialog.open(LeaveDialog, { data }).afterClosed());
    if (!confirmed) return;
    try {
      await this.familyApi.leave();
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
      this.preview.reload();
      return;
    }
    await this.say('family.leave.done', { family: family.name });
    // Another family becomes active, or none: the home page says what comes next.
    await this.auth.refresh();
    await this.router.navigateByUrl('/');
  }

  constructor() {
    // Somebody may have joined since: this is where one comes to look.
    void this.auth.refresh();
    effect(() => {
      const personId = this.invite();
      if (personId) untracked(() => void this.inviteWith(personId));
    });
  }

  /** The address forgets the card first: a reload, or Back, does not invite again. */
  private async inviteWith(personId: string): Promise<void> {
    await this.router.navigate([], { replaceUrl: true });
    // The page has just been opened: a dialog ahead of the texts would show their keys for good.
    const texts = this.transloco.load(`family/${this.appearance.lang()}`);
    await firstValueFrom(texts).catch(() => undefined);
    if (this.canInvite() && !this.blocked()) await this.openInvite(personId);
  }

  private can(permission: string): boolean {
    return this.auth.permissions().includes(permission);
  }

  private text(key: string, params?: Record<string, string>): Promise<string> {
    return firstValueFrom(this.transloco.selectTranslate(key, params));
  }

  private async say(key: string, params?: Record<string, string>): Promise<void> {
    this.snackBar.open(await this.text(key, params), undefined, { duration: 6000 });
  }
}
