import { COMMA, ENTER } from '@angular/cdk/keycodes';
import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';
import {
  MatAutocompleteModule,
  type MatAutocompleteSelectedEvent,
} from '@angular/material/autocomplete';
import { MatChipsModule, type MatChipInputEvent } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { MAX_LINKS, addTag } from './links';

/**
 * A document's tags as chips: Enter or a comma adds what was typed, the list suggests the
 * family's tags, and a tag already there in another case is not added twice.
 */
@Component({
  selector: 'sk-tag-input',
  imports: [
    MatAutocompleteModule,
    MatChipsModule,
    MatFormFieldModule,
    MatIconModule,
    TranslocoPipe,
  ],
  templateUrl: './tag-input.html',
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
export class TagInput {
  readonly tags = model<string[]>([]);
  /** Tags to suggest, most used first. */
  readonly suggestions = input<string[]>([]);

  protected readonly separators = [ENTER, COMMA];
  protected readonly typed = signal('');
  protected readonly full = computed(() => this.tags().length >= MAX_LINKS);
  protected readonly options = computed(() => {
    const chosen = new Set(this.tags().map((tag) => tag.toLowerCase()));
    const text = this.typed().trim().toLowerCase();
    return this.suggestions()
      .filter((tag) => !chosen.has(tag.toLowerCase()) && tag.toLowerCase().includes(text))
      .slice(0, 8);
  });

  protected add(event: MatChipInputEvent): void {
    this.tags.update((tags) => addTag(tags, event.value));
    event.chipInput.clear();
    this.typed.set('');
  }

  protected pick(event: MatAutocompleteSelectedEvent, field: HTMLInputElement): void {
    this.tags.update((tags) => addTag(tags, event.option.value as string));
    field.value = '';
    this.typed.set('');
  }

  protected remove(tag: string): void {
    this.tags.update((tags) => tags.filter((t) => t !== tag));
  }
}
