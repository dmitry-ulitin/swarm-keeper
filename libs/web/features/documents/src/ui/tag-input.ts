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
import { MAX_TAG, MAX_TAGS, addTag, suggestTags } from '@swarm-keeper/web-ui';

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
  protected readonly full = computed(() => this.tags().length >= MAX_TAGS);
  protected readonly options = computed(() =>
    suggestTags(this.suggestions(), this.tags(), this.typed()),
  );
  protected readonly maxTag = MAX_TAG;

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
