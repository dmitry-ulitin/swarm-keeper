import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from './create-database.js';
import { databaseOwnerUrl } from './database-url.js';
import { createMigrator } from './migrator.js';

// Runs against swarm_keeper_test, migrated to latest by test/global-setup.ts.
describe('migrations', () => {
  // Migrations are DDL: the schema owner runs them, as `pnpm db:migrate` does.
  const db = createDatabase(databaseOwnerUrl());
  const migrator = createMigrator(db);

  afterAll(() => db.destroy());

  async function schemaState() {
    const extensions = await sql<{ extname: string }>`
      select extname from pg_extension where extname = 'pg_trgm'`.execute(db);
    const tables = await sql<{ name: string }>`
      select table_name as name from information_schema.tables
      where table_schema = 'public' and table_name not like 'kysely_%'
      order by table_name`.execute(db);
    return { trgm: extensions.rows.length === 1, tables: tables.rows.map((r) => r.name) };
  }

  it('runs against the test database', async () => {
    const { rows } = await sql<{ name: string }>`select current_database() as name`.execute(db);
    expect(rows[0]?.name).toBe('swarm_keeper_test');
  });

  it('enables pg_trgm and creates the Better Auth tables at latest', async () => {
    const state = await schemaState();
    expect(state.trgm).toBe(true);
    expect(state.tables).toEqual(
      expect.arrayContaining(['user', 'session', 'organization', 'member']),
    );
  });

  it('undoes archive exports as an owner that row security holds back', async () => {
    const { down } = (await import(
      new URL('../../migrations/1797964740554_archive_export.ts', import.meta.url).href
    )) as { down: (db: unknown) => Promise<void> };
    const familyId = randomUUID();
    const userId = randomUUID();
    const undo = new Error('undo');
    // All of it, the role included, is rolled back.
    const run = db.transaction().execute(async (trx) => {
      await sql`insert into organization (id, name, slug, created_at)
        values (${familyId}, 'x', ${familyId}, now())`.execute(trx);
      await sql`insert into "user" (id, name, email, email_verified, locale, ui_size)
        values (${userId}, 'x', ${`${userId}@example.test`}, true, 'en', 'compact')`.execute(trx);
      await sql`insert into export
        (family_id, user_id, kind, name, format, asset_ids, total, bytes, status)
        values (${familyId}, ${userId}, 'mine', 'x', 'original', '{}', 1, 1, 'ready'),
          (${familyId}, ${userId}, 'album', 'y', 'original', '{}', 1, 1, 'ready')`.execute(trx);
      await sql`create role plain_owner`.execute(trx);
      await sql`alter table export owner to plain_owner`.execute(trx);
      await sql`alter table export_part owner to plain_owner`.execute(trx);
      await sql`set local role plain_owner`.execute(trx);
      await down(trx);
      await sql`reset role`.execute(trx);
      const kinds = await sql<{ kind: string }>`
        select kind from export where family_id = ${familyId}`.execute(trx);
      expect(kinds.rows).toEqual([{ kind: 'album' }]);
      const forced = await sql<{ forced: boolean }>`
        select relforcerowsecurity as forced from pg_class where oid = 'export'::regclass`.execute(
        trx,
      );
      expect(forced.rows).toEqual([{ forced: true }]);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  it('moves birthdays to cards and back as an owner that row security holds back', async () => {
    const { up, down } = (await import(
      new URL('../../migrations/1798298885684_birthday_to_cards.ts', import.meta.url).href
    )) as Record<'up' | 'down', (db: unknown) => Promise<void>>;
    const [one, two] = [randomUUID(), randomUUID()];
    const undo = new Error('undo');
    // All of it, the role included, is rolled back.
    const run = db.transaction().execute(async (trx) => {
      const asOwner = async (step: (db: unknown) => Promise<void>) => {
        await sql`set local role plain_owner`.execute(trx);
        await step(trx);
        await sql`reset role`.execute(trx);
      };
      const user = async (name: string, birthday: string | null) => {
        const id = randomUUID();
        await sql`insert into "user" (id, name, email, email_verified, locale, ui_size, birthday)
          values (${id}, ${name}, ${`${id}@example.test`}, true, 'en', 'compact', ${birthday})`.execute(
          trx,
        );
        return id;
      };
      const join = (family: string, id: string, day: number) =>
        sql`insert into member (id, organization_id, user_id, role, created_at)
          values (${randomUUID()}, ${family}, ${id}, 'member',
            ${`2026-01-0${day}`}::timestamptz)`.execute(trx);
      const cards = async (family: string) =>
        (
          await sql<{ name: string; user: string | null; birth: string | null }>`
            select name, user_id as "user", birth_date as birth from person
            where family_id = ${family} order by name`.execute(trx)
        ).rows;
      const birthdays = async (...ids: string[]) =>
        (
          await sql<{ id: string; birthday: string | null }>`
            select id, birthday::text as birthday from "user"
            where id = any(${ids}::uuid[])`.execute(trx)
        ).rows
          .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
          .map((row) => row.birthday);

      await sql`create role plain_owner`.execute(trx);
      await sql`grant usage on schema public to plain_owner`.execute(trx);
      for (const table of ['"user"', 'person']) {
        await sql.raw(`alter table ${table} owner to plain_owner`).execute(trx);
      }
      await sql`grant select on member, organization to plain_owner`.execute(trx);
      await asOwner(down);

      for (const family of [one, two]) {
        await sql`insert into organization (id, name, slug, created_at)
          values (${family}, 'x', ${family}, now())`.execute(trx);
      }
      const both = await user('Мария', '1980-12-31');
      const none = await user('Пётр', null);
      const first = await user('Анна', '1950-01-02');
      const second = await user('анна', null);
      const has = await user('Олег', '1960-06-07');
      await join(one, both, 1);
      await join(two, both, 1);
      await join(one, none, 2);
      await join(one, first, 3);
      await join(one, second, 4);
      await join(two, has, 5);
      // A person on documents with the name of a member, and a member who has a card already.
      await sql`insert into person (family_id, name) values (${one}, 'пётр')`.execute(trx);
      await sql`insert into person (family_id, name, user_id)
        values (${two}, 'Дядя Олег', ${has})`.execute(trx);

      await asOwner(up);
      expect(await cards(one)).toEqual(
        expect.arrayContaining([
          { name: 'Мария', user: both, birth: '1980-12-31' },
          { name: 'пётр', user: null, birth: null },
          { name: 'Пётр (2)', user: none, birth: null },
          { name: 'Анна', user: first, birth: '1950-01-02' },
          { name: 'анна (2)', user: second, birth: null },
        ]),
      );
      expect(await cards(one)).toHaveLength(5);
      expect(await cards(two)).toEqual([
        { name: 'Дядя Олег', user: has, birth: '1960-06-07' },
        { name: 'Мария', user: both, birth: '1980-12-31' },
      ]);
      const column = await sql`select 1 from information_schema.columns
        where table_name = 'user' and column_name = 'birthday'`.execute(trx);
      expect(column.rows).toEqual([]);

      // Only a full date from 1900 fits the old column.
      await sql`update person set birth_date = '--01-02' where user_id = ${first}`.execute(trx);
      await sql`update person set birth_date = '1899-06-07' where user_id = ${has}`.execute(trx);
      await asOwner(down);
      expect(await birthdays(both, none, first, second, has)).toEqual([
        '1980-12-31',
        null,
        null,
        null,
        null,
      ]);
      expect(await cards(one)).toHaveLength(5);
      const forced = await sql<{ forced: boolean }>`
        select relforcerowsecurity as forced from pg_class where oid = 'person'::regclass`.execute(
        trx,
      );
      expect(forced.rows).toEqual([{ forced: true }]);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  it('takes private photos out of family albums as an owner that row security holds back', async () => {
    const name = '1798841682319_private_out_of_family_albums';
    const { up } = (await import(new URL(`../../migrations/${name}.ts`, import.meta.url).href)) as {
      up: (db: unknown) => Promise<void>;
    };
    const [familyId, userId] = [randomUUID(), randomUUID()];
    const undo = new Error('undo');
    // All of it, the role included, is rolled back.
    const run = db.transaction().execute(async (trx) => {
      await sql`insert into organization (id, name, slug, created_at)
        values (${familyId}, 'x', ${familyId}, now())`.execute(trx);
      await sql`insert into "user" (id, name, email, email_verified, locale, ui_size)
        values (${userId}, 'x', ${`${userId}@example.test`}, true, 'en', 'compact')`.execute(trx);
      const asset = async (visibility: string) => {
        const id = randomUUID();
        await sql`insert into blob (id, family_id, sha256, size, mime, storage_key)
          values (${id}, ${familyId}, ${id.replaceAll('-', '').repeat(2)}, 1, 'image/jpeg', ${id})`.execute(
          trx,
        );
        await sql`insert into asset (id, family_id, owner_id, blob_id, kind, original_name, visibility)
          values (${id}, ${familyId}, ${userId}, ${id}, 'photo', 'x.jpg', ${visibility})`.execute(
          trx,
        );
        return id;
      };
      const [shown, hidden] = [await asset('family'), await asset('private')];
      const album = async (visibility: string, cover: string) => {
        const id = randomUUID();
        await sql`insert into album (id, family_id, author_id, title, visibility, cover_asset_id,
            updated_at)
          values (${id}, ${familyId}, ${userId}, 'x', ${visibility}, ${cover},
            '2026-01-01')`.execute(trx);
        for (const assetId of [shown, hidden]) {
          await sql`insert into album_asset (family_id, album_id, asset_id, added_by)
            values (${familyId}, ${id}, ${assetId}, ${userId})`.execute(trx);
        }
        return id;
      };
      const mixed = await album('family', hidden);
      const covered = await album('family', shown);
      const secret = await album('private', hidden);
      const links = await sql<{ id: string }>`select id from album_asset
        where album_id in (${mixed}, ${covered}) and asset_id = ${hidden}`.execute(trx);
      await sql`create role plain_owner`.execute(trx);
      await sql`grant usage on schema public to plain_owner`.execute(trx);
      const tables = ['album', 'album_asset', 'asset', 'tombstone'];
      for (const table of tables) {
        await sql.raw(`alter table ${table} owner to plain_owner`).execute(trx);
      }
      await sql`set local role plain_owner`.execute(trx);
      await up(trx);
      await sql`reset role`.execute(trx);

      const { rows } = await sql<{ id: string; cover: string | null; moved: boolean; n: number }>`
        select id, cover_asset_id as cover, updated_at > '2026-01-01' as moved,
          (select count(*)::int from album_asset where album_id = album.id) as n
        from album where family_id = ${familyId}`.execute(trx);
      const left = new Map(rows.map(({ id, ...row }) => [id, row]));
      expect(left.get(mixed)).toEqual({ cover: null, moved: true, n: 1 });
      expect(left.get(covered)).toEqual({ cover: shown, moved: true, n: 1 });
      expect(left.get(secret)).toEqual({ cover: hidden, moved: false, n: 2 });
      const gone = await sql<{ id: string }>`select entity_id as id from tombstone
        where family_id = ${familyId} and entity_type = 'album_asset'`.execute(trx);
      expect(gone.rows.map((r) => r.id).sort()).toEqual(links.rows.map((r) => r.id).sort());
      const forced = await sql<{ name: string }>`select relname as name from pg_class
        where relname = any(${tables}) and relforcerowsecurity order by relname`.execute(trx);
      expect(forced.rows.map((r) => r.name)).toEqual(tables);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  it('shows uploaded files again, faces in their places, as an owner that row security holds back', async () => {
    const downOf = async (name: string) =>
      (
        (await import(new URL(`../../migrations/${name}.ts`, import.meta.url).href)) as {
          down: (db: unknown) => Promise<void>;
        }
      ).down;
    // The later one is undone first, as the migrator does.
    const later = await downOf('1798732401397_document_pages');
    const down = await downOf('1798718669047_asset_edits');
    const [familyId, userId] = [randomUUID(), randomUUID()];
    const undo = new Error('undo');
    // All of it, the role included, is rolled back.
    const run = db.transaction().execute(async (trx) => {
      await sql`insert into organization (id, name, slug, created_at)
        values (${familyId}, 'x', ${familyId}, now())`.execute(trx);
      await sql`insert into "user" (id, name, email, email_verified, locale, ui_size)
        values (${userId}, 'x', ${`${userId}@example.test`}, true, 'en', 'compact')`.execute(trx);
      const blob = async () => {
        const id = randomUUID();
        await sql`insert into blob (id, family_id, sha256, size, mime, storage_key)
          values (${id}, ${familyId}, ${id.replaceAll('-', '').repeat(2)}, 1, 'image/jpeg', ${id})`.execute(
          trx,
        );
        return id;
      };
      // One face, where it is on the picture turned by each.
      const places = [
        [0, [0.1, 0.15, 0.2, 0.25]],
        [90, [0.6, 0.1, 0.25, 0.2]],
        [180, [0.7, 0.6, 0.2, 0.25]],
        [270, [0.15, 0.7, 0.25, 0.2]],
      ] as const;
      const seeded: { id: string; uploaded: string; turn: number }[] = [];
      for (const [turn, [x, y, w, h]] of places) {
        const [id, uploaded, copy] = [randomUUID(), await blob(), await blob()];
        await sql`insert into asset
          (id, family_id, owner_id, blob_id, original_blob_id, edits, kind, original_name)
          values (${id}, ${familyId}, ${userId}, ${turn ? copy : uploaded},
            ${turn ? uploaded : null}, ${turn ? JSON.stringify({ turn }) : null}::jsonb,
            'photo', 'x.jpg')`.execute(trx);
        await sql`insert into face (family_id, asset_id, x, y, w, h, source)
          values (${familyId}, ${id}, ${x}, ${y}, ${w}, ${h}, 'drawn')`.execute(trx);
        seeded.push({ id, uploaded, turn });
      }
      // A document made of pages (A8d) shows its first page's file until it has a PDF.
      const [joined, first] = [randomUUID(), await blob()];
      await sql`insert into asset (id, family_id, owner_id, blob_id, kind, original_name, pages_version)
        values (${joined}, ${familyId}, ${userId}, ${first}, 'document', 'x', 1)`.execute(trx);
      await sql`insert into asset (family_id, owner_id, blob_id, kind, original_name, page_of,
          page_number, page_before)
        values (${familyId}, ${userId}, ${first}, 'page', 'x', ${joined}, 1,
          '{"kind":"photo","visibility":"private"}')`.execute(trx);
      await sql`create role plain_owner`.execute(trx);
      await sql`grant usage, create on schema public to plain_owner`.execute(trx);
      for (const table of ['blob', 'asset', 'face']) {
        await sql.raw(`alter table ${table} owner to plain_owner`).execute(trx);
      }
      await sql`set local role plain_owner`.execute(trx);
      await later(trx);
      await down(trx);
      await sql`reset role`.execute(trx);
      for (const { id, uploaded, turn } of seeded) {
        const { rows } = await sql<Record<'x' | 'y' | 'w' | 'h', number> & { shown: string }>`
          select blob_id as shown, x, y, w, h from asset join face on face.asset_id = asset.id
          where asset.id = ${id}`.execute(trx);
        const { shown, x, y, w, h } = rows[0]!;
        expect(shown, `turned by ${turn}`).toBe(uploaded);
        [x, y, w, h].forEach((side, n) =>
          expect(side, `turned by ${turn}`).toBeCloseTo(places[0][1][n]!, 5),
        );
      }
      const forced = await sql<{ name: string }>`
        select relname as name from pg_class
        where relname in ('asset', 'face') and relforcerowsecurity order by relname`.execute(trx);
      expect(forced.rows).toEqual([{ name: 'asset' }, { name: 'face' }]);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  it('makes pages what they were, as an owner that row security holds back', async () => {
    const { down } = (await import(
      new URL('../../migrations/1798732401397_document_pages.ts', import.meta.url).href
    )) as { down: (db: unknown) => Promise<void> };
    const [familyId, userId] = [randomUUID(), randomUUID()];
    const undo = new Error('undo');
    const run = db.transaction().execute(async (trx) => {
      await sql`insert into organization (id, name, slug, created_at)
        values (${familyId}, 'x', ${familyId}, now())`.execute(trx);
      await sql`insert into "user" (id, name, email, email_verified, locale, ui_size)
        values (${userId}, 'x', ${`${userId}@example.test`}, true, 'en', 'compact')`.execute(trx);
      const blobs = [randomUUID(), randomUUID(), randomUUID()];
      for (const id of blobs) {
        await sql`insert into blob (id, family_id, sha256, size, mime, storage_key)
          values (${id}, ${familyId}, ${id.replaceAll('-', '').repeat(2)}, 1, 'image/jpeg', ${id})`.execute(
          trx,
        );
      }
      const joined = randomUUID();
      await sql`insert into asset (id, family_id, owner_id, blob_id, kind, original_name, pages_version)
        values (${joined}, ${familyId}, ${userId}, ${blobs[0]}, 'document', 'x', 1)`.execute(trx);
      const page = async (n: number, before: object) => {
        const id = randomUUID();
        await sql`insert into asset (id, family_id, owner_id, blob_id, kind, original_name,
            visibility, page_of, page_number, page_before)
          values (${id}, ${familyId}, ${userId}, ${blobs[n - 1]}, 'page', 'x', 'private',
            ${joined}, ${n}, ${JSON.stringify(before)}::jsonb)`.execute(trx);
        return id;
      };
      const front = await page(1, { kind: 'photo', visibility: 'family' });
      const back = await page(2, { kind: 'document', visibility: 'private' });
      const doubled = await page(3, { kind: 'photo', visibility: 'private' });
      const twin = randomUUID();
      await sql`insert into asset (id, family_id, owner_id, blob_id, kind, original_name, visibility)
        values (${twin}, ${familyId}, ${userId}, ${blobs[2]}, 'photo', 'x', 'private')`.execute(
        trx,
      );
      await sql`create role plain_owner`.execute(trx);
      await sql`grant usage, create on schema public to plain_owner`.execute(trx);
      await sql`alter table asset owner to plain_owner`.execute(trx);
      await sql`set local role plain_owner`.execute(trx);
      await down(trx);
      await sql`reset role`.execute(trx);
      const { rows } = await sql<{ id: string; kind: string; visibility: string }>`
        select id, kind, visibility from asset where family_id = ${familyId}`.execute(trx);
      expect(doubled).not.toBe(twin);
      expect(new Map(rows.map((r) => [r.id, `${r.kind} ${r.visibility}`]))).toEqual(
        new Map([
          [front, 'photo family'],
          [back, 'document private'],
          [twin, 'photo private'],
        ]),
      );
      const forced = await sql`select from pg_class
        where relname = 'asset' and relforcerowsecurity`.execute(trx);
      expect(forced.rows).toHaveLength(1);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  });

  // Every down undoes its up: all the way down leaves an empty schema, and back up restores it.
  it('rolls every migration back and forward again', async () => {
    const before = await schemaState();

    const down = await migrator.migrateTo(NO_MIGRATIONS);
    expect(down.error).toBeUndefined();
    expect(await schemaState()).toEqual({ trgm: false, tables: [] });

    const latest = await migrator.migrateToLatest();
    expect(latest.error).toBeUndefined();
    expect(await schemaState()).toEqual(before);
  });
});
