import { BreakpointObserver } from '@angular/cdk/layout';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDividerModule } from '@angular/material/divider';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslocoPipe } from '@jsverse/transloco';
import { map } from 'rxjs';

/**
 * Takes the page header's place while tiles are selected: how many, clear, Download and the page's
 * main action (Add to album or Remove from album) as labelled buttons, and the rest in a More menu
 * (favorites, tags, the place, who sees them, then Delete last, set apart: it is not an action to keep in plain sight), so the row
 * never overflows however many actions there are. On a phone the main action becomes an icon.
 */
@Component({
  selector: 'sk-selection-bar',
  imports: [
    MatButtonModule,
    MatDividerModule,
    MatIconModule,
    MatMenuModule,
    MatTooltipModule,
    TranslocoPipe,
  ],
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
  /** Every selected item is the caller's own photo: offer Make a document. */
  readonly canMakeDocument = input(false);
  /** There are several, all of them the caller's own photos: offer Join into a document. */
  readonly canJoin = input(false);
  /** Offer Download (whoever sees the items: viewers too). */
  readonly canDownload = input(false);
  /** Photos are being read for a range or a group: Cancel stands in place of the actions. */
  readonly gathering = input(false);
  /** Offer Select all (an album). */
  readonly canSelectAll = input(false);
  /** Offer Add to favorites, or Remove from favorites when all of them are. */
  readonly canFavorite = input(false);
  readonly allFavorite = input(false);
  /** Offer Tags: the caller may change them. */
  readonly canTag = input(false);
  /** Offer Place: the caller may change it. */
  readonly canPlace = input(false);
  readonly stop = output<void>();
  readonly selectAll = output<void>();
  readonly clear = output<void>();
  readonly delete = output<void>();
  readonly share = output<void>();
  readonly hide = output<void>();
  readonly remove = output<void>();
  readonly addToAlbum = output<void>();
  readonly makeDocument = output<void>();
  readonly join = output<void>();
  readonly download = output<void>();
  /** Whether the selected items are to be favorites. */
  readonly favorite = output<boolean>();
  readonly tag = output<void>();
  readonly place = output<void>();

  /** Wider than a phone (37.5em, as in the viewer and the shell): actions show their labels. */
  protected readonly wide = toSignal(
    inject(BreakpointObserver)
      .observe('(min-width: 37.5em)')
      .pipe(map((state) => state.matches)),
    { initialValue: true },
  );
  /** On a phone the progress takes the count's place, or the bar would grow and move the photos. */
  protected readonly counted = computed(
    () => this.count() > 0 && (this.wide() || !this.gathering()),
  );

  /** Whether More has anything besides Delete. */
  protected readonly rest = computed(
    () =>
      this.canSelectAll() ||
      this.canFavorite() ||
      this.canTag() ||
      this.canPlace() ||
      this.canShare() ||
      this.canHide() ||
      this.canMakeDocument() ||
      this.canJoin(),
  );

  /**
   * The labelled actions: Download, then the page's main one. Delete is kept out of sight, last
   * in More.
   * t(gallery.selection.download, gallery.selection.addToAlbum, gallery.selection.remove)
   */
  protected readonly actions = computed(() => {
    const list: { hook: string; icon: string; label: string; run: () => void }[] = [];
    if (this.canDownload()) {
      list.push({
        hook: 'selection-download',
        icon: 'download',
        label: 'gallery.selection.download',
        run: () => this.download.emit(),
      });
    }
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
    return list;
  });
}
