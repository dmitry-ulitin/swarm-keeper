import { BadRequestException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import type { DB } from '../../database/index.js';
import type { Box } from './face-place.js';
import { anyOf } from './ids.js';

/*
 * Corrections of a picture (A8c). An asset's `blob_id` is the file the archive shows. While that is
 * a corrected copy, `original_blob_id` is the file its owner uploaded, and `edits` say what was
 * done to it. The copy is always made from the uploaded file.
 */

/** Degrees clockwise from the uploaded file as it was shown (upright by its EXIF). */
export type Turn = 0 | 90 | 180 | 270;

/** What was done to the picture shown (`asset.edits`). Other corrections will be other keys. */
export interface PictureEdits {
  turn: 90 | 180 | 270;
}

const TURNS: readonly unknown[] = [0, 90, 180, 270];

/**
 * The file its owner uploaded, in a query over `asset`: what is a duplicate, what is restored and
 * what an archive export holds go by it, never by the file shown.
 */
export const uploadedBlob = sql<string>`coalesce(asset.original_blob_id, asset.blob_id)`;

/** `{ turn }`: the whole turn wanted, not a step. */
export function parseTurn(body: unknown): Turn {
  const turn = (body as { turn?: unknown } | null)?.turn;
  if (!TURNS.includes(turn)) {
    throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'turn' } });
  }
  return turn as Turn;
}

/** The turn of stored edits; none is no turn. */
export const turnOf = (edits: unknown): Turn => (edits as PictureEdits | null)?.turn ?? 0;

export const editsOf = (turn: Turn): PictureEdits | null => (turn === 0 ? null : { turn });

/** How a picture is corrected, as the API tells it. */
export interface Edits {
  /** The turn of the picture shown. */
  turn: Turn;
  /** The turn a copy is being made for; the picture shown changes once it is there. */
  wanted: Turn | null;
  /** The last copy asked for could not be made. */
  failed: boolean;
  /** Grows with every change of the picture shown: goes into the URLs of its previews. */
  pictureVersion: number;
  width: number | null;
  height: number | null;
}

/** `Edits` of an asset's row and the blob it shows. */
export const toEdits = (row: {
  edits: unknown;
  editsWanted: unknown;
  editsError: string | null;
  pictureVersion: number;
  width: number | null;
  height: number | null;
}): Edits => ({
  turn: turnOf(row.edits),
  wanted: row.editsWanted === null ? null : turnOf(row.editsWanted),
  failed: row.editsError !== null,
  pictureVersion: row.pictureVersion,
  width: row.width,
  height: row.height,
});

/** The versions of the pictures these assets show, for the URLs of their previews. */
export async function pictureVersions(
  trx: Transaction<DB>,
  assetIds: readonly string[],
): Promise<Map<string, number>> {
  if (assetIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('asset')
    .select(['id', 'pictureVersion'])
    .where('id', '=', anyOf(assetIds))
    .execute();
  return new Map(rows.map((row) => [row.id, row.pictureVersion]));
}

/** Whether these stored edits ask for the same picture. */
export const sameEdits = (stored: unknown, edits: PictureEdits | null): boolean =>
  turnOf(stored) === turnOf(edits);

/** What is left to turn by. */
export const between = (from: Turn, to: Turn): Turn => ((to - from + 360) % 360) as Turn;

/** Where a place on a picture is once the picture is turned. */
export function turnBox({ x, y, w, h }: Box, by: Turn): Box {
  // A box at the edge may come out below 0 by a rounding error.
  const far = (start: number, side: number) => Math.max(0, 1 - start - side);
  switch (by) {
    case 0:
      return { x, y, w, h };
    case 90:
      return { x: far(y, h), y: x, w: h, h: w };
    case 180:
      return { x: far(x, w), y: far(y, h), w, h };
    case 270:
      return { x: y, y: far(x, w), w: h, h: w };
  }
}
