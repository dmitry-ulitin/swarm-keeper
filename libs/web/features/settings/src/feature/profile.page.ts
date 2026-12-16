import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormField, form, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { DateAdapter, provideNativeDateAdapter } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, AuthService } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import {
  ProfileDateAdapter,
  SettingsApi,
  codeOf,
  errorKey,
  fromIsoDate,
  toIsoDate,
} from '../data-access';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(settings.profile.saved)
 */
const SAVED = 'settings.profile.saved';
const NAME_MAX = 100;
const EARLIEST = '1900-01-01';

/** `/settings/profile`: your name and birthday. Others see the birthday without its year. */
@Component({
  selector: 'sk-profile-page',
  imports: [
    FormField,
    MatButtonModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslocoPipe,
  ],
  // Typed dates follow the interface language (31.12.1980 or 12/31/1980).
  providers: [provideNativeDateAdapter(), { provide: DateAdapter, useClass: ProfileDateAdapter }],
  templateUrl: './profile.page.html',
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfilePage {
  private readonly auth = inject(AuthService);
  private readonly api = inject(SettingsApi);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  private readonly appearance = inject(AppearanceService);
  private readonly dates = inject(DateAdapter<Date>);

  protected readonly earliest = fromIsoDate(EARLIEST);
  protected readonly today = new Date();
  protected readonly busy = signal(false);

  /** What the server has: Save is offered only for a change. */
  private readonly saved = computed(() => {
    const user = this.auth.user();
    return { name: user?.name ?? '', birthday: user?.birthday ?? null };
  });
  protected readonly model = signal<{ name: string; birthday: Date | null }>({
    name: this.saved().name,
    birthday: this.saved().birthday ? fromIsoDate(this.saved().birthday!) : null,
  });
  protected readonly profileForm = form(this.model, (path) => {
    required(path.name);
    maxLength(path.name, NAME_MAX);
  });

  private readonly input = computed(() => {
    const { name, birthday } = this.model();
    return { name: name.trim(), birthday: birthday ? toIsoDate(birthday) : null };
  });
  protected readonly canSave = computed(() => {
    const { name, birthday } = this.input();
    const saved = this.saved();
    const validName = name.length > 0 && name.length <= NAME_MAX;
    const validDay =
      birthday === null || (birthday >= EARLIEST && birthday <= toIsoDate(this.today));
    const changed = name !== saved.name || birthday !== saved.birthday;
    return validName && validDay && changed && !this.busy();
  });

  constructor() {
    effect(() => this.dates.setLocale(this.appearance.lang()));
  }

  protected clearBirthday(): void {
    this.model.update((value) => ({ ...value, birthday: null }));
  }

  protected async save(event?: Event): Promise<void> {
    event?.preventDefault();
    if (!this.canSave()) return;
    this.busy.set(true);
    try {
      await this.api.setProfile(this.input());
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
