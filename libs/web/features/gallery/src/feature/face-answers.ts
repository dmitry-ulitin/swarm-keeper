import { DestroyRef, Injectable, Injector, afterNextRender, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import type { Box, Who } from '@swarm-keeper/web-core';
import { DRAFT, PhotoFacesStore, type Said } from '../data-access';
import type { PhotoPeople } from '../ui';

/**
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.viewer.people.named, gallery.viewer.people.refused, gallery.viewer.people.deleted, gallery.viewer.people.used, gallery.viewer.people.gone, gallery.viewer.people.failed, gallery.viewer.people.undoFailed, gallery.trash.undo, gallery.retry)
 */

/** The messages, with an Undo or not, stay this long (as on the timeline). */
const SNACK_MS = 8000;

interface Lead {
  field?: boolean;
  after?: string;
}

const codeOf = (error: unknown) =>
  (error as { error?: { code?: string } } | null)?.error?.code ?? null;

/**
 * What the viewer does with the faces of its photo (provided by its page): an answer says what
 * came of it and can be taken back, also after the photo or the viewer was left; and the focus
 * goes on to where the next thing is done.
 */
@Injectable()
export class FaceAnswers {
  private readonly store = inject(PhotoFacesStore);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly page = inject(DestroyRef);
  /** The list in Information, while it is there. */
  list: () => PhotoPeople | undefined = () => undefined;

  /** Selects a face, or lets it go. */
  pick(id: string): void {
    const picked = this.store.selected() === id ? null : id;
    this.store.select(picked);
    // On a phone the keyboard would cover what else can be done.
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    // From a frame, too: what can be done with the face is in its row.
    if (picked) this.lead(id, { field: !touch });
  }

  drawn(box: Box): void {
    // Ended meanwhile: the layer hears of the release until it is gone.
    if (!this.store.drawing()) return;
    this.store.drawn(box);
    this.lead(DRAFT, { field: true });
  }

  /** Names a face, or the frame just drawn. */
  async name(id: string, who: Who): Promise<void> {
    const box = this.store.draft();
    const said = await this.tell(
      id === DRAFT && box ? this.store.mark(box, who) : this.store.name(id, who),
      'named',
    );
    if (this.shown(said)) this.lead(said.faceId, { after: id });
  }

  confirm(id: string): Promise<void> {
    const { person } = this.store.faces().find((face) => face.id === id)!;
    return this.name(id, { personId: person!.id });
  }

  /** The name comes off first; then the right one is asked for. */
  async refuse(id: string): Promise<void> {
    const said = await this.tell(this.store.refuse(id), 'refused');
    if (this.shown(said) && this.store.selected() === id) {
      this.lead(id, { field: true, after: id });
    }
  }

  async remove(id: string): Promise<void> {
    if (id === DRAFT) {
      this.leaveOff();
      return;
    }
    const ids = this.store.faces().map((face) => face.id);
    const at = ids.indexOf(id);
    const next = ids[at + 1] ?? ids[at - 1] ?? null;
    const said = await this.tell(this.store.remove(id), 'deleted');
    if (this.shown(said)) this.lead(next, { after: id });
  }

  async useOnCard(id: string): Promise<void> {
    const photo = this.store.assetId();
    try {
      await this.store.useOnCard(id);
      this.say('used');
    } catch {
      this.say('failed');
    }
    if (this.store.assetId() === photo) this.lead(id, { after: id });
  }

  /** Ends drawing, drops a frame or leaves the name field. False: there was none of them. */
  leaveOff(): boolean {
    const id = this.store.selected();
    if (!this.store.cancel()) return false;
    this.lead(id);
    return true;
  }

  /** The answer was taken, and its photo is still the one shown. */
  private shown(said: Said | null): said is Said {
    return said !== null && said.assetId === this.store.assetId();
  }

  /**
   * Leads the focus to a face's row or name field. `after`: the face an answer was about, which
   * may come late; the focus follows only from there, and never from a mark being made.
   */
  private lead(id: string | null, { field = false, after }: Lead = {}): void {
    if (this.page.destroyed) return;
    afterNextRender(
      () => {
        const list = this.list();
        if (after && (this.store.engaged() || !list?.hasFocus(after))) return;
        if (field && this.store.asked()?.id === id) list?.focusField();
        else list?.focusRow(id);
      },
      { injector: this.injector },
    );
  }

  /** Says what came of an answer. Null: nothing was changed. */
  private async tell(
    saying: Promise<Said | null>,
    what: 'named' | 'refused' | 'deleted',
  ): Promise<Said | null> {
    try {
      const said = await saying;
      if (said)
        this.offer(said, this.text(what, { name: said.person?.name }), 'gallery.trash.undo');
      return said;
    } catch (error) {
      this.say(codeOf(error) === 'FACES_GONE' ? 'gone' : 'failed');
      return null;
    }
  }

  private async undo(said: Said): Promise<void> {
    try {
      await this.store.undo(said);
    } catch (error) {
      // Too late is for good; anything else may pass.
      if (codeOf(error) === 'NOT_FOUND') this.say('undoFailed');
      else this.offer(said, this.text('undoFailed'), 'gallery.retry');
    }
  }

  private offer(said: Said, message: string, action: string): void {
    this.snackBar
      .open(message, this.transloco.translate(action), { duration: SNACK_MS })
      .onAction()
      .subscribe(() => void this.undo(said));
  }

  private say(what: string): void {
    this.snackBar.open(this.text(what), undefined, { duration: SNACK_MS });
  }

  private text(what: string, params?: object): string {
    return this.transloco.translate(`gallery.viewer.people.${what}`, params);
  }
}
