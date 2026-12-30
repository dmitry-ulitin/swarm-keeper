import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Database,
  type FamilyContext,
  FamilyDb,
  createDatabase,
  databaseUrl,
} from '../../database/index.js';
// Test helpers of another module: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { createFamily } from '../identity/testing.js';

const sha = () => randomBytes(32).toString('hex');
const ARCHIVE_TABLES = [
  'upload',
  'blob',
  'asset',
  'audit_event',
  'blob_derivative',
  'photo_meta',
  'asset_place',
  'tombstone',
  'orphan_object',
  'album',
  'album_asset',
  'person',
  'person_contact',
  'tag',
  'asset_tag',
  'asset_person',
  'document_meta',
  'blob_page_text',
  'export',
  'export_part',
  'favorite',
  'blob_face',
  'face',
  'face_group',
  'face_prototype',
  'face_refusal',
  'face_action',
] as const;

describe('archive tables under the family policy', () => {
  const db: Database = createDatabase(databaseUrl());
  const familyDb = new FamilyDb(db);
  let a: FamilyContext;
  let b: FamilyContext;

  async function seed(ctx: FamilyContext) {
    return familyDb.run(ctx, async (trx) => {
      const blob = await trx
        .insertInto('blob')
        .values({
          familyId: ctx.familyId,
          sha256: sha(),
          size: 5,
          mime: 'image/jpeg',
          storageKey: 'k',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const asset = await trx
        .insertInto('asset')
        .values({
          familyId: ctx.familyId,
          ownerId: ctx.userId,
          blobId: blob.id,
          kind: 'photo',
          originalName: 'a.jpg',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('upload')
        .values({
          familyId: ctx.familyId,
          ownerId: ctx.userId,
          blobId: blob.id,
          size: 5,
          mime: 'image/jpeg',
          claimedSha256: sha(),
          originalName: 'a.jpg',
          partSize: 5,
        })
        .execute();
      await trx
        .insertInto('auditEvent')
        .values({
          familyId: ctx.familyId,
          actorId: ctx.userId,
          action: 'asset.upload',
          targetType: 'asset',
          targetId: asset.id,
        })
        .execute();
      await trx
        .insertInto('blobDerivative')
        .values({
          familyId: ctx.familyId,
          blobId: blob.id,
          kind: 'thumb_256',
          storageKey: 'k',
          mime: 'image/webp',
          size: 5,
          width: 256,
          height: 256,
        })
        .execute();
      await trx
        .insertInto('photoMeta')
        .values({ familyId: ctx.familyId, blobId: blob.id })
        .execute();
      await trx
        .insertInto('assetPlace')
        .values({ familyId: ctx.familyId, assetId: asset.id, latitude: 55.75, longitude: 37.62 })
        .execute();
      await sql`insert into tombstone (family_id, entity_type, entity_id)
        values (${ctx.familyId}, 'asset', ${asset.id})`.execute(trx);
      await sql`insert into orphan_object (family_id, storage_key)
        values (${ctx.familyId}, 'k')`.execute(trx);
      const album = await sql<{
        id: string;
      }>`insert into album (family_id, author_id, title, visibility)
        values (${ctx.familyId}, ${ctx.userId}, 'Trip', 'family') returning id`.execute(trx);
      await sql`insert into album_asset (family_id, album_id, asset_id, added_by)
        values (${ctx.familyId}, ${album.rows[0]!.id}, ${asset.id}, ${ctx.userId})`.execute(trx);
      const person = await sql<{ id: string }>`insert into person (family_id, name, created_by)
        values (${ctx.familyId}, ${'Grandpa ' + sha()}, ${ctx.userId}) returning id`.execute(trx);
      await sql`insert into person_contact (family_id, person_id, position, kind, value)
        values (${ctx.familyId}, ${person.rows[0]!.id}, 0, 'phone', '123')`.execute(trx);
      const tag = await sql<{ id: string }>`insert into tag (family_id, name)
        values (${ctx.familyId}, ${'t' + sha()}) returning id`.execute(trx);
      await sql`insert into asset_tag (family_id, asset_id, tag_id, name)
        values (${ctx.familyId}, ${asset.id}, ${tag.rows[0]!.id}, 'x')`.execute(trx);
      await sql`insert into asset_person (family_id, asset_id, person_id)
        values (${ctx.familyId}, ${asset.id}, ${person.rows[0]!.id})`.execute(trx);
      await sql`insert into document_meta (asset_id, family_id, title)
        values (${asset.id}, ${ctx.familyId}, 'Passport')`.execute(trx);
      await sql`insert into blob_page_text (blob_id, family_id, page, text, source)
        values (${blob.id}, ${ctx.familyId}, 1, 'Passport of the family', 'ocr')`.execute(trx);
      const download = await sql<{ id: string }>`insert into export
        (family_id, user_id, kind, name, format, asset_ids, total, bytes)
        values (${ctx.familyId}, ${ctx.userId}, 'selection', 'photos.zip', 'original',
          ${sql`array[${asset.id}]::uuid[]`}, 1, 5) returning id`.execute(trx);
      await sql`insert into export_part (family_id, export_id, number, asset_ids, entry_names, bytes)
        values (${ctx.familyId}, ${download.rows[0]!.id}, 1, ${sql`array[${asset.id}]::uuid[]`},
          array['2024/a.jpg'], 5)`.execute(trx);
      await sql`insert into favorite (family_id, user_id, asset_id, marked)
        values (${ctx.familyId}, ${ctx.userId}, ${asset.id}, true)`.execute(trx);
      const vector = Buffer.alloc(2048);
      const personId = person.rows[0]!.id;
      const blobFace = await sql<{ id: string }>`insert into blob_face
        (family_id, blob_id, x, y, w, h, score, vector, model, picture_key)
        values (${ctx.familyId}, ${blob.id}, 0.1, 0.1, 0.2, 0.2, 0.9, ${vector}, 'm', 'k')
        returning id`.execute(trx);
      const group = await sql<{
        id: string;
      }>`insert into face_group (family_id, vector, size, model)
        values (${ctx.familyId}, ${vector}, 1, 'm') returning id`.execute(trx);
      const face = await sql<{ id: string }>`insert into face
        (family_id, asset_id, blob_face_id, x, y, w, h, source, group_id)
        values (${ctx.familyId}, ${asset.id}, ${blobFace.rows[0]!.id}, 0.1, 0.1, 0.2, 0.2,
          'found', ${group.rows[0]!.id}) returning id`.execute(trx);
      await sql`insert into face_prototype (family_id, person_id, vector, size, model)
        values (${ctx.familyId}, ${personId}, ${vector}, 1, 'm')`.execute(trx);
      await sql`insert into face_refusal (family_id, face_id, person_id)
        values (${ctx.familyId}, ${face.rows[0]!.id}, ${personId})`.execute(trx);
      await sql`insert into face_action (family_id, actor_id, kind, before)
        values (${ctx.familyId}, ${ctx.userId}, 'name', '[]')`.execute(trx);
      return { blobId: blob.id, assetId: asset.id };
    });
  }

  const count = (ctx: FamilyContext | null, table: string) => {
    const q = (exec: Database | Parameters<Parameters<FamilyDb['run']>[1]>[0]) =>
      sql<{ n: string }>`select count(*) as n from ${sql.table(table)}`
        .execute(exec)
        .then((r) => Number(r.rows[0]?.n));
    return ctx ? familyDb.run(ctx, (trx) => q(trx)) : q(db);
  };

  beforeAll(async () => {
    const fa = await createFamily(db);
    const fb = await createFamily(db);
    a = { familyId: fa.familyId, userId: fa.ownerId };
    b = { familyId: fb.familyId, userId: fb.ownerId };
    await seed(a);
  });
  afterAll(() => db.destroy());

  it.each(ARCHIVE_TABLES)('%s rows are visible only inside run of their family', async (table) => {
    expect(await count(a, table)).toBe(1);
    expect(await count(b, table)).toBe(0);
    expect(await count(null, table)).toBe(0);
  });

  it('takes album tombstones and refuses unknown entity types', async () => {
    const tomb = (type: string) =>
      familyDb.run(a, (trx) =>
        sql`insert into tombstone (family_id, entity_type, entity_id)
          values (${a.familyId}, ${type}, uuidv7())`.execute(trx),
      );
    await tomb('album');
    await tomb('album_asset');
    await tomb('person');
    await expect(tomb('tag')).rejects.toThrow(/check constraint/);
  });

  it('keeps one tag per family and name, whatever the case', async () => {
    const tag = (name: string) =>
      familyDb.run(a, (trx) =>
        sql`insert into tag (family_id, name) values (${a.familyId}, ${name})`.execute(trx),
      );
    await tag('паспорт');
    await expect(tag('ПАСПОРТ')).rejects.toThrow(/duplicate key/);
  });

  it('keeps upload kinds to photo, video and document', async () => {
    const kind = (value: string) =>
      familyDb.run(a, (trx) =>
        sql`update upload set kind = ${value} where family_id = ${a.familyId}`.execute(trx),
      );
    await kind('document');
    await expect(kind('album')).rejects.toThrow(/check constraint/);
  });

  it('keeps an asset once per album', async () => {
    const { assetId } = await seed(a);
    const link = () =>
      familyDb.run(a, async (trx) => {
        const album = await sql<{ id: string }>`select album_id as id from album_asset
          where asset_id = ${assetId}`.execute(trx);
        await sql`insert into album_asset (family_id, album_id, asset_id, added_by)
          values (${a.familyId}, ${album.rows[0]!.id}, ${assetId}, ${a.userId})`.execute(trx);
      });
    await expect(link()).rejects.toThrow(/duplicate key/);
  });

  it('rejects a row for another family inside run', async () => {
    await expect(
      familyDb.run(a, (trx) =>
        trx
          .insertInto('blob')
          .values({
            familyId: b.familyId,
            sha256: sha(),
            size: 1,
            mime: 'image/png',
            storageKey: 'k',
          })
          .execute(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('keeps one blob per family and hash', async () => {
    const hash = sha();
    const insert = (ctx: FamilyContext) =>
      familyDb.run(ctx, (trx) =>
        trx
          .insertInto('blob')
          .values({
            familyId: ctx.familyId,
            sha256: hash,
            size: 1,
            mime: 'image/png',
            storageKey: 'k',
          })
          .execute(),
      );
    await insert(a);
    await expect(insert(a)).rejects.toThrow(/duplicate key/);
    await insert(b);
  });

  it('keeps one live asset per owner and blob', async () => {
    const { blobId, assetId } = await seed(a);
    const again = () =>
      familyDb.run(a, (trx) =>
        trx
          .insertInto('asset')
          .values({
            familyId: a.familyId,
            ownerId: a.userId,
            blobId,
            kind: 'photo',
            originalName: 'b.jpg',
          })
          .execute(),
      );
    await expect(again()).rejects.toThrow(/duplicate key/);
    await familyDb.run(a, (trx) =>
      trx.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', assetId).execute(),
    );
    await again();
  });

  it('defaults a new asset to family visibility and processing', async () => {
    const { assetId } = await seed(a);
    const row = await familyDb.run(a, (trx) =>
      trx
        .selectFrom('asset')
        .select(['visibility', 'status'])
        .where('id', '=', assetId)
        .executeTakeFirstOrThrow(),
    );
    expect(row).toEqual({ visibility: 'family', status: 'processing' });
  });

  it('takes only a place for one given by hand, and lets it go with the asset', async () => {
    const { assetId } = await seed(a);
    const move = (latitude: number, longitude: number) =>
      familyDb.run(a, (trx) =>
        trx
          .updateTable('assetPlace')
          .set({ latitude, longitude })
          .where('assetId', '=', assetId)
          .returning(['x24', 'y24'])
          .executeTakeFirst(),
      );
    expect(await move(90, 180)).toEqual({ x24: 16777215, y24: 15 });
    expect(await move(0, 10)).toMatchObject({ y24: 8388608 });
    await expect(move(0, 0)).rejects.toThrow(/check constraint/);
    await expect(move(91, 0)).rejects.toThrow(/check constraint/);
    await expect(move(1, -181)).rejects.toThrow(/check constraint/);
    const left = await familyDb.run(a, async (trx) => {
      await trx.deleteFrom('asset').where('id', '=', assetId).execute();
      return trx.selectFrom('assetPlace').where('assetId', '=', assetId).selectAll().execute();
    });
    expect(left).toEqual([]);
  });

  it('keeps one derivative per blob and kind', async () => {
    const { blobId } = await seed(a);
    await expect(
      familyDb.run(a, (trx) =>
        trx
          .insertInto('blobDerivative')
          .values({
            familyId: a.familyId,
            blobId,
            kind: 'thumb_256',
            storageKey: 'k2',
            mime: 'image/webp',
            size: 5,
            width: 256,
            height: 256,
          })
          .execute(),
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it('defaults a new blob to pending processing', async () => {
    const { blobId } = await seed(a);
    const row = await familyDb.run(a, (trx) =>
      trx
        .selectFrom('blob')
        .select(['processingStatus', 'processingError'])
        .where('id', '=', blobId)
        .executeTakeFirstOrThrow(),
    );
    expect(row).toEqual({ processingStatus: 'pending', processingError: null });
  });

  it('rejects a malformed hash', async () => {
    await expect(
      familyDb.run(a, (trx) =>
        trx
          .insertInto('blob')
          .values({
            familyId: a.familyId,
            sha256: 'ABC',
            size: 1,
            mime: 'image/png',
            storageKey: 'k',
          })
          .execute(),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});
