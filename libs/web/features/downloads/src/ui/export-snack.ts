import { ChangeDetectionStrategy, Component, type Signal, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_SNACK_BAR_DATA,
  MatSnackBarAction,
  MatSnackBarActions,
  MatSnackBarLabel,
} from '@angular/material/snack-bar';
import { TranslocoPipe, provideTranslocoScope } from '@jsverse/transloco';

/** What the note needs of an export (the ui layer does not see the API types). */
export interface ExportNote {
  status: 'queued' | 'building' | 'ready' | 'failed' | 'cancelled';
  done: number;
  total: number;
  skipped: number;
  keptOriginal: number;
}

export interface ExportSnackData {
  /** The export the note is about; it changes while the note is open. */
  export: Signal<ExportNote | null>;
  cancel(): void;
  /** Opens Settings → Downloads. */
  open(): void;
}

/**
 * The progress note of a ZIP download: waiting or preparing with Cancel, then ready (with what
 * was left out or kept as original) or failed, with a way to the Downloads page.
 */
@Component({
  selector: 'sk-export-snack',
  imports: [
    MatButtonModule,
    MatSnackBarAction,
    MatSnackBarActions,
    MatSnackBarLabel,
    TranslocoPipe,
  ],
  providers: [provideTranslocoScope('downloads')],
  templateUrl: './export-snack.html',
  styleUrl: './export-snack.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-test': 'export-snack' },
})
export class ExportSnack {
  protected readonly data = inject<ExportSnackData>(MAT_SNACK_BAR_DATA);
}
