import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { InferenceSession } from 'onnxruntime-node';
import sharp, { type Sharp } from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FaceEngineUnavailable,
  OnnxFaceEngine,
  similarity,
  type FoundFace,
  type RgbImage,
} from './face-engine.js';
import { DETECTOR_FILE, RECOGNIZER_FILE, hasModels } from './models.js';

/** Loading the models from a cold disk takes a while, on a busy CI machine above all. */
const LOADS_MODELS = 120_000;

const engine = new OnnxFaceEngine();

const fixturePath = (name: string) =>
  fileURLToPath(new URL(`../../../../test/fixtures/${name}`, import.meta.url));

async function pixels(picture: Sharp): Promise<RgbImage> {
  const { data, info } = await picture
    .rotate()
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const fixture = (name: string) => pixels(sharp(fixturePath(name)));

/** `collins-1998` scaled so that the shorter side of her face is `side` px, on a 1440 px canvas. */
async function faceOfSize(face: FoundFace, side: number): Promise<RgbImage> {
  const file = fixturePath('faces/collins-1998.jpg');
  const { width, height } = await sharp(file).metadata();
  const scale = side / Math.min(face.box.w * width, face.box.h * height);
  const small = await sharp(file)
    .resize(Math.round(width * scale), Math.round(height * scale))
    .toBuffer();
  const canvas = sharp({ create: { width: 1440, height: 1440, channels: 3, background: 'black' } });
  return pixels(
    sharp(
      await canvas
        .composite([{ input: small }])
        .png()
        .toBuffer(),
    ),
  );
}

// First in the file: the sessions are made once per process, so only the first use can fail.
describe('the sessions', () => {
  // A failure is remembered for a minute; each test comes after that of the one before.
  let later = Date.now();
  beforeEach(() => {
    later += 2 * 60_000;
    vi.useFakeTimers({ toFake: ['Date'], now: later });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('files that are no models: said once, not for each photo, and tried again a minute later', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'models-'));
    try {
      for (const file of [DETECTOR_FILE, RECOGNIZER_FILE]) {
        await writeFile(path.join(dir, file), 'half a download');
      }
      vi.stubEnv('FACE_MODELS_DIR', dir);
      expect(hasModels()).toBe(true);
      const said = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const create = vi.spyOn(InferenceSession, 'create');
      for (let photo = 0; photo < 3; photo++) {
        await expect(engine.load()).rejects.toBeInstanceOf(FaceEngineUnavailable);
      }
      expect(create).toHaveBeenCalledTimes(1);
      vi.setSystemTime(later + 61_000);
      later += 61_000;
      await expect(engine.load()).rejects.toBeInstanceOf(FaceEngineUnavailable);
      expect(create).toHaveBeenCalledTimes(2);
      expect(said.mock.calls).toEqual([[expect.stringContaining('pnpm models:fetch')]]);
      expect(said.mock.calls[0][0]).not.toContain('\n');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('fail without the models', async () => {
    vi.stubEnv('FACE_MODELS_DIR', '/nowhere');
    expect(hasModels()).toBe(false);
    await expect(engine.find(await fixture('faces/collins-1998.jpg'))).rejects.toThrow();
  });

  it('let the detector go when only the recognizer fails', { timeout: LOADS_MODELS }, async () => {
    const create = InferenceSession.create.bind(InferenceSession);
    const released = vi.fn();
    vi.spyOn(InferenceSession, 'create').mockImplementation((async (
      file: string,
      options: InferenceSession.SessionOptions,
    ) => {
      if (file.endsWith(RECOGNIZER_FILE)) throw new Error('recognizer is broken');
      const session = await create(file, options);
      const release = session.release.bind(session);
      session.release = async () => {
        released();
        await release();
      };
      return session;
    }) as typeof InferenceSession.create);
    await expect(engine.find(await fixture('faces/collins-1998.jpg'))).rejects.toThrow(
      'recognizer is broken',
    );
    expect(released).toHaveBeenCalledOnce();
  });

  it(
    'are tried again after a failure, and made once for calls that come together',
    { timeout: LOADS_MODELS },
    async () => {
      const image = await fixture('faces/collins-1998.jpg');
      const create = vi.spyOn(InferenceSession, 'create');
      expect(hasModels()).toBe(true);
      await Promise.all([engine.find(image), new OnnxFaceEngine().find(image)]);
      await engine.find(image);
      expect(create).toHaveBeenCalledTimes(2);
    },
  );
});

describe('OnnxFaceEngine', () => {
  const counts = {
    'collins-1998': 1,
    'crew-1994': 6,
    'crew-2005': 7,
    'williams-2004': 1,
    'crew-2012': 6,
  };
  type Name = keyof typeof counts;
  const found = new Map<Name, FoundFace[]>();
  const faces = (name: Name) => found.get(name)!;
  /** The face whose box starts nearest to `x`. */
  const at = (name: Name, x: number) =>
    faces(name).reduce((best, face) =>
      Math.abs(face.box.x - x) < Math.abs(best.box.x - x) ? face : best,
    );

  beforeAll(async () => {
    for (const name of Object.keys(counts) as Name[]) {
      found.set(name, await engine.find(await fixture(`faces/${name}.jpg`)));
    }
  }, LOADS_MODELS);

  it(
    'finds the faces of a picture, and none where there are none',
    { timeout: LOADS_MODELS },
    async () => {
      for (const [name, count] of Object.entries(counts)) {
        expect(faces(name as Name), name).toHaveLength(count);
      }
      expect(await engine.find(await fixture('ocr-photo.jpg'))).toEqual([]);
    },
  );

  it('places boxes inside the picture and gives vectors of length 1', () => {
    for (const { box, vector, score } of [...found.values()].flat()) {
      expect(score).toBeGreaterThanOrEqual(0.6);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.w).toBeGreaterThan(0);
      expect(box.h).toBeGreaterThan(0);
      expect(box.x + box.w).toBeLessThanOrEqual(1);
      expect(box.y + box.h).toBeLessThanOrEqual(1);
      expect(vector).toHaveLength(512);
      expect(Math.hypot(...vector)).toBeCloseTo(1, 3);
    }
  });

  it('gives one person alike vectors across years', () => {
    const [collins] = faces('collins-1998');
    const [williams] = faces('williams-2004');
    expect(similarity(collins.vector, at('crew-1994', 0.33).vector)).toBeGreaterThan(0.55);
    expect(similarity(collins.vector, at('crew-2005', 0.51).vector)).toBeGreaterThan(0.55);
    expect(similarity(williams.vector, at('crew-2012', 0.17).vector)).toBeGreaterThan(0.55);
    expect(similarity(collins.vector, williams.vector)).toBeLessThan(0.45);
  });

  it('gives different people unlike vectors', () => {
    for (const name of ['crew-1994', 'crew-2005', 'crew-2012'] as const) {
      const crew = faces(name);
      crew.forEach((one, i) => {
        for (const other of crew.slice(i + 1)) {
          expect(similarity(one.vector, other.vector), name).toBeLessThan(0.45);
        }
      });
    }
  });

  it('leaves out a face under 40 px', { timeout: LOADS_MODELS }, async () => {
    const [collins] = faces('collins-1998');
    // At 50 px it is taken: what hides it below is its size, not the detector.
    expect(await engine.find(await faceOfSize(collins, 50))).toHaveLength(1);
    expect(await engine.find(await faceOfSize(collins, 30))).toEqual([]);
  });

  it('finds nothing on a strip of a picture', { timeout: LOADS_MODELS }, async () => {
    for (const [width, height] of [
      [20, 2000],
      [5000, 1],
    ]) {
      const data = new Uint8Array(width * height * 3).fill(128);
      expect(await engine.find({ data, width, height })).toEqual([]);
    }
  });
});
