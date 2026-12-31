import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type FamilyContext, FamilyDb, unlessDeadlocked } from '../../database/index.js';
import { isUuid, releasePerson, visibleAssets } from '../assets/index.js';
import { memberCan } from '../identity/index.js';
import { JobsService } from '../jobs/index.js';
import { type CardInput, type Contact, invalid } from './card-input.js';
import { auditPerson, deletePerson, personNotFound as notFound } from './name-person.js';
import { endsBefore } from './partial-date.js';
import { matches } from './people-search.js';

export interface PersonSummary {
  id: string;
  /** What the family calls them: unique in the family, shown on documents. */
  name: string;
  surname: string | null;
  firstName: string | null;
  middleName: string | null;
  birthDate: string | null;
  deathDate: string | null;
  /** Live documents linked to the person that the caller sees. */
  documentCount: number;
  /** Photos the caller sees that they are named on. */
  photoCount: number;
  /** The face shown for them, always on a photo the caller sees and with a picture. */
  faceId: string | null;
  /** The `pictureVersion` of the photo that face is on; 0 without one. */
  faceVersion: number;
  /** The account the card belongs to, while it is a member of the family. */
  userId: string | null;
}

export interface PersonCard extends PersonSummary {
  /** Faces the caller sees that may be them: what New faces lists as their suggestion. */
  suggestedCount: number;
  birthSurname: string | null;
  note: string | null;
  contacts: Contact[];
  /** Changes with every save; opaque to clients. */
  version: string;
  account: { userId: string; name: string; role: string } | null;
}

/** A card's own fields, in the order the audit log names them. */
const FIELDS = [
  'name',
  'surname',
  'firstName',
  'middleName',
  'birthSurname',
  'birthDate',
  'deathDate',
  'note',
] as const;

const VERSION = sql<string>`to_char(person.updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS')`;

/** A found face has one from the start, a drawn one once the worker made it. */
const HAS_PICTURE = sql<boolean>`(face.blob_face_id is not null or face.picture_key is not null)`;

/** Of the row outside, in the subqueries about a person's faces. */
const PERSON = sql.ref<string>('person.id');

const nameTaken = (id: string) =>
  new ConflictException({ code: 'PERSON_NAME_TAKEN', params: { id } });
const changed = (id: string) => new ConflictException({ code: 'PERSON_CHANGED', params: { id } });
const forbidden = (id: string) => new ForbiddenException({ code: 'FORBIDDEN', params: { id } });
const isMember = (id: string) =>
  new ConflictException({ code: 'PERSON_IS_MEMBER', params: { id } });

/** A write that met another person's name: the unique index on `(family_id, lower(name))`. */
const isNameConflict = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === '23505' &&
  (error as { constraint?: unknown }).constraint === 'person_family_name_key';

function checkDates(birthDate: string | null, deathDate: string | null): void {
  if (birthDate && deathDate && endsBefore(deathDate, birthDate)) throw invalid('deathDate');
}

/** The family's people and their cards: not necessarily users (grandparents, children). */
@Injectable()
export class PeopleService {
  constructor(
    private readonly familyDb: FamilyDb,
    private readonly jobs: JobsService,
  ) {}

  /** By name; with `q`, those whose names or contacts match it. */
  async list(ctx: FamilyContext, q: string | null): Promise<{ people: PersonSummary[] }> {
    const search = q === null ? null : matches(q);
    const people = await this.familyDb.run(ctx, (trx) => {
      const all = this.summaries(trx, ctx);
      return (search ? all.where(search) : all).execute();
    });
    return { people };
  }

  async card(ctx: FamilyContext, id: string): Promise<PersonCard> {
    if (!isUuid(id)) throw notFound(id);
    return this.familyDb.run(ctx, (trx) => this.read(trx, ctx, id));
  }

  async create(ctx: FamilyContext, input: CardInput & { name: string }): Promise<PersonCard> {
    const fields = Object.fromEntries(FIELDS.map((f) => [f, input[f]]));
    checkDates(input.birthDate ?? null, input.deathDate ?? null);
    return this.unlessTaken(ctx, input.name, () =>
      this.familyDb.run(ctx, async (trx) => {
        const { id } = await trx
          .insertInto('person')
          .values({ ...fields, name: input.name, familyId: ctx.familyId, createdBy: ctx.userId })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.setContacts(trx, ctx, id, input.contacts ?? []);
        await auditPerson(trx, ctx, id, 'person.create');
        return this.read(trx, ctx, id);
      }),
    );
  }

  /**
   * Changes the fields given; what is the same already is neither written nor audited. Anyone who
   * uploads may, and everyone their own card.
   */
  async update(ctx: FamilyContext, id: string, input: CardInput): Promise<PersonCard> {
    return this.unlessTaken(ctx, input.name, () =>
      this.familyDb.run(ctx, async (trx) => {
        const row = await this.lock(trx, id);
        if (row.userId !== ctx.userId && !(await this.mayEdit(trx, ctx))) throw forbidden(id);
        if (input.version !== undefined && input.version !== row.version) throw changed(id);
        const fields = FIELDS.filter((f) => input[f] !== undefined && input[f] !== row[f]);
        const values = Object.fromEntries(fields.map((f) => [f, input[f]]));
        const next = { ...row, ...values };
        checkDates(next.birthDate, next.deathDate);
        const contacts =
          input.contacts && !sameContacts(input.contacts, await this.contacts(trx, id))
            ? input.contacts
            : null;
        if (fields.length > 0 || contacts) {
          await trx
            .updateTable('person')
            .set({ ...values, updatedAt: sql`clock_timestamp()` })
            .where('id', '=', id)
            .execute();
        }
        if (contacts) await this.setContacts(trx, ctx, id, contacts);
        if (fields.includes('name')) {
          await auditPerson(trx, ctx, id, 'person.rename', { from: row.name, to: next.name });
        }
        const others = [...fields.filter((f) => f !== 'name'), ...(contacts ? ['contacts'] : [])];
        if (others.length > 0) {
          await auditPerson(trx, ctx, id, 'person.update', { fields: others });
        }
        return this.read(trx, ctx, id);
      }),
    );
  }

  /**
   * Gives the card to a member's account. If another member has it, the two exchange cards;
   * otherwise the member's former card is left without an account.
   */
  async setAccount(ctx: FamilyContext, id: string, userId: string): Promise<PersonCard> {
    if (!isUuid(id)) throw notFound(id);
    return this.familyDb.run(ctx, async (trx) => {
      // The family's row first: changes of accounts go one at a time, so exchanges never cross.
      await trx
        .selectFrom('organization')
        .select('id')
        .where('id', '=', ctx.familyId)
        .forNoKeyUpdate()
        .execute();
      // Then the member's, as giving a newcomer their card does (`ensureCard`): one waits for the other.
      const member = await trx
        .selectFrom('member')
        .select('id')
        .where('organizationId', '=', ctx.familyId)
        .where('userId', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!member) throw new NotFoundException({ code: 'NOT_FOUND', params: { id: userId } });
      const card = await this.lock(trx, id);
      if (card.userId === userId) return this.read(trx, ctx, id);
      const former = await trx
        .selectFrom('person')
        .select('id')
        .where('userId', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      const holder =
        card.userId && (await this.isMember(trx, ctx, card.userId)) ? card.userId : null;
      // An account has one card at a time: both are let go before either is given.
      const give = (person: string, to: string | null) =>
        trx
          .updateTable('person')
          .set({ userId: to, updatedAt: sql`clock_timestamp()` })
          .where('id', '=', person)
          .execute();
      await give(id, null);
      if (former) {
        await give(former.id, holder);
        await auditPerson(trx, ctx, former.id, 'person.account', { from: userId, to: holder });
      }
      await give(id, userId);
      await auditPerson(trx, ctx, id, 'person.account', { from: card.userId, to: userId });
      return this.read(trx, ctx, id);
    });
  }

  /**
   * Chooses the face shown for the person, one named as them on a photo the caller sees; null
   * leaves it to the archive. For those who may change the card. Others see it as far as they see
   * its photo.
   */
  async setFace(ctx: FamilyContext, id: string, faceId: string | null): Promise<PersonCard> {
    if (!isUuid(id)) throw notFound(id);
    return unlessDeadlocked(() =>
      this.familyDb.run(ctx, async (trx) => {
        // Before the card: everyone who changes faces locks in this order.
        const face =
          faceId === null
            ? null
            : await photoFaces(trx, ctx)
                .select('face.id')
                .where('face.id', '=', faceId)
                .where('face.state', '=', 'named')
                .where('face.personId', '=', id)
                .forShare('face')
                .executeTakeFirst();
        const row = await this.lock(trx, id);
        if (row.userId !== ctx.userId && !(await this.mayEdit(trx, ctx))) throw forbidden(id);
        if (face === undefined) throw new NotFoundException({ code: 'NOT_FOUND', params: {} });
        if (row.faceId !== faceId) {
          await trx
            .updateTable('person')
            .set({ faceId, updatedAt: sql`clock_timestamp()` })
            .where('id', '=', id)
            .execute();
          await auditPerson(trx, ctx, id, 'person.update', { fields: ['face'] });
        }
        return this.read(trx, ctx, id);
      }),
    );
  }

  /**
   * Not a member's card. Removes the person, their contacts and links; the documents stay, their
   * sync state is bumped, and the faces named as them are nobody's again.
   */
  async delete(ctx: FamilyContext, id: string): Promise<void> {
    if (!isUuid(id)) throw notFound(id);
    await unlessDeadlocked(() =>
      this.familyDb.run(ctx, async (trx) => {
        await releasePerson(trx, this.jobs, ctx.familyId, id);
        const { userId } = await this.lock(trx, id);
        if (userId && (await this.isMember(trx, ctx, userId))) throw isMember(id);
        // Named while the card was waited for; nobody can name one as them any more.
        await releasePerson(trx, this.jobs, ctx.familyId, id);
        await trx
          .updateTable('asset')
          .set({ updatedAt: new Date() })
          .where('id', 'in', (eb) =>
            eb.selectFrom('assetPerson').select('assetId').where('personId', '=', id),
          )
          .execute();
        await deletePerson(trx, ctx, id);
      }),
    );
  }

  /**
   * Runs a write that may give a person `name`; a name another person has (any case, Postgres's
   * `lower`) is `409 PERSON_NAME_TAKEN` naming them. The failed transaction rolled back, so
   * nothing is written. If the holder is gone by the time we look, the write is tried once more.
   */
  private async unlessTaken<T>(
    ctx: FamilyContext,
    name: string | undefined,
    write: () => Promise<T>,
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await write();
      } catch (error) {
        if (!isNameConflict(error)) throw error;
        const holder = await this.familyDb.run(ctx, (trx) =>
          trx
            .selectFrom('person')
            .select('id')
            .where(sql<string>`lower(name)`, '=', sql<string>`lower(${name})`)
            .executeTakeFirst(),
        );
        if (holder) throw nameTaken(holder.id);
        if (attempt > 0) throw error;
      }
    }
  }

  private summaries(trx: Transaction<DB>, ctx: FamilyContext) {
    const named = photoFaces(trx, ctx)
      .where('face.state', '=', 'named')
      .where('face.personId', 'is not', null);
    /** Of the largest face with a picture. */
    const largest = (of: string) =>
      sql`(array_agg(${sql.ref(of)} order by face.w * face.h desc, face.id)
        filter (where ${HAS_PICTURE}))[1]`;
    // Everybody's at once: person by person it took half a second in a family of 50,000 photos.
    // One photo may have somebody twice: a collage, a mirror.
    const photos = named
      .groupBy('face.personId')
      .select([
        'face.personId',
        sql<number>`count(distinct asset.id)::int`.as('count'),
        largest('face.id').$castTo<string | null>().as('largestFace'),
        largest('asset.pictureVersion').$castTo<number | null>().as('largestVersion'),
      ])
      .as('photos');
    // Nothing when the caller does not see it, it has no picture, or it names somebody else now.
    const chosen = named
      .where('face.personId', '=', PERSON)
      .where('face.id', '=', sql.ref<string>('person.faceId'))
      .where(HAS_PICTURE);
    return trx
      .selectFrom('person')
      .leftJoin('member', (join) =>
        join
          .onRef('member.userId', '=', 'person.userId')
          .onRef('member.organizationId', '=', 'person.familyId'),
      )
      .leftJoin(photos, 'photos.personId', 'person.id')
      .select([
        'person.id',
        'person.name',
        'person.surname',
        'person.firstName',
        'person.middleName',
        'person.birthDate',
        'person.deathDate',
        sql<number>`(select count(*)::int from asset_person ap join asset a on a.id = ap.asset_id
          where ap.person_id = person.id and a.kind = 'document' and a.deleted_at is null
          and (a.owner_id = ${ctx.userId}::uuid or a.visibility = 'family'))`.as('documentCount'),
        sql<number>`coalesce(photos.count, 0)`.as('photoCount'),
        sql<string | null>`coalesce((${chosen.select('face.id')}), photos.largest_face)`.as(
          'faceId',
        ),
        sql<number>`coalesce((${chosen.select('asset.pictureVersion')}), photos.largest_version, 0)`.as(
          'faceVersion',
        ),
        'member.userId',
      ])
      .orderBy(sql`lower(person.name)`)
      .orderBy('person.id');
  }

  /** The whole card, in the caller's transaction. */
  private async read(trx: Transaction<DB>, ctx: FamilyContext, id: string): Promise<PersonCard> {
    const row = await this.summaries(trx, ctx)
      .leftJoin('user', 'user.id', 'member.userId')
      .select([
        // As `groupedFaces` of the faces module has it.
        photoFaces(trx, ctx)
          .where('face.state', '=', 'open')
          .where('face.blobFaceId', 'is not', null)
          .where('face.suggestedId', '=', PERSON)
          .select(sql<number>`count(*)::int`.as('n'))
          .$asScalar()
          .$notNull()
          .as('suggestedCount'),
        'person.birthSurname',
        'person.note',
        VERSION.as('version'),
        'user.name as accountName',
        'member.role as accountRole',
      ])
      .where('person.id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound(id);
    const { accountName, accountRole, ...card } = row;
    return {
      ...card,
      contacts: await this.contacts(trx, id),
      account: card.userId
        ? { userId: card.userId, name: accountName ?? '', role: accountRole ?? '' }
        : null,
    };
  }

  private async contacts(trx: Transaction<DB>, id: string): Promise<Contact[]> {
    const rows = await trx
      .selectFrom('personContact')
      .select(['kind', 'value', 'type', 'label'])
      .where('personId', '=', id)
      .orderBy('position')
      .execute();
    return rows as Contact[];
  }

  /** Makes `contacts` the person's list, in this order. */
  private async setContacts(
    trx: Transaction<DB>,
    ctx: FamilyContext,
    personId: string,
    contacts: Contact[],
  ): Promise<void> {
    await trx.deleteFrom('personContact').where('personId', '=', personId).execute();
    if (contacts.length === 0) return;
    await trx
      .insertInto('personContact')
      .values(
        contacts.map((contact, position) => ({
          ...contact,
          familyId: ctx.familyId,
          personId,
          position,
        })),
      )
      .execute();
  }

  private mayEdit(trx: Transaction<DB>, ctx: FamilyContext): Promise<boolean> {
    return memberCan(trx, ctx.familyId, ctx.userId, 'asset', 'create');
  }

  private async isMember(trx: Transaction<DB>, ctx: FamilyContext, userId: string) {
    const row = await trx
      .selectFrom('member')
      .select('id')
      .where('organizationId', '=', ctx.familyId)
      .where('userId', '=', userId)
      .executeTakeFirst();
    return row !== undefined;
  }

  private async lock(trx: Transaction<DB>, id: string) {
    if (!isUuid(id)) throw notFound(id);
    const row = await trx
      .selectFrom('person')
      .select([...FIELDS, 'id', 'userId', 'faceId', VERSION.as('version')])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw notFound(id);
    return row;
  }
}

/** Faces on photos the caller sees. */
const photoFaces = (trx: Transaction<DB>, ctx: FamilyContext) =>
  visibleAssets(trx, ctx)
    .innerJoin('face', 'face.assetId', 'asset.id')
    .where('asset.kind', '=', 'photo');

function sameContacts(a: Contact[], b: Contact[]): boolean {
  return (
    a.length === b.length &&
    a.every((contact, i) =>
      (['kind', 'value', 'type', 'label'] as const).every((key) => contact[key] === b[i]![key]),
    )
  );
}
