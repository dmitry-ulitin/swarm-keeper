import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, FamilyDb } from '../../database/index.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
import type { OutgoingMail } from '../mail/index.js';
import { AnnounceExport } from './announce-export.js';
import { startExportsApp } from './testing.js';

let app: INestApplication;
let db: Database;
let auth: Auth;
const { newFamily, seed } = peopleKit(() => ({ app, db, auth }));

beforeAll(async () => {
  ({ app, db, auth } = await startExportsApp());
});
afterAll(() => app.close());

/** Announces a ready export and returns what was sent. */
async function announce(
  who: Person,
  o: { kind?: string; expiresAt?: Date; deleted?: boolean } = {},
): Promise<OutgoingMail[]> {
  await seed(who);
  const { id } = (await who.post('/exports/mine').expect(201)).body as { id: string };
  await app.get(FamilyDb).run(who.ctx, async (trx) => {
    await trx
      .updateTable('export')
      .set({
        status: 'ready',
        kind: o.kind ?? 'mine',
        expiresAt: o.expiresAt ?? new Date(Date.now() + 86_400_000),
      })
      .where('id', '=', id)
      .execute();
    if (o.deleted) await trx.deleteFrom('export').where('id', '=', id).execute();
  });
  const sent: OutgoingMail[] = [];
  const announcer = new AnnounceExport(app.get(FamilyDb), {
    send: async (mail) => void sent.push(mail),
  });
  await announcer.run({ ...who.ctx, exportId: id });
  return sent;
}

describe('AnnounceExport', () => {
  it('writes to the requester in their language, linking to Downloads', async () => {
    const me = await newFamily().person();
    await db.updateTable('user').set({ locale: 'ru' }).where('id', '=', me.ctx.userId).execute();
    const [mail] = await announce(me);
    expect(mail).toMatchObject({ to: me.name, subject: 'Ваш архив готов' });
    expect(mail!.text).toContain('http://localhost:4200/settings/downloads');
    const { name } = await db
      .selectFrom('organization')
      .select('name')
      .where('id', '=', me.ctx.familyId)
      .executeTakeFirstOrThrow();
    expect(mail!.text).toContain(`«${name}»`);
  });

  it('links someone who left to their private files', async () => {
    const me = await newFamily().person();
    const [mail] = await announce(me, { kind: 'departed' });
    expect(mail!.text).toContain(`http://localhost:4200/private-files/${me.ctx.familyId}`);
  });

  it('an export deleted or expired before the announcement sends nothing', async () => {
    expect(await announce(await newFamily().person(), { deleted: true })).toEqual([]);
    expect(
      await announce(await newFamily().person(), { expiresAt: new Date(Date.now() - 1) }),
    ).toEqual([]);
  });
});
