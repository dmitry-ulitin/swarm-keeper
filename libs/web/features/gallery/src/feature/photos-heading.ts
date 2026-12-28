import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  inject,
  input,
  linkedSignal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { FilterButton, LevelSwitch, PhotoSearch } from '../ui';
import type { PhotosFilter } from './photos-filter';

/**
 * The heading of the photos page on every level: its name, the search, the filter and the
 * switch of the levels; more goes in as content.
 */
@Component({
  selector: 'sk-photos-heading',
  imports: [FilterButton, LevelSwitch, MatButtonModule, MatIconModule, PhotoSearch, TranslocoPipe],
  template: `
    <h1 class="title">{{ 'gallery.title' | transloco }}</h1>
    @if (filterable()) {
      <button
        matIconButton
        type="button"
        class="search-open"
        data-test="photo-search-open"
        [attr.aria-label]="'gallery.search.label' | transloco"
        [attr.aria-expanded]="searching()"
        (click)="toggleSearch()"
      >
        <mat-icon svgIcon="search" />
      </button>
      <sk-photo-search
        class="search"
        [class.folded]="!searching()"
        [text]="filter().text()"
        (typed)="filter().type($event)"
        (entered)="filter().searchNow()"
        (cleared)="filter().clearSearch()"
      />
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
      flex: none;
      max-inline-size: 100%;
      margin: 0;
      font-size: var(--fa-fs-title);
      line-height: var(--fa-lh-title);
      overflow-wrap: anywhere;
    }
    .search {
      flex: 1 1 calc(var(--fa-document-card) * 1.5);
    }
    .search-open {
      display: none;
    }
    .levels {
      flex: none;
      margin-inline-start: auto;
    }
    // A phone has no room for them beside the rest: a row each, the search when it is asked for.
    @media (max-width: 37.5em) {
      .title {
        flex: 1 0 auto;
      }
      .search-open {
        display: inline-block;
      }
      .search {
        order: 1;
        flex: 1 0 100%;
      }
      .search.folded {
        display: none;
      }
      .levels {
        order: 2;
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
  private readonly search = viewChild(PhotoSearch);
  private readonly changes = inject(ChangeDetectorRef);
  /** On a phone the search has its row: once asked for, or with a text, until it is put away. */
  protected readonly searching = linkedSignal<boolean, boolean>({
    source: () => this.filter().text() !== '',
    computation: (text, before) => text || before?.value === true,
  });

  focusFilter(): void {
    this.button()?.focus();
  }

  focusSearch(): void {
    this.openSearch();
  }

  protected toggleSearch(): void {
    if (this.searching() && this.filter().text() === '') this.searching.set(false);
    else this.openSearch();
  }

  /** The row is there before the press is over: only then does a phone show its keyboard. */
  private openSearch(): void {
    this.searching.set(true);
    this.changes.detectChanges();
    this.search()?.focus();
  }
}
