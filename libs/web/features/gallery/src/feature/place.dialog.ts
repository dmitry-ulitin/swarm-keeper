import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {
  MatAutocompleteModule,
  type MatAutocompleteSelectedEvent,
} from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService } from '@swarm-keeper/web-core';
import {
  type NamedSpot,
  type PlacePoint,
  type PlaceSuggestion,
  PlacesApi,
  type Town,
  placeLine,
} from '../data-access';
import { MapCanvas, type MapFailure, type MapSpot, type MapView } from '../ui';

export interface PlaceDialogData {
  /** How many photos it is about. */
  count: number;
  /** Where the one photo is now. */
  now: NamedSpot | null;
  /** How many of them have a place; null: nobody could say. */
  placed: number | null;
  /** How many have one given by hand. */
  byHand: number;
  /** Where photos of the same day were taken, the nearest in time first. */
  suggestions: readonly PlaceSuggestion[];
}

/** What to do with the photos; `place: null` takes back what was given by hand. */
export type PlaceDialogResult = { place: PlacePoint | null; onlyMissing: boolean } | undefined;

/** Towns are asked for when one has stopped typing for so long. */
const TYPING_MS = 200;
/** A town and what is around it. */
const TOWN_ZOOM = 10;
/** What the server can look for: a word of two letters or digits (its `searchWords`). */
const A_WORD = /[\p{L}\p{N}]{2}/u;
const WORLD: MapView = { zoom: 1, latitude: 30, longitude: 15 };

const around = ({ latitude, longitude }: PlacePoint): MapView => ({
  ...{ zoom: TOWN_ZOOM, latitude, longitude },
});

/**
 * The place of one photo or of a selection: from a photo of the same day, by a town's name or by
 * a press on the map, whichever came last. Nothing changes until Save.
 */
@Component({
  selector: 'sk-place-dialog',
  imports: [
    MapCanvas,
    MatAutocompleteModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatRadioModule,
    TranslocoPipe,
  ],
  templateUrl: './place.dialog.html',
  styleUrl: './place.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlaceDialog {
  protected readonly data = inject<PlaceDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<PlaceDialog, PlaceDialogResult>>(MatDialogRef);
  private readonly api = inject(PlacesApi);
  protected readonly lang = inject(AppearanceService).lang;
  private readonly canvas = viewChild(MapCanvas);

  /** What the photos will get. Without names: the server is being asked for them. */
  protected readonly chosen = signal<(MapSpot & Partial<NamedSpot>) | null>(null);
  protected readonly point = computed(() => this.chosen() ?? this.data.now);
  /** What the point is called; empty until that is known. */
  protected readonly called = computed(() => {
    const point = this.point();
    return point && isNamed(point) ? placeLine(point, this.lang()) : '';
  });
  /** Some of the photos may have a place that others do not. */
  protected readonly mixed =
    this.data.count > 1 && this.data.placed !== 0 && this.data.placed !== this.data.count;
  protected readonly allPlaced = this.data.count > 1 && this.data.placed === this.data.count;
  protected readonly leave = signal(true);
  protected readonly suggestions = this.data.suggestions.map((spot) => ({
    spot,
    // The region is said under the map, once it is chosen.
    name: computed(() => placeLine(spot.town ? { ...spot, region: null } : spot, this.lang())),
    ago: computed(() => this.ago(spot.minutes)),
  }));

  protected readonly start: MapView = startOf(this.data);
  protected readonly failure = signal<MapFailure | null>(null);
  /** Where the map has to go once it is there. */
  private wanted: MapView | null = null;
  private there = false;

  /** The town as typed, or the chosen one. */
  protected readonly typed = signal('');
  protected readonly towns = signal<readonly Town[]>([]);
  protected readonly townNote = signal<'none' | 'failed' | null>(null);
  private typing: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by whatever makes the towns on their way too late. */
  private townsTurn = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTyping());
  }

  protected readonly townName = (town: Town | string | null): string =>
    typeof town === 'string' ? town : (town?.town?.[this.lang()] ?? '');

  /** Where a town is; there are several of the same name. */
  protected under({ region, country }: Town): string {
    const names = [region, country].flatMap((name) => (name ? [name[this.lang()]] : []));
    return [...new Set(names)].join(', ');
  }

  /** Until a town is chosen from the list, nobody knows which one is meant. */
  protected type(text: string): void {
    this.stopTyping();
    this.typed.set(text);
    this.chosen.set(null);
    const words = text.trim();
    if (A_WORD.test(words.normalize('NFC')))
      this.typing = setTimeout(() => void this.look(words), TYPING_MS);
    else this.towns.set([]);
  }

  protected chooseTown({ option }: MatAutocompleteSelectedEvent): void {
    const town = option.value as Town;
    this.stopTyping();
    this.typed.set(this.townName(town));
    this.choose(town);
  }

  protected chooseSuggestion(spot: PlaceSuggestion): void {
    this.forgetTown();
    this.choose(spot);
  }

  protected async press(at: MapSpot): Promise<void> {
    this.forgetTown();
    this.chosen.set(at);
    const names = await this.api
      .name(at)
      .catch(() => ({ town: null, region: null, country: null }));
    if (this.chosen() === at) this.chosen.set({ ...at, ...names });
  }

  /** The map has come to rest, and so it is there. */
  protected moved(): void {
    this.there = true;
    const to = this.wanted;
    this.wanted = null;
    if (to) this.canvas()?.go(to);
  }

  protected retry(): void {
    this.there = false;
    const point = this.point();
    if (point) this.wanted = around(point);
    this.failure.set(null);
  }

  protected save(): void {
    const chosen = this.chosen();
    if (!chosen) return;
    const { latitude, longitude } = chosen;
    const onlyMissing = this.mixed && this.leave();
    this.ref.close({ place: { latitude, longitude }, onlyMissing });
  }

  protected remove(): void {
    this.ref.close({ place: null, onlyMissing: false });
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }

  private choose(spot: NamedSpot): void {
    this.chosen.set(spot);
    const to = around(spot);
    if (this.there) this.canvas()?.go(to);
    else this.wanted = to;
  }

  private forgetTown(): void {
    this.stopTyping();
    this.typed.set('');
    this.towns.set([]);
  }

  private stopTyping(): void {
    clearTimeout(this.typing);
    this.townsTurn++;
    this.townNote.set(null);
  }

  private async look(words: string): Promise<void> {
    const mine = ++this.townsTurn;
    const towns = await this.api.towns(words).catch(() => null);
    if (mine !== this.townsTurn) return;
    this.towns.set(towns ?? []);
    if (!towns?.length) this.townNote.set(towns ? 'none' : 'failed');
  }

  /** "20 min", "5 hr": how far in time that photo was taken. */
  private ago(minutes: number): string {
    const [value, unit] =
      minutes < 60 ? [Math.max(minutes, 1), 'minute'] : [Math.round(minutes / 60), 'hour'];
    const style = { style: 'unit', unit, unitDisplay: 'short' } as const;
    return new Intl.NumberFormat(this.lang(), style).format(value);
  }
}

const isNamed = (spot: MapSpot & Partial<NamedSpot>): spot is NamedSpot => spot.town !== undefined;

function startOf({ now, suggestions }: PlaceDialogData): MapView {
  const at = now ?? suggestions[0];
  return at ? around(at) : WORLD;
}
