import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import {
  leaveFamilyAlbums,
  MAX_PAGES,
  type PageBefore,
  type Visibility,
  anyOf,
  describeRights,
  mayDescribe,
  pagesChanged,
  purgeAssets,
  releaseFaces,
  requestFaces,
  requestPdf,
  requestText,
  standsAlone,
  titleFromName,
  uploadedBlob,
  visibleWithPages,
} from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import { MAX_TAGS, setTags } from '../tags/index.js';
import { MAX_PEOPLE } from './document-input.js';
import { type DocumentDetail, DocumentsService } from './documents.service.js';
import { setPeople } from './links.js';
import { invalid, tooManyPages } from './pages-input.js';

/** A picture that is to be a page. */
interface Picture {
  id: string;
  kind: string;
  visibility: Visibility;
  blobId: string;
  originalName: string;
  takenAtLocal: string | null;
}

interface Page {
  id: string;
  blobId: string;
  uploaded: string;
  before: PageBefore;
}

type Locked = Awaited<ReturnType<DocumentsService['lock']>>;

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
      const hidden = pictures.some((p) => p.visibility === 'private');
      const documentId = await this.create(trx, ctx, pictures, {
        ...(await together(trx, pictures)),
        visibility: hidden ? 'private' : 'family',
      });
      await this.audit(trx, ctx, documentId, 'document.join', { pages: pictures.length });
      return documentId;
    });
  }

  /**
   * Adds the caller's own pictures to their document, at the end or so that the first of them is
   * number `at`. They are seen by whoever sees the document. One of a single picture becomes a
   * page of a new document, which is called and linked as it was.
   */
  async add(ctx: FamilyContext, id: string, ids: string[], at?: number): Promise<DocumentDetail> {
    return this.change(ctx, async (trx) => {
      const document = await this.own(trx, ctx, id);
      if (document.pagesVersion === null) {
        if (at !== undefined && at > 2) throw invalid('at');
        if (ids.includes(document.id)) throw notSupported(document.id);
        if (ids.length >= MAX_PAGES) throw tooManyPages();
        const [first] = await this.take(trx, ctx, [document.id]);
        const added = await this.take(trx, ctx, ids);
        const made = await this.create(
          trx,
          ctx,
          at === 1 ? [...added, first!] : [first!, ...added],
          { ...(await together(trx, [first!])), visibility: first!.visibility },
        );
        await this.audit(trx, ctx, made, 'document.pages', { change: 'add' });
        return made;
      }
      const count = (await this.pagesOf(trx, document.id)).length;
      const number = at ?? count + 1;
      if (number > count + 1) throw invalid('at');
      if (count + ids.length > MAX_PAGES) throw tooManyPages();
      const added = await this.take(trx, ctx, ids);
      await trx
        .updateTable('asset')
        .set({ pageNumber: sql`page_number + ${added.length}::int` })
        .where('pageOf', '=', document.id)
        .where('pageNumber', '>=', number)
        .execute();
      await this.staple(trx, ctx, document, added, number);
      return this.changed(trx, ctx, document.id, 'add');
    });
  }

  /** Puts the pages in this order: exactly those there are, or somebody changed them meanwhile. */
  async order(ctx: FamilyContext, id: string, ids: string[]): Promise<DocumentDetail> {
    return this.change(ctx, async (trx) => {
      const document = await this.own(trx, ctx, id);
      const now = (await this.pagesOf(trx, document.id)).map((page) => page.id);
      const asked = new Set(ids);
      if (
        now.length === 0 ||
        ids.length !== now.length ||
        asked.size !== now.length ||
        !now.every((page) => asked.has(page))
      ) {
        throw pagesChangedMeanwhile();
      }
      if (now.every((page, n) => page === ids[n])) return document.id;
      await this.number(trx, ids);
      return this.changed(trx, ctx, document.id, 'move');
    });
  }

  /**
   * Returns a page to where it was before. When one is left, that picture is the document from now
   * on, called and linked as this one, which goes for good.
   */
  async takeOut(ctx: FamilyContext, id: string, pageId: string): Promise<DocumentDetail> {
    return this.change(ctx, async (trx) => {
      const document = await this.own(trx, ctx, id);
      const pages = await this.pagesOf(trx, document.id);
      const page = pages.find((p) => p.id === pageId.toLowerCase());
      if (!page) throw new NotFoundException({ code: 'NOT_FOUND', params: { id: pageId } });
      const left = pages.filter((p) => p !== page);
      await this.release(trx, ctx, document, page);
      if (left.length === 1) {
        await this.audit(trx, ctx, document.id, 'document.pages', { change: 'remove' });
        return this.becomeOne(trx, ctx, document, left[0]!);
      }
      await this.number(
        trx,
        left.map((p) => p.id),
      );
      return this.changed(trx, ctx, document.id, 'remove');
    });
  }

  /** Every page is what it was before; the document goes for good, with what it was called. */
  async split(ctx: FamilyContext, id: string): Promise<{ assetIds: string[] }> {
    const work = async (trx: Transaction<DB>) => {
      const document = await this.own(trx, ctx, id);
      const pages = await this.pagesOf(trx, document.id);
      if (pages.length === 0) throw pagesChangedMeanwhile();
      const assetIds: string[] = [];
      for (const page of pages) assetIds.push(await this.release(trx, ctx, document, page));
      await this.audit(trx, ctx, document.id, 'document.split');
      await this.discard(trx, ctx, document.id);
      return { assetIds };
    };
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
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

  /** Locks a document of the caller's own. */
  private async own(trx: Transaction<DB>, ctx: FamilyContext, id: string): Promise<Locked> {
    const document = await this.documents.lock(trx, ctx, id);
    if (document.ownerId !== ctx.userId) {
      throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
    }
    return document;
  }

  /** The pages of a document the caller locked, locked by id; in their order. */
  private async pagesOf(trx: Transaction<DB>, documentId: string): Promise<Page[]> {
    const rows = await trx
      .selectFrom('asset')
      .where('asset.pageOf', '=', documentId)
      .select(['asset.id', 'asset.blobId', 'asset.pageNumber', 'asset.pageBefore'])
      .select(uploadedBlob.as('uploaded'))
      .orderBy('asset.id')
      .forUpdate()
      .execute();
    return rows
      .sort((a, b) => a.pageNumber! - b.pageNumber!)
      .map(({ id, blobId, uploaded, pageBefore }) => ({
        ...{ id, blobId, uploaded, before: pageBefore as unknown as PageBefore },
      }));
  }

  /** Numbers these pages from 1, in one statement: two never have the same number after one. */
  private async number(trx: Transaction<DB>, ids: string[]): Promise<void> {
    await sql`update asset set page_number = u.n, updated_at = now()
      from unnest(${ids}::uuid[]) with ordinality as u(id, n)
      where asset.id = u.id and asset.page_number <> u.n`.execute(trx);
  }

  private async changed(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    documentId: string,
    change: 'add' | 'move' | 'remove',
  ): Promise<string> {
    await pagesChanged(trx, this.jobs, ctx.familyId, documentId);
    await this.audit(trx, ctx, documentId, 'document.pages', { change });
    return documentId;
  }

  /** The owner's live asset of the same uploaded file, locked: it was restored from the trash. */
  private twinOf(trx: Transaction<DB>, ctx: FamilyContext, page: Page) {
    return trx
      .selectFrom('asset')
      .where('asset.familyId', '=', ctx.familyId)
      .where('asset.ownerId', '=', ctx.userId)
      .where(uploadedBlob, '=', page.uploaded)
      .where('asset.deletedAt', 'is', null)
      .where(standsAlone)
      .select(['asset.id', 'asset.blobId', 'asset.visibility'])
      .forUpdate()
      .executeTakeFirst();
  }

  /**
   * Makes a page what it was before. An owner holds a file once: if they have it elsewhere by now,
   * the page goes for good. Answers the id of the asset that has the file.
   */
  private async release(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    document: Locked,
    page: Page,
  ): Promise<string> {
    const { kind, visibility } = page.before;
    const twin = await this.twinOf(trx, ctx, page);
    if (twin) {
      await this.drop(trx, ctx, page);
      return twin.id;
    }
    await this.unstaple(trx, page.id, { kind, visibility });
    const was = document.visibility as Visibility;
    await this.shownTo(trx, ctx, [{ id: page.id, visibility: was }], visibility);
    if (kind === 'photo') {
      // Its faces, as when a document is made a photo.
      await requestFaces(trx, this.jobs, ctx.familyId, [page.blobId]);
      await releaseFaces(trx, this.jobs, ctx.familyId, [page.id]);
    }
    return page.id;
  }

  private async unstaple(
    trx: Transaction<DB>,
    pageId: string,
    change: { kind: 'photo' | 'document'; visibility: string; deletedAt?: Date },
  ): Promise<void> {
    await trx
      .updateTable('asset')
      .set({ ...change, pageOf: null, pageNumber: null, pageBefore: null, updatedAt: new Date() })
      .where('id', '=', pageId)
      .execute();
  }

  private async drop(trx: Transaction<DB>, ctx: FamilyContext, page: Page): Promise<void> {
    await this.unstaple(trx, page.id, { ...page.before, deletedAt: new Date() });
    await purgeAssets(trx, ctx.familyId, ctx.userId, [page.id], this.jobs);
  }

  /** The record of a document without pages goes for good, and its PDF with it. */
  private async discard(trx: Transaction<DB>, ctx: FamilyContext, id: string): Promise<void> {
    await trx.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', id).execute();
    await purgeAssets(trx, ctx.familyId, ctx.userId, [id], this.jobs);
  }

  /**
   * The picture that is left is the document from now on, or the owner's other asset of that file.
   * Answers its id.
   */
  private async becomeOne(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    document: Locked,
    left: Page,
  ): Promise<string> {
    const { familyId } = ctx;
    const visibility = document.visibility as Visibility;
    const { title, documentDate } = await trx
      .selectFrom('documentMeta')
      .select(['title', 'documentDate'])
      .where('assetId', '=', document.id)
      .executeTakeFirstOrThrow();
    const about = await linksOf(trx, [document.id]);
    const twin = await this.twinOf(trx, ctx, left);
    const { id } = twin ?? left;
    if (twin) {
      await this.drop(trx, ctx, left);
      await this.unstaple(trx, id, { kind: 'document', visibility });
      await this.shownTo(trx, ctx, [twin as { id: string; visibility: Visibility }], visibility);
      await requestText(trx, this.jobs, familyId, [twin.blobId]);
    } else {
      await this.unstaple(trx, id, { kind: 'document', visibility });
    }
    const meta = { title, documentDate };
    await trx
      .insertInto('documentMeta')
      .values({ assetId: id, familyId, ...meta })
      .onConflict((oc) => oc.column('assetId').doUpdateSet({ ...meta, updatedAt: new Date() }))
      .execute();
    await setTags(trx, ctx, id, about.tags);
    await setPeople(trx, ctx, id, about.people);
    await this.discard(trx, ctx, document.id);
    return id;
  }

  private audit(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    targetId: string,
    action: string,
    params?: Record<string, unknown>,
  ) {
    return recordAuditEvent(trx, {
      ...{ familyId: ctx.familyId, actorId: ctx.userId, action, targetType: 'asset', targetId },
      ...(params && { params }),
    });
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
      if (!picture) throw notSupported(id);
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
    about: About & { visibility: Visibility },
  ): Promise<string> {
    const first = pictures[0]!;
    const { familyId, userId: ownerId } = ctx;
    const { visibility } = about;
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
    document: { id: string; visibility: string },
    pictures: Picture[],
    number: number,
  ): Promise<void> {
    const documentId = document.id;
    const visibility = document.visibility as Visibility;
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
    const ids = changed.map((asset) => asset.id);
    if (to === 'private') await leaveFamilyAlbums(trx, ctx, ids);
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
    await releaseFaces(trx, this.jobs, ctx.familyId, ids);
  }
}

const notSupported = (id: string) =>
  new ConflictException({ code: 'PAGE_NOT_SUPPORTED', params: { id } });
const pagesChangedMeanwhile = () => new ConflictException({ code: 'PAGES_CHANGED', params: {} });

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
  const first = pictures[0]!;
  return {
    title: papers.get(first.id)?.title ?? titleFromName(first.originalName),
    date: ids.flatMap((id) => papers.get(id)?.documentDate ?? [])[0] ?? null,
    ...(await linksOf(
      trx,
      ids,
      ids.filter((id) => papers.has(id)),
    )),
  };
}

/** The tags of these assets and the people of these documents, in their order, each once. */
async function linksOf(
  trx: Transaction<DB>,
  ids: string[],
  documentIds = ids,
): Promise<{ tags: string[]; people: string[] }> {
  const tags = await trx
    .selectFrom('assetTag')
    .select(['assetId', 'tagId as key', 'name as value'])
    .where('assetId', '=', anyOf(ids))
    .orderBy('name')
    .execute();
  const people = await trx
    .selectFrom('assetPerson')
    .select(['assetId', 'personId as key', 'personId as value'])
    .where('assetId', '=', anyOf(documentIds))
    .orderBy('personId')
    .execute();
  const distinct = (rows: typeof tags): string[] => {
    const seen = new Map<string, string>();
    for (const { key, value } of ids.flatMap((id) => rows.filter((r) => r.assetId === id))) {
      if (!seen.has(key)) seen.set(key, value);
    }
    return [...seen.values()];
  };
  return {
    tags: distinct(tags).slice(0, MAX_TAGS),
    people: distinct(people).slice(0, MAX_PEOPLE),
  };
}
