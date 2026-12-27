import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CROP_FACE,
  FACES_RETRY,
  FACES_SAFETY_NET,
  FIND_FACES,
  GROUP_FACES,
} from '../assets/index.js';
import type { JobsService } from '../jobs/index.js';
import type { CropFace } from './crop-face.js';
import { FaceJobs } from './face-jobs.js';
import type { FacesSafetyNet } from './faces-safety-net.js';
import type { FindFaces } from './find-faces.js';
import type { GroupFaces } from './group-faces.js';

describe('FaceJobs', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function start(isWorker = true) {
    const jobs = { isWorker, work: vi.fn(), schedule: vi.fn(), sendNow: vi.fn() };
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await new FaceJobs(
      jobs as unknown as JobsService,
      {} as FindFaces,
      {} as CropFace,
      {} as GroupFaces,
      {} as FacesSafetyNet,
    ).onApplicationBootstrap();
    const worked = jobs.work.mock.calls.map(([name, , options]) => [name, options?.concurrency]);
    return { jobs, worked, warnings: warn.mock.calls.map(([message]) => message as string) };
  }

  it('looks at one photo and groups one family at a time, and runs the safety net nightly and now', async () => {
    const { jobs, worked, warnings } = await start();
    expect(worked).toEqual([
      [FIND_FACES, 1],
      [CROP_FACE, 1],
      [GROUP_FACES, 1],
      [FACES_SAFETY_NET, undefined],
    ]);
    expect(jobs.schedule).toHaveBeenCalledExactlyOnceWith(FACES_SAFETY_NET, '37 3 * * *');
    expect(jobs.sendNow).toHaveBeenCalledExactlyOnceWith(FACES_SAFETY_NET);
    expect(warnings).toEqual([]);
    expect(FACES_RETRY).toEqual({ retryLimit: 3, retryBackoff: true, expireInSeconds: 600 });
  });

  it('without the models says so once, leaves the photos in the queue and still groups', async () => {
    vi.stubEnv('FACE_MODELS_DIR', '/nowhere');
    const { worked, warnings } = await start();
    // The picture of a drawn face needs none.
    expect(worked).toEqual([
      [CROP_FACE, 1],
      [GROUP_FACES, 1],
      [FACES_SAFETY_NET, undefined],
    ]);
    expect(warnings).toEqual(['Face models are missing (pnpm models:fetch): photos wait']);
  });

  it('does nothing in the API', async () => {
    const { jobs, worked } = await start(false);
    expect(worked).toEqual([]);
    expect(jobs.schedule).not.toHaveBeenCalled();
    expect(jobs.sendNow).not.toHaveBeenCalled();
  });
});
