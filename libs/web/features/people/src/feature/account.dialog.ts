import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoPipe } from '@jsverse/transloco';
import { PeopleApi } from '@swarm-keeper/web-core';
import { type PersonCard, errorKey, membersResource } from '../data-access';

export interface AccountDialogData {
  card: PersonCard;
}

/** Says whose card it is: closes with the changed card, or with nothing on Cancel. */
@Component({
  selector: 'sk-account-dialog',
  imports: [MatButtonModule, MatDialogModule, MatRadioModule, TranslocoPipe],
  templateUrl: './account.dialog.html',
  styleUrl: './account.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountDialog {
  protected readonly card = inject<AccountDialogData>(MAT_DIALOG_DATA).card;
  private readonly ref = inject<MatDialogRef<AccountDialog, PersonCard | undefined>>(MatDialogRef);
  private readonly api = inject(PeopleApi);

  protected readonly members = membersResource();
  protected readonly others = computed(() =>
    this.members.hasValue()
      ? this.members.value().members.filter((m) => m.userId !== this.card.account?.userId)
      : [],
  );
  protected readonly chosen = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** What becomes of the chosen member's present card. */
  protected readonly warning = computed(() => {
    const member = this.others().find((m) => m.userId === this.chosen());
    if (!member?.personId) return null;
    const holder = this.card.account;
    return holder
      ? { key: 'people.account.swap', params: { a: holder.name, b: member.name } }
      : { key: 'people.account.leaves', params: { name: member.name } };
  });

  protected choose(userId: string): void {
    this.chosen.set(userId);
    this.error.set(null);
  }

  protected async save(): Promise<void> {
    const userId = this.chosen();
    if (!userId || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.ref.close(await this.api.setAccount(this.card.id, userId));
    } catch (error) {
      this.error.set(errorKey(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }
}

/** t(people.account.swap, people.account.leaves) */
