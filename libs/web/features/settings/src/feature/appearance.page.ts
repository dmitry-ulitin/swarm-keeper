import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AppearanceService, type Lang, type UiSize } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { SettingsApi } from '../data-access';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(settings.appearance.saveFailed)
 */
const SAVE_FAILED = 'settings.appearance.saveFailed';

/**
 * The interface language and size: applied at once, saved in the profile so other devices
 * follow. A failed save puts the switch back.
 */
@Component({
  selector: 'sk-appearance-page',
  imports: [MatButtonToggleModule, TranslocoPipe],
  templateUrl: './appearance.page.html',
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppearancePage {
  protected readonly appearance = inject(AppearanceService);
  private readonly api = inject(SettingsApi);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  protected async setLang(lang: Lang): Promise<void> {
    const before = this.appearance.lang();
    if (lang === before) return;
    this.appearance.setLang(lang);
    try {
      await this.api.setPreferences({ locale: lang });
    } catch {
      this.appearance.setLang(before);
      await this.failed();
    }
  }

  protected async setSize(size: UiSize): Promise<void> {
    const before = this.appearance.uiSize();
    if (size === before) return;
    this.appearance.setUiSize(size);
    try {
      await this.api.setPreferences({ uiSize: size });
    } catch {
      this.appearance.setUiSize(before);
      await this.failed();
    }
  }

  private async failed(): Promise<void> {
    const text = await firstValueFrom(this.transloco.selectTranslate(SAVE_FAILED));
    this.snackBar.open(text, undefined, { duration: 6000 });
  }
}
