import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

/** Instead of a card that was deleted or is another family's. */
@Component({
  selector: 'sk-card-gone',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslocoPipe],
  template: `
    <div class="gone" data-test="card-gone">
      <mat-icon svgIcon="person" aria-hidden="true" />
      <h1>{{ 'people.gone.title' | transloco }}</h1>
      <p>{{ 'people.gone.text' | transloco }}</p>
      <a matButton="outlined" routerLink="/people">{{ 'people.gone.back' | transloco }}</a>
    </div>
  `,
  styles: `
    .gone {
      padding: var(--space-8) var(--space-4);
      color: var(--ink-muted);
      text-align: center;
    }

    h1 {
      margin: var(--space-2) 0;
      color: var(--ink);
      font-size: var(--fa-fs-title);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CardGone {}
