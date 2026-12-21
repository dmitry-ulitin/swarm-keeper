import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslocoPipe } from '@jsverse/transloco';
import { TileSizeService } from './tile-size.service';

/** Small, medium or large photo tiles, on this device. */
@Component({
  selector: 'sk-tile-size-switch',
  imports: [MatButtonToggleModule, MatIconModule, MatTooltipModule, TranslocoPipe],
  template: `
    <mat-button-toggle-group
      hideSingleSelectionIndicator
      data-test="tile-size"
      [value]="tiles.size()"
      [attr.aria-label]="'tiles.size.label' | transloco"
      (change)="tiles.set($event.value)"
    >
      @for (option of options; track option.size) {
        <mat-button-toggle
          [value]="option.size"
          [attr.data-test]="'tiles-' + option.size"
          [aria-label]="'tiles.size.' + option.size | transloco"
          [matTooltip]="'tiles.size.' + option.size | transloco"
        >
          <mat-icon [svgIcon]="option.icon" aria-hidden="true" />
        </mat-button-toggle>
      }
    </mat-button-toggle-group>
  `,
  styles: `
    :host {
      display: block;
      flex: none;
      // With its border, as tall as the buttons around it: Material's are 40px in large mode.
      --switch-h: min(var(--fa-control-h), var(--hit-target-touch));
      --mat-button-toggle-height: calc(var(--switch-h) - var(--space-0));
    }
    // Never too small for a finger.
    @media (pointer: coarse) {
      :host {
        --switch-h: var(--hit-target-touch);
      }
    }
    // In line, so the row's height (a line height) holds it in the middle.
    mat-icon {
      inline-size: var(--fa-icon);
      block-size: var(--fa-icon);
      vertical-align: middle;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TileSizeSwitch {
  protected readonly tiles = inject(TileSizeService);
  /** t(tiles.size.small, tiles.size.medium, tiles.size.large) */
  protected readonly options = [
    { size: 'small', icon: 'apps' },
    { size: 'medium', icon: 'grid_view' },
    { size: 'large', icon: 'square' },
  ] as const;
}
