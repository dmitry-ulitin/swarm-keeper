import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Transaction } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import {
  type PageBefore,
  type Visibility,
  anyOf,
  describeRights,
  mayDescribe,
  pagesChanged,
  releaseFaces,
  requestPdf,
  requestText,
  titleFromName,
  visibleWithPages,
} from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import { MAX_TAGS, setTags } from '../tags/index.js';
import { MAX_PEOPLE } from './document-input.js';
import { type DocumentDetail, DocumentsService } from './documents.service.js';
import { setPeople } from './links.js';

/** A picture that is to be a page. */
interface Picture {
  id: string;
  kind: string;
  visibility: Visibility;
  blobId: string;
  originalName: string;
  takenAtLocal: string | null;
}

/** What a document is called and linked to. */
interface About {
  title: string;
  date: string | null;
  tags: string[];
  people: string[];
}

/**
 * Documents made of pages (A8d): their owner staples pictures together. A page stays the asset it
 * was, of kind `page`; the document is one of its own, and shows a PDF that the worker makes of
 * them after each change.
 */
@Injectable()
export class DocumentPagesService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly documents: DocumentsService,
    private readonly jobs: JobsService,
  ) {}

  /**
   * One document of the caller's own pictures, by when they were taken, then by name; all or
   * nothing. It has the first one's title and what was known of them all; one private picture
   * makes it private.
   */
  async join(ctx: FamilyContext, ids: string[]): Promise<DocumentDetail> {
    return this.change(ctx, async (trx) => {
      const pictures = (await this.take(trx, ctx, ids)).sort(byTime);
      const documentId = await this.create(trx, ctx, pictures, await together(trx, pictures));
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'document.join',
        targetType: 'asset',
        targetId: documentId,
        params: { pages: pictures.length },
      });
      return documentId;
    });
  }

  /** Asks again for a PDF that could not be made; does nothing for one there or on its way. */
  async retryPdf(ctx: FamilyContext, id: string): Promise<DocumentDetail> {
    return this.change(ctx, async (trx) => {
      const document = await this.documents.lock(trx, ctx, id);
      if (!mayDescribe(ctx, await describeRights(trx, ctx), document)) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
      }
      const failed = await trx
        .updateTable('asset')
        .set({ pdfError: null, updatedAt: new Date() })
        .where('id', '=', document.id)
        .where('pdfError', 'is not', null)
        .returning('id')
        .executeTakeFirst();
      if (failed) await requestPdf(trx, this.jobs, ctx.familyId, document.id);
      return document.id;
    });
  }

  /** `work` answers the id of the document to read once it is done, in the same transaction. */
  private change(
    ctx: FamilyContext,
    work: (trx: Transaction<DB>) => Promise<string>,
  ): Promise<DocumentDetail> {
    return unlessDeadlocked(() =>
      this.familyDb.run(ctx, async (trx) => this.documents.readIn(trx, ctx, await work(trx))),
    );
  }

  /**
   * Locks pictures that are to become pages. Refuses all of them for one the caller does not see
   * (404), does not own (403), or that can be no page (409): a video, a PDF, a broken file, a
   * document made of pages or a page of one.
   */
  private async take(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    ids: readonly string[],
  ): Promise<Picture[]> {
    const rows = await visibleWithPages(trx, ctx)
      .where('asset.familyId', '=', ctx.familyId)
      .where('asset.id', '=', anyOf(ids))
      .select(['asset.id', 'asset.kind', 'asset.visibility', 'asset.blobId', 'asset.ownerId'])
      .select(['asset.originalName', 'asset.takenAtLocal', 'asset.status', 'asset.pagesVersion'])
      .orderBy('asset.id')
      .forUpdate()
      .execute();
    const images = new Set(
      (
        await trx
          .selectFrom('blob')
          .select('id')
          .where('id', '=', anyOf(rows.map((row) => row.blobId)))
          .where('mime', 'like', 'image/%')
          .execute()
      ).map((blob) => blob.id),
    );
    const found = new Map(rows.map((row) => [row.id, row]));
    return ids.map((id) => {
      const row = found.get(id);
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND', params: { id } });
      if (row.ownerId !== ctx.userId) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
      }
      const picture =
        (row.kind === 'photo' || row.kind === 'document') &&
        row.pagesVersion === null &&
        row.status !== 'failed' &&
        images.has(row.blobId);
      if (!picture) throw new ConflictException({ code: 'PAGE_NOT_SUPPORTED', params: { id } });
      if (row.status !== 'ready') {
        throw new ConflictException({ code: 'PAGE_NOT_READY', params: { id } });
      }
      return row as Picture;
    });
  }

  /** A document made of these pictures, locked by the caller, in this order. */
  private async create(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    pictures: Picture[],
    about: About,
  ): Promise<string> {
    const first = pictures[0]!;
    const { familyId, userId: ownerId } = ctx;
    const visibility = pictures.some((p) => p.visibility === 'private') ? 'private' : 'family';
    const { id } = await trx
      .insertInto('asset')
      .values({
        ...{ familyId, ownerId, visibility, kind: 'document', status: 'ready', pagesVersion: 0 },
        ...{ blobId: first.blobId, originalName: first.originalName },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('documentMeta')
      .values({ assetId: id, familyId, title: about.title, documentDate: about.date })
      .execute();
    await setTags(trx, ctx, id, about.tags);
    await setPeople(trx, ctx, id, about.people);
    await this.staple(trx, ctx, { id, visibility }, pictures, 1);
    await pagesChanged(trx, this.jobs, familyId, id);
    return id;
  }

  /** Makes pictures pages of the document, numbered from `number`; whoever sees it sees them. */
  private async staple(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    document: { id: string; visibility: Visibility },
    pictures: Picture[],
    number: number,
  ): Promise<void> {
    const { id: documentId, visibility } = document;
    for (const [n, { id, kind, visibility: was }] of pictures.entries()) {
      const before = { kind, visibility: was } as PageBefore;
      await trx
        .updateTable('asset')
        .set({
          ...{ kind: 'page', pageOf: documentId, pageNumber: number + n, visibility },
          ...{ pageBefore: JSON.stringify(before), updatedAt: new Date() },
        })
        .where('id', '=', id)
        .execute();
    }
    await this.shownTo(trx, ctx, pictures, visibility);
    await requestText(
      trx,
      this.jobs,
      ctx.familyId,
      pictures.map((p) => p.blobId),
    );
  }

  /** What follows when others see these assets, or no longer do. */
  private async shownTo(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    assets: { id: string; visibility: Visibility }[],
    to: Visibility,
  ): Promise<void> {
    const changed = assets.filter((asset) => asset.visibility !== to);
    if (changed.length === 0) return;
    for (const { id, visibility: from } of changed) {
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'asset.visibility',
        targetType: 'asset',
        targetId: id,
        params: { from, to },
      });
    }
    await releaseFaces(
      trx,
      this.jobs,
      ctx.familyId,
      changed.map((asset) => asset.id),
    );
  }
}

/** By when they were taken, those that do not say last; then by name. */
function byTime(a: Picture, b: Picture): number {
  const [one, other] = [a.takenAtLocal ?? '~', b.takenAtLocal ?? '~'];
  if (one !== other) return one < other ? -1 : 1;
  return (
    a.originalName.localeCompare(b.originalName, 'en', { numeric: true }) || (a.id < b.id ? -1 : 1)
  );
}

/** What is known of the pictures together, as far as a document holds it. */
async function together(trx: Transaction<DB>, pictures: Picture[]): Promise<About> {
  const ids = pictures.map((p) => p.id);
  const papers = new Map(
    (
      await trx
        .selectFrom('documentMeta')
        .select(['assetId', 'title', 'documentDate'])
        .where(
          'assetId',
          '=',
          anyOf(pictures.filter((p) => p.kind === 'document').map((p) => p.id)),
        )
        .execute()
    ).map((row) => [row.assetId, row]),
  );
  const tags = await trx
    .selectFrom('assetTag')
    .select(['assetId', 'tagId', 'name'])
    .where('assetId', '=', anyOf(ids))
    .orderBy('name')
    .execute();
  const people = await trx
    .selectFrom('assetPerson')
    .select(['assetId', 'personId'])
    .where('assetId', '=', anyOf([...papers.keys()]))
    .orderBy('personId')
    .execute();
  /** Each once, in the order of the pages. */
  const distinct = <T extends { assetId: string }>(rows: T[], key: (row: T) => string): T[] => {
    const seen = new Map<string, T>();
    for (const row of ids.flatMap((id) => rows.filter((r) => r.assetId === id))) {
      if (!seen.has(key(row))) seen.set(key(row), row);
    }
    return [...seen.values()];
  };
  const first = pictures[0]!;
  return {
    title: papers.get(first.id)?.title ?? titleFromName(first.originalName),
    date: ids.flatMap((id) => papers.get(id)?.documentDate ?? [])[0] ?? null,
    tags: distinct(tags, (row) => row.tagId)
      .map((row) => row.name)
      .slice(0, MAX_TAGS),
    people: distinct(people, (row) => row.personId)
      .map((row) => row.personId)
      .slice(0, MAX_PEOPLE),
  };
}
