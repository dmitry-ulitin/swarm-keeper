import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { sendMap } from './map-file.js';

const MAP = fileURLToPath(new URL('../../../test/fixtures/map', import.meta.url));
/** A response that fails with `error` before anything has been sent. */
const failing = (error: Error) => ({
  headersSent: false,
  setHeader: () => undefined,
  sendFile: (_file: string, _options: object, done: (error?: Error) => void) => done(error),
});

describe('sendMap', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('a reader that went away before the answer is no error: a moving map does so all the time', async () => {
    vi.stubEnv('MAP_DIR', MAP);
    const aborted = Object.assign(new Error('Request aborted'), { code: 'ECONNABORTED' });
    await expect(sendMap(failing(aborted))).resolves.toBeUndefined();
  });

  it('any other failure is', async () => {
    vi.stubEnv('MAP_DIR', MAP);
    await expect(sendMap(failing(new Error('disk')))).rejects.toThrow('disk');
  });
});
