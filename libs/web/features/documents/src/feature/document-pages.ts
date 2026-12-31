import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { TranslocoPipe } from '@jsverse/transloco';
import { PictureTurns } from '@swarm-keeper/web-core';
import { pictureUrl } from '@swarm-keeper/web-ui';
import type { DocumentDetail, DocumentPageItem } from '../data-access';
import { turnedTo } from './turned';

/** The pictures on the screen at first; the rest are loaded when they come near it. */
const AT_ONCE = 2;

/**
 * The pages of a document one under another, each with its number and a menu: turn, move up or down,
 * download the uploaded file, take out. Turning is done here; the rest is the document page's.
 */
@Component({
  selector: 'sk-document-pages',
  imports: [MatButtonModule, MatIconModule, MatMenuModule, TranslocoPipe],
  templateUrl: './document-pages.html',
  styleUrl: './document-pages.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentPages {
  readonly doc = input.required<DocumentDetail>();
  /** A change is on its way: the actions wait for it. */
  readonly busy = input(false);
  /** One place up (-1) or down (1). */
  readonly move = output<{ id: string; by: -1 | 1 }>();
  readonly takeOut = output<string>();

  private readonly turns = inject(PictureTurns);

  protected readonly pages = computed(() => {
    const { pages, canEdit, canArrange } = this.doc();
    return (pages ?? []).map((page, index, all) => {
      const { id, edits, pictureVersion } = page;
      return {
        ...{ id, page, number: page.number, width: edits.width, height: edits.height },
        preview: pictureUrl(id, 'preview', pictureVersion),
        original: `/api/v1/assets/${id}/original`,
        // A picture just turned is loaded already: decoded in step, it comes without a blink.
        decoding: pictureVersion ? 'sync' : 'async',
        loading: index < AT_ONCE ? 'eager' : 'lazy',
        turned: turnedTo(this.turns.angle(id), edits),
        canTurn: canEdit,
        canUp: canArrange && index > 0,
        canDown: canArrange && index < all.length - 1,
        canTakeOut: canArrange,
      };
    });
  });

  constructor() {
    // A turn asked for earlier, or by somebody else.
    effect(() => {
      const pages = this.doc().pages ?? [];
      untracked(() => pages.forEach(({ id, edits }) => this.turns.follow(id, edits)));
    });
    // The turn of a page that is left is not lost.
    inject(DestroyRef).onDestroy(() => {
      for (const { id } of this.doc().pages ?? []) this.turns.flush(id);
    });
  }

  /** 90° clockwise, for everyone who sees the document. */
  protected turn({ id, edits }: DocumentPageItem): void {
    this.turns.press(id, edits);
  }
}
