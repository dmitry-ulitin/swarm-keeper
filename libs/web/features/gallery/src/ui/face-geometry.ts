export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
/** A rectangle in the stage, in px. */
export interface Place extends Size {
  left: number;
  top: number;
}
/** A place on the picture, in fractions of its sides. */
export interface Fractions {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A frame smaller than this part of a side is a slip of the hand; the server takes none either. */
export const MIN_SIDE = 0.02;

/** Where a picture lies in the stage it is fitted into, as `object-fit: contain` puts it. */
export function fitPicture(stage: Size, picture: Size): Place {
  const scale = Math.min(stage.width / picture.width, stage.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return { left: (stage.width - width) / 2, top: (stage.height - height) / 2, width, height };
}

/** Where a face lies in the stage. */
export function placeOf(face: Fractions, picture: Place): Place {
  return {
    left: picture.left + face.x * picture.width,
    top: picture.top + face.y * picture.height,
    width: face.w * picture.width,
    height: face.h * picture.height,
  };
}

/** The part of the picture between two points of the stage; null: too small to be meant. */
export function boxOf(from: Point, to: Point, picture: Place): Fractions | null {
  const x = [from, to].map((at) => part(at.x - picture.left, picture.width)).sort((a, b) => a - b);
  const y = [from, to].map((at) => part(at.y - picture.top, picture.height)).sort((a, b) => a - b);
  const box = { x: x[0]!, y: y[0]!, w: x[1]! - x[0]!, h: y[1]! - y[0]! };
  return box.w < MIN_SIDE || box.h < MIN_SIDE ? null : box;
}

const part = (at: number, side: number) => (side > 0 ? Math.min(Math.max(at / side, 0), 1) : 0);

/** A face on the screen, and where its label may stand, the best place first. */
export interface Labelled {
  id: string;
  frame: Place;
  spots: readonly Place[];
  /** The selected one goes first (0), then names (1), suggestions, and faces nobody has named. */
  rank: number;
}

const overlap = (a: Place, b: Place) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

/**
 * Which of its places each label takes; one without any is not shown. No label lies on another,
 * and only a name may lie on somebody else's face. While a name finds no place, nobody is asked
 * about either: a dashed frame says as much.
 */
export function arrange(faces: readonly Labelled[]): Map<string, number> {
  const taken = new Map<string, number>();
  const shown: Place[] = [];
  let crowded = false;
  for (const { id, spots, rank } of faces.toSorted((a, b) => a.rank - b.rank)) {
    if (crowded && rank > 1) break;
    const at = spots.findIndex(
      (spot) =>
        !shown.some((other) => overlap(spot, other)) &&
        (rank <= 1 || !faces.some((other) => other.id !== id && overlap(spot, other.frame))),
    );
    if (at < 0) crowded ||= rank === 1;
    else {
      taken.set(id, at);
      shown.push(spots[at]!);
    }
  }
  return taken;
}
