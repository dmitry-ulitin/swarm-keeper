// Test helpers: families of people with sessions, and assets seeded straight into the database.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import request from 'supertest';
import { type DB, type Database, type FamilyContext, FamilyDb } from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { clientIp, createFamily, createMember, sessionFor } from '../identity/testing.js';

export interface Seed {
  kind?: 'photo' | 'video' | 'document';
  /** A document's title (default: its name); documents get a document_meta row. */
  title?: string;
  mime?: string;
  takenAtLocal?: string | null;
  takenAtOffset?: number | null;
  createdAt?: string;
  visibility?: 'private' | 'family';
  /** Moved to the trash: `true` for now, or when. */
  deleted?: boolean | Date;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  size?: number;
  name?: string;
  camera?: { make: string | null; model: string | null; lens: string | null };
  videoError?: string;
  failed?: boolean;
  /** Another asset's blob, to share its bytes. */
  blobId?: string;
}

export interface Person {
  ctx: FamilyContext;
  name: string;
  get: (path: string) => request.Test;
  post: (path: string, body?: object) => request.Test;
  patch: (path: string, body?: object) => request.Test;
  put: (path: string, body?: object) => request.Test;
  del: (path: string) => request.Test;
}

/** Families of people and seeded assets, for an archive app the spec starts (read lazily). */
export function peopleKit(env: () => { app: INestApplication; db: Database; auth: Auth }) {
  const family = (familyId: Promise<string>) => ({
    person: async (role = 'member'): Promise<Person> => {
      const { app, db, auth } = env();
      const id = await familyId;
      const user = await createMember(db, id, role);
      const authorization = await sessionFor(auth, db, user.id, id);
      const ctx: FamilyContext = { familyId: id, userId: user.id };
      const server = () => request(app.getHttpServer());
      return {
        ctx,
        name: user.email,
        get: (path) =>
          server().get(path).set('Authorization', authorization).set('x-forwarded-for', clientIp()),
        post: (path, body) =>
          server()
            .post(path)
            .set('Authorization', authorization)
            .set('x-forwarded-for', clientIp())
            .send(body),
        patch: (path, body) =>
          server()
            .patch(path)
            .set('Authorization', authorization)
            .set('x-forwarded-for', clientIp())
            .send(body),
        put: (path, body) =>
          server()
            .put(path)
            .set('Authorization', authorization)
            .set('x-forwarded-for', clientIp())
            .send(body),
        del: (path) =>
          server()
            .delete(path)
            .set('Authorization', authorization)
            .set('x-forwarded-for', clientIp()),
      };
    },
  });

  const newFamily = () => family(createFamily(env().db).then((f) => f.familyId));

  /** A blob and an asset straight into the database, as `who`; returns the asset and blob ids. */
  async function seed(who: Person, o: Seed = {}): Promise<{ id: string; blobId: string }> {
    const familyDb = env().app.get(FamilyDb);
    return familyDb.run(who.ctx, async (trx) => {
      const blobId =
        o.blobId ??
        (
          await trx
            .insertInto('blob')
            .values({
              familyId: who.ctx.familyId,
              sha256: randomBytes(32).toString('hex'),
              size: o.size ?? 10,
              mime: o.mime ?? (o.kind === 'video' ? 'video/mp4' : 'image/jpeg'),
              storageKey: `test/${randomUUID()}`,
              width: o.width ?? null,
              height: o.height ?? null,
              durationMs: o.durationMs ?? null,
              processingStatus: o.failed ? 'failed' : 'ready',
              videoError: o.videoError ?? null,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
      if (o.camera) {
        await trx
          .insertInto('photoMeta')
          .values({
            blobId,
            familyId: who.ctx.familyId,
            cameraMake: o.camera.make,
            cameraModel: o.camera.model,
            lens: o.camera.lens,
            raw: '{}',
          })
          .execute();
      }
      const deletedAt = o.deleted === true ? new Date() : o.deleted || null;
      const asset = await trx
        .insertInto('asset')
        .values({
          familyId: who.ctx.familyId,
          ownerId: who.ctx.userId,
          blobId,
          kind: o.kind ?? 'photo',
          originalName: o.name ?? 'a.jpg',
          takenAtLocal: o.takenAtLocal ?? null,
          takenAtOffset: o.takenAtOffset ?? null,
          status: o.failed ? 'failed' : 'ready',
          visibility: o.visibility ?? 'family',
          ...(o.createdAt && { createdAt: o.createdAt }),
          ...(deletedAt && { deletedAt, deletedBy: who.ctx.userId }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (o.kind === 'document') {
        await trx
          .insertInto('documentMeta')
          .values({
            assetId: asset.id,
            familyId: who.ctx.familyId,
            title: o.title ?? o.name ?? 'a',
          })
          .execute();
      }
      return { id: asset.id, blobId };
    });
  }

  const named = (page: object) => ('name' in page ? (page.name as string) : undefined);

  /**
   * A document made of pages (A8d) straight into the database: version 1, its PDF not made yet, so
   * it shows its first page's file. The pages are photos, or documents, seeded as `seed` does, or
   * assets there already.
   */
  async function joined(
    who: Person,
    pages: (Seed | { id: string; blobId: string })[],
    o: { title?: string; visibility?: 'private' | 'family'; deleted?: boolean | Date } = {},
  ): Promise<{ id: string; pages: { id: string; blobId: string }[] }> {
    const visibility = o.visibility ?? 'family';
    const seeded: { id: string; blobId: string }[] = [];
    for (const page of pages) seeded.push('id' in page ? page : await seed(who, page));
    return inFamily(who, async (trx) => {
      const { familyId, userId } = who.ctx;
      const deletedAt = o.deleted === true ? new Date() : o.deleted || null;
      const trashed = deletedAt && { deletedAt, deletedBy: userId };
      const { id } = await trx
        .insertInto('asset')
        .values({
          ...{ familyId, ownerId: userId, blobId: seeded[0]!.blobId, kind: 'document' },
          ...{ originalName: named(pages[0]!) ?? 'a.jpg', status: 'ready', visibility },
          ...{ pagesVersion: 1, ...trashed },
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('documentMeta')
        .values({ assetId: id, familyId, title: o.title ?? 'Joined' })
        .execute();
      for (const [n, page] of seeded.entries()) {
        const { kind = 'photo', visibility: before = 'family' } = pages[n] as Seed;
        await trx
          .updateTable('asset')
          .set({
            ...{ kind: 'page', pageOf: id, pageNumber: n + 1, visibility, ...trashed },
            pageBefore: JSON.stringify({ kind, visibility: before }),
          })
          .where('id', '=', page.id)
          .execute();
      }
      return { id, pages: seeded };
    });
  }

  const inFamily = <T>(who: Pick<Person, 'ctx'>, fn: (trx: Transaction<DB>) => Promise<T>) =>
    env().app.get(FamilyDb).run(who.ctx, fn);

  /** A person's card straight into the database; returns its id. */
  const seedPerson = (who: Pick<Person, 'ctx'>, name: string): Promise<string> =>
    inFamily(who, async (trx) => {
      const { id } = await trx
        .insertInto('person')
        .values({ familyId: who.ctx.familyId, name, createdBy: who.ctx.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      return id;
    });

  /** A face on a photo, confirmed as `personId` unless `o.state` says otherwise. */
  const seedFace = (
    who: Pick<Person, 'ctx'>,
    assetId: string,
    personId: string,
    o: { state?: 'named' | 'suggested' | 'deleted'; x?: number; y?: number } = {},
  ) =>
    inFamily(who, (trx) => {
      const state = o.state ?? 'named';
      return trx
        .insertInto('face')
        .values({
          familyId: who.ctx.familyId,
          assetId,
          x: o.x ?? 0.4,
          y: o.y ?? 0.4,
          w: 0.2,
          h: 0.25,
          source: 'drawn',
          state: state === 'suggested' ? 'open' : state,
          personId: state === 'suggested' ? null : personId,
          suggestedId: state === 'suggested' ? personId : null,
        })
        .execute();
    });

  /** Tags on an asset, found or created by name in any case. */
  const seedTags = (who: Pick<Person, 'ctx'>, assetId: string, names: string[]) =>
    inFamily(who, async (trx) => {
      const { familyId } = who.ctx;
      for (const name of names) {
        await sql`insert into tag (family_id, name) values (${familyId}, ${name})
          on conflict (family_id, lower(name)) do nothing`.execute(trx);
        await sql`insert into asset_tag (family_id, asset_id, tag_id, name)
          select ${familyId}, ${assetId}, id, ${name} from tag
          where lower(name) = lower(${name})`.execute(trx);
      }
    });

  /** Makes somebody who had uploaded a viewer: what they brought stays theirs. */
  const asViewer = (who: Pick<Person, 'ctx'>) =>
    env()
      .db.updateTable('member')
      .set({ role: 'viewer' })
      .where('organizationId', '=', who.ctx.familyId)
      .where('userId', '=', who.ctx.userId)
      .execute();

  return { newFamily, asViewer, seed, joined, seedPerson, seedFace, seedTags, inFamily };
}
