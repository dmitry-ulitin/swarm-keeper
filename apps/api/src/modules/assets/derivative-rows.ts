import type { Transaction } from 'kysely';
import type { DB } from '../../database/index.js';

export const DERIVATIVE_MIME = 'image/webp';

/** A stored derivative of a blob: previews, and a video's rendition. */
export interface DerivativeRow {
  kind: 'thumb_256' | 'thumb_512' | 'preview_1440' | 'video_720';
  storageKey: string;
  mime: string;
  size: number;
  width: number;
  height: number;
}

/** Records a derivative; a rerun overwrites the row (its key never changes). */
export async function upsertDerivative(
  trx: Transaction<DB>,
  familyId: string,
  blobId: string,
  { kind, ...row }: DerivativeRow,
): Promise<void> {
  await trx
    .insertInto('blobDerivative')
    .values({ familyId, blobId, kind, ...row })
    .onConflict((oc) => oc.columns(['blobId', 'kind']).doUpdateSet(row))
    .execute();
}
