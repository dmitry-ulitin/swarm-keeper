import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  input,
  output,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';

/** The search field of the photos page. What is typed is the page's to keep and to search for. */
@Component({
  selector: 'sk-photo-search',
  imports: [MatButtonModule, MatFormFieldModule, MatIconModule, MatInputModule, TranslocoPipe],
  templateUrl: './photo-search.html',
  styleUrl: './photo-search.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotoSearch {
  readonly text = input.required<string>();
  readonly typed = output<string>();
  /** Enter: no need to wait for more letters. */
  readonly entered = output<void>();
  readonly cleared = output<void>();

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  focus(): void {
    this.field().nativeElement.focus();
  }

  protected clear(): void {
    this.cleared.emit();
    this.focus();
  }

  /** With nothing to clear Escape is the page's. */
  protected escape(event: Event): void {
    if (!this.text()) return;
    event.preventDefault();
    event.stopPropagation();
    this.cleared.emit();
  }
}
