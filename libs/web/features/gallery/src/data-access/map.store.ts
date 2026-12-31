import { inject } from '@angular/core';
import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { PictureChanges } from '@swarm-keeper/web-core';
import { MapApi, type MapBounds, type MapCircle } from './map-api';
import { FaceChanges } from './face-changes';
import { FavoriteMarks } from './favorite-marks';
import { PhotoChanges } from './photo-changes';
import { readAfterUploads } from './read-after-uploads';
import { PlaceEdits } from './place-edits';
import { TagEdits } from './tag-edits';
import {
  type FilterQuery,
  type TimelineFilter,
  filterQuery,
  sameFilter,
  withoutPlace,
} from './timeline-filter';
import { WordChanges } from './word-changes';

interface MapState {
  circles: MapCircle[];
  /** How many photos and videos have a place, and how many have none. */
  placed: number;
  unplaced: number;
  /** Where everything fits; null: nothing has a place. */
  bounds: MapBounds | null;
  /** The filter the counts belong to. */
  shown: TimelineFilter | null;
  /** The counts have been read. */
  loaded: boolean;
  /** The circles are those of the part of the map last looked at. */
  ready: boolean;
  /** Something could not be read; what is shown stays. */
  error: boolean;
  /** Goes up each time photos have changed on the server: an open place is to be read again too. */
  changes: number;
}

const initial: MapState = {
  circles: [],
  placed: 0,
  unplaced: 0,
  bounds: null,
  shown: null,
  loaded: false,
  ready: false,
  error: false,
  changes: 0,
};

const TURN = 360;
const rounded = (degrees: number) => +degrees.toFixed(5);
const latitude = (degrees: number) => rounded(Math.min(Math.max(degrees, -90), 90));
const longitude = (degrees: number) => {
  const on = rounded(degrees - TURN * Math.floor((degrees + TURN / 2) / TURN));
  return on === TURN / 2 ? -on : on;
};

/** Half a screen more on every side; `east` is never less than `west` here, nor held under 180. */
function widened({ west, south, east, north }: MapBounds): MapBounds {
  const right = east < west ? east + TURN : east;
  const [across, down] = [(right - west) / 2, (north - south) / 2];
  return {
    west: west - across,
    south: south - down,
    east: right + across,
    north: north + down,
  };
}

/** Whether one part holds the other, on whatever turn around the world either is. */
function holds(whole: MapBounds, part: MapBounds): boolean {
  if (part.south < whole.south || part.north > whole.north) return false;
  if (whole.east - whole.west >= TURN) return true;
  const west = part.west - TURN * Math.floor((part.west - whole.west) / TURN);
  const width = part.east - part.west + (part.east < part.west ? TURN : 0);
  return west + width <= whole.east;
}

/** As the server takes it: within 180 degrees, over the 180th meridian when `west` > `east`. */
const asked = ({ west, south, east, north }: MapBounds): MapBounds => ({
  ...(east - west >= TURN
    ? { west: -TURN / 2, east: TURN / 2 }
    : { west: longitude(west), east: longitude(east) }),
  south: latitude(south),
  north: latitude(north),
});

/** The circles on the screen of the map, of the photos and videos that match a filter. */
export const MapStore = signalStore(
  withState(initial),
  withMethods((store, api = inject(MapApi)) => {
    let filter: TimelineFilter | null = null;
    let query: FilterQuery = {};
    /** Bumped by every reading: the answers to an earlier one are dropped. */
    let turn = 0;
    let circlesTurn = 0;
    /** The counts of this filter are not in yet: its circles wait for them. */
    let replacing = true;
    let looked: { area: MapBounds; zoom: number } | null = null;
    /** What the circles have been asked for; null: they have to be asked for whatever is looked at. */
    let have: { area: MapBounds; zoom: number } | null = null;

    async function read(): Promise<void> {
      const mine = ++turn;
      const asking = filter;
      const summary = await api.summary(query).catch(() => null);
      if (mine !== turn) return;
      if (!summary) {
        patchState(store, { error: true });
        return;
      }
      replacing = false;
      const { placed, unplaced, bounds } = summary;
      patchState(store, { placed, unplaced, bounds, shown: asking, loaded: true, error: false });
      await readCircles();
    }

    async function readCircles(): Promise<void> {
      const mine = ++circlesTurn;
      have = null;
      if (store.placed() === 0) {
        patchState(store, { circles: [], ready: true });
        return;
      }
      if (!looked) return;
      const area = widened(looked.area);
      const { zoom } = looked;
      have = { area, zoom };
      patchState(store, { ready: false });
      const circles = await api.circles(asked(area), zoom, query).catch(() => null);
      if (mine !== circlesTurn) return;
      if (circles) patchState(store, { circles, ready: true, error: false });
      else {
        have = null;
        patchState(store, { error: true });
      }
    }

    /** Photos have changed on the server. */
    function readAgain(): void {
      patchState(store, { changes: store.changes() + 1 });
      void read();
    }

    inject(PhotoChanges).listen(readAgain);
    // It may be on a circle, and is in the open place.
    inject(PictureChanges).listen(readAgain);
    // The rest matters only when it is searched for or filtered by. A star tells before it is
    // saved, too: the server does not have it yet.
    inject(FavoriteMarks).listen((_, __, step) => {
      if (step !== 'shown' && query.favorite) readAgain();
    });
    inject(TagEdits).listen(({ gone }) => {
      if (gone.length > 0 || query.tag || query.q) readAgain();
    });
    inject(PlaceEdits).listen(readAgain);
    inject(FaceChanges).listen(() => {
      if (query.person || query.q) readAgain();
    });
    inject(WordChanges).listen(() => {
      if (query.q) readAgain();
    });

    return {
      readAgain,

      /** Reads what matches the filter; its place is not a condition here. */
      apply(next: TimelineFilter): void {
        const wanted = withoutPlace(next);
        if (filter && sameFilter(filter, wanted)) return;
        filter = wanted;
        query = filterQuery(wanted, new Date());
        replacing = true;
        // The circles on their way are of the earlier filter.
        circlesTurn++;
        patchState(store, { ready: false });
        void read();
      },

      /** The part of the map on the screen; `zoom` as it is there. */
      look(area: MapBounds, zoom: number): void {
        looked = { area, zoom: Math.floor(zoom) };
        if (replacing || (have?.zoom === looked.zoom && holds(have.area, area))) return;
        void readCircles();
      },

      load(): void {
        void read();
      },
    };
  }),
  withHooks({ onInit: (store) => readAfterUploads(store.readAgain) }),
);
