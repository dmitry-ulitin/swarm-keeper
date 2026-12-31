import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  input,
  output,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { TranslocoPipe } from '@jsverse/transloco';

/**
 * "Add a page" under a document's pages: upload pictures, or choose them from Documents. The page
 * may ask something first: `upload` says that files are wanted, `pick()` opens the file chooser.
 */
@Component({
  selector: 'sk-add-pages',
  imports: [MatButtonModule, MatIconModule, MatMenuModule, TranslocoPipe],
  templateUrl: './add-pages.html',
  styleUrl: './add-pages.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddPages {
  readonly busy = input(false);
  /** Files are on their way into the document. */
  readonly adding = input(false);
  readonly upload = output<void>();
  readonly choose = output<void>();
  readonly files = output<File[]>();

  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');

  pick(): void {
    this.input().nativeElement.click();
  }

  protected picked(input: HTMLInputElement): void {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0) this.files.emit(files);
  }
}
