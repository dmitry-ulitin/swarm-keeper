import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';
import {
  type FormValueControl,
  type ValidationError,
  transformedValue,
} from '@angular/forms/signals';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { toIsoDate } from '@swarm-keeper/web-ui';

/**
 * Keys built at runtime, listed for transloco-keys-manager:
 * t(people.date.errors.noMonth, people.date.errors.incomplete, people.date.errors.noYear, people.date.errors.unreal, people.date.errors.future, people.date.errors.year, people.date.errors.beforeBirth)
 */

/** What the three fields hold, as typed; the month is `01` to `12`, or nothing. */
export interface DateParts {
  day: string;
  month: string;
  year: string;
}

export type DateError = 'noMonth' | 'incomplete' | 'noYear' | 'unreal' | 'future' | 'year';

const EARLIEST_YEAR = 1000;
/** A leap year, so 29 February without a year is a real day. */
const LEAP_YEAR = 2000;

function isReal(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The partial date the parts make (`1921-03-12`, `1921-03`, `1921`, `--03-12`), or what is wrong. */
export function joinDate(
  parts: DateParts,
  { yearless, today }: { yearless: boolean; today: string },
): { value: string | null } | { error: DateError } {
  const day = parts.day.trim();
  const year = parts.year.trim();
  const { month } = parts;
  if (!day && !month && !year) return { value: null };
  if (day && !month) return { error: 'noMonth' };
  if (year && (!/^\d{4}$/.test(year) || Number(year) < EARLIEST_YEAR)) return { error: 'year' };
  if (!year && !yearless) return { error: 'noYear' };
  if (!year && !day) return { error: 'incomplete' };
  if (day) {
    const real =
      /^\d{1,2}$/.test(day) && isReal(Number(year || LEAP_YEAR), Number(month), Number(day));
    if (!real) return { error: 'unreal' };
  }
  const value = [year || '-', month, day && day.padStart(2, '0')].filter(Boolean).join('-');
  if (year && value > today.slice(0, value.length)) return { error: 'future' };
  return { value };
}

/** The parts of a partial date, as the fields show them. */
export function splitDate(value: string | null): DateParts {
  if (!value) return { day: '', month: '', year: '' };
  const yearless = value.startsWith('--');
  const [year, month = '', day = ''] = (yearless ? value.slice(1) : value).split('-');
  return { day: day.replace(/^0/, ''), month, year: yearless ? '' : (year ?? '') };
}

let made = 0;

/**
 * A date known in part: a day, a month and a year, any of which may be missing as far as the rest
 * still says something. A Signal Forms control over `string | null`.
 */
@Component({
  selector: 'sk-partial-date-input',
  imports: [MatFormFieldModule, MatInputModule, TranslocoPipe],
  templateUrl: './partial-date-input.html',
  styleUrl: './partial-date-input.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartialDateInput implements FormValueControl<string | null> {
  readonly value = model<string | null>(null);
  readonly label = input.required<string>();
  /** The interface language, for the names of the months. */
  readonly lang = input.required<string>();
  /** Whether a day and a month alone are enough: a birthday. */
  readonly yearless = input(false);
  /** Given by the form. */
  readonly errors = input<readonly ValidationError.WithOptionalFieldTree[]>([]);
  readonly touched = input(false);
  readonly touch = output<void>();

  protected readonly errorId = `sk-date-error-${++made}`;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly first = viewChild.required<ElementRef<HTMLElement>>('first');

  protected readonly parts = transformedValue<string | null, DateParts>(this.value, {
    parse: (parts) => {
      const joined = joinDate(parts, { yearless: this.yearless(), today: toIsoDate(new Date()) });
      return 'error' in joined ? { error: { kind: joined.error } } : { value: joined.value };
    },
    format: splitDate,
  });
  protected readonly error = computed(() => (this.touched() ? this.errors()[0]?.kind : undefined));
  protected readonly months = computed(() => {
    const name = new Intl.DateTimeFormat(this.lang(), { month: 'long', timeZone: 'UTC' });
    return Array.from({ length: 12 }, (_, i) => ({
      value: String(i + 1).padStart(2, '0'),
      name: name.format(new Date(Date.UTC(LEAP_YEAR, i, 1))),
    }));
  });

  focus(options?: FocusOptions): void {
    this.first().nativeElement.focus(options);
  }

  protected set(part: keyof DateParts, value: string): void {
    this.parts.set({ ...this.parts(), [part]: value });
  }

  /** Left as a whole, not on the way from one of its fields to another. */
  protected leave(event: FocusEvent): void {
    if (!this.host.nativeElement.contains(event.relatedTarget as Node | null)) this.touch.emit();
  }
}
