import { ChangeDetectionStrategy, Component, input, viewChild } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { FilterButton } from '../ui';
import type { PhotosFilter } from './photos-filter';

/** The heading of the photos page on every level: its name and the filter; more goes in as content. */
@Component({
  selector: 'sk-photos-heading',
  imports: [FilterButton, TranslocoPipe],
  template: `
    <h1 class="title">{{ 'gallery.title' | transloco }}</h1>
    @if (filterable()) {
      <sk-filter-button
        [sections]="filter().sections()"
        [active]="filter().conditions()"
        (changed)="filter().change($event)"
        (cleared)="filter().clear()"
      />
    }
    <ng-content />
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: var(--space-2);
    }
    .title {
      flex: 1;
      min-inline-size: 0;
      margin: 0;
      font-size: var(--fa-fs-title);
      line-height: var(--fa-lh-title);
      overflow-wrap: anywhere;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotosHeading {
  readonly filter = input.required<PhotosFilter>();
  /** There is something to filter. */
  readonly filterable = input(false);

  private readonly button = viewChild(FilterButton);

  focusFilter(): void {
    this.button()?.focus();
  }
}
