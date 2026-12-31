import { type Transaction, sql } from 'kysely';
import type { DB, FamilyContext } from '../../database/index.js';
import { visibleAlbums } from '../albums/index.js';
import {
  LOCAL_TEXT,
  type PictureEdits,
  between,
  editsOf,
  placed,
  turnBox,
  turnOf,
  uploadedBlob,
} from '../assets/index.js';
import type { ArchiveKind } from './export-view.js';

/**
 * What the archive knows about a file beyond its bytes, written as JSON beside it in an archive
 * export: the archive must outlive the app. Fields are only ever added within a version.
 */
export interface Sidecar {
  version: 1;
  originalName: string;
  kind: string;
  /** Wall time as shot; the offset from UTC in minutes only when the file states it. */
  takenAt: { local: string; offsetMinutes: number | null } | null;
  fileModifiedAt: string | null;
  uploadedAt: string;
  uploadedBy: string | null;
  visibility: string;
  /** `byHand`: somebody said so; what the file itself says is in the file. */
  location: {
    latitude: number;
    longitude: number;
    altitude: number | null;
    byHand: boolean;
  } | null;
  camera: { make: string | null; model: string | null; lens: string | null } | null;
  albums: string[];
  /** What people wrote about a photo or video. */
  description: string | null;
  tags: string[];
  /** Who the document is about, or whose names are confirmed on the photo. */
  people: string[];
  /**
   * The photo's confirmed faces, from left to right; places are fractions of the upright picture
   * in the file beside this one, without `edits`.
   */
  faces: { name: string; x: number; y: number; w: number; h: number }[];
  /** What the archive shows differently from the file: turned so many degrees clockwise (A8c). */
  edits: PictureEdits | null;
  /** `page` and `pages` when the file is one page of a document of several (A8d). */
  document: { title: string; date: string | null; page?: number; pages?: number } | null;
}

/** Whose title, tags and people describe the file: its own or, of a page, its document's. */
const DESCRIBED = sql<string>`coalesce(asset.page_of, asset.id)`;

/**
 * The sidecars of `assetIds`, which the caller has already checked. Albums are those the requester
 * sees; someone who left sees only their own private ones, hidden since. A page is described as its
 * document: called, tagged and about whom that is.
 */
export async function sidecars(
  trx: Transaction<DB>,
  ctx: FamilyContext,
  kind: ArchiveKind,
  assetIds: string[],
): Promise<Map<string, Sidecar>> {
  const among = (column: string) => sql<boolean>`${sql.ref(column)} = any(${assetIds}::uuid[])`;
  const rows = await trx
    .selectFrom('asset')
    .leftJoin('photoMeta', (join) => join.on('photoMeta.blobId', '=', uploadedBlob))
    .leftJoin('assetPlace', 'assetPlace.assetId', 'asset.id')
    .leftJoin('documentMeta', (join) => join.on('documentMeta.assetId', '=', DESCRIBED))
    .leftJoin('user', 'user.id', 'asset.ownerId')
    .where('asset.familyId', '=', ctx.familyId)
    .where(among('asset.id'))
    .select([
      'asset.id',
      'asset.originalName',
      sql<string>`case asset.kind when 'page' then 'document' else asset.kind end`.as('kind'),
      DESCRIBED.as('described'),
      'asset.pageNumber',
      sql<number>`(select count(*) from asset other where other.page_of = asset.page_of)::int`.as(
        'pages',
      ),
      'asset.takenAtOffset',
      'asset.fileModifiedAt',
      'asset.createdAt',
      'asset.visibility',
      'asset.description',
      'asset.edits',
      'user.name as uploader',
      'assetPlace.assetId as placedByHand',
      'photoMeta.altitude',
      'photoMeta.cameraMake',
      'photoMeta.cameraModel',
      'photoMeta.lens',
      'documentMeta.title',
      'documentMeta.documentDate',
      placed('latitude').as('latitude'),
      placed('longitude').as('longitude'),
      sql<string | null>`to_char(asset.taken_at_local, ${LOCAL_TEXT})`.as('takenAtLocal'),
    ])
    .execute();

  const seen =
    kind === 'departed'
      ? trx
          .selectFrom('album')
          .where('album.familyId', '=', ctx.familyId)
          .where('album.authorId', '=', ctx.userId)
          .where('album.hiddenWithMemberAt', 'is not', null)
      : visibleAlbums(trx, ctx);
  const albums = await seen
    .innerJoin('albumAsset', 'albumAsset.albumId', 'album.id')
    .where(among('albumAsset.assetId'))
    .select(['albumAsset.assetId', 'album.title as name'])
    .execute();
  const described = rows.map((row) => row.described);
  const amongDescribed = (column: string) =>
    sql<boolean>`${sql.ref(column)} = any(${described}::uuid[])`;
  const tags = await trx
    .selectFrom('assetTag')
    .where('familyId', '=', ctx.familyId)
    .where(amongDescribed('assetId'))
    .select(['assetId', 'name'])
    .execute();
  const people = await trx
    .selectFrom('assetPerson')
    .innerJoin('person', 'person.id', 'assetPerson.personId')
    .where('assetPerson.familyId', '=', ctx.familyId)
    .where(amongDescribed('assetPerson.assetId'))
    .select(['assetPerson.assetId', 'person.name'])
    .execute();
  // Only confirmed names, and only on photos: a document that was one does not show its faces.
  // Never the vectors or what is merely suggested.
  const faces = await trx
    .selectFrom('face')
    .innerJoin('asset', 'asset.id', 'face.assetId')
    .innerJoin('person', 'person.id', 'face.personId')
    .where('face.familyId', '=', ctx.familyId)
    .where(among('face.assetId'))
    .where('face.state', '=', 'named')
    .where('asset.kind', '=', 'photo')
    .select(['face.assetId', 'person.name', 'face.x', 'face.y', 'face.w', 'face.h', 'asset.edits'])
    .execute();
  const facesOf = new Map<string, Sidecar['faces']>();
  for (const { assetId, name, edits, ...box } of faces) {
    const face = { name, ...turnBox(box, between(turnOf(edits), 0)) };
    facesOf.set(assetId, [...(facesOf.get(assetId) ?? []), face]);
  }
  for (const found of facesOf.values()) found.sort((a, b) => a.x - b.x || a.y - b.y);
  const [albumsOf, tagsOf, peopleOf] = [
    grouped(albums),
    grouped(tags),
    grouped([...people, ...faces]),
  ];

  return new Map(
    rows.map((row) => [
      row.id,
      {
        version: 1,
        originalName: row.originalName,
        kind: row.kind,
        takenAt: row.takenAtLocal
          ? { local: row.takenAtLocal, offsetMinutes: row.takenAtOffset }
          : null,
        fileModifiedAt: row.fileModifiedAt ? new Date(row.fileModifiedAt).toISOString() : null,
        uploadedAt: new Date(row.createdAt).toISOString(),
        uploadedBy: row.uploader,
        visibility: row.visibility,
        location:
          row.latitude !== null && row.longitude !== null
            ? {
                latitude: row.latitude,
                longitude: row.longitude,
                altitude: row.placedByHand === null ? row.altitude : null,
                byHand: row.placedByHand !== null,
              }
            : null,
        camera:
          row.cameraMake || row.cameraModel || row.lens
            ? { make: row.cameraMake, model: row.cameraModel, lens: row.lens }
            : null,
        albums: albumsOf.get(row.id) ?? [],
        description: row.description,
        tags: tagsOf.get(row.described) ?? [],
        people: [...new Set(peopleOf.get(row.described))],
        faces: facesOf.get(row.id) ?? [],
        edits: editsOf(turnOf(row.edits)),
        document:
          row.title === null
            ? null
            : {
                ...{ title: row.title, date: row.documentDate },
                ...(row.pageNumber !== null && { page: row.pageNumber, pages: row.pages }),
              },
      },
    ]),
  );
}

/** The names of each asset, sorted. */
function grouped(rows: { assetId: string; name: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { assetId, name } of rows) out.set(assetId, [...(out.get(assetId) ?? []), name]);
  for (const names of out.values()) names.sort((a, b) => a.localeCompare(b));
  return out;
}
