import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
import { linkKit, startLinksApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, asViewer, seed, album, link, openLink } = linkKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startLinksApp());
});
afterAll(() => app.close());

/** Somebody who uploaded and made albums, and is a viewer since (A17); and a relative. */
async function formerMember() {
  const family = newFamily();
  const [me, relative] = [await family.person(), await family.person()];
  const mine = { hidden: await seed(me, { visibility: 'private' }), shown: await seed(me) };
  const { id: albumId } = await album(me, { title: 'Mine' });
  await link(me, albumId, mine.shown.id);
  const others = { photo: await seed(relative), album: await album(relative) };
  await link(relative, others.album.id, others.photo.id);
  await asViewer(me);
  return { me, relative, mine, albumId, others };
}

const turned = { turn: 90 };

describe('what a viewer may do (A17)', () => {
  it('shows and hides what is their own', async () => {
    const { me, mine } = await formerMember();
    const set = (id: string, visibility: string) =>
      me.post('/assets/visibility', { ids: [id], visibility }).expect(200);
    expect((await set(mine.hidden.id, 'family')).body).toEqual({ changed: [mine.hidden.id] });
    expect((await set(mine.hidden.id, 'private')).body).toEqual({ changed: [mine.hidden.id] });
  });

  it('describes and turns what is their own', async () => {
    const { me, mine } = await formerMember();
    const { id } = mine.shown;
    await me.patch(`/assets/${id}`, { description: 'Лето' }).expect(200);
    await me.put(`/assets/${id}/edits`, turned).expect(200);
    expect((await me.get(`/assets/${id}/details`).expect(200)).body).toMatchObject({
      ...{ description: 'Лето', canDescribe: true, canDelete: true, canChangeVisibility: true },
    });
  });

  it('deletes what is their own and brings it back', async () => {
    const { me, mine } = await formerMember();
    const ids = [mine.hidden.id, mine.shown.id];
    await me.post('/assets/delete', { ids }).expect(200);
    expect((await me.get('/trash').expect(200)).body.items).toHaveLength(2);
    await me.post('/assets/restore', { ids }).expect(200);
  });

  it('runs the album they made, and adds nothing to it', async () => {
    const { me, mine, albumId } = await formerMember();
    await openLink(me, albumId);
    expect((await me.get(`/albums/${albumId}`).expect(200)).body).toMatchObject({
      ...{ canEdit: true, canDelete: true, canChangeVisibility: true, canAdd: false },
      ...{ canOpenLink: false, canCloseLink: true },
    });
    await me.patch(`/albums/${albumId}`, { title: 'Дача' }).expect(200);
    await me.post(`/albums/${albumId}/assets`, { ids: [mine.hidden.id] }).expect(403);
    await me.post(`/albums/${albumId}/link/replace`).expect(403);
    await me.del(`/albums/${albumId}/link`).expect(204);
    await me.post(`/albums/${albumId}/link`).expect(403);
    await me.post(`/albums/${albumId}/assets/remove`, { ids: [mine.shown.id] }).expect(200);
    await me.patch(`/albums/${albumId}`, { visibility: 'private' }).expect(200);
    await me.patch(`/albums/${albumId}`, { visibility: 'family' }).expect(200);
    await me.del(`/albums/${albumId}`).expect(204);
  });

  it('brings nothing new, and leaves what others brought alone', async () => {
    const { me, others } = await formerMember();
    const { id } = others.photo;
    await me.post('/albums', { title: 'New', visibility: 'private' }).expect(403);
    await me.patch(`/assets/${id}`, { description: 'x' }).expect(403);
    await me.put(`/assets/${id}/edits`, turned).expect(403);
    await me.post('/assets/delete', { ids: [id] }).expect(403);
    await me.post('/assets/visibility', { ids: [id], visibility: 'private' }).expect(403);
    await me.post('/assets/kind', { ids: [id], kind: 'document' }).expect(403);
    await me.patch(`/albums/${others.album.id}`, { title: 'x' }).expect(403);
    await me.patch(`/albums/${others.album.id}`, { visibility: 'private' }).expect(403);
    await me.post(`/albums/${others.album.id}/assets/remove`, { ids: [id] }).expect(403);
    await me.del(`/albums/${others.album.id}`).expect(403);
    await me.post(`/albums/${others.album.id}/link`).expect(403);
  });
});
