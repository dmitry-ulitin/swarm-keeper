// pnpm db:demo --email <member's email> [--count 50000] — a synthetic archive to look at a long
// timeline and its filters with: photos of one member, 1978 to 2026, private and the family's, some
// from another member, some the member's favorites, some with tags and a description, most with
// a place (the worker names them), uploaded over two years; it adds to what is there. Development only. The photos share a few plain previews
// under demo/<family id>/ in storage, so deleting some of them forever takes the previews of the
// rest along; `pnpm infra:reset` cleans everything up.
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { sql } from 'kysely';
import sharp from 'sharp';
import { FamilyDb, createDatabase, databaseUrl } from './database/index.js';
import { type DemoItem, SHAPES, TAGS, demoPlan } from './demo-plan.js';
import { S3BlobStorage, storageEnv } from './modules/storage/index.js';

if (process.env['NODE_ENV'] !== 'development') {
  throw new Error('pnpm db:demo is for development only (NODE_ENV=development)');
}
const { values } = parseArgs({
  // `pnpm db:demo -- --email …` passes the separator on.
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: { email: { type: 'string' }, count: { type: 'string', default: '50000' } },
});
const email = values.email?.trim().toLowerCase();
const count = Number(values.count);
if (!email || !Number.isInteger(count) || count < 1) {
  throw new Error('Usage: pnpm db:demo --email <member’s email> [--count 50000]');
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CHUNK = 1000;
const COLOURS = 24;
const MIME = 'image/webp';
/** The long side of each preview. */
const PREVIEWS = { thumb_256: 256, thumb_512: 512, preview_1440: 1440 } as const;

interface Preview {
  kind: keyof typeof PREVIEWS;
  storageKey: string;
  mime: string;
  size: number;
  width: number;
  height: number;
}

/** A muted colour of the wheel, as sharp takes it. */
function colour(index: number): { r: number; g: number; b: number } {
  const channel = (shift: number) =>
    Math.round(140 + 50 * Math.cos(2 * Math.PI * (index / COLOURS + shift)));
  return { r: channel(0), g: channel(1 / 3), b: channel(2 / 3) };
}

/** Plain images in every shape and several colours, each in the three preview sizes. */
async function drawPreviews(storage: S3BlobStorage, familyId: string): Promise<Preview[][][]> {
  const byShape: Preview[][][] = SHAPES.map(() => []);
  for (let i = 0; i < COLOURS; i++) {
    const shape = SHAPES[i % SHAPES.length]!;
    const previews = await Promise.all(
      Object.entries(PREVIEWS).map(async ([kind, side]): Promise<Preview> => {
        const scale = side / Math.max(shape.width, shape.height);
        const width = Math.round(shape.width * scale);
        const height = Math.round(shape.height * scale);
        const bytes = await sharp({
          create: { width, height, channels: 3, background: colour(i) },
        })
          .webp()
          .toBuffer();
        const storageKey = `demo/${familyId}/${i}-${kind}.webp`;
        await storage.put(storageKey, bytes, MIME);
        const size = bytes.length;
        return { kind: kind as Preview['kind'], storageKey, mime: MIME, size, width, height };
      }),
    );
    byShape[i % SHAPES.length]!.push(previews);
  }
  return byShape;
}

const db = createDatabase(databaseUrl());
try {
  const member = await db
    .selectFrom('member')
    .innerJoin('user', 'user.id', 'member.userId')
    .innerJoin('organization', 'organization.id', 'member.organizationId')
    .select(['member.userId', 'member.organizationId as familyId', 'organization.name'])
    .where('user.email', '=', email)
    .orderBy('member.createdAt')
    .executeTakeFirst();
  if (!member) {
    throw new Error(`Nobody with the email ${email} is in a family`);
  }
  const { familyId, userId } = member;
  // Without anyone else who uploads, their photos stay the member's own.
  const other = await db
    .selectFrom('member')
    .select('userId')
    .where('organizationId', '=', familyId)
    .where('userId', '!=', userId)
    .where('role', '!=', 'viewer')
    .orderBy('createdAt')
    .executeTakeFirst();
  const now = Date.now();
  const byShape = await drawPreviews(new S3BlobStorage(storageEnv()), familyId);
  const family = new FamilyDb(db);
  const run = randomUUID();
  const plan = demoPlan(count);
  const tagIds = await family.run({ familyId, userId }, async (trx) => {
    const { rows } = await sql<{ id: string; name: string }>`
      insert into tag (family_id, name) select ${familyId}::uuid, unnest(${[...TAGS]}::text[])
      on conflict (family_id, lower(name)) do update set name = tag.name
      returning id, name`.execute(trx);
    return new Map(rows.map((row) => [row.name.toLowerCase(), row.id]));
  });

  /** The item's previews: the largest one also stands in for the original. */
  const previewsOf = (item: DemoItem, n: number) => {
    const drawn = byShape[item.shape]!;
    return drawn[n % drawn.length]!;
  };
  for (let from = 0; from < plan.length; from += CHUNK) {
    const chunk = plan.slice(from, from + CHUNK).map((item, i) => {
      const n = from + i;
      const sha256 = createHash('sha256').update(`${run}:${n}`).digest('hex');
      return { item, n, sha256, previews: previewsOf(item, n) };
    });
    await family.run({ familyId, userId }, async (trx) => {
      const blobs = await trx
        .insertInto('blob')
        .values(
          chunk.map(({ item, sha256, previews }) => {
            const original = previews.find((preview) => preview.kind === 'preview_1440')!;
            return {
              familyId,
              sha256,
              size: original.size,
              mime: item.video ? 'video/mp4' : MIME,
              ...SHAPES[item.shape]!,
              durationMs: item.video ? 15_000 : null,
              // There is no video to play: the viewer says so instead of waiting for one.
              videoError: item.video ? 'PROCESSING_FAILED' : null,
              storageKey: original.storageKey,
              processingStatus: 'ready',
            };
          }),
        )
        .returning(['id', 'sha256'])
        .execute();
      const blobIds = new Map(blobs.map((blob) => [blob.sha256, blob.id]));
      await trx
        .insertInto('blobDerivative')
        .values(
          chunk.flatMap(({ sha256, previews }) =>
            previews.map((preview) => ({ familyId, blobId: blobIds.get(sha256)!, ...preview })),
          ),
        )
        .execute();
      const placed = chunk.flatMap(({ item, sha256 }) =>
        item.place ? [{ familyId, blobId: blobIds.get(sha256)!, ...item.place }] : [],
      );
      if (placed.length > 0) await trx.insertInto('photoMeta').values(placed).execute();
      const assets = await trx
        .insertInto('asset')
        .values(
          chunk.map(({ item, n, sha256 }) => ({
            familyId,
            ownerId: item.others && other ? other.userId : userId,
            blobId: blobIds.get(sha256)!,
            kind: item.video ? 'video' : 'photo',
            originalName: `demo-${n + 1}.${item.video ? 'mp4' : 'webp'}`,
            takenAtLocal: item.takenAtLocal,
            status: 'ready',
            visibility: item.family ? 'family' : 'private',
            createdAt: new Date(now - item.uploadedDaysAgo * DAY_MS),
            description: item.description,
          })),
        )
        .returning(['id', 'blobId'])
        .execute();
      const itemOf = new Map(chunk.map(({ item, sha256 }) => [blobIds.get(sha256)!, item]));
      const links = assets.flatMap((asset) =>
        itemOf.get(asset.blobId)!.tags.map((name) => ({
          familyId,
          assetId: asset.id,
          tagId: tagIds.get(name.toLowerCase())!,
          name,
        })),
      );
      if (links.length > 0) await trx.insertInto('assetTag').values(links).execute();
      const starred = new Set(
        chunk.flatMap(({ item, sha256 }) => (item.favorite ? [blobIds.get(sha256)!] : [])),
      );
      const favorites = assets
        .filter((asset) => starred.has(asset.blobId))
        .map((asset) => ({ familyId, userId, assetId: asset.id, marked: true }));
      if (favorites.length > 0) await trx.insertInto('favorite').values(favorites).execute();
    });
  }
  console.log(`Added ${plan.length} demo photos of ${email} to "${member.name}"`);
} finally {
  await db.destroy();
}
