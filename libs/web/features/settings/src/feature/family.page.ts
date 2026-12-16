import { ChangeDetectionStrategy, Component, computed, inject, resource } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AuthService } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { SettingsApi, codeOf, errorKey } from '../data-access';
import { LeaveDialog, type LeaveDialogData } from './leave.dialog';

/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(settings.family.roles.owner, settings.family.roles.admin, settings.family.roles.member, settings.family.roles.viewer, settings.family.left)
 */

/** `/settings/family`: the active family, the caller's role, and leaving it. */
@Component({
  selector: 'sk-family-settings-page',
  imports: [MatButtonModule, TranslocoPipe],
  templateUrl: './family.page.html',
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilyPage {
  protected readonly auth = inject(AuthService);
  private readonly api = inject(SettingsApi);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);

  protected readonly family = computed(() => this.auth.activeFamily());
  protected readonly preview = resource({
    params: () => this.family()?.id,
    loader: () => this.api.leavePreview(),
  });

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
      await this.api.leave();
    } catch (error) {
      await this.say(errorKey(codeOf(error)));
      return;
    }
    await this.say('settings.family.left', { family: family.name });
    // Another family becomes active, or none: the home page says what comes next.
    await this.auth.refresh();
    await this.router.navigateByUrl('/');
  }

  private async say(key: string, params?: Record<string, string>): Promise<void> {
    const text = await firstValueFrom(this.transloco.selectTranslate(key, params));
    this.snackBar.open(text, undefined, { duration: 6000 });
  }
}
