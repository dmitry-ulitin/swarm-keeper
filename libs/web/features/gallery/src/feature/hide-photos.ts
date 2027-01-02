import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { AuthService } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { AlbumsApi, type HoldingAlbum, MAX_IDS, chunks } from '../data-access';
import { LeaveAlbumsDialog, type LeaveAlbumsData } from '../ui';

/**
 * A family album holds only what the family sees: photos made private leave it. Whoever hides them
 * is asked first, and an Undo puts them back.
 */
@Injectable({ providedIn: 'root' })
export class HidePhotos {
  private readonly api = inject(AlbumsApi);
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);

  /**
   * Asks once if any of `ids` is in a family album. Null: cancelled. Else the albums they will
   * leave, none without a question. Rejects when the albums could not be read.
   */
  async ask(ids: readonly string[]): Promise<HoldingAlbum[] | null> {
    const albums = new Map<string, HoldingAlbum>();
    for (const part of chunks(ids, MAX_IDS)) {
      for (const album of await this.api.holding(part)) {
        const assetIds = [...(albums.get(album.id)?.assetIds ?? []), ...album.assetIds];
        albums.set(album.id, { ...album, assetIds });
      }
    }
    const left = [...albums.values()];
    if (left.length === 0) return left;
    const sure = await firstValueFrom(
      this.dialog
        .open<LeaveAlbumsDialog, LeaveAlbumsData, boolean>(LeaveAlbumsDialog, {
          data: {
            count: new Set(left.flatMap((album) => album.assetIds)).size,
            titles: left.map((album) => album.title),
          },
        })
        .afterClosed(),
    );
    return sure === true ? left : null;
  }

  /** Whether `putBack` may be offered: a viewer adds to no album. */
  canPutBack(albums: readonly HoldingAlbum[]): boolean {
    return albums.length === 0 || this.auth.permissions().includes('album:create');
  }

  /**
   * Puts what was `changed` back into the albums it left; the photos are the family's again by
   * then. Every album is tried; rejects when one of them failed.
   */
  async putBack(albums: readonly HoldingAlbum[], changed: readonly string[]): Promise<void> {
    const back = new Set(changed);
    const failures: unknown[] = [];
    for (const { id, assetIds } of albums) {
      try {
        const ids = assetIds.filter((assetId) => back.has(assetId));
        for (const part of chunks(ids, MAX_IDS)) await this.api.add(id, part, false);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }
}
