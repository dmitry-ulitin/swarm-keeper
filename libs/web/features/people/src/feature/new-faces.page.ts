import { BreakpointObserver } from '@angular/cdk/layout';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AuthService } from '@swarm-keeper/web-core';
import { type PickedPerson, loadNearEnd } from '@swarm-keeper/web-ui';
import { firstValueFrom, map } from 'rxjs';
import {
  type FaceAnswer,
  type FaceRow as Row,
  NewFacesStore,
  codeOf,
  errorKey,
} from '../data-access';
import { FacePhotoDialog, type FacePhotoData, FaceRow, type FaceView } from '../ui';
import { keepFresh } from './keep-fresh';

/**
 * Keys that are not written out in the template, listed for transloco-keys-manager:
 * t(people.faces.confirm, people.faces.nameSection, people.faces.isThis, people.faces.who, people.faces.named, people.faces.refused, people.faces.deleted, people.faces.undo, people.faces.undoFailed, people.faces.gone, people.faces.lost, people.faces.moreFailed, people.faces.tryAgain)
 */

const UNDO_MS = 8000;
const SAY_MS = 6000;

/**
 * `/people/faces`: the groups of faces nobody has answered about. An answer takes its row away and
 * leads to the next one, so that many are sorted out one after another from the keyboard; every
 * answer can be undone. With `?person=` only the faces suggested to be that person.
 */
@Component({
  selector: 'sk-new-faces-page',
  imports: [FaceRow, MatButtonModule, MatIconModule, NgTemplateOutlet, RouterLink, TranslocoPipe],
  templateUrl: './new-faces.page.html',
  styleUrl: './new-faces.page.scss',
  // The store lives and dies with the page: a later visit starts with what is left then.
  providers: [NewFacesStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewFacesPage {
  /** `?person=`: opened from somebody's card. */
  readonly person = input<string>();

  protected readonly store = inject(NewFacesStore);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly end = viewChild<ElementRef<HTMLElement>>('end');
  private readonly rareEnd = viewChild<ElementRef<HTMLElement>>('rareEnd');
  private readonly rows = viewChildren(FaceRow);
  private readonly hosts = viewChildren<FaceRow, ElementRef<HTMLElement>>(FaceRow, {
    read: ElementRef,
  });

  protected readonly canDelete = computed(() => this.auth.permissions().includes('face:delete'));
  /** On a phone five in a line, as large as they get. */
  protected readonly places = toSignal(
    inject(BreakpointObserver)
      .observe('(max-width: 37.5em)')
      .pipe(map(({ matches }) => (matches ? 5 : 6))),
    { initialValue: 6 },
  );
  protected readonly sections = computed(() => {
    const of = (section: Row['section']) =>
      this.store.groups().filter((row) => row.section === section);
    return [
      { name: 'confirm', title: 'people.faces.confirm', rows: of('confirm') },
      { name: 'name', title: 'people.faces.nameSection', rows: of('name') },
    ].filter(({ rows }) => rows.length > 0);
  });
  /**
   * Nothing on the page, and nothing more to come but by itself. From a card the count can fall
   * below zero: a row refused stays to be named, while a list read anew no longer counts it.
   */
  protected readonly none = computed(
    () =>
      this.store.groups().length === 0 &&
      this.store.next() === null &&
      this.store.total() <= 0 &&
      this.store.status() === 'ready',
  );
  protected readonly failed = computed(
    () => this.store.status() === 'error' && this.store.next() === null,
  );
  protected readonly showRare = computed(
    () => !this.person() && (this.store.rareTotal() > 0 || this.store.rare().length > 0),
  );
  /** As they stand on the page. */
  private readonly order = computed(() => [
    ...this.store.groups(),
    ...(this.store.rareOpen() ? this.store.rare() : []),
  ]);

  private readonly fresh = keepFresh({
    waiting: () => this.store.waiting() > 0 || this.store.lost(),
    quiet: () => !this.rows().some((row) => row.typing()) && this.dialog.openDialogs.length === 0,
    ask: (calm) => this.refresh(calm),
  });

  constructor() {
    effect(() => {
      const person = this.person();
      untracked(() => void this.open(person));
    });
    loadNearEnd({
      sentinel: this.end,
      items: this.store.groups,
      loadMore: () => this.store.more(),
    });
    loadNearEnd({
      sentinel: this.rareEnd,
      items: this.store.rare,
      loadMore: () => this.store.moreRare(),
    });
  }

  protected async open(person = this.person()): Promise<void> {
    await this.store.load(person ?? null);
    // Also when no photo waits: an answer given just before, here or elsewhere, is still at work.
    if (this.store.status() !== 'error') this.fresh.soon();
  }

  protected confirm(row: Row): Promise<void> {
    return this.answer(row, () => this.store.confirm(row.key));
  }

  protected name(row: Row, who: PickedPerson): Promise<void> {
    return this.answer(row, () => this.store.name(row.key, who), true);
  }

  protected remove(row: Row): Promise<void> {
    return this.answer(row, () => this.store.remove(row.key));
  }

  protected async refuse(row: Row): Promise<void> {
    const next = this.after(row);
    const said = this.store.refuse(row.key);
    this.goTo(row.id);
    await this.tell(row, said, ({ person }) => ['people.faces.refused', { name: person?.name }]);
    this.leave(row, next);
  }

  /** The row that follows. */
  private after(row: Row): number | null {
    const order = this.order();
    return order[order.findIndex(({ id }) => id === row.id) + 1]?.id ?? null;
  }

  /** A row that went by itself, with the focus in it, leads on as an answered one does. */
  private leave(row: Row, next: number | null): void {
    if (this.inUse() === row.id && !this.order().some(({ id }) => id === row.id)) this.goTo(next);
  }

  /** Sends an answer and goes on to the next row without waiting for it. */
  private async answer(row: Row, send: () => Promise<FaceAnswer>, typed = false): Promise<void> {
    const next = this.after(row);
    const said = send();
    this.goTo(next, typed);
    await this.tell(row, said, ({ person, count }) =>
      person
        ? ['people.faces.named', { name: person.name, count }]
        : ['people.faces.deleted', { count }],
    );
  }

  /** Says what came of an answer, and offers to take it back. */
  private async tell(
    row: Row,
    said: Promise<FaceAnswer>,
    text: (answer: FaceAnswer) => [string, object],
  ): Promise<void> {
    try {
      const answer = await said;
      const [key, params] = text(answer);
      this.snackBar
        .open(this.text(key, params), this.text('people.faces.undo'), {
          duration: UNDO_MS,
        })
        .onAction()
        .subscribe(() => void this.undo(answer.actionId));
    } catch (error) {
      this.say(codeOf(error) === 'FACES_GONE' ? this.goneKey(row) : errorKey(error));
    }
    this.fresh.soon();
  }

  private async undo(actionId: string): Promise<void> {
    let row: number | null;
    try {
      row = await this.store.undo(actionId);
    } catch (error) {
      // Too late is for good; anything else may pass.
      if (codeOf(error) === 'NOT_FOUND') this.say('people.faces.undoFailed');
      else {
        this.snackBar
          .open(this.text('people.faces.undoFailed'), this.text('people.faces.tryAgain'), {
            duration: UNDO_MS,
          })
          .onAction()
          .subscribe(() => void this.undo(actionId));
      }
      this.fresh.soon();
      return;
    }
    this.goTo(row);
    this.fresh.soon();
  }

  protected async more(row: Row): Promise<void> {
    const next = this.after(row);
    try {
      await this.store.expand(row.key);
    } catch (error) {
      // An open row says so itself, where the faces end.
      if (codeOf(error) === 'NOT_FOUND') {
        this.say(this.goneKey(row));
        this.leave(row, next);
      } else if (!row.open) this.say('people.faces.moreFailed');
    }
  }

  protected async show(row: Row, face: FaceView): Promise<void> {
    const title = row.person
      ? this.text('people.faces.isThis', { name: row.person.name })
      : this.text('people.faces.who');
    const ref = this.dialog.open<FacePhotoDialog, FacePhotoData>(FacePhotoDialog, {
      data: { face, title },
      maxWidth: '90vw',
      restoreFocus: false,
    });
    await firstValueFrom(ref.afterClosed());
    this.rowOf(row.id)?.focusFace(face.id);
  }

  /** Focuses what to answer with in a row, or without one the heading, once it is there. */
  private goTo(id: number | null, typed = false): void {
    // An answer may be taken back from the next page.
    if (this.destroyRef.destroyed) return;
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    afterNextRender(
      () => {
        const row = id === null ? undefined : this.rowOf(id);
        if (row) row.focus({ field: typed || !touch });
        else this.heading().nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  /** The row with the focus. */
  private inUse(): number | null {
    const at = this.hosts().findIndex(({ nativeElement: el }) =>
      el.contains(document.activeElement),
    );
    return at < 0 ? null : (this.rows()[at]!.row() as Row).id;
  }

  /** Lets in what is new, if nobody minds, and keeps the row in use where it is on the screen. */
  private async refresh(calm: () => boolean): Promise<boolean> {
    const before = this.order();
    const taken = await this.store.refresh({ calm, row: () => this.inUse() });
    if (taken && this.order() !== before) this.hold();
    return taken;
  }

  /** The rows have changed, but not on the page yet: what is looked at will not move. */
  private hold(): void {
    if (this.destroyRef.destroyed) return;
    const inUse = this.hosts().find(({ nativeElement: el }) => el.contains(document.activeElement));
    const edge = document.documentElement.clientHeight / 2;
    const held =
      inUse ??
      this.hosts().find(({ nativeElement: el }) => el.getBoundingClientRect().bottom >= edge);
    if (!held) return;
    const { nativeElement: row } = held;
    const { top } = row.getBoundingClientRect();
    const root = document.documentElement;
    root.style.setProperty('overflow-anchor', 'none');
    afterNextRender(
      () => {
        if (row.isConnected) {
          window.scrollBy({ top: row.getBoundingClientRect().top - top, behavior: 'instant' });
        }
        requestAnimationFrame(() => root.style.removeProperty('overflow-anchor'));
      },
      { injector: this.injector },
    );
  }

  private rowOf(id: number): FaceRow | undefined {
    return this.rows().find((row) => (row.row() as Row).id === id);
  }

  /** Of a row the server had dropped already nobody can tell who answered, if anybody did. */
  private goneKey(row: Row): string {
    return row.lost ? 'people.faces.lost' : 'people.faces.gone';
  }

  private text(key: string, params?: object): string {
    return this.transloco.translate(key, params);
  }

  private say(key: string): void {
    this.snackBar.open(this.text(key), undefined, { duration: SAY_MS });
  }
}
