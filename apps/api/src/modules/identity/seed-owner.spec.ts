import type { INestApplication } from '@nestjs/common';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
import type { Auth } from './create-auth.js';
import { seedOwner } from './seed-owner.js';
import { clientIp, ownerDatabase, startAuthApp, uniqueEmail } from './testing.js';

describe('seedOwner', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;

  beforeAll(async () => {
    ({ app, db, auth } = await startAuthApp());
    // The seed is once per installation: start from an installation without families. Archive
    // rows block deleting their family and hide under RLS, so the owner clears them first.
    const owner = ownerDatabase();
    try {
      for (const table of [
        'face_action',
        'face_group',
        'export',
        'audit_event',
        'tombstone',
        'orphan_object',
        'upload',
        'asset_tag',
        'asset_person',
        'document_meta',
        'tag',
        'person',
        'album_asset',
        'album',
        'asset',
        'photo_meta',
        'blob_derivative',
        'blob',
      ] as const) {
        await sql`delete from ${sql.table(table)}`.execute(owner);
      }
    } finally {
      await owner.destroy();
    }
    await db.deleteFrom('organization').execute();
  });

  afterAll(() => app.close());

  async function counts() {
    const count = async (table: 'user' | 'organization' | 'member') =>
      Number(
        (
          await db
            .selectFrom(table)
            .select((eb) => eb.fn.countAll().as('n'))
            .executeTakeFirstOrThrow()
        ).n,
      );
    return {
      users: await count('user'),
      families: await count('organization'),
      members: await count('member'),
    };
  }

  it('creates a verified owner who can sign in, and their family; a second run changes nothing', async () => {
    const input = {
      email: uniqueEmail('founder'),
      password: 'first owner password',
      familyName: 'The Ivanovs',
    };

    expect(await seedOwner(auth, db, input)).toEqual({ created: true });

    const owner = await db
      .selectFrom('user')
      .innerJoin('member', 'member.userId', 'user.id')
      .innerJoin('organization', 'organization.id', 'member.organizationId')
      .select([
        'user.emailVerified',
        'member.role',
        'member.userId',
        'member.organizationId as familyId',
        'organization.name',
        'organization.slug',
      ])
      .where('user.email', '=', input.email)
      .executeTakeFirstOrThrow();
    expect(owner).toMatchObject({ emailVerified: true, role: 'owner', name: 'The Ivanovs' });
    expect(owner.slug).toMatch(/^the-ivanovs/);

    await request(app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .set('x-forwarded-for', clientIp())
      .send({ email: input.email, password: input.password })
      .expect(200);

    const card = await new FamilyDb(db).run(
      { familyId: owner.familyId, userId: owner.userId },
      (trx) => trx.selectFrom('person').select(['name', 'userId']).execute(),
    );
    expect(card).toEqual([{ name: input.email, userId: owner.userId }]);

    const before = await counts();
    expect(await seedOwner(auth, db, input)).toEqual({ created: false });
    expect(await counts()).toEqual(before);

    // A rerun with a corrected (different) email must not add a second owner and family.
    expect(await seedOwner(auth, db, { ...input, email: uniqueEmail('typo-fixed') })).toEqual({
      created: false,
    });
    expect(await counts()).toEqual(before);
  });
});
