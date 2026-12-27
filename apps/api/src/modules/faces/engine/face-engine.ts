import path from 'node:path';
import { Logger } from '@nestjs/common';
import type { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';
import { FACE_MODEL } from '../../assets/index.js';
import { alignment, thin, type Box, type Point } from './geometry.js';
import { DETECTOR_FILE, modelsDir, RECOGNIZER_FILE } from './models.js';

/** Upright pixels, 3 channels. */
export interface RgbImage {
  data: Uint8Array;
  width: number;
  height: number;
}

/** `box` is in fractions, clamped to the picture; `vector` is of length 1. */
export interface FoundFace {
  box: Box;
  score: number;
  vector: Float32Array;
}

export const FACE_ENGINE = Symbol('FACE_ENGINE');
export interface FaceEngine {
  readonly model: string;
  /** Rejects with `FaceEngineUnavailable` while nothing can be looked at, whatever the photo. */
  load(): Promise<void>;
  /** An engine that is loaded and rejects has something against the picture. */
  find(image: RgbImage): Promise<FoundFace[]>;
}

/** The models, or what runs them, do not load. The engine itself said so in the log. */
export class FaceEngineUnavailable extends Error {}

const DETECTOR_SIDE = 640;
const STRIDES = [8, 16, 32];
const CROP_SIDE = 112;
const MIN_SCORE = 0.6;
/** Of the shorter side, in the pixels of the picture given (the 1440 px preview). */
const MIN_FACE_PX = 40;

interface Candidate {
  box: Box;
  score: number;
  points: Point[];
}

interface Sessions {
  detector: InferenceSession;
  recognizer: InferenceSession;
  tensor: typeof Tensor;
}

/** After a failure nothing is read again for this long: each photo waiting would ask for it. */
const TRY_AGAIN_AFTER = 60_000;

const logger = new Logger('FaceEngine');

// Both models take about 600 MB, so a process has them once.
let loading: Promise<Sessions> | undefined;
let failure: { error: FaceEngineUnavailable; at: number } | undefined;

async function sessions(): Promise<Sessions> {
  if (failure && Date.now() - failure.at < TRY_AGAIN_AFTER) throw failure.error;
  loading ??= load().then(
    (loaded) => {
      failure = undefined;
      return loaded;
    },
    (cause: unknown) => {
      loading = undefined;
      const error = new FaceEngineUnavailable(reason(cause), { cause });
      // Once, until it loads: photos wait, and each would say the same.
      if (!failure) {
        logger.error(
          `The face models do not load, so photos wait: ${error.message}. ` +
            'pnpm models:fetch checks the files and downloads damaged ones again',
        );
      }
      failure = { error, at: Date.now() };
      throw error;
    },
  );
  return loading;
}

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n', 1)[0];

async function load(): Promise<Sessions> {
  // Not at the top: where its binary does not load (it needs glibc), the API and everything else
  // the worker does would not start either.
  const { InferenceSession, Tensor } = await import('onnxruntime-node');
  const options = { intraOpNumThreads: Number(process.env['FACE_THREADS']) || 2 };
  const dir = modelsDir();
  const detector = await InferenceSession.create(path.join(dir, DETECTOR_FILE), options);
  try {
    const recognizer = await InferenceSession.create(path.join(dir, RECOGNIZER_FILE), options);
    return { detector, recognizer, tensor: Tensor };
  } catch (error) {
    await detector.release();
    throw error;
  }
}

export class OnnxFaceEngine implements FaceEngine {
  readonly model = FACE_MODEL;

  async load(): Promise<void> {
    await sessions();
  }

  async find(image: RgbImage): Promise<FoundFace[]> {
    const loaded = await sessions();
    const faces: FoundFace[] = [];
    for (const { box, score, points } of thin(await detect(loaded, image))) {
      const inside = clamp(box, image);
      if (Math.min(inside.w * image.width, inside.h * image.height) < MIN_FACE_PX) continue;
      faces.push({ box: inside, score, vector: await describe(loaded, image, points) });
    }
    return faces;
  }
}

/** Cosine similarity of two vectors of length 1. */
export function similarity(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** Faces in pixels of the picture. */
async function detect(
  { detector, tensor: Tensor }: Sessions,
  image: RgbImage,
): Promise<Candidate[]> {
  // The picture is fitted into the top left corner; the rest of the square stays black.
  const scale = Math.min(DETECTOR_SIDE / image.width, DETECTOR_SIDE / image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const small = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 3 },
  })
    .resize(width, height, { fit: 'fill' })
    .raw()
    .toBuffer();
  const area = DETECTOR_SIDE * DETECTOR_SIDE;
  const input = new Float32Array(3 * area).fill(-127.5 / 128);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        input[c * area + y * DETECTOR_SIDE + x] = (small[(y * width + x) * 3 + c] - 127.5) / 128;
      }
    }
  }
  const output = await detector.run({
    'input.1': new Tensor('float32', input, [1, 3, DETECTOR_SIDE, DETECTOR_SIDE]),
  });
  // In the session's order: scores, boxes, points, each for the three strides.
  const tensor = (index: number) => output[detector.outputNames[index]].data as Float32Array;

  const found: Candidate[] = [];
  STRIDES.forEach((stride, level) => {
    const scores = tensor(level);
    const boxes = tensor(level + STRIDES.length);
    const points = tensor(level + 2 * STRIDES.length);
    const cells = DETECTOR_SIDE / stride;
    scores.forEach((score, i) => {
      if (score < MIN_SCORE) return;
      const cell = i >> 1; // two anchors per cell
      const cx = (cell % cells) * stride;
      const cy = Math.floor(cell / cells) * stride;
      // Distances and offsets are in strides of the detector's square.
      const place = (centre: number, offset: number) => (centre + offset * stride) / scale;
      const left = place(cx, -boxes[i * 4]);
      const top = place(cy, -boxes[i * 4 + 1]);
      found.push({
        score,
        box: {
          x: left,
          y: top,
          w: place(cx, boxes[i * 4 + 2]) - left,
          h: place(cy, boxes[i * 4 + 3]) - top,
        },
        points: [0, 1, 2, 3, 4].map((j) => [
          place(cx, points[i * 10 + 2 * j]),
          place(cy, points[i * 10 + 2 * j + 1]),
        ]),
      });
    });
  });
  return found;
}

/** A box in pixels as fractions of the picture, cut to its edges. */
function clamp(box: Box, { width, height }: RgbImage): Box {
  const within = (value: number) => Math.min(1, Math.max(0, value));
  const x = within(box.x / width);
  const y = within(box.y / height);
  return {
    x,
    y,
    w: within((box.x + box.w) / width) - x,
    h: within((box.y + box.h) / height) - y,
  };
}

/** The vector of the face whose five points are given. */
async function describe(
  { recognizer, tensor: Tensor }: Sessions,
  image: RgbImage,
  points: Point[],
): Promise<Float32Array> {
  const output = await recognizer.run({
    'input.1': new Tensor('float32', crop(image, points), [1, 3, CROP_SIDE, CROP_SIDE]),
  });
  const vector = Float32Array.from(output['683'].data as Float32Array);
  const length = Math.hypot(...vector);
  return vector.map((value) => value / length);
}

/** The face turned upright into the recognizer's square, read bilinearly, black outside. */
function crop({ data, width, height }: RgbImage, points: Point[]): Float32Array {
  const { a, b, tx, ty } = alignment(points);
  const scale = a * a + b * b;
  const area = CROP_SIDE * CROP_SIDE;
  const out = new Float32Array(3 * area);
  const pixel = (x: number, y: number, c: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : data[(y * width + x) * 3 + c];
  for (let row = 0; row < CROP_SIDE; row++) {
    for (let column = 0; column < CROP_SIDE; column++) {
      // Backwards: from the square's pixel to its place on the picture.
      const x = (a * (column - tx) + b * (row - ty)) / scale;
      const y = (a * (row - ty) - b * (column - tx)) / scale;
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      for (let c = 0; c < 3; c++) {
        const upper = pixel(x0, y0, c) * (1 - fx) + pixel(x0 + 1, y0, c) * fx;
        const lower = pixel(x0, y0 + 1, c) * (1 - fx) + pixel(x0 + 1, y0 + 1, c) * fx;
        const value = upper * (1 - fy) + lower * fy;
        out[c * area + row * CROP_SIDE + column] = (value - 127.5) / 127.5;
      }
    }
  }
  return out;
}
