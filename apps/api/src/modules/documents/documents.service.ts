import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { deleteRights, isUuid, mayDelete, visibleAssets } from '../assets/index.js';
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
import { documentRights, mayEditDocument } from './rights.js';
import { moveTag, setPeople, setTags } from './links.js';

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
  /** Where a search's words were found in the text (searches only). */
  match?: DocumentMatch;
}

/** Whether the document's text was read for search: pages read, and those holding any text. */
export interface DocumentText {
  status: 'pending' | 'ready' | 'failed' | null;
  pagesRead: number | null;
  pagesWithText: number | null;
}

export interface DocumentDetail extends DocumentSummary {
  text: DocumentText;
  originalName: string;
  size: number;
  canEdit: boolean;
  canChangeVisibility: boolean;
  canDelete: boolean;
  canMoveToPhotos: boolean;
}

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
      sql<string | null>`to_char(document_meta.document_date, 'YYYY-MM-DD')`.as('date'),
      sql<string>`to_char(asset.created_at at time zone 'UTC', ${CURSOR_TEXT})`.as('cursorAt'),
      sql<string[]>`coalesce((select array_agg(at.name order by lower(at.name), at.tag_id)
        from asset_tag at where at.asset_id = asset.id), '{}')`.as('tags'),
      sql<{ id: string; name: string }[]>`coalesce((select json_agg(json_build_object(
        'id', p.id, 'name', p.name) order by lower(p.name), p.id)
        from asset_person ap join person p on p.id = ap.person_id
        where ap.asset_id = asset.id), '[]')`.as('people'),
    ]);
}

type Row = Awaited<ReturnType<ReturnType<typeof documents>['executeTakeFirstOrThrow']>>;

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
    pageCount: row.pageCount,
    mime: row.mime,
    createdAt: new Date(row.createdAt).toISOString(),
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
          'asset.blobId',
          metadataHasAll(search).as('metadataHasAll'),
          sql<number | null>`best.page`.as('matchPage'),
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
        r.matchPage === null ? [] : [{ blobId: r.blobId, page: r.matchPage }],
      );
      const found = await fragments(trx, search, matched);
      return {
        items: page.map((row) => {
          const summary = toSummary(row, ctx);
          const fragment =
            row.matchPage === null ? undefined : found.get(`${row.blobId}:${row.matchPage}`);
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

  /**
   * Renames a tag on the live documents the caller sees; a name another tag has (any case)
   * merges into it. Other members' private documents keep theirs: unseen, so never touched,
   * and a tag only they carry is TAG_NOT_FOUND.
   */
  async renameTag(
    ctx: FamilyContext,
    input: { from: string; to: string },
  ): Promise<{ name: string; count: number }> {
    return this.familyDb.run(ctx, async (trx) => {
      if (!(await documentRights(trx, ctx)).create) {
        throw new ForbiddenException({ code: 'FORBIDDEN', params: {} });
      }
      const tagNotFound = () => new NotFoundException({ code: 'TAG_NOT_FOUND', params: {} });
      const byName = (name: string) =>
        trx
          .selectFrom('tag')
          .select('id')
          .where(sql<boolean>`lower(name) = lower(${name})`)
          .executeTakeFirst();
      const source = await byName(input.from);
      if (!source) throw tagNotFound();
      const ids = (
        await visibleAssets(trx, ctx)
          .innerJoin('assetTag', 'assetTag.assetId', 'asset.id')
          .where('assetTag.tagId', '=', source.id)
          .where('asset.kind', '=', 'document')
          .select('asset.id')
          .orderBy('asset.id')
          // The links too: a link an edit took off while we waited drops out, as PATCH saw it.
          .forUpdate(['asset', 'assetTag'])
          .execute()
      ).map((row) => row.id);
      if (ids.length === 0) throw tagNotFound();
      await sql`insert into tag (family_id, name) values (${ctx.familyId}::uuid, ${input.to})
        on conflict (family_id, lower(name)) do nothing`.execute(trx);
      const target = await byName(input.to);
      if (!target) throw tagNotFound();
      await moveTag(trx, ctx, ids, source.id, target.id, input.to);
      await trx
        .updateTable('asset')
        .set({ updatedAt: new Date() })
        .where('id', 'in', ids)
        .execute();
      await recordAuditEvent(trx, {
        familyId: ctx.familyId,
        actorId: ctx.userId,
        action: 'tag.rename',
        targetType: 'tag',
        targetId: source.id,
        params: { from: input.from, to: input.to, count: ids.length },
      });
      return { name: input.to, count: ids.length };
    });
  }

  async get(ctx: FamilyContext, id: string): Promise<DocumentDetail> {
    return this.familyDb.run(ctx, (trx) => this.read(trx, ctx, id));
  }

  async update(ctx: FamilyContext, id: string, patch: DocumentPatch): Promise<DocumentDetail> {
    return this.familyDb.run(ctx, async (trx) => {
      const asset = await this.find(trx, ctx, id);
      if (!mayEditDocument(ctx, await documentRights(trx, ctx), asset)) {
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
      return this.read(trx, ctx, id);
    });
  }

  private async text(trx: Transaction<DB>, id: string): Promise<DocumentText> {
    const row = await trx
      .selectFrom('asset')
      .innerJoin('blob', 'blob.id', 'asset.blobId')
      .select(['blob.textStatus', 'blob.textPages'])
      .select(
        sql<number>`(select count(*) from blob_page_text t
          where t.blob_id = blob.id and btrim(t.text, E' \t\n\r\f') <> '')::int`.as('withText'),
      )
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
    const status = row.textStatus as DocumentText['status'];
    return status === 'ready'
      ? { status, pagesRead: row.textPages, pagesWithText: row.withText }
      : { status, pagesRead: null, pagesWithText: null };
  }

  /** A live document the caller sees, locked for the rest of the transaction. */
  private async find(trx: Transaction<DB>, ctx: FamilyContext, id: string) {
    if (!isUuid(id)) throw notFound();
    const row = await visibleAssets(trx, ctx)
      .where('asset.id', '=', id)
      .where('asset.kind', '=', 'document')
      .select(['asset.id', 'asset.ownerId', 'asset.visibility'])
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  private async read(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    id: string,
  ): Promise<DocumentDetail> {
    if (!isUuid(id)) throw notFound();
    const row = await documents(trx, ctx).where('asset.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    const rights = await documentRights(trx, ctx);
    const mine = row.ownerId === ctx.userId;
    return {
      ...toSummary(row, ctx),
      text: await this.text(trx, id),
      originalName: row.originalName,
      size: Number(row.size),
      canEdit: mayEditDocument(ctx, rights, row),
      canChangeVisibility: mine,
      canDelete: mayDelete(await deleteRights(trx, ctx), ctx, row),
      canMoveToPhotos: mine && rights.updateOwn && row.mime !== 'application/pdf',
    };
  }
}
