import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { UploadQueue } from '../data-access';

/** The header's progress ring while the queue works: the count of active files, a link to it. */
@Component({
  selector: 'sk-upload-indicator',
  imports: [RouterLink, TranslocoPipe],
  template: `
    @if (active() > 0) {
      <a
        class="ring"
        routerLink="/upload"
        data-test="upload-indicator"
        [style.--sk-progress.%]="percent()"
        [attr.aria-label]="'shell.uploading' | transloco: { count: active(), percent: percent() }"
        ><span class="count">{{ active() }}</span></a
      >
    }
  `,
  styles: `
    .ring {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: var(--fa-control-h);
      block-size: var(--fa-control-h);
      border-radius: var(--radius-full);
      background: conic-gradient(
        var(--brand) var(--sk-progress, 0%),
        var(--surface-300) var(--sk-progress, 0%)
      );
      text-decoration: none;
    }
    .count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: calc(100% - var(--space-2));
      block-size: calc(100% - var(--space-2));
      border-radius: var(--radius-full);
      background: var(--surface-000);
      color: var(--ink);
      font-size: var(--fa-fs-caption);
      font-weight: var(--type-body-strong-weight);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UploadIndicator {
  private readonly queue = inject(UploadQueue);
  protected readonly active = computed(() => this.queue.summary().active);
  protected readonly percent = computed(() => Math.round((this.queue.progress() ?? 0) * 100));
}
