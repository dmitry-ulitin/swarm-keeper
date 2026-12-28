import { A11yModule } from '@angular/cdk/a11y';
import { BreakpointObserver } from '@angular/cdk/layout';
import { type ConnectedPosition, OverlayModule } from '@angular/cdk/overlay';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type TemplateRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatBottomSheet, type MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatButton, MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { map } from 'rxjs';
import {
  type Condition,
  type ConditionChange,
  FilterPanel,
  type FilterSection,
} from './filter-panel';
import type { PeopleChoice } from './people-filter';
import type { TagsChoice } from './tags-filter';

/** Also in the template, where the check of the keys finds it with its scope. */
const NAME = 'gallery.filter.button';

/** Under the button, along its end: it stands at the end of the heading. */
const POSITIONS: ConnectedPosition[] = [
  { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top' },
  { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top' },
];

/** Opens the filter's choices: beside the button, or from the bottom of a phone's screen. */
@Component({
  selector: 'sk-filter-button',
  imports: [
    A11yModule,
    FilterPanel,
    MatButtonModule,
    MatIconModule,
    NgTemplateOutlet,
    OverlayModule,
    TranslocoPipe,
  ],
  templateUrl: './filter-button.html',
  styleUrl: './filter-button.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FilterButton {
  readonly sections = input.required<readonly FilterSection[]>();
  readonly active = input.required<readonly Condition[]>();
  readonly people = input.required<PeopleChoice>();
  readonly tags = input.required<TagsChoice>();
  /** The choices are being shown: the people and tags they offer may be out of date. */
  readonly opened = output<void>();
  readonly changed = output<ConditionChange>();
  readonly personToggled = output<string>();
  readonly peopleRetried = output<void>();
  readonly tagToggled = output<string>();
  readonly tagsRetried = output<void>();
  readonly cleared = output<void>();

  protected readonly positions = POSITIONS;
  protected readonly open = signal(false);
  protected readonly count = computed(() => this.active().length);
  /** Wider than a phone (37.5em, as in the selection bar and the viewer). */
  protected readonly wide = toSignal(
    inject(BreakpointObserver)
      .observe('(min-width: 37.5em)')
      .pipe(map((state) => state.matches)),
    { initialValue: true },
  );

  /** One panel for both places: in a template its choices stay live. */
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly trigger = viewChild.required(MatButton);
  private readonly sheets = inject(MatBottomSheet);
  private readonly transloco = inject(TranslocoService);
  private sheet: MatBottomSheetRef | null = null;

  constructor() {
    // The window crossed a phone's width: the open panel is in the wrong place.
    effect(() => {
      this.wide();
      untracked(() => this.close());
    });
    inject(DestroyRef).onDestroy(() => this.sheet?.dismiss());
  }

  focus(): void {
    this.trigger()._elementRef.nativeElement.focus({ preventScroll: true });
  }

  protected show(): void {
    this.open.set(true);
    this.opened.emit();
    if (this.wide()) return;
    const sheet = this.sheets.open(this.panel(), {
      ariaLabel: this.transloco.translate(NAME),
      autoFocus: 'first-tabbable',
    });
    this.sheet = sheet;
    sheet.afterDismissed().subscribe(() => {
      if (this.sheet !== sheet) return;
      this.sheet = null;
      this.open.set(false);
    });
  }

  protected close(): void {
    if (this.sheet) this.sheet.dismiss();
    else this.open.set(false);
  }
}
