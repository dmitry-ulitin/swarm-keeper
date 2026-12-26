import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChildren,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import {
  type Fractions,
  type Place,
  type Point,
  boxOf,
  crowded,
  fitPicture,
  placeOf,
} from './face-geometry';

/** A face as a frame shows it; the API's `PhotoFace` fits it. */
export interface FrameFace extends Fractions {
  id: string;
  /** Dashed unless named: a suggestion, or nobody knows who it is. */
  state: 'named' | 'suggested' | 'open';
  person: { name: string } | null;
}

/**
 * Frames with names over the photo. It covers the stage, works out where the fitted picture lies in
 * it, and while `drawing` takes a new frame from the pointer.
 */
@Component({
  selector: 'sk-face-frames',
  imports: [TranslocoPipe],
  templateUrl: './face-frames.html',
  styleUrl: './face-frames.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.drawing]': 'drawing()' },
})
export class FaceFrames {
  /** Left to right. */
  readonly faces = input.required<readonly FrameFace[]>();
  readonly selected = input<string | null>(null);
  /** The picture's own size: only its proportions matter. */
  readonly width = input.required<number>();
  readonly height = input.required<number>();
  readonly drawing = input(false);
  readonly picked = output<string>();
  readonly drawn = output<Fractions>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly stage = signal({ width: 0, height: 0 });
  private readonly picture = computed(() =>
    fitPicture(this.stage(), { width: this.width(), height: this.height() }),
  );
  protected readonly frames = computed(() =>
    this.faces().map((face) => ({ ...face, place: placeOf(face, this.picture()) })),
  );

  private readonly buttons = viewChildren<ElementRef<HTMLElement>>('frame');
  /** Labels that find no room of their own. */
  protected readonly quiet = signal<ReadonlySet<string>>(new Set());

  /** The drag under way: the pointer that began it, where, and where it is now. */
  private readonly drag = signal<{ pointer: number; from: Point; to: Point } | null>(null);
  protected readonly rubber = computed<Place | null>(() => {
    const drag = this.drag();
    if (!drag || !this.drawing()) return null;
    const box = boxOf(drag.from, drag.to, this.picture());
    return box && placeOf(box, this.picture());
  });

  constructor() {
    effect((onCleanup) => {
      if (typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(([entry]) => {
        const { width, height } = entry!.contentRect;
        this.stage.set({ width, height });
      });
      resize.observe(this.host.nativeElement);
      onCleanup(() => resize.disconnect());
    });
    afterRenderEffect({
      read: () => {
        const [frames, selected] = [this.frames(), this.selected()];
        const labelled = this.buttons().map(({ nativeElement: frame }, i) => {
          const { id, state } = frames[i]!;
          const rank = id === selected ? 0 : { named: 1, suggested: 2, open: 3 }[state];
          const label = frame.querySelector('.label')!.getBoundingClientRect();
          return { id, rank, frame: frame.getBoundingClientRect(), label };
        });
        this.quiet.set(crowded(labelled));
      },
    });
  }

  /** A label stands under its frame, moved as far as it takes to stay in the stage. */
  protected room({ left, top, width, height }: Place) {
    const center = left + width / 2;
    return {
      '--before': `${center}px`,
      '--after': `${this.stage().width - center}px`,
      '--below': `${this.stage().height - top - height}px`,
    };
  }

  protected press(event: PointerEvent): void {
    // No click is made up from a touch, and the focus stays: it is for the name field to take.
    event.preventDefault();
    if (event.button !== 0 || this.drag()) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    const from = this.at(event);
    this.drag.set({ pointer: event.pointerId, from, to: from });
  }

  protected move(event: PointerEvent): void {
    const drag = this.drag();
    if (drag?.pointer === event.pointerId) this.drag.set({ ...drag, to: this.at(event) });
  }

  protected release(event: PointerEvent): void {
    const drag = this.drag();
    if (drag?.pointer !== event.pointerId) return;
    this.drag.set(null);
    const box = boxOf(drag.from, this.at(event), this.picture());
    if (box) this.drawn.emit(box);
  }

  protected drop(event: PointerEvent): void {
    if (this.drag()?.pointer === event.pointerId) this.drag.set(null);
  }

  private at(event: PointerEvent): Point {
    const { left, top } = this.host.nativeElement.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  }
}
