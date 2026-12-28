import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  MatAutocompleteModule,
  type MatAutocompleteSelectedEvent,
  MatAutocompleteTrigger,
} from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { MAX_TAG, suggestTags } from './tags';

/**
 * One field to add tags with: Enter, a comma or a pick from the list emits the tag and clears the
 * field. What the tags are on, and whether it is there already, is for the page to know.
 */
@Component({
  selector: 'sk-tag-field',
  imports: [MatAutocompleteModule, MatFormFieldModule, MatInputModule, TranslocoPipe],
  templateUrl: './tag-field.html',
  styleUrl: './tag-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TagField {
  /** Tags to suggest, most used first. */
  readonly suggestions = input.required<readonly string[]>();
  /** Those already there: not suggested. */
  readonly chosen = input.required<readonly string[]>();
  /** There is no room for another tag. */
  readonly full = input(false);
  readonly picked = output<string>();
  /** Escape, unless it closed the list. */
  readonly escaped = output<void>();

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly trigger = viewChild.required(MatAutocompleteTrigger);

  protected readonly maxTag = MAX_TAG;
  protected readonly typed = signal('');
  protected readonly options = computed(() =>
    suggestTags(this.suggestions(), this.chosen(), this.typed()),
  );

  /** What is typed and not entered yet, trimmed; '' when nothing. */
  readonly pending = computed(() => this.typed().trim());

  /** The same, and clears it. */
  take(): string {
    const text = this.pending();
    this.write('');
    return text;
  }

  /** Puts back a tag that was typed here and could not be saved, before what is typed since. */
  giveBack(tag: string): void {
    this.write([tag, this.typed()].filter((text) => text.trim() !== '').join(', '));
  }

  /** For the page to lead here: the list waits for a press, a letter or the arrow down. */
  focus(): void {
    const trigger = this.trigger();
    trigger.autocompleteDisabled = true;
    this.field().nativeElement.focus();
    trigger.autocompleteDisabled = false;
  }

  /** Whatever stands before a comma is entered: typed, pasted, or from a phone's keyboard. */
  protected onInput(text: string): void {
    this.typed.set(text);
    if (!text.includes(',')) return;
    const parts = text.split(',');
    this.write(parts.pop()!.trimStart());
    for (const part of parts) this.emit(part);
  }

  protected onEnter(event: Event): void {
    // On an option Enter is the list's.
    if (event.defaultPrevented || (event as KeyboardEvent).isComposing) return;
    event.preventDefault();
    // Several, when they were given back.
    for (const part of this.take().split(',')) this.emit(part);
    this.trigger().closePanel();
  }

  protected onEscape(): void {
    // The list closes later: it listens on the body.
    if (!this.trigger().panelOpen) this.escaped.emit();
  }

  protected onSelected(event: MatAutocompleteSelectedEvent): void {
    this.write('');
    this.emit(event.option.value as string);
  }

  private emit(text: string): void {
    const tag = text.trim();
    if (tag) this.picked.emit(tag);
  }

  private write(text: string): void {
    this.field().nativeElement.value = text;
    this.typed.set(text);
  }
}
