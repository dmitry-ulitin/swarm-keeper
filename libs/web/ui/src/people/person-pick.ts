import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import {
  MatAutocompleteModule,
  type MatAutocompleteSelectedEvent,
  MatAutocompleteTrigger,
} from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { PersonAvatar } from './person-avatar';

/** Somebody to pick from; the API's `Person` fits it. */
export interface PickPerson {
  id: string;
  name: string;
  faceId: string | null;
}

/** The one picked, or a name nobody has yet, trimmed; the API's `PersonChoice`. */
export type PickedPerson = { personId: string } | { name: string };

/** More than one looks through: typing on finds the rest. */
const MAX_SHOWN = 50;

const lower = (name: string) => name.trim().normalize('NFC').toLowerCase();
/** Many type е for ё. */
const loose = (name: string) => lower(name).replaceAll('ё', 'е');

/**
 * Picks one person by name: the list offers those the family has, and a name nobody has as
 * "Add “…”". Enter takes the name as typed. The text stays after a pick, so that one that failed
 * can be tried again; the page takes the field away when it went well.
 */
@Component({
  selector: 'sk-person-pick',
  imports: [
    MatAutocompleteModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    PersonAvatar,
    TranslocoPipe,
  ],
  templateUrl: './person-pick.html',
  styleUrl: './person-pick.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PersonPick {
  readonly people = input.required<readonly PickPerson[]>();
  /** What is asked, translated: the name for screen readers, and the placeholder without another. */
  readonly label = input.required<string>();
  readonly placeholder = input<string>();
  /** The last pick is being saved: nothing is picked meanwhile, and the field keeps the focus. */
  readonly busy = input(false);
  /** The text to begin with: a name to be corrected. */
  readonly text = input('');
  readonly picked = output<PickedPerson>();

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly trigger = viewChild.required(MatAutocompleteTrigger);

  protected readonly typed = linkedSignal(() => this.text());
  /** Whose name has the text; those whose name begins with it first. */
  protected readonly matches = computed(() => {
    const text = loose(this.typed());
    const found = this.people().filter((p) => loose(p.name).includes(text));
    const begins = (p: PickPerson) => loose(p.name).startsWith(text);
    return [...found.filter(begins), ...found.filter((p) => !begins(p))].slice(0, MAX_SHOWN);
  });
  /** The typed name, when nobody has it. */
  protected readonly newName = computed(() => {
    const name = this.typed().trim();
    return name && !this.people().some((p) => lower(p.name) === lower(name)) ? name : null;
  });

  /** What the field shows for an option: a person, or a new name. */
  protected readonly nameOf = (value: PickPerson | string | null): string =>
    typeof value === 'string' ? value : (value?.name ?? '');

  /** For the page to lead here: the list waits for a press, a letter or the arrow down. */
  focus(): void {
    const trigger = this.trigger();
    trigger.autocompleteDisabled = true;
    this.field().nativeElement.focus();
    trigger.autocompleteDisabled = false;
  }

  /** Takes the name as typed, as Enter does; for a button of the page's own. */
  submit(): void {
    const name = this.typed().trim();
    if (!name) return;
    const same = this.people().filter((p) => lower(p.name) === lower(name));
    const known =
      same.length > 0 ? same : this.people().filter((p) => loose(p.name) === loose(name));
    // Which of several is meant is for the list to say.
    if (known.length > 1) {
      this.focus();
      this.trigger().openPanel();
    } else this.pick(known.length === 1 ? { personId: known[0]!.id } : { name });
  }

  protected onEnter(event: Event): void {
    const { repeat, isComposing } = event as KeyboardEvent;
    // On an option Enter is the list's.
    if (event.defaultPrevented || this.trigger().activeOption || isComposing) return;
    event.preventDefault();
    if (!repeat) this.submit();
  }

  protected onSelected(event: MatAutocompleteSelectedEvent): void {
    const value = event.option.value as PickPerson | string;
    this.typed.set(this.nameOf(value));
    this.pick(typeof value === 'string' ? { name: value } : { personId: value.id });
  }

  private pick(who: PickedPerson): void {
    if (this.busy()) return;
    this.trigger().closePanel();
    this.picked.emit(who);
  }
}
