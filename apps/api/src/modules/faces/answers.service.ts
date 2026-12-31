import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import {
  type Box,
  CROP_FACE,
  FACES_RETRY,
  FACE_MODEL,
  anyOf,
  isUuid,
  markStale,
  orphanKeys,
  requestGrouping,
  visibleAssets,
} from '../assets/index.js';
import { recordAuditEvent } from '../audit/index.js';
import { JobsService } from '../jobs/index.js';
import {
  type NamedPerson,
  type PersonChoice,
  nameToPerson,
  unmakePerson,
} from '../people/index.js';
import type { PhotoFace } from './faces.service.js';
import { formatKey } from './group-input.js';
import { average } from './grouping.js';
import { groupedFaces } from './groups.service.js';
import { faceRights, mayDeleteFace, mayName } from './rights.js';
import type { Target } from './target-input.js';
import { vectorBytes, vectorOf } from './vectors.js';

export interface FaceAnswer {
  /** What Undo takes back. */
  actionId: string;
  /** The faces answered about: of those asked for, the ones still there that the caller sees. */
  count: number;
  /** Who they were named as, or said not to be; null after a deletion. */
  person: NamedPerson | null;
}

export interface RefuseAnswer extends FaceAnswer {
  /** The nameless group a refused suggestion became, and the `asOf` to name it with. */
  key: string | null;
  asOf: string | null;
}

/** A frame just drawn, with what Undo takes back. */
export type MarkedFace = PhotoFace & { actionId: string };

type Kind = 'name' | 'refuse' | 'delete' | 'mark';

/** What an answer changes of a face. */
interface Decided {
  state: 'open' | 'named' | 'deleted';
  personId: string | null;
  namedBy: string | null;
  groupId: string | null;
  suggestedId: string | null;
  similarity: number | null;
  placedAt: Date | string | null;
}

/** A face as it was before an answer, kept in `face_action.before`. */
interface Before extends Decided {
  id: string;
  /** The answer that changed it last. */
  actionId: string | null;
  /** Who saw its photo. */
  visibility: string;
  /** The state the answer left it in. */
  became: Decided['state'];
  /** The answer said for the first time that it is not the action's person. */
  refused: boolean;
}

/** A face an answer is about, locked, on a photo the caller sees. */
type Taken = Awaited<ReturnType<AnswersService['take']>>[number];

/** A nameless face in no group: it waits for the grouping job. */
const WAITING: Decided = {
  ...{ state: 'open', personId: null, namedBy: null },
  ...{ groupId: null, suggestedId: null, similarity: null, placedAt: null },
};

const facesGone = () => new ConflictException({ code: 'FACES_GONE', params: {} });
const notFound = () => new NotFoundException({ code: 'NOT_FOUND', params: {} });

/** Faces on photos the caller sees, deleted ones as well. */
const seenFaces = (trx: Transaction<DB>, ctx: FamilyContext) =>
  visibleAssets(trx, ctx)
    .innerJoin('face', 'face.assetId', 'asset.id')
    .where('asset.kind', '=', 'photo');

/**
 * What people say of faces: who they are, that they are not somebody, that they are nobody's
 * business; and taking any of that back.
 *
 * An answer is one transaction that locks photos, faces, groups and people, in this order and each
 * by id, as everyone who changes faces does. It covers only faces on photos its author sees, and
 * says nothing of others: a face out of sight, one of another family and one that never was are
 * passed over alike.
 */
@Injectable()
export class AnswersService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  /**
   * Names the open faces of the target. One somebody named meanwhile keeps that name. Those taken
   * out of a group are not that person either, and wait for another group.
   */
  name(ctx: FamilyContext, target: Target, who: PersonChoice): Promise<FaceAnswer> {
    return this.write(ctx, async (trx) => {
      const taken = await this.take(trx, ctx, () =>
        targeted(trx, ctx, target).where('face.state', '=', 'open'),
      );
      const [faces, others] = split(taken, target);
      await this.check(trx, ctx, faces, 'name');
      await markStale(
        trx,
        taken.map(({ groupId }) => ({ groupId, personId: null })),
      );
      const { created, ...person } = await nameToPerson(trx, ctx, who);
      await markStale(trx, [{ groupId: null, personId: person.id }]);
      const by = { personId: person.id, namedBy: ctx.userId };
      await this.set(trx, faces, { ...WAITING, state: 'named', ...by });
      await this.set(trx, others, WAITING);
      const refused = await this.refuseFor(trx, ctx, others, person.id);
      const actionId = await this.record(trx, ctx, {
        ...{ kind: 'name', person, created },
        assetIds: taken.map((f) => f.assetId),
        before: [
          ...faces.map((f) => before(f, 'named')),
          ...others.map((f) => before(f, 'open', refused.has(f.id))),
        ],
      });
      return { actionId, count: faces.length, person };
    });
  }

  /**
   * Says that the target's faces are not this person, whether named or only suggested as them: the
   * archive never suggests that for them again. A suggestion refused as a group stays together as
   * a nameless one, at once, so that the caller can say next who it is.
   */
  refuse(ctx: FamilyContext, target: Target, personId: string): Promise<RefuseAnswer> {
    return this.write(ctx, async (trx) => {
      const taken = await this.take(trx, ctx, () =>
        targeted(trx, ctx, target).where((eb) =>
          eb.or([
            eb.and([eb('face.state', '=', 'named'), eb('face.personId', '=', personId)]),
            eb.and([eb('face.state', '=', 'open'), eb('face.suggestedId', '=', personId)]),
          ]),
        ),
      );
      const [faces] = split(taken, target);
      await this.check(trx, ctx, faces, 'name');
      const { name } = await nameToPerson(trx, ctx, { personId });
      await markStale(
        trx,
        faces.map((f) => ({ groupId: null, personId: f.personId })),
      );
      const groupId = 'group' in target ? await this.together(trx, ctx, faces) : null;
      if (groupId === null) {
        await this.set(trx, faces, WAITING);
      } else {
        // They keep their `placed_at`. A later one would become the `asOf` of every list read from
        // now on, and a grouping run under way, whose own time is earlier, could then put faces
        // into a group behind the back of whoever answers from such a list.
        await trx
          .updateTable('face')
          .set({ groupId, suggestedId: null, similarity: null, updatedAt: new Date() })
          .where('id', '=', anyOf(faces.map((f) => f.id)))
          .execute();
      }
      const refused = await this.refuseFor(trx, ctx, faces, personId);
      const person = { id: personId, name };
      const actionId = await this.record(trx, ctx, {
        ...{ kind: 'refuse', person },
        assetIds: faces.map((f) => f.assetId),
        before: faces.map((f) => before(f, 'open', refused.has(f.id))),
      });
      const placed = Math.max(...faces.map((f) => f.placedAt?.getTime() ?? 0));
      return {
        ...{ actionId, count: faces.length, person },
        ...(groupId === null
          ? { key: null, asOf: null }
          : {
              key: formatKey({ suggested: false, id: groupId }),
              asOf: new Date(placed).toISOString(),
            }),
      };
    });
  }

  /** Takes the target's faces off their photos, for everybody and for good; all or nothing. */
  delete(ctx: FamilyContext, target: Target): Promise<FaceAnswer> {
    return this.write(ctx, async (trx) => {
      const taken = await this.take(trx, ctx, () =>
        targeted(trx, ctx, target).where('face.state', '!=', 'deleted'),
      );
      const [faces] = split(taken, target);
      await this.check(trx, ctx, faces, 'delete');
      await markStale(trx, faces);
      await this.set(trx, faces, { ...WAITING, state: 'deleted' });
      const actionId = await this.record(trx, ctx, {
        kind: 'delete',
        assetIds: faces.map((f) => f.assetId),
        before: faces.map((f) => before(f, 'deleted')),
      });
      return { actionId, count: faces.length, person: null };
    });
  }

  /** A frame drawn on a photo by hand, named at once; the worker makes its picture. */
  mark(ctx: FamilyContext, assetId: string, box: Box, who: PersonChoice): Promise<MarkedFace> {
    if (!isUuid(assetId)) throw notFound();
    return this.write(ctx, async (trx) => {
      const photo = await visibleAssets(trx, ctx)
        .select(['asset.id', 'asset.ownerId', 'asset.visibility', 'asset.pictureVersion'])
        .where('asset.id', '=', assetId)
        .where('asset.kind', '=', 'photo')
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (!photo) throw notFound();
      const rights = await faceRights(trx, ctx);
      if (!mayName(rights, photo)) throw forbidden(photo.id);
      const { created, ...person } = await nameToPerson(trx, ctx, who);
      const face = await trx
        .insertInto('face')
        .values({
          ...{ familyId: ctx.familyId, assetId: photo.id, ...box },
          ...{ source: 'drawn', state: 'named', personId: person.id },
          ...{ createdBy: ctx.userId, namedBy: ctx.userId },
        })
        .returning(['id', 'assetId', 'x', 'y', 'w', 'h'])
        .executeTakeFirstOrThrow();
      await this.jobs.send(
        trx,
        CROP_FACE,
        { familyId: ctx.familyId, faceId: face.id },
        FACES_RETRY,
      );
      const actionId = await this.record(trx, ctx, {
        ...{ kind: 'mark', person, created },
        assetIds: [photo.id],
        before: [
          {
            ...WAITING,
            id: face.id,
            actionId: null,
            visibility: photo.visibility,
            became: 'named',
            refused: false,
          },
        ],
      });
      return {
        ...{ ...face, pictureVersion: photo.pictureVersion },
        ...{ state: 'named', person, canName: true, canDelete: true },
        actionId,
      };
    });
  }

  /**
   * Takes back the caller's own answer of the last hour, once. Faces somebody answered about since
   * stay as they are, as do those the caller no longer sees; what the grouping job did is no
   * answer. What they were in may be gone: they wait for the job then.
   */
  async undo(ctx: FamilyContext, actionId: string): Promise<void> {
    if (!isUuid(actionId)) throw notFound();
    await this.write(ctx, async (trx) => {
      const action = await trx
        .selectFrom('faceAction')
        .select(['id', 'kind', 'personId', 'createdPerson', 'before'])
        .where('id', '=', actionId)
        .where('actorId', '=', ctx.userId)
        .where('createdAt', '>', sql<Date>`now() - interval '1 hour'`)
        .executeTakeFirst();
      if (!action) throw notFound();
      const { personId } = action;
      const was = new Map((action.before as unknown as Before[]).map((b) => [b.id, b]));
      const found = await this.take(trx, ctx, () =>
        seenFaces(trx, ctx).where('face.id', '=', anyOf([...was.keys()])),
      );
      const faces = found.filter(
        (f) =>
          f.actionId === action.id &&
          // Deleting a person takes their name off without an answer.
          f.state === was.get(f.id)!.became,
      );
      if (action.kind === 'mark') await this.erase(trx, ctx, faces);
      else await this.restore(trx, faces, was, personId);
      if (action.createdPerson && personId !== null) {
        await unmakePerson(trx, this.jobs, ctx, personId);
      }
      // Two at once: the other one waited for the faces and finds nothing here.
      const gone = await trx
        .deleteFrom('faceAction')
        .where('id', '=', action.id)
        .returning('id')
        .executeTakeFirst();
      if (!gone) throw notFound();
      await this.settle(trx, ctx, {
        ...{ kind: 'undo', actionId: action.id, personId },
        assetIds: faces.map((f) => f.assetId),
      });
    });
  }

  /** One transaction, tried again when it met another that locked in batches or the other way. */
  private write<T>(ctx: FamilyContext, work: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
    return unlessDeadlocked(() => this.familyDb.run(ctx, work));
  }

  /**
   * Locks the faces of a query and their photos, the photos first: hiding, trashing and finding
   * faces do so too. Whatever changed while they were waited for is asked of the query again.
   */
  private async take(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    query: () => ReturnType<typeof seenFaces>,
  ) {
    const found = await query().select(['face.id', 'face.assetId']).execute();
    await trx
      .selectFrom('asset')
      .select('id')
      .where('id', '=', anyOf([...new Set(found.map((f) => f.assetId))]))
      .orderBy('id')
      .forNoKeyUpdate()
      .execute();
    return query()
      .where('face.id', '=', anyOf(found.map((f) => f.id)))
      .select(['face.id', 'face.assetId', 'asset.ownerId', 'asset.visibility'])
      .select(['face.state', 'face.personId', 'face.namedBy', 'face.createdBy'])
      .select(['face.groupId', 'face.suggestedId', 'face.similarity', 'face.placedAt'])
      .select('face.actionId')
      .orderBy('face.id')
      .forUpdate('face')
      .execute();
  }

  /** There is something to answer about, and the caller may, for every face. */
  private async check(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    faces: readonly Taken[],
    action: 'name' | 'delete',
  ): Promise<void> {
    if (faces.length === 0) throw facesGone();
    const rights = await faceRights(trx, ctx);
    const not = faces.find((f) =>
      action === 'name' ? !mayName(rights, f) : !mayDeleteFace(rights, ctx, f),
    );
    if (not) throw forbidden(not.id);
  }

  private async set(
    trx: Transaction<DB>,
    faces: readonly { id: string }[],
    values: Decided,
  ): Promise<void> {
    if (faces.length === 0) return;
    await trx
      .updateTable('face')
      .set({ ...values, updatedAt: new Date() })
      .where('id', '=', anyOf(faces.map((f) => f.id)))
      .execute();
  }

  /** Remembers that these are not the person; returns those it was not known of. */
  private async refuseFor(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    faces: readonly { id: string }[],
    personId: string,
  ): Promise<Set<string>> {
    if (faces.length === 0) return new Set();
    const { rows } = await sql<{ faceId: string }>`insert into face_refusal
        (family_id, face_id, person_id)
      select ${ctx.familyId}::uuid, id, ${personId}::uuid
        from unnest(${faces.map((f) => f.id)}::uuid[]) as id
      on conflict (face_id, person_id) do nothing returning face_id`.execute(trx);
    return new Set(rows.map((r) => r.faceId));
  }

  /**
   * A nameless group for these faces: the family's when any of them is on a family photo, else
   * the caller's own; its average is made of faces of that layer only. Null when none of them has
   * a vector to compare any more.
   */
  private async together(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    faces: readonly Taken[],
  ): Promise<string | null> {
    const shared = faces.filter((f) => f.visibility === 'family');
    const vectors = await trx
      .selectFrom('face')
      .innerJoin('blobFace', 'blobFace.id', 'face.blobFaceId')
      .select('blobFace.vector')
      .where('face.id', '=', anyOf((shared.length > 0 ? shared : faces).map((f) => f.id)))
      .where('blobFace.model', '=', FACE_MODEL)
      .execute();
    if (vectors.length === 0) return null;
    const { vector, size } = average(vectors.map((v) => vectorOf(v.vector)));
    const { id } = await trx
      .insertInto('faceGroup')
      .values({
        familyId: ctx.familyId,
        ownerId: shared.length > 0 ? null : ctx.userId,
        ...{ vector: vectorBytes(vector), size, model: FACE_MODEL },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  /** Puts faces back as they were, as far as what they were in is still there. */
  private async restore(
    trx: Transaction<DB>,
    faces: readonly Taken[],
    was: ReadonlyMap<string, Before>,
    personId: string | null,
  ): Promise<void> {
    if (faces.length === 0) return;
    const former = faces.map((f) => {
      const b = was.get(f.id)!;
      // Who sees the photo changed: a group or a suggestion may rest on private photos the family
      // must learn nothing of, so the job looks anew.
      return b.visibility === f.visibility ? b : { ...b, groupId: null, suggestedId: null };
    });
    // Those they leave, those they return to, and the people suggested for them again, whose
    // averages may have changed in between: the job then looks whether they are still alike.
    await markStale(trx, [
      ...faces,
      ...former,
      ...former.map((f) => ({ groupId: null, personId: f.suggestedId })),
    ]);
    // Locked above, so what is there now stays.
    const there = async (table: 'faceGroup' | 'person', ids: (string | null)[]) => {
      const rows = await trx
        .selectFrom(table)
        .select('id')
        .where('id', '=', anyOf(ids.filter((id) => id !== null)))
        .execute();
      const found = new Set(rows.map((r) => r.id));
      return (id: string | null) => (id !== null && found.has(id) ? id : null);
    };
    const group = await there(
      'faceGroup',
      former.map((f) => f.groupId),
    );
    const person = await there(
      'person',
      former.flatMap((f) => [f.personId, f.suggestedId]),
    );
    const refused = former.filter((f) => f.refused).map((f) => f.id);
    if (personId !== null && refused.length > 0) {
      await trx
        .deleteFrom('faceRefusal')
        .where('personId', '=', personId)
        .where('faceId', '=', anyOf(refused))
        .execute();
    }
    // Whoever else said that it is not them is still right.
    const no = new Set(
      (
        await trx
          .selectFrom('faceRefusal')
          .select(['faceId', 'personId'])
          .where('faceId', '=', anyOf(former.map((f) => f.id)))
          .execute()
      ).map((r) => `${r.faceId} ${r.personId}`),
    );
    const rows = former.map((f) => {
      const row = {
        id: f.id,
        person: person(f.personId),
        suggested: no.has(`${f.id} ${f.suggestedId}`) ? null : person(f.suggestedId),
        grouped: group(f.groupId),
      };
      const placed = row.person ?? row.suggested ?? row.grouped;
      return {
        ...row,
        actionId: f.actionId,
        state: row.person === null ? 'open' : 'named',
        namedBy: row.person === null ? null : f.namedBy,
        similarity: placed === null ? null : f.similarity,
        placedAt: placed === null ? null : f.placedAt,
      };
    });
    await sql`update face set state = v.state, person_id = v.person, suggested_id = v.suggested,
        group_id = v.grouped, similarity = v.similarity, placed_at = v.placed_at,
        action_id = v.action_id, updated_at = now(),
        named_by = (select id from "user" where id = v.named_by)
      from unnest(${rows.map((r) => r.id)}::uuid[], ${rows.map((r) => r.state)}::text[],
        ${rows.map((r) => r.person)}::uuid[], ${rows.map((r) => r.suggested)}::uuid[],
        ${rows.map((r) => r.grouped)}::uuid[], ${rows.map((r) => r.similarity)}::real[],
        ${rows.map((r) => r.placedAt)}::timestamptz[], ${rows.map((r) => r.namedBy)}::uuid[],
        ${rows.map((r) => r.actionId)}::uuid[])
        as v(id, state, person, suggested, grouped, similarity, placed_at, named_by, action_id)
      where face.id = v.id`.execute(trx);
  }

  /** Drawn frames go for good, and their pictures with them. */
  private async erase(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    faces: readonly Taken[],
  ): Promise<void> {
    if (faces.length === 0) return;
    await markStale(trx, faces);
    const gone = await trx
      .deleteFrom('face')
      .where('id', '=', anyOf(faces.map((f) => f.id)))
      .returning('pictureKey')
      .execute();
    await orphanKeys(
      trx,
      ctx.familyId,
      gone.flatMap((f) => f.pictureKey ?? []),
    );
  }

  /**
   * Keeps how the faces were, for Undo, marks them as last changed by this answer, and settles it;
   * returns the action's id.
   */
  private async record(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    action: {
      kind: Kind;
      person?: NamedPerson;
      created?: boolean;
      assetIds: string[];
      before: Before[];
    },
  ): Promise<string> {
    const personId = action.person?.id ?? null;
    const { id } = await trx
      .insertInto('faceAction')
      .values({
        ...{ familyId: ctx.familyId, actorId: ctx.userId, kind: action.kind, personId },
        createdPerson: action.created ?? false,
        before: JSON.stringify(action.before),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('face')
      .set({ actionId: id })
      .where('id', '=', anyOf(action.before.map((b) => b.id)))
      .execute();
    const { kind, assetIds } = action;
    await this.settle(trx, ctx, { kind, actionId: id, personId, assetIds });
    return id;
  }

  /** What every answer ends with: its photos changed, it is in the log, and the job looks. */
  private async settle(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    done: { kind: Kind | 'undo'; actionId: string; personId: string | null; assetIds: string[] },
  ): Promise<void> {
    const assetIds = [...new Set(done.assetIds)];
    await trx
      .updateTable('asset')
      .set({ updatedAt: new Date() })
      .where('id', '=', anyOf(assetIds))
      .execute();
    await recordAuditEvent(trx, {
      ...{ familyId: ctx.familyId, actorId: ctx.userId },
      action: `face.${done.kind}`,
      ...{ targetType: 'face_action', targetId: done.actionId },
      params: { ...(done.personId !== null && { personId: done.personId }), assetIds },
    });
    await requestGrouping(trx, this.jobs, ctx.familyId);
  }
}

const forbidden = (id: string) => new ForbiddenException({ code: 'FORBIDDEN', params: { id } });

/** The faces a target is about, as far as the caller sees them. */
function targeted(trx: Transaction<DB>, ctx: FamilyContext, target: Target) {
  if ('faceIds' in target) {
    return seenFaces(trx, ctx).where('face.id', '=', anyOf(target.faceIds));
  }
  const { group, asOf } = target;
  return (
    groupedFaces(trx, ctx)
      .where(group.suggested ? 'face.suggestedId' : 'face.groupId', '=', group.id)
      // An `asOf` has milliseconds, the database microseconds.
      .where(sql<Date>`date_trunc('milliseconds', face.placed_at)`, '<=', asOf)
  );
}

/** Those answered about, and those taken out. */
function split(taken: readonly Taken[], target: Target): [Taken[], Taken[]] {
  const out = new Set('group' in target ? target.except : []);
  return [taken.filter((f) => !out.has(f.id)), taken.filter((f) => out.has(f.id))];
}

function before(face: Taken, became: Before['became'], refused = false): Before {
  const {
    id,
    actionId,
    visibility,
    personId,
    namedBy,
    groupId,
    suggestedId,
    similarity,
    placedAt,
  } = face;
  const state = face.state as Before['state'];
  return {
    ...{ id, state, personId, namedBy, groupId, suggestedId, similarity, placedAt },
    ...{ actionId, visibility, became, refused },
  };
}
