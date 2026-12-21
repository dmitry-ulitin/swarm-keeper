import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatTabsModule } from '@angular/material/tabs';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

/**
 * `/settings`: one tab per route. Profile, Appearance and Security come from the settings
 * feature, Family from the family feature, Downloads from the downloads feature; the app holds the tabs because it may use both.
 */
@Component({
  selector: 'sk-settings-layout',
  imports: [MatTabsModule, RouterLink, RouterLinkActive, RouterOutlet, TranslocoPipe],
  template: `
    <h1 class="title">{{ 'shell.settingsTitle' | transloco }}</h1>
    <nav mat-tab-nav-bar [tabPanel]="panel" class="tabs">
      @for (tab of tabs; track tab) {
        <a
          mat-tab-link
          [routerLink]="tab"
          routerLinkActive
          #active="routerLinkActive"
          [active]="active.isActive"
          [attr.data-test]="'tab-' + tab"
          >{{ 'shell.tabs.' + tab | transloco }}</a
        >
      }
    </nav>
    <mat-tab-nav-panel #panel>
      <router-outlet />
    </mat-tab-nav-panel>
  `,
  styleUrl: './settings-layout.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsLayout {
  /**
   * t(shell.tabs.profile, shell.tabs.appearance, shell.tabs.security, shell.tabs.family,
   *   shell.tabs.downloads)
   */
  protected readonly tabs = ['profile', 'appearance', 'security', 'family', 'downloads'] as const;
}
