import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatTabsModule } from '@angular/material/tabs';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

/** `/settings`: Appearance, Security and Family, each a tab with its own route. */
@Component({
  selector: 'sk-settings-page',
  imports: [MatTabsModule, RouterLink, RouterLinkActive, RouterOutlet, TranslocoPipe],
  template: `
    <h1 class="title">{{ 'settings.title' | transloco }}</h1>
    <nav mat-tab-nav-bar [tabPanel]="panel" class="tabs">
      @for (tab of tabs; track tab) {
        <a
          mat-tab-link
          [routerLink]="tab"
          routerLinkActive
          #active="routerLinkActive"
          [active]="active.isActive"
          [attr.data-test]="'tab-' + tab"
          >{{ 'settings.tabs.' + tab | transloco }}</a
        >
      }
    </nav>
    <mat-tab-nav-panel #panel>
      <router-outlet />
    </mat-tab-nav-panel>
  `,
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsPage {
  /** t(settings.tabs.appearance, settings.tabs.security, settings.tabs.family) */
  protected readonly tabs = ['appearance', 'security', 'family'] as const;
}
