import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Selectable } from 'kysely';
import { type DB, unlessDeadlocked } from '../../database/index.js';
import { contentDisposition, isUuid } from '../assets/index.js';
import {
  EXPORT_MAX_BYTES,
  EXPORT_MAX_ITEMS,
  EXPORT_RETRY,
  EXPORT_URL_SECONDS,
  exportFileName,
  exportTooLarge,
  isLarge,
} from '../exports/index.js';
import { JobsService } from '../jobs/index.js';
import { BLOB_STORAGE, type BlobStorage } from '../storage/index.js';
import { GuestService, type Shared, notFound } from './guest.service.js';
import { same, within, zipFiles } from './zip-files.js';

export const LINK_ZIP = 'link.zip';
export const LINK_ZIP_LARGE = 'link.zip-large';

/** The job that builds one ZIP of a shared album. */
export interface LinkZipJob {
  familyId: string;
  zipId: string;
}

/** The ZIP of a shared album as friends see it. */
export interface GuestZip {
  /** Null while `waiting`: there is nothing of one's own to follow yet. */
  id: string | null;
  status: 'waiting' | 'queued' | 'building' | 'ready' | 'failed' | 'outdated';
  done: number;
  total: number;
  size: number | null;
}

type Row = Selectable<DB['albumLinkZip']>;

/**
 * The one ZIP of an album that all friends share, made by the worker. Its files are what friends
 * saw when it was asked for: one with a file they no longer see is `outdated`, and never sent.
 */
@Injectable()
export class LinkZipService {
  constructor(
    private readonly guests: GuestService,
    private readonly jobs: JobsService,
    @Inject(BLOB_STORAGE) private readonly storage: BlobStorage,
  ) {}

  /**
   * The ZIP of what friends see now: a ready or begun one, else a new one. While one that only
   * lacks what was added since is being made, the answer is to wait. Locks the link's row, so
   * friends who ask at once get one ZIP. The new row also needs the family's, which whoever makes
   * everything private holds while they wait for the link: then it is done again.
   */
  prepare(secret: string): Promise<GuestZip> {
    const work = async ({ trx, familyId, linkId, album }: Shared): Promise<GuestZip> => {
      const { files, bytes } = await zipFiles(trx, album.id);
      if (files.length === 0) {
        throw new UnprocessableEntityException({ code: 'EXPORT_EMPTY', params: {} });
      }
      if (files.length > EXPORT_MAX_ITEMS || bytes > EXPORT_MAX_BYTES) throw exportTooLarge();

      const rows = await trx
        .selectFrom('albumLinkZip')
        .selectAll()
        .where('linkId', '=', linkId)
        .where('status', 'in', ['queued', 'building', 'ready'])
        .orderBy('id', 'desc')
        .execute();
      const ready = rows.find(
        (row) => row.status === 'ready' && !expired(row) && same(row.files, files),
      );
      if (ready) return toGuestZip(ready);
      const making = rows.find((row) => row.status !== 'ready');
      if (making) {
        if (same(making.files, files)) return toGuestZip(making);
        if (within(making.files, files)) {
          const { done, total } = making;
          return { id: null, status: 'waiting', done, total, size: null };
        }
        await trx
          .updateTable('albumLinkZip')
          .set({ status: 'outdated', updatedAt: new Date() })
          .where('id', '=', making.id)
          .execute();
      }

      const createdAt = new Date();
      const row = await trx
        .insertInto('albumLinkZip')
        .values({
          familyId,
          linkId,
          files,
          total: files.length,
          bytes,
          createdAt,
          updatedAt: createdAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const job: LinkZipJob = { familyId, zipId: row.id };
      const queue = isLarge(files.length, bytes) ? LINK_ZIP_LARGE : LINK_ZIP;
      await this.jobs.send(trx, queue, job, EXPORT_RETRY);
      return toGuestZip(row);
    };
    return unlessDeadlocked(() => this.guests.shared(secret, work, { forUpdate: true }));
  }

  get(secret: string, zipId: string): Promise<GuestZip> {
    return this.guests.shared(secret, async (shared) => toGuestZip(await findZip(shared, zipId)));
  }

  async fileUrl(secret: string, zipId: string): Promise<string> {
    const { row, title } = await this.guests.shared(secret, async (shared) => ({
      row: await findZip(shared, zipId),
      title: shared.album.title,
    }));
    if (row.status !== 'ready' || !row.storageKey) {
      throw new HttpException({ code: 'EXPORT_NOT_READY', params: {} }, HttpStatus.CONFLICT);
    }
    // By the title of now: the album may have been renamed since the ZIP was made.
    const name = exportFileName({ kind: 'album', title, createdAt: row.createdAt });
    return this.storage.presignGet(row.storageKey, {
      expiresIn: EXPORT_URL_SECONDS,
      contentType: 'application/zip',
      contentDisposition: contentDisposition(name, 'attachment'),
    });
  }
}

const expired = (row: Row): boolean => row.expiresAt !== null && row.expiresAt <= new Date();

/**
 * This link's ZIP `zipId`, unless it has expired; `outdated`, whatever its state, once it holds a
 * file friends no longer see.
 */
async function findZip({ trx, linkId, album }: Shared, zipId: string): Promise<Row> {
  if (!isUuid(zipId)) throw notFound();
  const row = await trx
    .selectFrom('albumLinkZip')
    .selectAll()
    .where('id', '=', zipId)
    .where('linkId', '=', linkId)
    .executeTakeFirst();
  if (!row || expired(row)) throw notFound();
  const { files } = await zipFiles(trx, album.id);
  return within(row.files, files) ? row : { ...row, status: 'outdated' };
}

const toGuestZip = (row: Row): GuestZip => ({
  id: row.id,
  status: row.status as GuestZip['status'],
  done: row.done,
  total: row.total,
  size: row.status === 'ready' && row.size !== null ? Number(row.size) : null,
});
