import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { FileSizePipe } from '@swarm-keeper/web-ui';

/** One ZIP of an archive export. */
export interface ArchivePart {
  number: number;
  size: number | null;
  status: 'queued' | 'building' | 'ready';
}

/** Download links for the parts of an archive export that are ready. */
@Component({
  selector: 'sk-export-parts',
  imports: [FileSizePipe, MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './export-parts.html',
  styleUrl: './export-parts.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExportParts {
  readonly parts = input.required<readonly ArchivePart[]>();
  /** Where a part is downloaded from, by its number. */
  readonly url = input.required<(n: number) => string>();
  readonly lang = input.required<string>();
  protected readonly ready = computed(() => this.parts().filter((p) => p.status === 'ready'));
}
