/** A JPEG as a PDF takes it: the compressed picture byte for byte, and what tells how to show it. */
export interface JpegParts {
  /** The file without EXIF, XMP, comments, its colour profile or anything after its end. */
  data: Buffer;
  /** Of the stored pixels, before the orientation. */
  width: number;
  height: number;
  components: 1 | 3 | 4;
  /** It says how Adobe's programs stored its colours: CMYK is then inverted. */
  adobe: boolean;
  icc: Buffer | null;
  /** EXIF's, 1 to 8. */
  orientation: number;
}

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
/** Baseline, extended and progressive: the ones PDF readers must know. */
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);
/** Lossless, hierarchical and arithmetic ones. DHT, JPG and DAC share the range. */
const OTHER_FRAMES = new Set([0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const COM = 0xfe;
const ICC = Buffer.from('ICC_PROFILE\0', 'latin1');
const EXIF = Buffer.from('Exif\0\0', 'latin1');
const ADOBE = Buffer.from('Adobe', 'latin1');
/** The colour space a profile is for, at its byte 16, by the number of components. */
const SPACES = { 1: 'GRAY', 3: 'RGB ', 4: 'CMYK' };

/** Null when it is no JPEG, is cut off, or is of a kind PDF readers need not know. */
export function jpegParts(bytes: Buffer): JpegParts | null {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xff00 + SOI) return null;
  const kept: Buffer[] = [bytes.subarray(0, 2)];
  const profile: Buffer[] = [];
  let frame: Pick<JpegParts, 'width' | 'height' | 'components'> | null = null;
  let adobe = false;
  let orientation = 1;
  let at = 2;
  for (;;) {
    // A marker may be padded with FF bytes.
    if (bytes[at] !== 0xff) return null;
    while (bytes[at + 1] === 0xff) at++;
    const marker = bytes[at + 1];
    if (marker === undefined) return null;
    if (marker === EOI) {
      if (!frame) return null;
      kept.push(bytes.subarray(at, at + 2));
      return { data: Buffer.concat(kept), ...frame, adobe, icc: fits(profile, frame), orientation };
    }
    if (at + 4 > bytes.length) return null;
    let end = at + 2 + bytes.readUInt16BE(at + 2);
    if (end > bytes.length || end < at + 4) return null;
    const body = bytes.subarray(at + 4, end);
    if (OTHER_FRAMES.has(marker)) return null;
    if (FRAMES.has(marker)) {
      if (frame || body.length < 6 || body[0] !== 8) return null;
      const [height, width, components] = [body.readUInt16BE(1), body.readUInt16BE(3), body[5]];
      if (!width || !height) return null;
      if (components !== 1 && components !== 3 && components !== 4) return null;
      frame = { width, height, components };
    }
    if (marker === SOS) end = scanEnd(bytes, end);
    if (marker === APP1 && starts(body, EXIF)) {
      orientation = orientationOf(body.subarray(EXIF.length));
    }
    if (marker === APP2 && starts(body, ICC)) profile.push(body.subarray(ICC.length));
    if (marker === APP14 && starts(body, ADOBE)) adobe = true;
    const told = marker > APP0 && marker <= 0xef && marker !== APP14;
    if (!told && marker !== COM) kept.push(bytes.subarray(at, end));
    at = end;
  }
}

/** Where the compressed bytes from `at` on end: at a marker, but for restarts and escaped FFs. */
function scanEnd(bytes: Buffer, at: number): number {
  for (;;) {
    at = bytes.indexOf(0xff, at);
    if (at < 0 || at + 1 >= bytes.length) return bytes.length;
    const next = bytes[at + 1]!;
    if (next === 0xff) at += 1;
    else if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at += 2;
    else return at;
  }
}

/** The profile put together from its numbered pieces, if it is for a picture of this kind. */
function fits(pieces: Buffer[], { components }: Pick<JpegParts, 'components'>): Buffer | null {
  if (pieces.length === 0) return null;
  const icc = Buffer.concat(
    [...pieces].sort((a, b) => a[0]! - b[0]!).map((piece) => piece.subarray(2)),
  );
  return profileFor(icc, components) ? icc : null;
}

/** Whether these bytes are a colour profile for pictures of so many components. */
export function profileFor(icc: Buffer, components: 1 | 3 | 4): boolean {
  return (
    icc.length >= 128 &&
    icc.readUInt32BE(0) <= icc.length &&
    icc.toString('latin1', 16, 20) === SPACES[components]
  );
}

/** The orientation in a TIFF header's first directory; 1 when there is none that makes sense. */
function orientationOf(tiff: Buffer): number {
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  try {
    const directory = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    const entries = u16(directory);
    for (let n = 0; n < entries; n++) {
      const entry = directory + 2 + n * 12;
      if (u16(entry) !== 0x0112) continue;
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch {
    // It ends before it says so.
  }
  return 1;
}

const starts = (body: Buffer, with_: Buffer) => body.subarray(0, with_.length).equals(with_);
