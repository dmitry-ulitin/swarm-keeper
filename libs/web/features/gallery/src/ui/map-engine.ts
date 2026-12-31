import { InjectionToken } from '@angular/core';
import type { Map as Library } from 'maplibre-gl';
import type { MapStyle } from './map-style';

/** Photos and videos near each other, as the server groups them. */
export interface MapCircle {
  /** The cells of the map's grid they are in, as the server names them. */
  place: string;
  latitude: number;
  longitude: number;
  count: number;
  /** Whose preview it shows; null: none has one yet. */
  assetId: string | null;
  /** Changes with that asset's picture. */
  pictureVersion: number;
}

/** A part of the map in degrees; it goes over the 180th meridian when `west` > `east`. */
export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface MapSpot {
  latitude: number;
  longitude: number;
}

export interface MapView extends MapSpot {
  zoom: number;
}

/** `file`: the server has no map; `browser`: it cannot draw one; `read`: it did not come this time. */
export type MapFailure = 'file' | 'browser' | 'read';

export interface MapEvents {
  /** The map has come to rest somewhere else, or has another size. */
  moved(): void;
  /** The map itself was pressed, and nothing on it; not held within 180 degrees. */
  pressed(at: MapSpot): void;
  failed(why: MapFailure): void;
}

export interface MapEngine {
  view(): MapView;
  /** What is on the screen; not held within 180 degrees. */
  area(): Bounds;
  go(to: MapView | Bounds): void;
  /** Lays what is in `layer` over the map; what is dragged there drags the map. */
  cover(layer: HTMLElement): void;
  /** Keeps an element of the layer at a place; returns how to let go of it. */
  pin(element: HTMLElement, latitude: number, longitude: number): () => void;
  restyle(style: MapStyle): void;
  destroy(): void;
}

/** Where the map comes from, in parts: from our own server only. */
export const MAP_FILE = '/api/v1/map/world.pmtiles';
/** Copies of the library's own files (angular.json). */
const LIBRARY = '/maplibre/';
/** On a phone the whole world is there only from 0. */
const [MIN_ZOOM, MAX_ZOOM] = [0, 18];
/** A single point has nothing to fill the map with: the streets around it. */
const POINT_ZOOM = 14;
/** Room for the circles at the edges. */
const PADDING = 48;

/** Opens a map in `host`. Rejects when it cannot, after saying why. */
export const MAP_ENGINE = new InjectionToken<
  (
    host: HTMLElement,
    at: MapView | Bounds,
    style: MapStyle,
    events: MapEvents,
  ) => Promise<MapEngine>
>('MAP_ENGINE', { providedIn: 'root', factory: () => openMap });

const isView = (to: MapView | Bounds): to is MapView => 'zoom' in to;

function fitting({ west, south, east, north }: Bounds) {
  const point = west === east && south === north;
  return {
    bounds: [
      [west, south],
      [east < west ? east + 360 : east, north],
    ] as [[number, number], [number, number]],
    options: { padding: PADDING, maxZoom: point ? POINT_ZOOM : MAX_ZOOM },
  };
}

/** The library's styles, once for the page. */
function addStyles(): Promise<void> {
  const href = `${LIBRARY}maplibre-gl.css`;
  if (document.querySelector(`link[href="${href}"]`)) return Promise.resolve();
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  return new Promise((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error('no styles'));
    };
    document.head.append(link);
  });
}

/** The first byte of the file tells whether it is there at all. */
async function checkFile(): Promise<MapFailure | null> {
  const answer = await fetch(MAP_FILE, { headers: { range: 'bytes=0-0' } }).catch(() => null);
  if (answer?.ok) return null;
  return answer?.status === 404 ? 'file' : 'read';
}

async function openMap(
  host: HTMLElement,
  at: MapView | Bounds,
  style: MapStyle,
  events: MapEvents,
): Promise<MapEngine> {
  const failure = await checkFile();
  if (failure) {
    events.failed(failure);
    throw new Error(`no map: ${failure}`);
  }
  const [library, { Protocol }] = await Promise.all([
    import('maplibre-gl'),
    import('pmtiles'),
    addStyles(),
  ]);
  library.setWorkerUrl(new URL(`${LIBRARY}maplibre-gl-worker.mjs`, document.baseURI).href);
  library.addProtocol('pmtiles', new Protocol().tile);

  let map: Library;
  try {
    const fit = isView(at) ? null : fitting(at);
    map = new library.Map({
      container: host,
      style,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      ...(isView(at) && { center: [at.longitude, at.latitude], zoom: at.zoom }),
      ...(fit && { bounds: fit.bounds, fitBoundsOptions: fit.options }),
    });
  } catch (error) {
    events.failed('browser');
    throw error;
  }
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  // A tile that does not come leaves its part of the map plain; the circles are there anyway.
  map.on('error', () => undefined);

  const pins = new Map<HTMLElement, readonly [longitude: number, latitude: number]>();
  const place = (element: HTMLElement, [longitude, latitude]: readonly [number, number]) => {
    // On the turn around the world nearest to the middle of the screen.
    const turns = Math.round((map.getCenter().lng - longitude) / 360);
    const { x, y } = map.project([longitude + 360 * turns, latitude]);
    element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  };
  map.on('move', () => pins.forEach((where, element) => place(element, where)));
  map.on('moveend', () => events.moved());
  map.on('click', ({ originalEvent, lngLat }) => {
    if (originalEvent.target !== map.getCanvas()) return;
    events.pressed({ latitude: lngLat.lat, longitude: lngLat.lng });
  });

  return {
    view: () => {
      const { lng, lat } = map.getCenter();
      return { zoom: map.getZoom(), latitude: lat, longitude: lng };
    },
    area: () => {
      const bounds = map.getBounds();
      return {
        west: bounds.getWest(),
        south: bounds.getSouth(),
        east: bounds.getEast(),
        north: bounds.getNorth(),
      };
    },
    go: (to) => {
      if (isView(to)) map.easeTo({ center: [to.longitude, to.latitude], zoom: to.zoom });
      else {
        const { bounds, options } = fitting(to);
        map.fitBounds(bounds, options);
      }
    },
    cover: (layer) => map.getCanvasContainer().append(layer),
    pin: (element, latitude, longitude) => {
      const where = [longitude, latitude] as const;
      pins.set(element, where);
      place(element, where);
      return () => {
        if (pins.get(element) === where) pins.delete(element);
      };
    },
    restyle: (next) => map.setStyle(next),
    destroy: () => map.remove(),
  };
}
