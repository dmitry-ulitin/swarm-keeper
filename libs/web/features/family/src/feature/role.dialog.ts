import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoPipe } from '@jsverse/transloco';
import type { FamilyRole } from '@swarm-keeper/permissions';
import { inviteRoles } from '../data-access';

/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(family.roles.owner, family.roles.admin, family.roles.member, family.roles.viewer, family.roleHints.owner, family.roleHints.admin, family.roleHints.member, family.roleHints.viewer)
 */

export interface RoleDialogData {
  name: string;
  current: FamilyRole;
  /** The caller's role: only an owner offers the owner role. */
  actorRole: string | null;
}

/** Picks a member's new role; closes with it, or with nothing on Cancel. */
@Component({
  selector: 'sk-role-dialog',
  imports: [MatButtonModule, MatDialogModule, MatRadioModule, TranslocoPipe],
  templateUrl: './role.dialog.html',
  styleUrl: './family.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RoleDialog {
  protected readonly data = inject<RoleDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<RoleDialog, FamilyRole | undefined>>(MatDialogRef);
  protected readonly roles = computed(() => inviteRoles(this.data.actorRole));
  protected readonly chosen = signal<FamilyRole>(this.data.current);

  protected save(): void {
    this.ref.close(this.chosen());
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }
}
