import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, documentKit, startDocumentsApp } from '../documents/testing.js';

const VALYA = 'Бабушка Валя';
const DOCTOR = 'Семён врач';
const IVAN = 'Иван Петров (1921)';
const EVERYONE = [VALYA, IVAN, DOCTOR];

let app: INestApplication;
let db: Database;
let auth: Auth;
let who: Person;
let stranger: Person;
const { newFamily } = documentKit(() => ({ app, db, auth }));

const contact = (kind: string, value: string, label: string | null = null) => ({
  kind,
  value,
  type: null,
  label,
});
const found = async (q: string, as = who) =>
  (
    (await as.get(`/people?q=${encodeURIComponent(q)}`).expect(200)).body as {
      people: { name: string }[];
    }
  ).people.map((p) => p.name);

beforeAll(async () => {
  ({ app, db, auth } = await startDocumentsApp());
  who = await newFamily().person();
  stranger = await newFamily().person();
  await who
    .post('/people', {
      name: VALYA,
      surname: 'Петрова',
      firstName: 'Валентина',
      middleName: 'Сергеевна',
      birthSurname: 'Смирнова',
      contacts: [contact('phone', '+7 (916) 123-45-67')],
    })
    .expect(201);
  await who
    .post('/people', {
      name: DOCTOR,
      contacts: [
        contact('phone', '8 495 765-43-21', 'поликлиника'),
        contact('email', 'doctor_s@example.com'),
      ],
    })
    .expect(201);
  await who.post('/people', { name: IVAN }).expect(201);
});
afterAll(() => app.close());

describe('finding people', () => {
  it.each([
    'валя',
    'ПЕТРОВА валентина',
    'смирнова',
    '89161234567',
    '8916',
    '+7 916 123',
    '916 123 45',
    '1234567',
    '+7',
  ])('“%s” finds Valya', async (q) => expect(await found(q)).toEqual([VALYA]));

  it.each(['семен', 'СЕМЁН', 'поликлиника', 'doctor_s', '_', 'врач 495', '+74957654321'])(
    '“%s” finds the doctor',
    async (q) => expect(await found(q)).toEqual([DOCTOR]),
  );

  it('a year in the name is found as text', async () => {
    expect(await found('1921')).toEqual([IVAN]);
  });

  it.each(['валя врач', '%', '\\', 'doctorXs', '9169999999'])('“%s” finds nobody', async (q) =>
    expect(await found(q)).toEqual([]),
  );

  it.each(['', '   '])('“%s” is no search', async (q) => expect(await found(q)).toEqual(EVERYONE));

  it('another family’s people are never found', async () => {
    expect(await found('валя', stranger)).toEqual([]);
    expect(await found('9161234567', stranger)).toEqual([]);
  });

  it('a search is at most 100 characters', async () => {
    const res = await who.get(`/people?q=${'x'.repeat(101)}`).expect(400);
    expect(res.body).toEqual({ code: 'INVALID_REQUEST', params: { field: 'q' } });
    await who.get('/people?q=a&q=b').expect(400);
  });
});
