import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { CanDirective, UploadHub } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { type Person, PeopleApi, codeOf, errorKey, peopleResource } from '../data-access';
import { ConfirmPersonDeleteDialog, type ConfirmPersonDeleteData } from '../ui';

const SAY_MS = 6000;
const MAX_NAME = 200;

/**
 * `/people`: the people the family's documents name, with how many documents the caller sees
 * for each. Members rename them in place; admins and owners delete them (the documents stay).
 */
@Component({
  selector: 'sk-people-page',
  imports: [
    CanDirective,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './people.page.html',
  styleUrl: './people.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PeoplePage {
  private readonly api = inject(PeopleApi);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  protected readonly people = peopleResource();
  /** The person being renamed, and the name typed so far. */
  protected readonly renaming = signal<{ id: string; name: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly maxName = MAX_NAME;
  /** A name the server refused as someone else's (they may not be in the loaded list yet). */
  private readonly refused = signal<string | null>(null);

  constructor() {
    // The header's Upload makes documents while this page is shown.
    inject(UploadHub).uploadDocumentsHere(inject(DestroyRef));
  }

  protected rename(person: Person): void {
    this.refused.set(null);
    this.renaming.set({ id: person.id, name: person.name });
  }

  /** Whether the typed name belongs to someone other than `person` (any case). */
  protected nameTaken(person: Person): boolean {
    const name = this.renaming()?.name.trim() ?? '';
    if (!name) return false;
    if (name === this.refused()) return true;
    const lower = name.toLowerCase();
    const people = this.people.hasValue() ? this.people.value().people : [];
    return people.some((p) => p.id !== person.id && p.name.toLowerCase() === lower);
  }

  protected typed(name: string): void {
    this.renaming.update((value) => (value ? { ...value, name } : value));
  }

  protected canSave(person: Person): boolean {
    const name = this.renaming()?.name.trim() ?? '';
    return (
      name.length > 0 &&
      name.length <= MAX_NAME &&
      name !== person.name &&
      !this.nameTaken(person) &&
      !this.busy()
    );
  }

  protected async save(person: Person, event?: Event): Promise<void> {
    event?.preventDefault();
    const name = this.renaming()?.name.trim();
    if (!name || !this.canSave(person)) return;
    await this.run(async () => {
      try {
        await this.api.rename(person.id, name);
      } catch (error) {
        if (codeOf(error) !== 'PERSON_NAME_TAKEN') throw error;
        this.refused.set(name);
        return;
      }
      this.renaming.set(null);
    });
  }

  protected async remove(person: Person): Promise<void> {
    const data: ConfirmPersonDeleteData = { name: person.name, count: person.documentCount };
    const ref = this.dialog.open(ConfirmPersonDeleteDialog, { data });
    if ((await firstValueFrom(ref.afterClosed())) !== true) return;
    await this.run(() => this.api.remove(person.id));
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
    } catch (error) {
      this.snackBar.open(this.transloco.translate(errorKey(error)), undefined, {
        duration: SAY_MS,
      });
    } finally {
      this.busy.set(false);
      this.people.reload();
    }
  }
}
