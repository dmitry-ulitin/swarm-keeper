import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { pictureUrl } from '@swarm-keeper/web-ui';
import {
  type Bounds,
  MAP_ENGINE,
  MAP_FILE,
  type MapCircle,
  type MapEngine,
  type MapFailure,
  type MapSpot,
  type MapView,
} from './map-engine';
import { MAP_COLORS, type MapColor, type MapStyle, mapStyle } from './map-style';

/** A press that has gone farther than this, in px, was a drag of the map. */
const DRAG_PX = 5;
/** Digits of a degree: a tenth of a meter. */
const DIGITS = 6;
/** Circles of this many are larger. */
const MANY = 100;

/** There may be two on a page: over the map of photos a dialog has its own. */
let count = 0;

const rounded = (degrees: number): number => Number(degrees.toFixed(DIGITS));
/** Within 180 degrees, whatever turn around the world the map is on. */
const wrapped = (longitude: number): number => ((((longitude + 180) % 360) + 360) % 360) - 180;

/**
 * The map with a circle for the photos and videos near each other. The circles are our own
 * buttons, the largest first for the keyboard; the engine draws the world and moves them along.
 * It fills its box. What is in `start` counts once.
 */
@Component({
  selector: 'sk-map-canvas',
  imports: [MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './map-canvas.html',
  styleUrl: './map-canvas.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapCanvas {
  readonly circles = input.required<readonly MapCircle[]>();
  /** The places of the circles that are open. */
  readonly marked = input<readonly string[]>([]);
  readonly start = input.required<MapView | Bounds>();
  readonly lang = input.required<'en' | 'ru'>();
  /** Marked on the map, for the eye only. */
  readonly point = input<MapSpot | null>(null);
  /** What the map is called, translated; unless given, the map of photos. */
  readonly label = input<string>();
  /** Where the map is, once it is there and whenever it has come to rest. */
  readonly moved = output<{ view: MapView; area: Bounds }>();
  readonly picked = output<MapCircle>();
  /** Where the map was pressed, beside the circles. */
  readonly pressed = output<MapSpot>();
  readonly failed = output<MapFailure>();

  private readonly open = inject(MAP_ENGINE);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private readonly layer = viewChild.required<ElementRef<HTMLElement>>('layer');
  private readonly mark = viewChild<ElementRef<HTMLElement>>('mark');
  private readonly buttons = viewChildren<ElementRef<HTMLElement>>('button');
  private readonly engine = signal<MapEngine | null>(null);
  private readonly area = signal<Bounds | null>(null);
  /** Another theme needs other colors. */
  private readonly theme = signal(0);
  private gone = false;
  private told = false;
  private readonly pins = new Map<HTMLElement, { circle: MapCircle; letGo: () => void }>();
  /** The circle that had the focus before the circles changed. */
  private held: string | null = null;

  /** The engine's canvas goes by the name of the box. */
  protected readonly id = `sk-map-${count++}`;
  /** Where a press on a circle began. */
  protected down: { clientX: number; clientY: number } | null = null;
  /** Previews that did not load. */
  protected readonly broken = signal<ReadonlySet<string>>(new Set());
  protected readonly numbers = computed(() => new Intl.NumberFormat(this.lang()));
  /** Names, the same in every language. */
  protected readonly credits = [
    { name: '© OpenStreetMap', href: 'https://www.openstreetmap.org/copyright' },
    { name: 'Protomaps', href: 'https://protomaps.com' },
    { name: 'GeoNames', href: 'https://www.geonames.org' },
  ];

  constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => {
      this.gone = true;
      this.engine()?.destroy();
    });
    if (typeof matchMedia === 'function') {
      const dark = matchMedia('(prefers-color-scheme: dark)');
      const change = () => this.theme.update((n) => n + 1);
      dark.addEventListener('change', change);
      destroyRef.onDestroy(() => dark.removeEventListener('change', change));
    }
    afterNextRender(() => void this.load());

    let styled: { lang: string; theme: number } | null = null;
    effect(() => {
      const [engine, lang, theme] = [this.engine(), this.lang(), this.theme()];
      if (!engine) return;
      const before = styled;
      styled = { lang, theme };
      if (!before || (before.lang === lang && before.theme === theme)) return;
      untracked(() => engine.restyle(this.style()));
    });
    // Runs before the template does.
    effect(() => {
      this.circles();
      const focused = document.activeElement;
      this.held = this.layer().nativeElement.contains(focused)
        ? ((focused as HTMLElement).dataset['place'] ?? null)
        : null;
    });
    afterRenderEffect(() => {
      const engine = this.engine();
      const buttons = this.buttons().map(({ nativeElement }) => nativeElement);
      const circles = this.circles();
      if (engine) this.pinAll(engine, buttons, circles);
      this.keepFocus(buttons);
    });
    afterRenderEffect((onCleanup) => {
      const [engine, mark, point] = [this.engine(), this.mark(), this.point()];
      if (!engine || !mark || !point) return;
      onCleanup(engine.pin(mark.nativeElement, point.latitude, point.longitude));
    });
  }

  go(to: MapView | Bounds): void {
    this.engine()?.go(to);
  }

  protected many({ count }: MapCircle): boolean {
    return count >= MANY;
  }

  /** Puts the keyboard on a circle, or on the map when it is not there. */
  focus(place: string | undefined): void {
    const circle = this.buttons().find(
      ({ nativeElement }) => nativeElement.dataset['place'] === place,
    );
    (circle?.nativeElement ?? this.host().nativeElement.querySelector('canvas'))?.focus({
      preventScroll: true,
    });
  }

  protected zoom(by: number): void {
    const engine = this.engine();
    if (!engine) return;
    const view = engine.view();
    engine.go({ ...view, zoom: view.zoom + by });
  }

  protected press(circle: MapCircle, { clientX, clientY, detail }: MouseEvent): void {
    const from = this.down;
    this.down = null;
    // The keyboard has no `detail`. The circle goes along with a drag, which ends on it as a press.
    const dragged =
      detail > 0 && from && Math.hypot(clientX - from.clientX, clientY - from.clientY) > DRAG_PX;
    if (!dragged) this.picked.emit(circle);
  }

  protected picture({ assetId, pictureVersion }: MapCircle): string | null {
    return assetId && pictureUrl(assetId, 'thumb', pictureVersion, 256);
  }

  protected missing(src: string): void {
    this.broken.update((known) => new Set([...known, src]));
  }

  /** Circles are there for half a screen more on every side, where the focus must not go. */
  protected onScreen({ latitude, longitude }: MapCircle): boolean {
    const area = this.area();
    if (!area) return true;
    const { west, south, east, north } = area;
    const around = longitude - 360 * Math.floor((longitude - west) / 360);
    return latitude >= south && latitude <= north && around <= (east < west ? east + 360 : east);
  }

  private async load(): Promise<void> {
    const engine = await this.open(this.host().nativeElement, this.start(), this.style(), {
      moved: () => this.tell(),
      pressed: ({ latitude, longitude }) => {
        const at = { latitude: rounded(latitude), longitude: rounded(wrapped(longitude)) };
        this.pressed.emit(at);
      },
      failed: (why) => this.fail(why),
    }).catch(() => null);
    if (this.gone) engine?.destroy();
    else if (engine) {
      engine.cover(this.layer().nativeElement);
      this.host().nativeElement.querySelector('canvas')?.setAttribute('aria-labelledby', this.id);
      this.engine.set(engine);
      this.tell();
    } else if (!this.told) this.fail('read');
  }

  private fail(why: MapFailure): void {
    if (this.gone) return;
    this.told = true;
    this.failed.emit(why);
  }

  private tell(): void {
    const engine = this.engine();
    if (!engine || this.gone) return;
    const area = engine.area();
    this.area.set(area);
    this.moved.emit({ view: engine.view(), area });
  }

  private pinAll(
    engine: MapEngine,
    buttons: readonly HTMLElement[],
    circles: readonly MapCircle[],
  ): void {
    const byPlace = new Map(circles.map((circle) => [circle.place, circle]));
    const left = new Set(buttons);
    for (const [button, { letGo }] of this.pins) {
      if (left.has(button)) continue;
      letGo();
      this.pins.delete(button);
    }
    for (const button of buttons) {
      const circle = byPlace.get(button.dataset['place']!);
      const before = this.pins.get(button);
      if (!circle) continue;
      const { latitude, longitude } = circle;
      if (before?.circle.latitude === latitude && before.circle.longitude === longitude) continue;
      before?.letGo();
      this.pins.set(button, { circle, letGo: engine.pin(button, latitude, longitude) });
    }
  }

  /** The browser drops the focus of a circle that changes its turn, or goes: the map has it then. */
  private keepFocus(buttons: readonly HTMLElement[]): void {
    const held = this.held;
    this.held = null;
    if (held === null || document.activeElement !== document.body) return;
    const again = buttons.find((button) => button.dataset['place'] === held);
    (again ?? this.host().nativeElement.querySelector('canvas'))?.focus({ preventScroll: true });
  }

  private style(): MapStyle {
    const probe = document.createElement('span');
    this.host().nativeElement.after(probe);
    const colors = Object.fromEntries(
      MAP_COLORS.map((name) => {
        // As computed: the map does not know light-dark().
        probe.style.color = `var(--map-${name})`;
        return [name, getComputedStyle(probe).color];
      }),
    ) as Record<MapColor, string>;
    probe.style.fontSize = 'var(--fa-fs-label)';
    const { fontFamily, fontSize } = getComputedStyle(probe);
    probe.remove();
    return mapStyle(colors, this.lang(), fontFamily, MAP_FILE, parseFloat(fontSize) || undefined);
  }
}
