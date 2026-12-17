import { BreakpointObserver } from '@angular/cdk/layout';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslocoPipe } from '@jsverse/transloco';
import { map } from 'rxjs';

/**
 * Takes the page header's place while tiles are selected: how many, clear, the page's main action
 * (Add to album or Remove from album) and Delete as labelled buttons, and the rest (who sees them)
 * in a More menu, so the row never overflows however many actions there are. On a phone the
 * labelled buttons become icons with tooltips.
 */
@Component({
  selector: 'sk-selection-bar',
  imports: [MatButtonModule, MatIconModule, MatMenuModule, MatTooltipModule, TranslocoPipe],
  templateUrl: './selection-bar.html',
  styleUrl: './selection-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SelectionBar {
  readonly count = input.required<number>();
  /** Every selected item may be deleted by the caller; otherwise Delete is not offered. */
  readonly canDelete = input(false);
  /** The caller owns every selected item and some are private: offer Show to family. */
  readonly canShare = input(false);
  /** The caller owns every selected item and some are the family's: offer Make private. */
  readonly canHide = input(false);
  /** In an album: the caller may take every selected item out of it. */
  readonly canRemove = input(false);
  /** Offer Add to album (the timeline). */
  readonly canAddToAlbum = input(false);
  readonly clear = output<void>();
  readonly delete = output<void>();
  readonly share = output<void>();
  readonly hide = output<void>();
  readonly remove = output<void>();
  readonly addToAlbum = output<void>();

  /** Wider than a phone (37.5em, as in the viewer and the shell): actions show their labels. */
  protected readonly wide = toSignal(
    inject(BreakpointObserver)
      .observe('(min-width: 37.5em)')
      .pipe(map((state) => state.matches)),
    { initialValue: true },
  );

  /**
   * The labelled actions, in order: the page's main one, then Delete.
   * t(gallery.selection.addToAlbum, gallery.selection.remove, gallery.selection.delete)
   */
  protected readonly actions = computed(() => {
    const list: { hook: string; icon: string; label: string; run: () => void }[] = [];
    if (this.canAddToAlbum()) {
      list.push({
        hook: 'selection-add',
        icon: 'library_add',
        label: 'gallery.selection.addToAlbum',
        run: () => this.addToAlbum.emit(),
      });
    }
    if (this.canRemove()) {
      list.push({
        hook: 'selection-remove',
        icon: 'playlist_remove',
        label: 'gallery.selection.remove',
        run: () => this.remove.emit(),
      });
    }
    if (this.canDelete()) {
      list.push({
        hook: 'selection-delete',
        icon: 'delete',
        label: 'gallery.selection.delete',
        run: () => this.delete.emit(),
      });
    }
    return list;
  });
}
