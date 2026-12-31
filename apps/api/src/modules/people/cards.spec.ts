import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, documentKit, startDocumentsApp } from '../documents/testing.js';
import type { PersonCard } from './people.service.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, person } = documentKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
});
afterAll(() => app.close());

const card = async (who: Person, id: string) =>
  (await who.get(`/people/${id}`).expect(200)).body as PersonCard;
const add = async (who: Person, body: object) =>
  (await who.post('/people', body).expect(201)).body as PersonCard;
const events = (who: Person, id: string) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['action', 'params'])
        .where('targetId', '=', id)
        .orderBy('id')
        .execute(),
    );
const contactRows = (who: Person) =>
  app
    .get(FamilyDb)
    .run(who.ctx, (trx) => trx.selectFrom('personContact').select('value').execute());

const phone = (value: string) => ({ kind: 'phone', value, type: null, label: null });

describe('a person’s card', () => {
  it('comes back with everything as it was saved', async () => {
    const f = newFamily();
    const a = await f.person();
    const viewer = await f.person('viewer');
    const full = {
      name: 'Бабушка Валя',
      surname: 'Петрова',
      firstName: 'Валентина',
      middleName: 'Сергеевна',
      birthSurname: 'Смирнова',
      birthDate: '1948-03-12',
      deathDate: '2020-05',
      note: 'Любит сирень.\nКлюч у соседки.',
      contacts: [
        { kind: 'email', value: 'valya@example.com', type: null, label: null },
        { kind: 'phone', value: '+7 916 123-45-67', type: 'mobile', label: null },
        { kind: 'messenger', value: '@valya', type: null, label: 'Telegram' },
        { kind: 'address', value: 'Москва,\nул. Лесная, 5', type: 'home', label: null },
        { kind: 'link', value: 'https://example.com/valya', type: null, label: null },
      ],
    };
    const made = await add(a, full);
    expect(made).toMatchObject({ ...full, documentCount: 0, userId: null, account: null });
    expect(await card(a, made.id)).toEqual(made);
    expect(await card(viewer, made.id)).toEqual(made);
    const list = (await a.get('/people').expect(200)).body.people;
    expect(list).toEqual([
      {
        id: made.id,
        name: 'Бабушка Валя',
        surname: 'Петрова',
        firstName: 'Валентина',
        middleName: 'Сергеевна',
        birthDate: '1948-03-12',
        deathDate: '2020-05',
        documentCount: 0,
        photoCount: 0,
        faceId: null,
        faceVersion: 0,
        userId: null,
      },
    ]);
  });

  it('needs the name alone', async () => {
    const a = await newFamily().person();
    expect(await add(a, { name: 'Иван' })).toMatchObject({
      surname: null,
      firstName: null,
      middleName: null,
      birthSurname: null,
      birthDate: null,
      deathDate: null,
      note: null,
      contacts: [],
    });
  });

  it('a patch changes only what it names; an empty text clears', async () => {
    const a = await newFamily().person();
    const before = await add(a, {
      name: 'Иван',
      firstName: 'Иван',
      note: 'x',
      contacts: [phone('123')],
    });
    const patched = (await a.patch(`/people/${before.id}`, { surname: ' Петров ' }).expect(200))
      .body as PersonCard;
    expect(patched).toEqual({ ...before, surname: 'Петров', version: patched.version });
    expect(patched.version).not.toBe(before.version);
    const cleared = (await a.patch(`/people/${before.id}`, { surname: '  ' }).expect(200)).body;
    expect(cleared.surname).toBeNull();
  });

  it.each<[string, object]>([
    ['contacts.0.value', { contacts: [phone('12')] }],
    ['contacts.0.value', { contacts: [phone('1'.repeat(51))] }],
    ['contacts.0.value', { contacts: [{ ...phone('x'), kind: 'email' }] }],
    ['contacts.0.value', { contacts: [{ ...phone('javascript:alert(1)'), kind: 'link' }] }],
    ['contacts.0.value', { contacts: [{ ...phone('data:text/html,x'), kind: 'link' }] }],
    ['contacts.0.value', { contacts: [{ ...phone('example.com'), kind: 'link' }] }],
    ['contacts.1.value', { contacts: [phone('123'), phone(' ')] }],
    ['contacts.0.kind', { contacts: [{ ...phone('123'), kind: 'fax' }] }],
    ['contacts.0.type', { contacts: [{ ...phone('123'), type: 'car' }] }],
    ['contacts.0.label', { contacts: [{ ...phone('123'), type: 'home', label: 'x' }] }],
    ['contacts.0.label', { contacts: [{ ...phone('123'), label: 'x'.repeat(51) }] }],
    ['contacts', { contacts: Array.from({ length: 31 }, () => phone('123')) }],
    ['birthDate', { birthDate: '1948-13' }],
    ['deathDate', { deathDate: '--03-12' }],
    ['deathDate', { birthDate: '1950', deathDate: '1949' }],
    ['surname', { surname: 'x'.repeat(101) }],
    ['note', { note: 'x'.repeat(5001) }],
    ['name', { name: ' ' }],
  ])('bad input names its field: %s', async (field, input) => {
    const a = await newFamily().person();
    const p = await person(a, 'Иван');
    const invalid = { code: 'INVALID_REQUEST', params: { field } };
    expect((await a.post('/people', { name: 'Пётр', ...input }).expect(400)).body).toEqual(invalid);
    const { version } = await card(a, p.id);
    expect((await a.patch(`/people/${p.id}`, { ...input, version }).expect(400)).body).toEqual(
      invalid,
    );
  });

  it('a patch needs something to change, and contacts need the version', async () => {
    const a = await newFamily().person();
    const p = await person(a, 'Иван');
    const field = async (body: object) =>
      (await a.patch(`/people/${p.id}`, body).expect(400)).body.params.field;
    expect(await field({})).toBe('body');
    expect(await field({ version: (await card(a, p.id)).version })).toBe('body');
    expect(await field({ contacts: [] })).toBe('version');
  });

  it('death is checked against the saved birth, and birth against the saved death', async () => {
    const a = await newFamily().person();
    const p = await add(a, { name: 'Иван', birthDate: '1950' });
    const bad = await a.patch(`/people/${p.id}`, { deathDate: '1949' }).expect(400);
    expect(bad.body.params).toEqual({ field: 'deathDate' });
    await a.patch(`/people/${p.id}`, { deathDate: '1990' }).expect(200);
    await a.patch(`/people/${p.id}`, { birthDate: '1991' }).expect(400);
  });

  it('two saves of one version: the second is refused and nothing is lost', async () => {
    const f = newFamily();
    const a = await f.person();
    const b = await f.person();
    const { id, version } = await add(a, { name: 'Иван' });
    const save = (who: Person, value: string, v: string) =>
      who.patch(`/people/${id}`, { contacts: [phone(value)], version: v }).then((r) => r);
    const answers = await Promise.all([save(a, '111', version), save(b, '222', version)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = answers.find((r) => r.status === 200)!.body as PersonCard;
    expect(answers.find((r) => r.status === 409)!.body).toEqual({
      code: 'PERSON_CHANGED',
      params: { id },
    });
    expect(await card(a, id)).toEqual(won);
    expect((await save(b, '333', won.version)).status).toBe(200);
  });

  it('audit names the fields that changed, never the values', async () => {
    const a = await newFamily().person();
    const p = await add(a, { name: 'Иван', contacts: [phone('111222333')] });
    await a
      .patch(`/people/${p.id}`, {
        surname: 'Петров',
        note: null,
        contacts: [phone('444555666')],
        version: p.version,
      })
      .expect(200);
    const same = await card(a, p.id);
    const again = await a
      .patch(`/people/${p.id}`, {
        surname: 'Петров',
        contacts: same.contacts,
        version: same.version,
      })
      .expect(200);
    expect(again.body).toEqual(same);
    await a.patch(`/people/${p.id}`, { name: 'Иван П.', firstName: 'Иван' }).expect(200);
    const log = await events(a, p.id);
    expect(log).toEqual([
      { action: 'person.create', params: {} },
      { action: 'person.update', params: { fields: ['surname', 'contacts'] } },
      { action: 'person.rename', params: { from: 'Иван', to: 'Иван П.' } },
      { action: 'person.update', params: { fields: ['firstName'] } },
    ]);
  });

  it('another family’s card is not found', async () => {
    const a = await newFamily().person();
    const p = await person(a, 'Иван');
    const stranger = await newFamily().person('admin');
    const gone = { code: 'PERSON_NOT_FOUND', params: { id: p.id } };
    expect((await stranger.get(`/people/${p.id}`).expect(404)).body).toEqual(gone);
    expect((await stranger.patch(`/people/${p.id}`, { note: 'x' }).expect(404)).body).toEqual(gone);
    await a.get('/people/not-a-uuid').expect(404);
  });

  it('deleting a person deletes their contacts', async () => {
    const f = newFamily();
    const a = await f.person();
    const admin = await f.person('admin');
    const p = await add(a, { name: 'Иван', contacts: [phone('123')] });
    expect(await contactRows(a)).toHaveLength(1);
    await admin.del(`/people/${p.id}`).expect(204);
    expect(await contactRows(a)).toEqual([]);
  });

  it('a taken name creates nothing', async () => {
    const a = await newFamily().person();
    const p = await person(a, 'Иван');
    const res = await a.post('/people', { name: 'иван', contacts: [phone('123')] }).expect(409);
    expect(res.body).toEqual({ code: 'PERSON_NAME_TAKEN', params: { id: p.id } });
    expect(await contactRows(a)).toEqual([]);
  });
});

describe('a member’s card', () => {
  const own = async (who: Person) => (await who.get('/me').expect(200)).body.personId as string;

  it('says whose account it is, while they are a member', async () => {
    const f = newFamily();
    const a = await f.person();
    const viewer = await f.person('viewer');
    const id = await own(viewer);
    expect(await card(a, id)).toMatchObject({
      userId: viewer.ctx.userId,
      account: { userId: viewer.ctx.userId, name: viewer.name, role: 'viewer' },
    });
    await viewer.post('/family/leave').expect(200);
    expect(await card(a, id)).toMatchObject({ userId: null, account: null });
  });

  it('a viewer edits their own card and no other, and adds nobody', async () => {
    const f = newFamily();
    const a = await f.person();
    const viewer = await f.person('viewer');
    const id = await own(viewer);
    const other = await person(a, 'Иван');
    await viewer.patch(`/people/${id}`, { note: 'x' }).expect(200);
    const refused = await viewer.patch(`/people/${other.id}`, { note: 'x' }).expect(403);
    expect(refused.body).toEqual({ code: 'FORBIDDEN', params: { id: other.id } });
    await viewer.post('/people', { name: 'X' }).expect(403);
  });

  it('cannot be deleted until they leave', async () => {
    const f = newFamily();
    const admin = await f.person('admin');
    const member = await f.person();
    const id = await own(member);
    const refused = await admin.del(`/people/${id}`).expect(409);
    expect(refused.body).toEqual({ code: 'PERSON_IS_MEMBER', params: { id } });
    await member.post('/family/leave').expect(200);
    await admin.del(`/people/${id}`).expect(204);
  });
});
