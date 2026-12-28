import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  input,
  output,
  viewChild,
  viewChildren,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckbox, MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { PickRows } from './pick-rows';

/** What tags the filter offers. */
export interface TagsChoice {
  /** The tags in use, with the photos and videos that have each; null: not known yet. */
  list: readonly { name: string; photos: number }[] | null;
  /** They could not be read. */
  failed: boolean;
  /** No more than this many can be picked. */
  max: number;
}

/** One tag in any case. */
const idOf = (name: string) => name.toLowerCase();

/** Picks tags for the filter, as `PeopleFilter` does people. */
@Component({
  selector: 'sk-tags-filter',
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './tags-filter.html',
  styleUrl: './tags-filter.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TagsFilter {
  readonly tags = input.required<TagsChoice>();
  /** Those picked, by name. */
  readonly chosen = input.required<readonly string[]>();
  /** The name of one picked, or let go. */
  readonly toggled = output<string>();
  readonly retried = output<void>();

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly boxes = viewChildren(MatCheckbox);

  protected readonly failed = computed(() => this.tags().failed);
  private readonly ids = computed(() => this.chosen().map(idOf));
  /** With those picked that are on nothing, which have a name all the same. */
  private readonly options = computed(() => {
    const list = (this.tags().list ?? []).map(({ name, photos }) => ({
      ...{ id: idOf(name), name, count: photos },
    }));
    const known = new Set(list.map(({ id }) => id));
    const others = this.chosen().filter((name) => !known.has(idOf(name)));
    return [...list, ...others.map((name) => ({ id: idOf(name), name, count: 0 }))];
  });
  protected readonly pick = new PickRows(
    this.options,
    this.ids,
    computed(() => this.tags().max),
  );

  constructor() {
    this.pick.follow(this.boxes, this.failed, this.field);
  }
}
