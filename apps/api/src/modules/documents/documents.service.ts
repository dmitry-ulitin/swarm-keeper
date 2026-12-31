import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import {
  deleteRights,
  describeRights,
  isUuid,
  mayDelete,
  mayDescribe,
  tagNames,
  type PdfState,
  pdfState,
  visibleAssets,
  visibleWithPages,
  type Edits,
  toEdits,
} from '../assets/index.js';
import { renameTag, setTags } from '../tags/index.js';
import {
  type DocumentPatch,
  type DocumentQuery,
  encodeDocumentCursor,
  encodeOffsetCursor,
} from './document-input.js';
import {
  type DocumentMatch,
  bestPage,
  documentHasAll,
  fragments,
  metadataHasAll,
  textSearch,
} from './text-search.js';
import { setPeople } from './links.js';

export interface DocumentSummary {
  id: string;
  title: string;
  date: string | null;
  tags: string[];
  people: { id: string; name: string }[];
  visibility: 'private' | 'family';
  mine: boolean;
  status: 'processing' | 'ready' | 'failed';
  pageCount: number | null;
  mime: string;
  createdAt: string;
  /** Changes with the picture shown: goes into the URLs of its previews. */
  pictureVersion: number;
  /** Of a document made of pages (A8d): whether its PDF is there; null for others. */
  pdf: PdfState | null;
  /** Where a search's words were found in the text (searches only). */
  match?: DocumentMatch;
}

/** Whether the document's text was read for search: pages read, and those holding any text. */
export interface DocumentText {
  status: 'pending' | 'ready' | 'failed' | null;
  pagesRead: number | null;
  pagesWithText: number | null;
}

export interface DocumentPageItem {
  id: string;
  number: number;
  originalName: string;
  size: number;
  pictureVersion: number;
  edits: Edits;
}

export interface DocumentDetail extends DocumentSummary {
  text: DocumentText;
  originalName: string;
  size: number;
  canEdit: boolean;
  canChangeVisibility: boolean;
  canDelete: boolean;
  canMoveToPhotos: boolean;
  /** How its picture is turned; null for a PDF. */
  edits: Edits | null;
  /** The pictures it is made of, in order; null for a document of one file. */
  pages: DocumentPageItem[] | null;
  /** The owner's: adding pages, and moving and taking out those it has. */
  canArrange: boolean;
}

const PDF = 'application/pdf';
const CURSOR_TEXT = 'YYYY-MM-DD"T"HH24:MI:SS.US';
const notFound = () => new NotFoundException({ code: 'DOCUMENT_NOT_FOUND', params: {} });

/** Live documents the caller sees, with their description, tags and people. */
function documents(trx: Transaction<DB>, ctx: FamilyContext) {
  return visibleAssets(trx, ctx)
    .innerJoin('documentMeta', 'documentMeta.assetId', 'asset.id')
    .innerJoin('blob', 'blob.id', 'asset.blobId')
    .where('asset.kind', '=', 'document')
    .select([
      'asset.id',
      'asset.ownerId',
      'asset.visibility',
      'asset.status',
      'asset.originalName',
      'asset.createdAt',
      'documentMeta.title',
      'blob.mime',
      'blob.size',
      'blob.pageCount',
      'blob.width',
      'blob.height',
      'asset.edits',
      'asset.editsWanted',
      'asset.editsError',
      'asset.pictureVersion',
      'asset.pagesVersion',
      'asset.pdfVersion',
      pdfState.as('pdf'),
      sql<number>`(select count(*) from asset page where page.page_of = asset.id)::int`.as('pages'),
      sql<string | null>`to_char(document_meta.document_date, 'YYYY-MM-DD')`.as('date'),
      sql<string>`to_char(asset.created_at at time zone 'UTC', ${CURSOR_TEXT})`.as('cursorAt'),
      tagNames.as('tags'),
      sql<{ id: string; name: string }[]>`coalesce((select json_agg(json_build_object(
        'id', p.id, 'name', p.name) order by lower(p.name), p.id)
        from asset_person ap join person p on p.id = ap.person_id
        where ap.asset_id = asset.id), '[]')`.as('people'),
    ]);
}

type Row = Awaited<ReturnType<ReturnType<typeof documents>['executeTakeFirstOrThrow']>>;

const mimeOf = (row: Row) => (row.pagesVersion === null ? row.mime : PDF);

function toSummary(row: Row, ctx: FamilyContext): DocumentSummary {
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    tags: row.tags,
    people: row.people,
    visibility: row.visibility as DocumentSummary['visibility'],
    mine: row.ownerId === ctx.userId,
    status: row.status as DocumentSummary['status'],
    // Until its first PDF is made, one made of pages shows its first page's file.
    pageCount: row.pagesVersion === null ? row.pageCount : row.pages,
    mime: mimeOf(row),
    createdAt: new Date(row.createdAt).toISOString(),
    pictureVersion: row.pictureVersion,
    pdf: row.pdf,
  };
}

/** Documents: listing, reading and describing them. */
@Injectable()
export class DocumentsService {
  constructor(private readonly familyDb: FamilyDb) {}

  async list(
    ctx: FamilyContext,
    query: DocumentQuery,
  ): Promise<{ items: DocumentSummary[]; nextCursor: string | null }> {
    return this.familyDb.run(ctx, async (trx) => {
      const search = query.q === null ? null : await textSearch(trx, query.q);
      const byOffset = query.cursor !== null && 'offset' in query.cursor;
      if (query.cursor !== null && byOffset !== (search !== null)) {
        throw new BadRequestException({ code: 'INVALID_REQUEST', params: { field: 'cursor' } });
      }
      let q = documents(trx, ctx);
      if (query.tag !== null) {
        q = q.where(
          sql<boolean>`exists (select 1 from asset_tag at
            where at.asset_id = asset.id and lower(at.name) = lower(${query.tag}))`,
        );
      }
      if (query.person !== null) {
        q = q.where(
          sql<boolean>`exists (select 1 from asset_person ap
            where ap.asset_id = asset.id and ap.person_id = ${query.person}::uuid)`,
        );
      }
      if (query.joinable) {
        q = q
          .where('asset.ownerId', '=', ctx.userId)
          .where('asset.status', '=', 'ready')
          .where('asset.pagesVersion', 'is', null)
          .where('blob.mime', 'like', 'image/%');
      }
      if (search === null) {
        const cursor = query.cursor as { at: string; id: string } | null;
        if (cursor) {
          q = q.where(
            sql<boolean>`(asset.created_at, asset.id) <
              (${cursor.at}::timestamp at time zone 'UTC', ${cursor.id}::uuid)`,
          );
        }
        const rows = await q
          .orderBy('asset.createdAt', 'desc')
          .orderBy('asset.id', 'desc')
          .limit(query.limit + 1)
          .execute();
        const page = rows.slice(0, query.limit);
        return {
          items: page.map((row) => toSummary(row, ctx)),
          nextCursor:
            rows.length > query.limit ? encodeDocumentCursor(page[page.length - 1]!) : null,
        };
      }
      // Every word somewhere; documents whose title, tags or people hold them all come first,
      // then the rest by the rank of their best page, then the newest.
      const offset = (query.cursor as { offset: number } | null)?.offset ?? 0;
      const rows = await q
        .where(documentHasAll(search))
        .leftJoin(bestPage(search).as('best'), (join) => join.onTrue())
        .select([
          metadataHasAll(search).as('metadataHasAll'),
          sql<number | null>`best.page`.as('matchPage'),
          sql<string | null>`best.blob_id`.as('matchBlobId'),
          sql<number | null>`best.text_page`.as('matchTextPage'),
          sql<number | null>`best.more_pages`.as('morePages'),
        ])
        .orderBy(metadataHasAll(search), 'desc')
        .orderBy(sql`coalesce(best.rank, 0)`, 'desc')
        .orderBy('asset.createdAt', 'desc')
        .orderBy('asset.id', 'desc')
        .offset(offset)
        .limit(query.limit + 1)
        .execute();
      const page = rows.slice(0, query.limit);
      const matched = page.flatMap((r) =>
        r.matchPage === null ? [] : [{ blobId: r.matchBlobId!, page: r.matchTextPage! }],
      );
      const found = await fragments(trx, search, matched);
      return {
        items: page.map((row) => {
          const summary = toSummary(row, ctx);
          const fragment =
            row.matchPage === null
              ? undefined
              : found.get(`${row.matchBlobId}:${row.matchTextPage}`);
          return fragment
            ? {
                ...summary,
                match: { page: row.matchPage!, morePages: row.morePages!, ...fragment },
              }
            : summary;
        }),
        nextCursor: rows.length > query.limit ? encodeOffsetCursor(offset + query.limit) : null,
      };
    });
  }

  /**
   * The tags on documents the caller sees, most used first, each in the spelling most used on
   * those documents (never one from a document the caller does not see).
   */
  async tags(ctx: FamilyContext): Promise<{ tags: { name: string; count: number }[] }> {
    const rows = await this.familyDb.run(ctx, (trx) =>
      visibleAssets(trx, ctx)
        .innerJoin('assetTag', 'assetTag.assetId', 'asset.id')
        .where('asset.kind', '=', 'document')
        .groupBy('assetTag.tagId')
        .select([
          sql<string>`mode() within group (order by asset_tag.name)`.as('name'),
          sql<number>`count(*)::int`.as('count'),
        ])
        .orderBy(sql`count(*)`, 'desc')
        .orderBy(sql`lower(mode() within group (order by asset_tag.name))`)
        .execute(),
    );
    return { tags: rows };
  }

  /** Renames a tag on documents alone, for clients older than `POST /tags/rename`. */
  async renameTag(
    ctx: FamilyContext,
    names: { from: string; to: string },
  ): Promise<{ name: string; count: number }> {
    const { name, documents } = await this.familyDb.run(ctx, (trx) =>
      renameTag(trx, ctx, ['document'], names),
    );
    return { name, count: documents };
  }

  async get(ctx: FamilyContext, id: string): Promise<DocumentDetail> {
    return this.familyDb.run(ctx, (trx) => this.readIn(trx, ctx, id));
  }

  async update(ctx: FamilyContext, asked: string, patch: DocumentPatch): Promise<DocumentDetail> {
    return this.familyDb.run(ctx, async (trx) => {
      const asset = await this.lock(trx, ctx, asked);
      const { id } = asset;
      if (!mayDescribe(ctx, await describeRights(trx, ctx), asset)) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
      }
      const now = new Date();
      if (patch.title !== undefined || patch.date !== undefined) {
        await trx
          .updateTable('documentMeta')
          .set({
            ...(patch.title !== undefined && { title: patch.title }),
            ...(patch.date !== undefined && { documentDate: patch.date }),
            updatedAt: now,
          })
          .where('assetId', '=', id)
          .execute();
      }
      if (patch.tagNames !== undefined) await setTags(trx, ctx, id, patch.tagNames);
      if (patch.personIds !== undefined) await setPeople(trx, ctx, id, patch.personIds);
      await trx.updateTable('asset').set({ updatedAt: now }).where('id', '=', id).execute();
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'document.update',
        targetType: 'asset',
        targetId: id,
        params: { fields: Object.keys(patch) },
      });
      return this.readIn(trx, ctx, id);
    });
  }

  /** What was read of its file or, of a document made of pages, of all theirs together. */
  private async text(trx: Transaction<DB>, id: string): Promise<DocumentText> {
    const files = await trx
      .selectFrom('asset')
      .innerJoin('blob', 'blob.id', 'asset.blobId')
      .select(['blob.textStatus as status', 'blob.textPages as pages'])
      .select(
        sql<number>`(select count(*) from blob_page_text t
          where t.blob_id = blob.id and btrim(t.text, E' \t\n\r\f') <> '')::int`.as('withText'),
      )
      .where((eb) =>
        eb.or([
          eb.and([eb('asset.id', '=', id), eb('asset.pagesVersion', 'is', null)]),
          eb('asset.pageOf', '=', id),
        ]),
      )
      .execute();
    const read = files.filter((file) => file.status === 'ready');
    if (read.length > 0 && !files.some((file) => file.status === 'pending')) {
      return {
        status: 'ready',
        pagesRead: read.reduce((sum, file) => sum + (file.pages ?? 0), 0),
        pagesWithText: read.reduce((sum, file) => sum + file.withText, 0),
      };
    }
    const status = files.some((file) => file.status === 'pending')
      ? 'pending'
      : files.every((file) => file.status === 'failed')
        ? 'failed'
        : null;
    return { status, pagesRead: null, pagesWithText: null };
  }

  /** A live document the caller sees, or the one whose page `id` is, locked by this transaction. */
  async lock(trx: Transaction<DB>, ctx: FamilyContext, id: string) {
    const row = await visibleAssets(trx, ctx)
      .where('asset.id', '=', await documentOf(trx, ctx, id))
      .where('asset.kind', '=', 'document')
      .select(['asset.id', 'asset.ownerId', 'asset.visibility', 'asset.pagesVersion'])
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  /** A live document the caller sees, or the one whose page `asked` is, as a client gets it. */
  async readIn(trx: Transaction<DB>, ctx: FamilyContext, asked: string): Promise<DocumentDetail> {
    const id = await documentOf(trx, ctx, asked);
    const row = await documents(trx, ctx).where('asset.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    const rights = await describeRights(trx, ctx);
    const mayArrange = row.ownerId === ctx.userId && rights.updateOwn;
    const picture = mimeOf(row) !== PDF;
    const pages = row.pagesVersion === null ? null : await this.pages(trx, id);
    const together = () => pages!.reduce((sum, page) => sum + page.size, 0);
    return {
      ...toSummary(row, ctx),
      text: await this.text(trx, id),
      originalName: row.originalName,
      size: pages && row.pdfVersion === null ? together() : Number(row.size),
      canEdit: mayDescribe(ctx, rights, row),
      canChangeVisibility: row.ownerId === ctx.userId,
      canDelete: mayDelete(await deleteRights(trx, ctx), ctx, row),
      canMoveToPhotos: mayArrange && picture,
      edits: picture ? toEdits(row) : null,
      pages,
      canArrange: mayArrange && row.status !== 'failed' && (picture || pages !== null),
    };
  }

  /** The pages of a document the caller sees: they are seen with it. */
  private async pages(trx: Transaction<DB>, documentId: string): Promise<DocumentPageItem[]> {
    const rows = await trx
      .selectFrom('asset')
      .innerJoin('blob', 'blob.id', 'asset.blobId')
      .where('asset.pageOf', '=', documentId)
      .select(['asset.id', 'asset.pageNumber', 'asset.originalName', 'asset.pictureVersion'])
      .select(['asset.edits', 'asset.editsWanted', 'asset.editsError'])
      .select(['blob.size', 'blob.width', 'blob.height'])
      .orderBy('asset.pageNumber')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      number: row.pageNumber!,
      originalName: row.originalName,
      size: Number(row.size),
      pictureVersion: row.pictureVersion,
      edits: toEdits(row),
    }));
  }
}

/** The id of the document whose page `id` is, or `id` itself: an old link to a page still works. */
async function documentOf(trx: Transaction<DB>, ctx: FamilyContext, id: string): Promise<string> {
  if (!isUuid(id)) throw notFound();
  const row = await visibleWithPages(trx, ctx)
    .where('asset.id', '=', id)
    .select(['asset.id', 'asset.pageOf'])
    .executeTakeFirst();
  if (!row) throw notFound();
  return row.pageOf ?? row.id;
}
