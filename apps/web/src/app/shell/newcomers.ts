import { type Signal, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog, type MatDialogRef } from '@angular/material/dialog';
import { AuthService } from '@swarm-keeper/web-core';
import { NewcomersDialog, type NewcomersDialogData } from './newcomers.dialog';

/** A photo open in the viewer, from the timeline or from an album. */
const VIEWER = /^\/(?:albums\/[^/?#]+\/)?photos\/[^/?#]+/;

/**
 * Tells the person who was alone in the active family who has joined it, once: the server
 * remembers it until OK. Waits for another dialog and for an open photo. Call it in an injection
 * context that lives as long as the signed-in screens.
 */
export function announceNewcomers(state: { url: Signal<string>; switching: Signal<boolean> }) {
  const auth = inject(AuthService);
  const dialog = inject(MatDialog);

  /** Some dialog is open, this one included. */
  const busy = signal(dialog.openDialogs.length > 0);
  dialog.afterOpened.pipe(takeUntilDestroyed()).subscribe(() => busy.set(true));
  dialog.afterAllClosed.pipe(takeUntilDestroyed()).subscribe(() => busy.set(false));

  const family = computed(() => auth.activeFamily()?.id ?? null);
  const wanted = computed(() => !state.switching() && auth.newcomers().length > 0);
  /** Families whose news was read here but the server does not know it: not again on this page. */
  const unsent = new Set<string>();
  let open: { family: string; ref: MatDialogRef<NewcomersDialog, boolean> } | null = null;

  /** `/me` first: another tab may have opened another family, whose news nobody has read. */
  async function seen(read: string): Promise<void> {
    unsent.add(read);
    await auth.refresh();
    if (family() !== read) return;
    try {
      await auth.newcomersSeen();
      if (auth.newcomers().length === 0) unsent.delete(read);
    } catch {
      // It returns the next time the app is opened.
    }
  }

  // The family changed, or the news was read on another device: there is nothing to press OK for.
  effect(() => {
    const stale = !wanted() || family() !== open?.family;
    if (stale) untracked(() => open?.ref.close());
  });

  effect(() => {
    const id = family();
    const names = auth.newcomers();
    if (!id || !wanted() || busy() || VIEWER.test(state.url())) return;
    if (unsent.has(id)) return;
    untracked(() => {
      const ref = dialog.open<NewcomersDialog, NewcomersDialogData, boolean>(NewcomersDialog, {
        data: { names },
        disableClose: true,
      });
      open = { family: id, ref };
      ref.afterClosed().subscribe((read) => {
        open = null;
        if (read) void seen(id);
      });
    });
  });
}
