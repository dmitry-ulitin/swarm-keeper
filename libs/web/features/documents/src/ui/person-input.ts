import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import {
  MatAutocompleteModule,
  type MatAutocompleteSelectedEvent,
} from '@angular/material/autocomplete';
import { MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { MAX_LINKS, type PersonRef, addPerson } from './links';

/** What the autocomplete offers: a person, or adding the typed name as a new one. */
type Choice = { person: PersonRef } | { create: string };

/**
 * The people a document names, as chips: the list offers the family's people, and a name that is
 * no one yet as "Add “…”" (`create` asks the page to add the person; it then adds the chip).
 */
@Component({
  selector: 'sk-person-input',
  imports: [
    MatAutocompleteModule,
    MatChipsModule,
    MatFormFieldModule,
    MatIconModule,
    TranslocoPipe,
  ],
  templateUrl: './person-input.html',
  styles: `
    :host {
      display: block;
    }
    mat-form-field {
      inline-size: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PersonInput {
  readonly people = model<PersonRef[]>([]);
  /** The family's people. */
  readonly options = input<PersonRef[]>([]);
  /** A name typed and chosen as a new person; trimmed. */
  readonly create = output<string>();

  protected readonly typed = signal('');
  protected readonly full = computed(() => this.people().length >= MAX_LINKS);
  protected readonly matches = computed(() => {
    const chosen = new Set(this.people().map((p) => p.id));
    const text = this.typed().trim().toLowerCase();
    return this.options()
      .filter((p) => !chosen.has(p.id) && p.name.toLowerCase().includes(text))
      .slice(0, 8);
  });
  /** The typed name, when it is no one in the family yet. */
  protected readonly newName = computed(() => {
    const name = this.typed().trim();
    if (!name) return null;
    const lower = name.toLowerCase();
    return this.options().some((p) => p.name.toLowerCase() === lower) ? null : name;
  });

  protected pick(event: MatAutocompleteSelectedEvent, field: HTMLInputElement): void {
    const choice = event.option.value as Choice;
    if ('person' in choice) this.people.update((list) => addPerson(list, choice.person));
    else this.create.emit(choice.create);
    field.value = '';
    this.typed.set('');
  }

  protected remove(person: PersonRef): void {
    this.people.update((list) => list.filter((p) => p.id !== person.id));
  }

  protected choice(person: PersonRef): Choice {
    return { person };
  }

  protected creating(name: string): Choice {
    return { create: name };
  }
}
