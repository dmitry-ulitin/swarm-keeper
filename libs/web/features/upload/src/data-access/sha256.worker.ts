import { createSHA256 } from 'hash-wasm';

/** Read size per step: big enough to be fast, small enough to keep memory flat. */
const CHUNK = 8 * 1024 * 1024;

/** The worker's own scope; typed narrowly so this file compiles with the DOM lib. */
const scope = self as unknown as {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<{ file: File }>) => void): void;
};

scope.addEventListener('message', ({ data: { file } }) => {
  void (async () => {
    try {
      const sha = await createSHA256();
      sha.init();
      for (let at = 0; at < file.size; at += CHUNK) {
        sha.update(new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer()));
        scope.postMessage({ read: Math.min(at + CHUNK, file.size) });
      }
      scope.postMessage({ hex: sha.digest('hex') });
    } catch (error) {
      scope.postMessage({ error: String(error) });
    }
  })();
});
