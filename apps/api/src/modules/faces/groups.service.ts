import { Injectable, NotFoundException } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb } from '../../database/index.js';
import { visibleAssets } from '../assets/index.js';
import {
  type FaceCursor,
  type GroupKey,
  type GroupsQuery,
  encodeFaceCursor,
  encodeGroupCursor,
  formatKey,
} from './group-input.js';

/** A face and its place on the upright photo, in fractions of its sides. */
export interface FaceRef {
  id: string;
  assetId: string;
  /** The version of the photo's picture. */
  pictureVersion: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FaceGroup {
  /** `p:<personId>` for a suggestion, `g:<groupId>` for a nameless group. */
  key: string;
  /** Who is suggested; null: nobody knows who this is. */
  person: { id: string; name: string } | null;
  /** Its faces the caller sees. */
  count: number;
  /** The best six of them. */
  faces: FaceRef[];
}

export interface FaceGroupPage {
  /**
   * When the latest face of the list was put there. An answer sends it back, so that it reaches no
   * face its author was not shown.
   */
  asOf: string;
  groups: FaceGroup[];
  nextCursor: string | null;
  /** Groups on this list, all pages. */
  total: number;
  /** Nameless groups of one or two, folded away. */
  rare: number;
  /** Photos the caller sees that were not looked at yet, or whose faces are not grouped yet. */
  waiting: number;
}

export interface GroupFacePage {
  faces: FaceRef[];
  nextCursor: string | null;
}

/** Shown of each group in the list. */
const BEST = 6;
/** A nameless group of fewer faces is rare: passers-by must not bury the family. */
const COMMON = 3;
/** `asOf` of an empty list. */
const LONG_AGO = new Date(0).toISOString();

/** Large and sharp faces first: the area, by how sure the engine was that it is a face. */
const GOODNESS = sql<number>`face.w::float8 * face.h * blob_face.score`;

/** Whose suggestion or which group a face is in: ids of people and of groups never meet. */
const GROUP = sql<string>`coalesce(face.suggested_id, face.group_id)`;

/**
 * The faces the caller sees that wait for an answer: open, on a photo, in a group or suggested to
 * be somebody. Drawn ones have no vector and are in neither.
 */
export function groupedFaces(trx: Transaction<DB>, ctx: FamilyContext) {
  return visibleAssets(trx, ctx)
    .innerJoin('face', 'face.assetId', 'asset.id')
    .where('asset.kind', '=', 'photo')
    .where('face.state', '=', 'open')
    .where('face.blobFaceId', 'is not', null)
    .where((eb) =>
      eb.or([eb('face.suggestedId', 'is not', null), eb('face.groupId', 'is not', null)]),
    );
}

/**
 * New faces: what looks alike, as far as the caller sees it. A group is the same for everybody,
 * but its size, its faces and whether it is there at all depend only on photos they see.
 */
@Injectable()
export class GroupsService {
  constructor(private readonly familyDb: FamilyDb) {}

  async list(ctx: FamilyContext, query: GroupsQuery): Promise<FaceGroupPage> {
    return this.familyDb.run(ctx, async (trx) => {
      // First: a face grouped in between is then counted as waiting and shown as well. The other
      // way round it could be in neither, and the page would say that all is sorted out.
      const waiting = await this.waiting(trx, ctx);
      const rows = await this.pageQuery(trx, ctx, query).execute();
      const { total, rare, latest } = rows[0]!;
      const groups = rows.flatMap(({ suggested, id, count, name, faces }) =>
        id === null ? [] : [{ suggested: suggested!, id, count: count!, name, faces: faces! }],
      );
      const page = groups.slice(0, query.limit);
      return {
        asOf: latest?.toISOString() ?? LONG_AGO,
        groups: page.map(({ name, count, faces, ...key }) => ({
          key: formatKey(key),
          person: key.suggested ? { id: key.id, name: name! } : null,
          count,
          faces,
        })),
        nextCursor: groups.length > query.limit ? encodeGroupCursor(page[page.length - 1]!) : null,
        total,
        rare,
        waiting,
      };
    });
  }

  async faces(
    ctx: FamilyContext,
    key: GroupKey,
    { cursor, limit }: { cursor: FaceCursor | null; limit: number },
  ): Promise<GroupFacePage> {
    return this.familyDb.run(ctx, async (trx) => {
      const group = groupedFaces(trx, ctx).where(
        key.suggested ? 'face.suggestedId' : 'face.groupId',
        '=',
        key.id,
      );
      const rows = await group
        .innerJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
        .select(['face.id', 'face.assetId', 'face.x', 'face.y', 'face.w', 'face.h'])
        .select(['asset.pictureVersion', GOODNESS.as('goodness')])
        .$if(cursor !== null, (q) =>
          q.where(
            sql<boolean>`(-(${GOODNESS}), face.id) > (${-cursor!.goodness}::float8, ${cursor!.id}::uuid)`,
          ),
        )
        .orderBy(GOODNESS, 'desc')
        .orderBy('face.id')
        .limit(limit + 1)
        .execute();
      if (rows.length === 0 && !(await group.select('face.id').limit(1).executeTakeFirst())) {
        throw new NotFoundException({ code: 'NOT_FOUND', params: {} });
      }
      const page = rows.slice(0, limit);
      return {
        faces: page.map(({ id, assetId, pictureVersion, x, y, w, h }) => ({
          ...{ id, assetId, pictureVersion, x, y, w, h },
        })),
        nextCursor: rows.length > limit ? encodeFaceCursor(page[page.length - 1]!) : null,
      };
    });
  }

  /**
   * One page and one group more, each row with the numbers of the whole list; a single row without
   * a group when the page is empty. One statement, so that `latest` is of the very faces shown.
   * The best faces are looked for in all groups of the page at once: group by group it took a
   * second in a family of 50,000 photos.
   */
  private pageQuery(trx: Transaction<DB>, ctx: FamilyContext, query: GroupsQuery) {
    const { rare, person, cursor, limit } = query;
    return trx
      .with('grouped', () =>
        groupedFaces(trx, ctx)
          .select([
            sql<boolean>`face.suggested_id is not null`.as('suggested'),
            GROUP.as('id'),
            sql<number>`count(*)::int`.as('count'),
            sql<Date | null>`max(face.placed_at)`.as('latest'),
          ])
          .groupBy([sql`1`, sql`2`]),
      )
      .with('listed', (qb) =>
        qb
          .selectFrom('grouped')
          .selectAll()
          .where((eb) =>
            rare
              ? eb.and([eb('suggested', '=', false), eb('count', '<', COMMON)])
              : eb.or([eb('suggested', '=', true), eb('count', '>=', COMMON)]),
          )
          .$if(person !== null, (q) => q.where('suggested', '=', true).where('id', '=', person!)),
      )
      .with('totals', (qb) =>
        qb.selectNoFrom((eb) => [
          eb
            .selectFrom('listed')
            .select(sql<number>`count(*)::int`.as('n'))
            .$asScalar()
            .$notNull()
            .as('total'),
          eb
            .selectFrom('listed')
            .select((of) => of.fn.max('latest').as('at'))
            .as('latest'),
          eb
            .selectFrom('grouped')
            .select(sql<number>`count(*)::int`.as('n'))
            .where('suggested', '=', false)
            .where('count', '<', COMMON)
            .$asScalar()
            .$notNull()
            .as('rare'),
        ]),
      )
      .with('page', (qb) =>
        qb
          .selectFrom('listed')
          .select(['suggested', 'id', 'count'])
          .$if(cursor !== null, (q) =>
            q.where(
              sql<boolean>`(not suggested, -count, id)
                > (${!cursor!.suggested}::boolean, ${-cursor!.count}::int, ${cursor!.id}::uuid)`,
            ),
          )
          .orderBy('suggested', 'desc')
          .orderBy('count', 'desc')
          .orderBy('id')
          .limit(limit + 1),
      )
      .with('ranked', (qb) =>
        qb
          .selectFrom(
            groupedFaces(trx, ctx)
              .innerJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
              .select(['face.id', 'face.assetId', 'face.x', 'face.y', 'face.w', 'face.h'])
              .select(['asset.pictureVersion', GROUP.as('groupId'), GOODNESS.as('goodness')])
              .as('face'),
          )
          .innerJoin('page', 'page.id', 'face.groupId')
          .selectAll('face')
          .select(
            sql<number>`row_number() over (partition by face.group_id
              order by face.goodness desc, face.id)`.as('place'),
          ),
      )
      .with('best', (qb) =>
        qb
          .selectFrom('ranked')
          .where('place', '<=', BEST)
          .groupBy('groupId')
          .select([
            'groupId',
            sql<FaceRef[]>`json_agg(json_build_object('id', id, 'assetId', asset_id,
              'pictureVersion', picture_version, 'x', x, 'y', y, 'w', w, 'h', h) order by place)`.as(
              'faces',
            ),
          ]),
      )
      .selectFrom('totals')
      .leftJoin('page', (join) => join.onTrue())
      .leftJoin('best', 'best.groupId', 'page.id')
      .leftJoin('person', (join) =>
        join.onRef('person.id', '=', 'page.id').on('page.suggested', '=', true),
      )
      .select(['totals.total', 'totals.rare', 'totals.latest'])
      .select(['page.suggested', 'page.id', 'page.count', 'person.name', 'best.faces'])
      .orderBy('page.suggested', 'desc')
      .orderBy('page.count', 'desc')
      .orderBy('page.id');
  }

  private async waiting(trx: Transaction<DB>, ctx: FamilyContext): Promise<number> {
    const { count } = await visibleAssets(trx, ctx)
      .innerJoin('blob', 'blob.id', 'asset.blobId')
      .where('asset.kind', '=', 'photo')
      .where((eb) =>
        eb.or([
          eb.and([
            // Without previews it never will be.
            eb('asset.status', '!=', 'failed'),
            eb.or([eb('blob.facesStatus', 'is', null), eb('blob.facesStatus', '=', 'pending')]),
          ]),
          eb.and([
            // Where the current model failed, faces of a former one stay and are never placed.
            eb('blob.facesStatus', '=', 'ready'),
            eb(
              'asset.id',
              'in',
              eb
                .selectFrom('face')
                .select('face.assetId')
                .where('face.state', '=', 'open')
                .where('face.placedAt', 'is', null)
                .where('face.blobFaceId', 'is not', null),
            ),
          ]),
        ]),
      )
      .select(sql<number>`count(*)::int`.as('count'))
      .executeTakeFirstOrThrow();
    return count;
  }
}
