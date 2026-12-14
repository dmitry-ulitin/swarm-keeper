import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily, createMember, sessionFor } from '../identity/testing.js';
import { type InitAnswer, sha256, startArchiveApp, uploadClient } from './testing.js';

// The auth security tests on the real upload routes (CLAUDE.md: never skipped).
describe('upload security', () => {
  let app: INestApplication;
  let db: Database;
  let auth: Auth;
  let familyId: string;

  beforeAll(async () => {
    ({ app, db, auth } = await startArchiveApp());
    ({ familyId } = await createFamily(db));
  });
  afterAll(() => app.close());

  const photo = () => {
    const bytes = randomBytes(10);
    return { size: 10, mime: 'image/jpeg', sha256: sha256(bytes), originalName: 'a.jpg' };
  };

  async function memberClient(role: string, inFamily = familyId) {
    const user = await createMember(db, inFamily, role);
    return { user, client: uploadClient(app, await sessionFor(auth, db, user.id, inFamily)) };
  }

  it('does not let a viewer upload', async () => {
    const { client } = await memberClient('viewer');
    await client.init(photo()).expect(403);
  });

  it('keeps another family out of reach', async () => {
    const { client } = await memberClient('member');
    const answer = (await client.init(photo()).expect(201)).body as InitAnswer;

    const other = await createFamily(db);
    const { client: outsider } = await memberClient('owner', other.familyId);
    await outsider.status(answer.uploadId!).expect(404);
    await outsider.complete(answer.uploadId!).expect(404);

    const { user } = await memberClient('member');
    const intoOther = uploadClient(app, await sessionFor(auth, db, user.id, other.familyId));
    await intoOther.init(photo()).expect(403);
  });

  it('drops the rights of someone removed from the family, in the same session', async () => {
    const { user, client } = await memberClient('member');
    await client.init(photo()).expect(201);
    await db.deleteFrom('member').where('userId', '=', user.id).execute();
    await client.init(photo()).expect(403);
  });
});
