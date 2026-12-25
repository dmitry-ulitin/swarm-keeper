import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthService, CanDirective } from '@swarm-keeper/web-core';

/**
 * The active family in the header (docs/design/components/FamilySwitcher). With several families
 * it opens a menu to pick another; with one it links to the family page; without any, or alone in the only one, it is empty.
 */
@Component({
  selector: 'sk-family-switcher',
  imports: [CanDirective, MatIconModule, MatMenuModule, RouterLink, TranslocoPipe],
  templateUrl: './family-switcher.html',
  styleUrl: './family-switcher.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FamilySwitcher {
  protected readonly auth = inject(AuthService);
  /** The id of the family picked, never the active one. */
  readonly picked = output<string>();

  protected pick(id: string): void {
    if (id !== this.auth.activeFamily()?.id) this.picked.emit(id);
  }

  protected letter(name: string): string {
    return name.trim().charAt(0).toUpperCase();
  }
}
