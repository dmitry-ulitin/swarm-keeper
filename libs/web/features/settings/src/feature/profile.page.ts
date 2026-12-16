import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';

/** `/settings/profile`: your name and birthday. */
@Component({
  selector: 'sk-profile-page',
  imports: [TranslocoPipe],
  template: `<h2 class="section-title">{{ 'settings.profile.title' | transloco }}</h2>`,
  styleUrl: './settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfilePage {}
