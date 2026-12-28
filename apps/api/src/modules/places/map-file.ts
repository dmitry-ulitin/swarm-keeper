import { type Stats, constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { HttpException, NotFoundException } from '@nestjs/common';
import { mapDir } from './map-dir.js';

export const MAP_FILE = 'world.pmtiles';

/** The part of the Express response used here. */
export interface FileResponse {
  headersSent: boolean;
  setHeader(name: string, value: string): unknown;
  sendFile(
    file: string,
    options: { root: string; cacheControl: boolean },
    done: (error?: Error & { status?: number }) => void,
  ): void;
}

/**
 * Answers with the map or the part of it asked for (`Range`). It is looked up anew each time: the
 * operator may put another one in its place.
 */
export async function sendMap(res: FileResponse): Promise<void> {
  const root = mapDir();
  let file: Stats;
  try {
    file = await stat(path.join(root, MAP_FILE));
    await access(path.join(root, MAP_FILE), constants.R_OK);
  } catch {
    throw new NotFoundException({ code: 'MAP_NOT_INSTALLED', params: {} });
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, no-cache');
  // Strong, unlike Express's own: by a change of it the web app's reader starts over.
  res.setHeader('ETag', `"${file.size.toString(16)}-${Math.trunc(file.mtimeMs).toString(16)}"`);
  await new Promise<void>((resolve, reject) => {
    // By `root`, as a path through `.map` would be taken for a hidden file.
    res.sendFile(MAP_FILE, { root, cacheControl: false }, (error) => {
      // Once the answer is on its way, an error means that the reader went away.
      if (!error || res.headersSent) resolve();
      else if (error.status === 416) reject(noSuchRange());
      else reject(error);
    });
  });
}

const noSuchRange = () =>
  new HttpException({ code: 'INVALID_REQUEST', params: { field: 'range' } }, 416);
