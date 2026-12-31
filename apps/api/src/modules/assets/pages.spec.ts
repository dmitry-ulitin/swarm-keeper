import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { lockWithDocument, withPages } from './pages.js';
import { peopleKit } from './people.testing.js';
import { startArchiveApp, withCopy } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed, joined, inFamily } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startArchiveApp());
});
afterAll(() => app.close());

const TWO = [{ name: 'front.jpg' }, { name: 'back.jpg' }];

describe('pages of a document', () => {
  it('are no assets one can name', async () => {
    const who = await newFamily().person('admin');
    const { pages } = await joined(who, TWO);
    const id = pages[1]!.id;
    const ids = [id];
    const gone = { code: 'NOT_FOUND', params: { id } };
    for (const [path, body] of [
      ['/assets/delete', { ids }],
      ['/assets/restore', { ids }],
      ['/trash/purge', { ids }],
      ['/assets/visibility', { ids, visibility: 'private' }],
      ['/assets/kind', { ids, kind: 'photo' }],
      ['/assets/favorite', { ids, favorite: true }],
    ] as const) {
      expect((await who.post(path, body).expect(404)).body, path).toEqual(gone);
    }
    await who.get(`/assets/${id}`).expect(404);
    await who.get(`/assets/${id}/details`).expect(404);
    await who.patch(`/assets/${id}`, { description: 'x' }).expect(404);
  });

  it('give their pictures to whoever sees the document', async () => {
    const family = newFamily();
    const [owner, other] = [await family.person(), await family.person('viewer')];
    const shown = await joined(owner, TWO);
    const mine = await joined(owner, TWO, { visibility: 'private' });
    for (const { pages } of [shown, mine]) await withCopy(app, owner.ctx, pages[0]!.id);
    for (const path of ['thumb?size=256', 'preview', 'file', 'original']) {
      await owner.get(`/assets/${mine.pages[0]!.id}/${path}`).expect(302);
      await other.get(`/assets/${shown.pages[0]!.id}/${path}`).expect(302);
      await other.get(`/assets/${mine.pages[0]!.id}/${path}`).expect(404);
    }
    await other.get(`/assets/${shown.pages[0]!.id}/edits`).expect(200);
    await other.get(`/assets/${mine.pages[0]!.id}/edits`).expect(404);
  });

  it('are locked after their document', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, TWO);
    const photo = await seed(who);
    await inFamily(who, async (trx) => {
      expect(await lockWithDocument(trx, pages[1]!.id)).toEqual({ documentId: id });
      expect(await lockWithDocument(trx, photo.id)).toEqual({ documentId: null });
      expect(await lockWithDocument(trx, id)).toEqual({ documentId: null });
      expect(await lockWithDocument(trx, randomUUID())).toBeNull();
    });
  });

  it('are found with their documents', async () => {
    const who = await newFamily().person();
    const { id, pages } = await joined(who, TWO);
    const photo = await seed(who);
    const all = await inFamily(who, (trx) => withPages(trx, [photo.id, id]));
    expect([...all].sort()).toEqual([photo.id, id, ...pages.map((p) => p.id)].sort());
    expect(await inFamily(who, (trx) => withPages(trx, []))).toEqual([]);
  });
});
