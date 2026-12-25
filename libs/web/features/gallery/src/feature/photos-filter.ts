import { type Signal, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '@swarm-keeper/web-core';
import {
  FILTER_SECTIONS,
  type FilterKey,
  NO_FILTER,
  type TimelineFilter,
  activeConditions,
  filterParams,
  parseFilter,
  sameFilter,
} from '../data-access';
import type { ConditionChange, Level } from '../ui';

/** Where each level of the photos page lives. */
export const LEVEL_PATH: Record<Level, string> = { years: '/years', months: '/months', all: '/' };

/**
 * The filter of the photos page, on whichever level it is. The address holds it: it survives a
 * reload, and the viewer goes by the same. Create it in the page's injection context.
 */
export class PhotosFilter {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });

  readonly value = computed<TimelineFilter>(
    () => parseFilter(this.params(), this.auth.personal()),
    { equal: sameFilter },
  );
  readonly conditions = computed(() => activeConditions(this.value()));
  /** What the panel offers the caller. */
  readonly sections = computed(() => {
    const uploads = this.auth.permissions().includes('asset:create');
    const personal = this.auth.personal();
    return FILTER_SECTIONS.filter(
      ({ uploaders, family }) => (!uploaders || uploads) && (!family || !personal),
    );
  });

  constructor(private readonly level: Signal<Level>) {}

  change({ key, value }: ConditionChange): void {
    this.go({ ...this.value(), [key as FilterKey]: value });
  }

  clear(): void {
    this.go(NO_FILTER);
  }

  private go(filter: TimelineFilter): void {
    void this.router.navigate([LEVEL_PATH[this.level()]], {
      // The page keeps its place by itself: the one in the address was for opening it.
      queryParams: { ...filterParams(filter), at: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
}
