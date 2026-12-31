import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
import { JobsService } from '../jobs/index.js';
import {
  BLOB_STORAGE,
  type BlobStorage,
  type CompletedPart,
  STORAGE_ENV,
  type StorageEnv,
  blobKey,
} from '../storage/index.js';
import { isUuid } from './ids.js';
import { VERIFY_UPLOAD, type VerifyUploadJob } from './jobs.js';
import { documentOrSelf, kindShown } from './pages.js';
import { partPlan } from './part-plan.js';
import type { AssetKind, UploadInput } from './upload-input.js';

/**
 * Verification reads the whole object: give a 20 GiB file on slow storage time, and ride out a
 * storage outage with backed-off retries. Cleanup fails what is still verifying after a day.
 */
const VERIFY_RETRY = { retryLimit: 8, retryBackoff: true, expireInSeconds: 2 * 60 * 60 };

/** Presigned URLs last hours, not minutes: a part must finish over a slow connection. */
export const PRESIGN_SECONDS = 6 * 60 * 60;

export type UploadStatus = 'pending' | 'verifying' | 'done' | 'failed';

export interface PartUrl {
  partNumber: number;
  url: string;
}

export type InitResult =
  | { status: 'exists'; assetId: string; kind: AssetKind }
  | { status: 'upload'; uploadId: string; partSize: number; parts: PartUrl[] };

export interface StatusResult {
  status: UploadStatus;
  assetId?: string;
  errorCode?: string;
}

interface UploadRow {
  id: string;
  familyId: string;
  blobId: string;
  size: number;
  mime: string;
  partSize: number;
  multipartUploadId: string | null;
  status: UploadStatus;
  assetId: string | null;
  errorCode: string | null;
}

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', params: {} });
const incomplete = () => new ConflictException({ code: 'UPLOAD_INCOMPLETE', params: {} });
const invalid = (field: string) =>
  new BadRequestException({ code: 'INVALID_REQUEST', params: { field } });

/**
 * The upload protocol (backend.md, "Upload"): bytes go straight to storage; the API registers,
 * completes and queues verification. Storage calls never run inside a family transaction.
 */
@Injectable()
export class UploadsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
    @Inject(STORAGE_ENV) private readonly env: StorageEnv,
  ) {}

  get maxBytes(): number {
    return this.env.uploadMaxBytes;
  }

  async init(ctx: FamilyContext, input: UploadInput): Promise<InitResult> {
    // Trusts the claimed hash: the answer only names an asset the caller can already see.
    // A document upload ends with a document of the caller's own, so only theirs count. A photo
    // upload counts the family's photos and videos, never their documents: the caller would be
    // told it exists and find nothing in the timeline.
    const existing = await this.familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('asset')
        // Its uploaded file, or the corrected copy shown instead (A8c).
        .innerJoin('blob', (join) =>
          join.on((eb) =>
            eb.or([
              eb('blob.id', '=', eb.ref('asset.blobId')),
              eb('blob.id', '=', eb.ref('asset.originalBlobId')),
            ]),
          ),
        )
        // A page (A8d) is no asset one can open: its document is.
        .select([documentOrSelf.as('id'), 'asset.kind'])
        .where('blob.sha256', '=', input.sha256)
        .where('asset.deletedAt', 'is', null)
        .where((eb) =>
          input.kind === 'document'
            ? eb('asset.ownerId', '=', ctx.userId)
            : eb.or([
                eb('asset.ownerId', '=', ctx.userId),
                eb.and([
                  eb('asset.visibility', '=', 'family'),
                  eb('asset.kind', 'in', ['photo', 'video']),
                ]),
              ]),
        )
        .orderBy(sql`asset.owner_id = ${ctx.userId}`, 'desc')
        .orderBy('asset.createdAt')
        .executeTakeFirst(),
    );
    if (existing) {
      return { status: 'exists', assetId: existing.id, kind: kindShown(existing.kind) };
    }

    const { rows } = await sql<{ id: string }>`select uuidv7() as id`.execute(this.db);
    const blobId = rows[0]!.id;
    const key = blobKey(ctx.familyId, blobId);
    const { partSize, partCount } = partPlan(input.size);
    // Always multipart, even for one part: completing it kills every part URL, so nobody can
    // overwrite the original after verification. A presigned PUT would stay valid for hours.
    const multipartUploadId = await this.storage.createMultipart(key, input.mime);

    const upload = await this.familyDb.run(ctx, (trx) =>
      trx
        .insertInto('upload')
        .values({
          familyId: ctx.familyId,
          ownerId: ctx.userId,
          blobId,
          size: input.size,
          mime: input.mime,
          claimedSha256: input.sha256,
          originalName: input.originalName,
          fileModifiedAt: input.fileModifiedAt ?? null,
          kind: input.kind,
          multipartUploadId,
          partSize,
        })
        .returning('id')
        .executeTakeFirstOrThrow(),
    );
    const numbers = Array.from({ length: partCount }, (_, i) => i + 1);
    return {
      status: 'upload',
      uploadId: upload.id,
      partSize,
      parts: await this.presign({ familyId: ctx.familyId, blobId, multipartUploadId }, numbers),
    };
  }

  /** Fresh URLs for parts whose URLs expired; counts as activity for the cleanup job. */
  async parts(ctx: FamilyContext, id: string, partNumbers: unknown): Promise<{ parts: PartUrl[] }> {
    const upload = await this.find(ctx, id);
    if (upload.status !== 'pending') {
      throw notFound();
    }
    const count = partCount(upload);
    if (
      !Array.isArray(partNumbers) ||
      partNumbers.length === 0 ||
      partNumbers.length > count ||
      !partNumbers.every((n) => Number.isInteger(n) && n >= 1 && n <= count)
    ) {
      throw invalid('partNumbers');
    }
    await this.touch(ctx, id);
    return { parts: await this.presign(upload, partNumbers as number[]) };
  }

  /**
   * Completes the object in storage, checks its size and queues verification together with the
   * status change. Returns `queued: false` with the current status when it was already past
   * pending, so a retried complete is harmless.
   */
  async complete(
    ctx: FamilyContext,
    id: string,
    parts: unknown,
  ): Promise<{ queued: boolean; result: StatusResult }> {
    const upload = await this.find(ctx, id);
    if (upload.status !== 'pending') {
      return { queued: false, result: statusOf(upload) };
    }
    const key = blobKey(upload.familyId, upload.blobId);
    let assembled = false;
    if (upload.multipartUploadId) {
      const list = parseParts(parts, partCount(upload));
      try {
        await this.storage.completeMultipart(key, upload.multipartUploadId, list);
        assembled = true;
      } catch {
        // Wrong ETags or parts not uploaded yet; or a previous complete already assembled the
        // object, which the size check below accepts.
      }
    }
    const head = await this.storage.head(key);
    if (!head || head.size !== upload.size) {
      if (assembled) {
        // The multipart upload is used up: no retry can fix it, so it ends here.
        await this.familyDb.run(ctx, (trx) =>
          trx
            .updateTable('upload')
            .set({ status: 'failed', errorCode: 'UPLOAD_INCOMPLETE', updatedAt: new Date() })
            .where('id', '=', id)
            .where('status', '=', 'pending')
            .execute(),
        );
        await this.storage.delete(key);
      }
      throw incomplete();
    }
    const queued = await this.familyDb.run(ctx, async (trx) => {
      const moved = await trx
        .updateTable('upload')
        .set({ status: 'verifying', lastActivityAt: new Date(), updatedAt: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .returning('id')
        .executeTakeFirst();
      if (moved) {
        const job: VerifyUploadJob = { familyId: ctx.familyId, userId: ctx.userId, uploadId: id };
        await this.jobs.send(trx, VERIFY_UPLOAD, job, VERIFY_RETRY);
      }
      return moved !== undefined;
    });
    if (queued) {
      return { queued, result: { status: 'verifying' } };
    }
    return { queued, result: statusOf(await this.find(ctx, id)) };
  }

  async status(ctx: FamilyContext, id: string): Promise<StatusResult> {
    return statusOf(await this.find(ctx, id));
  }

  /** The caller's own upload; anyone else's, in this family or not, is not found. */
  private async find(ctx: FamilyContext, id: string): Promise<UploadRow> {
    if (!isUuid(id)) {
      throw notFound();
    }
    const row = await this.familyDb.run(ctx, (trx) =>
      trx
        .selectFrom('upload')
        .select([
          'id',
          'familyId',
          'blobId',
          'size',
          'mime',
          'partSize',
          'multipartUploadId',
          'status',
          'assetId',
          'errorCode',
        ])
        .where('id', '=', id)
        .where('ownerId', '=', ctx.userId)
        .executeTakeFirst(),
    );
    if (!row) {
      throw notFound();
    }
    return {
      ...row,
      size: Number(row.size),
      partSize: Number(row.partSize),
      status: row.status as UploadStatus,
    };
  }

  private touch(ctx: FamilyContext, id: string): Promise<unknown> {
    return this.familyDb.run(ctx, (trx) =>
      trx
        .updateTable('upload')
        .set({ lastActivityAt: new Date(), updatedAt: new Date() })
        .where('id', '=', id)
        .execute(),
    );
  }

  private presign(
    upload: Pick<UploadRow, 'familyId' | 'blobId' | 'multipartUploadId'>,
    partNumbers: number[],
  ): Promise<PartUrl[]> {
    const key = blobKey(upload.familyId, upload.blobId);
    const uploadId = upload.multipartUploadId;
    if (!uploadId) {
      throw new Error('Upload has no multipart upload id');
    }
    return Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.presignPart(key, uploadId, partNumber, PRESIGN_SECONDS),
      })),
    );
  }
}

function statusOf(upload: Pick<UploadRow, 'status' | 'assetId' | 'errorCode'>): StatusResult {
  return {
    status: upload.status,
    ...(upload.assetId ? { assetId: upload.assetId } : {}),
    ...(upload.errorCode ? { errorCode: upload.errorCode } : {}),
  };
}

function partCount(upload: Pick<UploadRow, 'size' | 'partSize'>): number {
  return Math.max(1, Math.ceil(upload.size / upload.partSize));
}

/** Every part 1..count exactly once: S3 would otherwise assemble a subset and use up the upload. */
function parseParts(parts: unknown, count: number): CompletedPart[] {
  if (
    !Array.isArray(parts) ||
    parts.length !== count ||
    !parts.every(
      (p) =>
        p &&
        typeof p === 'object' &&
        Number.isInteger((p as CompletedPart).partNumber) &&
        typeof (p as CompletedPart).etag === 'string',
    )
  ) {
    throw invalid('parts');
  }
  const list = (parts as CompletedPart[])
    .map(({ partNumber, etag }) => ({ partNumber, etag }))
    .sort((x, y) => x.partNumber - y.partNumber);
  if (!list.every((p, i) => p.partNumber === i + 1)) {
    throw invalid('parts');
  }
  return list;
}
