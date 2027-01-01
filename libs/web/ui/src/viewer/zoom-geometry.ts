import {
  type Fractions,
  type Place,
  type Point,
  type Size,
  fitPicture,
  placeOf,
} from './picture-geometry';

/** How a photo is looked at: how much larger than whole, and which of its points is in the middle. */
export interface Zoom {
  /** 1: the whole photo, as fitted to the stage. */
  scale: number;
  /** In fractions of the photo's sides. */
  x: number;
  y: number;
}

/** Scales over the whole photo. */
export interface ZoomRange {
  /** A pixel of the source on a pixel of the screen, or a little more for a small photo. */
  full: number;
  max: number;
}

export const WHOLE: Zoom = { scale: 1, x: 0.5, y: 0.5 };

/** A small photo fills the screen at more than its 100% already: it is enlarged this much anyway. */
const LEAST_FULL = 1.5;
const LEAST_MAX = 3;

/** `source`: the size, in pixels, of what can be shown; `density`: of the screen. */
export function rangeOf(stage: Size, picture: Size, source: Size, density: number): ZoomRange {
  const { width, height } = fitPicture(stage, picture);
  const shown = Math.max(width, height) * density;
  const full = shown > 0 ? Math.max(source.width, source.height) / shown : 1;
  return { full: Math.max(full, LEAST_FULL), max: Math.max(2 * full, LEAST_MAX) };
}

/**
 * How large a picture is, against how it is fitted now, while it is turned on the screen by `angle`:
 * as large as the turned one will be.
 */
export function turnScale(stage: Size, picture: Size, angle: number): number {
  if (angle % 180 === 0) return 1;
  const now = fitPicture(stage, picture).width;
  const turned = { width: picture.height, height: picture.width };
  return now > 0 ? fitPicture(stage, turned).height / now : 1;
}

/** Where a side lies: one larger than the stage covers it, a smaller one is centered. */
const settle = (at: number, side: number, room: number) =>
  side > room ? Math.min(Math.max(at, room - side), 0) : (room - side) / 2;

function settled(stage: Size, { left, top, width, height }: Place): Place {
  return {
    left: settle(left, width, stage.width),
    top: settle(top, height, stage.height),
    width,
    height,
  };
}

/** Where the picture lies in the stage. */
export function placeAt(stage: Size, picture: Size, { scale, x, y }: Zoom): Place {
  const fitted = fitPicture(stage, picture);
  const [width, height] = [fitted.width * scale, fitted.height * scale];
  const [left, top] = [stage.width / 2 - x * width, stage.height / 2 - y * height];
  return settled(stage, { left, top, width, height });
}

/** The zoom that puts the picture at `place`, or as near as the edges allow. */
function zoomOf(stage: Size, place: Place, scale: number): Zoom {
  const { left, top, width, height } = settled(stage, place);
  return {
    scale,
    x: width > 0 ? (stage.width / 2 - left) / width : 0.5,
    y: height > 0 ? (stage.height / 2 - top) / height : 0.5,
  };
}

/** Enlarged to `scale`, within the range; what is at the point `at` of the stage stays there. */
export function zoomAt(
  stage: Size,
  picture: Size,
  zoom: Zoom,
  scale: number,
  at: Point,
  range: ZoomRange,
): Zoom {
  if (scale <= 1) return WHOLE;
  const to = Math.min(scale, range.max);
  const { left, top, width, height } = placeAt(stage, picture, zoom);
  const by = to / zoom.scale;
  return zoomOf(
    stage,
    {
      left: at.x - (at.x - left) * by,
      top: at.y - (at.y - top) * by,
      width: width * by,
      height: height * by,
    },
    to,
  );
}

/** Moved by so many px, no further than the photo's edges. */
export function moveBy(stage: Size, picture: Size, zoom: Zoom, by: Point): Zoom {
  const place = placeAt(stage, picture, zoom);
  return zoomOf(stage, { ...place, left: place.left + by.x, top: place.top + by.y }, zoom.scale);
}

/** No part of it is on the stage. */
export function outside({ left, top, width, height }: Place, stage: Size): boolean {
  return left >= stage.width || top >= stage.height || left + width <= 0 || top + height <= 0;
}

/** Moved so that the face is seen; the same zoom when some of it is already. */
export function bringIn(stage: Size, picture: Size, zoom: Zoom, face: Fractions): Zoom {
  if (!outside(placeOf(face, placeAt(stage, picture, zoom)), stage)) return zoom;
  const to = { ...zoom, x: face.x + face.w / 2, y: face.y + face.h / 2 };
  return zoomOf(stage, placeAt(stage, picture, to), zoom.scale);
}
