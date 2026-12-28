import { ChangeDetectionStrategy, Component, input, viewChild } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { FilterButton, LevelSwitch } from '../ui';
import type { PhotosFilter } from './photos-filter';

/**
 * The heading of the photos page on every level: its name, the filter and the switch of the
 * levels; more goes in as content.
 */
@Component({
  selector: 'sk-photos-heading',
  imports: [FilterButton, LevelSwitch, TranslocoPipe],
  template: `
    <h1 class="title">{{ 'gallery.title' | transloco }}</h1>
    @if (filterable()) {
      <sk-filter-button
        [sections]="filter().sections()"
        [active]="filter().conditions()"
        [people]="filter().people()"
        [tags]="filter().tags()"
        (opened)="filter().readPeople(); filter().readTags()"
        (personToggled)="filter().togglePerson($event)"
        (peopleRetried)="filter().readPeople()"
        (tagToggled)="filter().toggleTag($event)"
        (tagsRetried)="filter().readTags()"
        (changed)="filter().change($event)"
        (cleared)="filter().clear()"
      />
    }
    <ng-content />
    @if (switchable()) {
      <sk-level-switch
        class="levels"
        [level]="filter().level()"
        [at]="at()"
        [focused]="switched()"
      />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2);
    }
    .title {
      // Whole: rather the switch goes to the next line.
      flex: 1 0 auto;
      max-inline-size: 100%;
      margin: 0;
      font-size: var(--fa-fs-title);
      line-height: var(--fa-lh-title);
      overflow-wrap: anywhere;
    }
    .levels {
      flex: none;
      margin-inline-start: auto;
    }
    // A phone has no room for it beside the rest.
    @media (max-width: 37.5em) {
      .levels {
        flex: 1 0 100%;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotosHeading {
  readonly filter = input.required<PhotosFilter>();
  /** There is something to filter. */
  readonly filterable = input(false);
  /** There are other levels to go to. */
  readonly switchable = input(false);
  /** The year or month on the screen. */
  readonly at = input<string | null>(null);
  /** The page was reached from the switch. */
  readonly switched = input(false);

  private readonly button = viewChild(FilterButton);

  focusFilter(): void {
    this.button()?.focus();
  }
}
