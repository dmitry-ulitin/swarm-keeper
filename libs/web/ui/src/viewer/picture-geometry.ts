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
