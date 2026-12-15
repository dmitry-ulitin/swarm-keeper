import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { MediaError } from './derivatives.js';

// A CommonJS package whose types declare an ES default export: `require` gives the path itself.
const ffmpegStatic = createRequire(import.meta.url)('ffmpeg-static') as string | null;

/** The rendition's shorter side, in pixels. */
const SHORT_SIDE = 720;
const POSTER_TIMEOUT_MS = 60 * 1000;
/** Matches the transcode job's expiry: a stuck ffmpeg is killed before pg-boss gives up. */
const TRANSCODE_TIMEOUT_MS = 6 * 60 * 60 * 1000;
/** What ffmpeg says about input it can never decode; anything else may pass on a retry. */
const UNREADABLE =
  /Invalid data found|moov atom not found|could not find codec parameters|does not contain any stream|no such stream|Output file does not contain|Error opening input/i;

/** ffmpeg from the `ffmpeg-static` package, unless `FFMPEG_PATH` names another binary. */
export function ffmpegPath(): string {
  const path = process.env['FFMPEG_PATH'] || ffmpegStatic;
  if (!path) {
    throw new Error('No ffmpeg binary for this platform: set FFMPEG_PATH');
  }
  return path;
}

/**
 * The rendition's size for a video displayed at `width` × `height`: the shorter side at most
 * 720 px, never upscaled, the aspect kept, both sides even (H.264 with 4:2:0 chroma needs it).
 */
export function renditionSize(width: number, height: number): { width: number; height: number } {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  const shortOut = even(Math.min(SHORT_SIDE, short));
  const longOut = even(Math.round((long * shortOut) / short));
  return width <= height
    ? { width: shortOut, height: longOut }
    : { width: longOut, height: shortOut };
}

/**
 * One upright frame of the video as a PNG, at 1 s or halfway through a shorter video (a 1 s clip
 * has no frame at exactly 1 s); the first frame when the duration is unknown.
 */
export async function extractPoster(
  input: string,
  output: string,
  durationMs: number | null,
): Promise<void> {
  const atMs = durationMs === null ? 0 : Math.min(1000, durationMs / 2);
  if (atMs > 0) {
    try {
      await posterAt(input, output, atMs);
      return;
    } catch (error) {
      // The container may outlast its video track (audio runs on): fall back to the first frame.
      if (!(error instanceof MediaError)) throw error;
    }
  }
  await posterAt(input, output, 0);
}

async function posterAt(input: string, output: string, atMs: number): Promise<void> {
  // ffmpeg turns the frame by the track's rotation by default (autorotate).
  await ffmpeg(
    ['-ss', (atMs / 1000).toFixed(3), '-i', input, '-frames:v', '1', '-f', 'image2', '-y', output],
    POSTER_TIMEOUT_MS,
  );
  await expectOutput(output);
}

/**
 * The 720p rendition: H.264 and AAC in an MP4 with its index first (faststart), so a browser
 * starts playing before the whole file arrives. `size` is the displayed size from
 * `renditionSize`; the rotation is applied, so the output carries none.
 */
export async function transcode720(
  input: string,
  output: string,
  size: { width: number; height: number },
): Promise<void> {
  await ffmpeg(
    // prettier-ignore
    [
      '-i', input,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-vf', `scale=${size.width}:${size.height}`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-movflags', '+faststart',
      '-map_metadata', '-1',
      '-f', 'mp4', '-y', output,
    ],
    TRANSCODE_TIMEOUT_MS,
  );
  await expectOutput(output);
}

function even(n: number): number {
  return Math.max(2, n - (n % 2));
}

async function expectOutput(path: string): Promise<void> {
  const size = await stat(path).then(
    (s) => s.size,
    () => 0,
  );
  if (size === 0) {
    throw new MediaError('CORRUPT_FILE');
  }
}

/** Runs ffmpeg without a shell; an exit for undecodable input is a MediaError. */
function ffmpeg(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-v', 'error', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      // Keep the tail: the reason is at the end, and a long run may log a lot.
      stderr = (stderr + chunk).slice(-8192);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else if (signal === null && UNREADABLE.test(stderr)) {
        reject(new MediaError('CORRUPT_FILE'));
      } else {
        reject(new Error(`ffmpeg failed (${signal ?? `exit ${code}`}): ${stderr.trim()}`));
      }
    });
  });
}
