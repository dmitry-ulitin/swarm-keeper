import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AuthService } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { SettingsApi, codeOf, errorKey } from '../data-access';

/** Passed to the snack-bar, listed for transloco-keys-manager: t(settings.profile.saved) */
const SAVED = 'settings.profile.saved';
const NAME_MAX = 100;

/** `/settings/profile`: your account's name. The rest about you is on your card. */
@Component({
  selector: 'sk-profile-page',
  imports: [
    FormField,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './profile.page.html',
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfilePage {
  protected readonly auth = inject(AuthService);
  private readonly api = inject(SettingsApi);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  protected readonly busy = signal(false);

  protected readonly model = signal({ name: this.auth.user()?.name ?? '' });
  protected readonly profileForm = form(this.model, (path) => {
    required(path.name);
    maxLength(path.name, NAME_MAX);
  });

  private readonly name = computed(() => this.model().name.trim());
  /** Save is offered only for a change. */
  protected readonly canSave = computed(() => {
    const name = this.name();
    const valid = name.length > 0 && name.length <= NAME_MAX;
    return valid && name !== this.auth.user()?.name && !this.busy();
  });

  protected async save(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.canSave()) return;
    this.busy.set(true);
    try {
      await this.api.setProfile({ name: this.name() });
      await this.auth.refresh();
      await this.say(SAVED);
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
    } finally {
      this.busy.set(false);
    }
  }

  private async say(key: string): Promise<void> {
    const text = await firstValueFrom(this.transloco.selectTranslate(key));
    this.snackBar.open(text, undefined, { duration: 6000 });
  }
}
