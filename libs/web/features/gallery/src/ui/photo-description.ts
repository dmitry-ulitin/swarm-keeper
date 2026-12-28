import { TextFieldModule } from '@angular/cdk/text-field';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';

/** The longest description, after trimming (as the API). */
const MAX_TEXT = 2000;

/**
 * What is on the photo, in the viewer's Information: plain text, and a field to write it in for
 * whoever may. The page holds what is being typed, so it outlives the panel.
 */
@Component({
  selector: 'sk-photo-description',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TextFieldModule,
    TranslocoPipe,
  ],
  templateUrl: './photo-description.html',
  styleUrl: './photo-description.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotoDescription {
  readonly text = input.required<string | null>();
  readonly canEdit = input(false);
  /** The text is being saved. */
  readonly busy = input(false);
  /** What is being typed; null: it is not being edited. */
  readonly draft = model<string | null>(null);

  /** Trimmed; null when there is nothing left. */
  readonly saved = output<string | null>();
  /** Escape in the field: whether the text may go is for the page to say. */
  readonly escaped = output<void>();

  protected readonly max = MAX_TEXT;
  protected readonly tooLong = computed(() => (this.draft() ?? '').trim().length > MAX_TEXT);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const injector = inject(Injector);
    /** Leads to what took the place of what was pressed, unless the focus went elsewhere. */
    const lead = (selector: string) =>
      afterNextRender(
        () => {
          const { activeElement } = document;
          // Safari leaves the focus of a pressed button with what is around it.
          if (!activeElement?.contains(host) && !host.contains(activeElement)) return;
          host.querySelector<HTMLElement>(selector)?.focus();
        },
        { injector },
      );
    let editing: boolean | null = null;
    effect(() => {
      const now = this.draft() !== null;
      const before = editing;
      editing = now;
      // Not when the panel opens with the text already being typed.
      if (before === null || before === now) return;
      untracked(() => lead(now ? 'textarea' : '.open'));
    });
  }

  protected save(): void {
    if (!this.busy() && !this.tooLong()) this.saved.emit(this.draft()?.trim() || null);
  }
}
