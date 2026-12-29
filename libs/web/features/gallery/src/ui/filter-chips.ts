import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import type { Condition } from './filter-panel';

/**
 * The conditions that are on: pressing one takes it off.
 * t(gallery.filter.chip.favorite.yes, gallery.filter.chip.show.mine, gallery.filter.chip.show.private,
 * gallery.filter.chip.uploaded.day, gallery.filter.chip.uploaded.week,
 * gallery.filter.chip.uploaded.month, gallery.filter.chip.kind.photo,
 * gallery.filter.chip.kind.video, gallery.filter.chip.person, gallery.filter.person.unknown,
 * gallery.filter.chip.place, gallery.filter.chip.noPlace)
 */
@Component({
  selector: 'sk-filter-chips',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './filter-chips.html',
  styleUrl: './filter-chips.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Without conditions it takes no place in the heading.
  host: { '[hidden]': 'active().length === 0' },
})
export class FilterChips {
  readonly active = input.required<readonly Condition[]>();
  readonly disabled = input(false);
  /** The condition to take off. */
  readonly removed = output<Condition>();
  readonly cleared = output<void>();
  /** The last condition went with the keyboard's focus on it: the page finds it another place. */
  readonly lastGone = output<void>();

  /** The text of a condition that has no name of its own. */
  protected textOf({ key, value, unknown }: Condition): string {
    if (unknown) return 'gallery.filter.person.unknown';
    if (key === 'place') return `gallery.filter.chip.${value === 'none' ? 'noPlace' : 'place'}`;
    return key === 'person' ? 'gallery.filter.chip.person' : `gallery.filter.chip.${key}.${value}`;
  }

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    const injector = inject(Injector);
    // A component's effects run before its template is updated: the old button still has the focus.
    effect(() => {
      const left = this.active().length;
      const active = document.activeElement;
      const at = Array.from(this.host.querySelectorAll('button')).findIndex((b) => b === active);
      // A mouse or a finger loses nothing.
      if (at === -1 || !active!.matches(':focus-visible')) return;
      afterNextRender(
        () => {
          if (this.host.contains(document.activeElement)) return;
          if (left === 0) untracked(() => this.lastGone.emit());
          else this.host.querySelectorAll('button')[Math.min(at, left - 1)]?.focus();
        },
        { injector },
      );
    });
  }
}
