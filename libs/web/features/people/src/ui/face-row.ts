import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import {
  PersonPick,
  type PickPerson,
  type PickedPerson,
  faceUrl,
  loadNearEnd,
} from '@swarm-keeper/web-ui';

/** A face and its place on the photo, in fractions of its sides. */
export interface FaceView {
  id: string;
  assetId: string;
  /** Changes with the photo's picture. */
  pictureVersion: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a row shows; the store's row fits it. */
export interface FaceRowView {
  person: { id: string; name: string } | null;
  count: number;
  faces: readonly FaceView[];
  /** Taken out of the group. */
  out: ReadonlySet<string>;
  open: boolean;
  /** Not null: more faces are to be loaded. */
  next: string | null;
  reading: 'idle' | 'loading' | 'error';
  /** The name to begin with. */
  typed: string;
}

/**
 * Faces that look alike, and what to say of them: Yes or No to a suggestion, a name or Delete for
 * nameless ones. Pressing a face takes it out. The faces are one tab stop, arrows move between
 * them. A key held down or the second press of a double one answers nothing: the next row is
 * under it by then.
 */
@Component({
  selector: 'sk-face-row',
  imports: [MatButtonModule, MatIconModule, PersonPick, TranslocoPipe],
  templateUrl: './face-row.html',
  styleUrl: './face-row.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.open]': 'row().open', '(keydown)': 'held($event)' },
})
export class FaceRow {
  protected readonly faceUrl = faceUrl;
  readonly row = input.required<FaceRowView>();
  readonly people = input.required<readonly PickPerson[]>();
  readonly canDelete = input(false);
  /** Places for faces in a folded row, the one for the rest among them. */
  readonly places = input(6);

  /** A face was pressed. */
  readonly toggled = output<string>();
  /** Show all faces, or the next of them. */
  readonly more = output<void>();
  readonly folded = output<void>();
  readonly confirmed = output<void>();
  readonly refused = output<void>();
  readonly named = output<PickedPerson>();
  readonly removed = output<void>();
  /** Where was this face found? */
  readonly photo = output<FaceView>();

  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly pick = viewChild(PersonPick);
  private readonly question = viewChild.required<ElementRef<HTMLElement>>('asked');
  private readonly yes = viewChild('yes', { read: ElementRef<HTMLElement> });

  protected readonly shown = computed(() => {
    const { faces, open, count } = this.row();
    if (open || count <= this.places()) return open ? faces : faces.slice(0, this.places());
    return faces.slice(0, this.places() - 1);
  });
  protected readonly rest = computed(() => this.row().count - this.shown().length);
  protected readonly left = computed(() => Math.max(this.row().count - this.row().out.size, 0));

  /** The face that Tab goes to. */
  protected readonly current = signal<string | null>(null);
  protected readonly stop = computed(() => {
    const id = this.current();
    return this.shown().some((face) => face.id === id) ? id : (this.shown()[0]?.id ?? null);
  });

  protected readonly typed = computed(() => this.row().typed);
  /** A name is being typed. */
  readonly typing = linkedSignal(() => this.typed() !== '');
  /** Somebody is being looked for: a list drawn anew would lose the highlighted one. */
  private readonly picking = signal(false);
  protected readonly offered = linkedSignal<
    { people: readonly PickPerson[]; picking: boolean },
    readonly PickPerson[]
  >({
    source: () => ({ people: this.people(), picking: this.picking() }),
    computation: ({ people, picking }, before) => (picking && before ? before.value : people),
  });

  private readonly end = viewChild<ElementRef<HTMLElement>>('end');
  private readonly restButton = viewChild<ElementRef<HTMLElement>>('restButton');
  /** How many faces were shown when the rest was asked for. */
  private opening: number | null = null;

  constructor() {
    loadNearEnd({
      sentinel: this.end,
      items: computed(() => this.row().faces),
      loadMore: () => this.more.emit(),
    });
    effect(() => {
      if (!this.row().open || this.opening === null) return;
      const at = this.opening;
      this.opening = null;
      afterNextRender(
        () => {
          const face = this.shown()[at] ?? this.shown()[0];
          if (face) this.focusFace(face.id);
        },
        { injector: this.injector },
      );
    });
  }

  /**
   * The first thing to answer with. On a touch screen that is the question, unless a name is
   * expected: a field would bring up the keyboard over the faces.
   */
  focus(o: { field: boolean }): void {
    const yes = this.yes()?.nativeElement;
    if (yes && !(yes as HTMLButtonElement).disabled) yes.focus();
    else if (o.field && this.pick()) this.pick()!.focus();
    else this.question().nativeElement.focus();
  }

  focusFace(id: string): void {
    this.host.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
  }

  protected answer(event: MouseEvent, to: { emit: () => void }): void {
    if (event.detail <= 1) to.emit();
  }

  /** The button beside the field does what Enter does; with nothing typed it leads there. */
  protected submit(event: MouseEvent): void {
    if (event.detail > 1) return;
    if (this.typing()) this.pick()?.submit();
    else this.pick()?.focus();
  }

  protected onPicked(who: PickedPerson): void {
    if (this.left() > 0) this.named.emit(who);
  }

  protected held(event: KeyboardEvent): void {
    const onButton = event.target instanceof HTMLButtonElement;
    if (event.repeat && onButton && ['Enter', ' '].includes(event.key)) event.preventDefault();
  }

  protected onTyped(event: Event): void {
    this.typing.set((event.target as HTMLInputElement).value.trim() !== '');
    this.picking.set(true);
  }

  protected onPickKey(event: KeyboardEvent): void {
    if (event.key.startsWith('Arrow')) this.picking.set(true);
  }

  protected onPickLeft(): void {
    this.picking.set(false);
  }

  /** Shows all the faces, and goes on to the first new one: the button is not there any more. */
  protected expand(): void {
    this.opening = this.shown().length;
    this.more.emit();
  }

  protected fold(): void {
    this.folded.emit();
    afterNextRender(
      () => {
        this.host.scrollIntoView({ block: 'nearest' });
        this.restButton()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  /** The arrows of a grid: Up and Down keep to the column. */
  protected move(event: KeyboardEvent): void {
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-face]')?.dataset['face'];
    if (!id || !event.key.startsWith('Arrow') || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const cells = [...this.host.querySelectorAll<HTMLElement>('[data-face]')];
    const at = cells.findIndex((cell) => cell.dataset['face'] === id);
    const top = cells[0]!.offsetTop;
    const next = cells.findIndex((cell) => cell.offsetTop !== top);
    const columns = next < 0 ? cells.length : next;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    const to = cells[at + (by ?? 0)];
    if (to) this.focusFace(to.dataset['face']!);
  }
}
