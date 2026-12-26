import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  signal,
} from '@angular/core';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { TranslocoPipe } from '@jsverse/transloco';
import {
  CONTACT_KINDS,
  CONTACT_TYPES,
  type ContactDraft,
  type ContactKind,
  type ContactType,
  MAX_CONTACTS,
  MAX_LABEL,
  VALUE_LIMITS,
  newDraft,
} from './contact-draft';

/**
 * A card's contacts in the order the family put them: each a value and a label, moved with
 * buttons, so from the keyboard too.
 * t(people.kinds.phone, people.kinds.email, people.kinds.messenger, people.kinds.address, people.kinds.link, people.types.mobile, people.types.home, people.types.work)
 */
@Component({
  selector: 'sk-contact-rows',
  imports: [
    MatAutocompleteModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    TranslocoPipe,
  ],
  templateUrl: './contact-rows.html',
  styleUrl: './contact-rows.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContactRows {
  readonly rows = model<ContactDraft[]>([]);
  /** What is wrong, as translation keys by row. */
  readonly errors = input<Record<number, string>>({});
  /** Point out every error, not only those of the values already left. */
  readonly showAll = input(false);

  protected readonly kinds = CONTACT_KINDS;
  protected readonly types = CONTACT_TYPES;
  protected readonly full = computed(() => this.rows().length >= MAX_CONTACTS);
  protected readonly maxLabel = MAX_LABEL;
  protected readonly limits = VALUE_LIMITS;
  protected readonly inputType: Record<ContactKind, string> = {
    phone: 'tel',
    email: 'email',
    messenger: 'text',
    address: 'text',
    link: 'url',
  };
  /** The rows whose value was left at least once. */
  protected readonly left = signal<ReadonlySet<number>>(new Set());

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected leave(id: number): void {
    this.left.update((ids) => new Set(ids).add(id));
  }

  protected change(id: number, change: Partial<ContactDraft>): void {
    this.rows.update((rows) => rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  }

  protected pick(id: number, type: ContactType): void {
    this.change(id, { type, label: '' });
  }

  protected add(kind: ContactKind): void {
    if (this.full()) return;
    this.rows.update((rows) => [...rows, newDraft(kind)]);
    this.focus(this.rows().length - 1, 'contact-value');
  }

  protected move(index: number, by: 1 | -1): void {
    const to = index + by;
    const rows = [...this.rows()];
    if (to < 0 || to >= rows.length) return;
    [rows[index], rows[to]] = [rows[to]!, rows[index]!];
    this.rows.set(rows);
    // The browser drops the focus of a moved element; at an end its button is disabled.
    const further = to + by >= 0 && to + by < rows.length;
    this.focus(to, by < 0 === further ? 'contact-up' : 'contact-down');
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_, i) => i !== index));
    if (this.rows().length === 0) this.focus(null, 'contact-add');
    else this.focus(Math.min(index, this.rows().length - 1), 'contact-remove');
  }

  /** Leads to the value of a row, to correct it. */
  focusValue(row: number): void {
    this.focus(row, 'contact-value');
  }

  /** Puts the focus into a row (or the whole list) once it is drawn. */
  private focus(row: number | null, hook: string): void {
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const from = row === null ? host : host.querySelectorAll('[data-test="contact-row"]')[row];
        from?.querySelector<HTMLElement>(`[data-test="${hook}"]`)?.focus();
      },
      { injector: this.injector },
    );
  }
}
