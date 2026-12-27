import { Logger } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import { FaceEngineUnavailable, OnnxFaceEngine } from './face-engine.js';

// As on an image without glibc.
vi.mock('onnxruntime-node', () => {
  throw new Error('Error loading shared library ld-linux-x86-64.so.2');
});

it('where its binary does not load, everything else starts, and photos wait', async () => {
  const said = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  await expect(new OnnxFaceEngine().load()).rejects.toBeInstanceOf(FaceEngineUnavailable);
  await expect(new OnnxFaceEngine().load()).rejects.toBeInstanceOf(FaceEngineUnavailable);
  expect(said).toHaveBeenCalledOnce();
});
