import type { ComponentType } from '@angular/cdk/portal';
import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { AuthService } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { type Album, AlbumsApi, MAX_IDS, WordChanges } from '../data-access';
import {
  AddToAlbumDialog,
  type AddToAlbumData,
  type AddToAlbumResult,
  SharePrivateDialog,
  type SharePrivateData,
  type SharePrivateResult,
} from '../ui';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.addToAlbum.done, gallery.addToAlbum.open, gallery.addToAlbum.failed)
 */

/** The snack-bar with its Open action stays this long. */
const SNACK_MS = 8000;

/** One photo to add: whether it is the caller's own and private (sharing it needs a yes). */
export interface AddItem {
  id: string;
  ownPrivate: boolean;
}

/**
 * Where the photos went, and which of them the caller showed to the family on the way. Not
 * `complete`: a request failed after others had gone through (the snack-bar says it failed).
 */
export interface AddOutcome {
  albumId: string;
  shared: string[];
  complete: boolean;
}

/**
 * Add to album, from the timeline's selection or the viewer: pick or create the album, ask
 * before the caller's private photos are shown to a family album, add, and say where they went.
 */
@Injectable({ providedIn: 'root' })
export class AddToAlbum {
  private readonly api = inject(AlbumsApi);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly auth = inject(AuthService);
  private readonly words = inject(WordChanges);

  /** Null when nothing was added: cancelled, or failed (which the snack-bar says). */
  async run(items: readonly AddItem[]): Promise<AddOutcome | null> {
    if (items.length === 0) return null;
    let partly: AddOutcome | null = null;
    try {
      const albums = (await this.api.list()).filter((album) => album.canAdd);
      const answer = await this.ask<AddToAlbumDialog, AddToAlbumData, AddToAlbumResult>(
        AddToAlbumDialog,
        { albums, personal: this.auth.personal() },
      );
      if (!answer) return null;
      const fresh = 'create' in answer ? answer.create : null;
      const chosen = 'create' in answer ? null : albums.find((a) => a.id === answer.albumId);
      const visibility = (fresh ?? chosen)?.visibility;
      if (!visibility) return null;
      // Before a new album is made: cancelling leaves no empty one.
      const share = await this.askShare(visibility, items);
      if (share === null) return null;
      const album = fresh ? await this.api.create(fresh) : chosen;
      if (!album) return null;
      const ids = items.map((item) => item.id);
      const shared: string[] = [];
      for (let i = 0; i < ids.length; i += MAX_IDS) {
        const result = await this.api.add(album.id, ids.slice(i, i + MAX_IDS), share);
        shared.push(...result.shared);
        partly = { albumId: album.id, shared, complete: false };
      }
      this.snackBar
        .open(
          this.text('gallery.addToAlbum.done', { count: ids.length, title: album.title }),
          this.text('gallery.addToAlbum.open'),
          { duration: SNACK_MS },
        )
        .onAction()
        .subscribe(() => void this.router.navigate(['/albums', album.id]));
      return { albumId: album.id, shared, complete: true };
    } catch {
      this.snackBar.open(this.text('gallery.addToAlbum.failed'), undefined, {
        duration: SNACK_MS,
      });
      return partly;
    } finally {
      // Even when a later part failed: photos are found by the titles of their albums.
      if (partly) this.words.tell();
    }
  }

  /**
   * Whether the caller's private photos become the family's, as all in a family album are; null
   * when the question is cancelled. In a personal archive nothing is asked, once it is certain that
   * nobody has joined since it was last read.
   */
  private async askShare(
    visibility: Album['visibility'],
    items: readonly AddItem[],
  ): Promise<boolean | null> {
    const count = items.filter((item) => item.ownPrivate).length;
    if (visibility !== 'family' || count === 0) return false;
    if (this.auth.personal()) {
      await this.auth.refresh();
      if (this.auth.personal() && !this.auth.loadError()) return true;
    }
    const answer = await this.ask<SharePrivateDialog, SharePrivateData, SharePrivateResult>(
      SharePrivateDialog,
      { count, mode: 'add' },
    );
    return answer === 'share' ? true : null;
  }

  private ask<C, D, R>(component: ComponentType<C>, data: D): Promise<R | undefined> {
    return firstValueFrom(this.dialog.open<C, D, R>(component, { data }).afterClosed());
  }

  /** A scoped key for the snack-bar; the keys are listed at the top for transloco-keys-manager. */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
