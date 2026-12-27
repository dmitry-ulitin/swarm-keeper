// Test helpers for faces: an app with a fake engine, made-up vectors, and faces seeded straight
// into the database.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { type Transaction, sql } from 'kysely';
import { type DB, type Database, FamilyDb } from '../../database/index.js';
import { AssetsModule, FACE_MODEL } from '../assets/index.js';
// Test helpers of other modules: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import { type Person, type Seed, peopleKit } from '../assets/people.testing.js';
import { type InitAnswer, fixture, putParts, sha256 } from '../assets/testing.js';
import { VerifyUpload } from '../assets/verify-upload.js';
import type { Auth } from '../identity/create-auth.js';
import { startAuthApp } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { JobsModule } from '../jobs/index.js';
import { PeopleModule } from '../people/index.js';
import { StorageModule, faceKey } from '../storage/index.js';
import { FACE_ENGINE, type FaceEngine, type FoundFace } from './engine/face-engine.js';
import type { Box } from './engine/geometry.js';
import { FacesModule } from './faces.module.js';
import { vectorBytes } from './vectors.js';

/** Finds what the test says, on any photo. */
export class FakeEngine implements FaceEngine {
  model = FACE_MODEL;
  faces: FoundFace[] = [];
  /** Happens while a photo is looked at. */
  meanwhile?: () => Promise<void>;
  /** Why the models do not load. */
  broken?: Error;

  async load(): Promise<void> {
    if (this.broken) throw this.broken;
  }

  async find(): Promise<FoundFace[]> {
    await this.meanwhile?.();
    return this.faces;
  }
}

/** Numbers around 0, always the same for a seed (mulberry32, by Box and Muller). */
function normals(seed: number): () => number {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

const unit = (values: Float32Array) => {
  const length = Math.hypot(...values);
  return values.map((v) => v / length);
};

const LONG_AGO = new Date('2020-01-01T00:00:00Z');

let noises = 0;

/**
 * A vector of length 1 for a made-up person: the same `seed` gives the same one, other seeds
 * unlike ones (similarity near 0). With `noise` every call gives another of that person's:
 * two of them are alike by about `1 / (1 + noise²)`.
 */
export function vector(seed: number, noise = 0): Float32Array {
  const of = normals(seed);
  const person = unit(Float32Array.from({ length: 512 }, of));
  if (noise === 0) return person;
  noises += 1;
  const other = unit(Float32Array.from({ length: 512 }, normals(1_000_000 + noises)));
  return unit(person.map((v, i) => v + noise * other[i]));
}

export interface FaceSeed {
  vector?: Float32Array;
  box?: Box;
  /** Drawn by hand: no `blob_face`, no vector. */
  drawn?: boolean;
  /** The id of the person it is named as. */
  person?: string;
  group?: string;
  /** The id of the person suggested. */
  suggested?: string;
  state?: 'open' | 'named' | 'deleted';
  /** How sure the engine was, 0 to 1. */
  score?: number;
  /** The member who drew it. */
  createdBy?: string;
  /** A drawn face's picture (default: not made yet). */
  pictureKey?: string;
  /** Default: now when it has a person, a group or a suggestion, else null (it waits). */
  placedAt?: Date | null;
}

/** Families, assets and faces, for a faces app the spec starts (read lazily). */
export function faceKit(env: () => { app: INestApplication; db: Database; auth: Auth }) {
  const kit = peopleKit(env);

  /** The archive with faces, looked for by `engine`; without one, by the real models. */
  const startFacesApp = (options: { worker?: boolean; engine?: FaceEngine } = {}) =>
    startAuthApp([], {
      imports: [
        StorageModule,
        JobsModule.forRoot({ worker: options.worker ?? false }),
        AssetsModule,
        FacesModule,
        PeopleModule,
      ],
      overrides: options.engine ? [{ provide: FACE_ENGINE, useValue: options.engine }] : [],
    });

  /** Uploads and verifies a file (a fixture's name, or bytes) as `who`. */
  async function upload(
    who: Person,
    file: string | Uint8Array,
    mime = 'image/jpeg',
    kind?: 'document',
  ): Promise<{ id: string; blobId: string }> {
    const { app } = env();
    const bytes = typeof file === 'string' ? await readFile(fixture(file)) : file;
    const answer = (
      await who
        .post('/uploads', {
          size: bytes.length,
          mime,
          sha256: sha256(bytes),
          originalName: 'a',
          kind,
        })
        .expect(201)
    ).body as InitAnswer;
    await who
      .post(`/uploads/${answer.uploadId!}/complete`, { parts: await putParts(bytes, answer) })
      .expect(202);
    await app.get(VerifyUpload).run({ ...who.ctx, uploadId: answer.uploadId! });
    return app
      .get(FamilyDb)
      .run(who.ctx, (trx) =>
        trx
          .selectFrom('upload')
          .innerJoin('asset', 'asset.id', 'upload.assetId')
          .select(['asset.id', 'asset.blobId'])
          .where('upload.id', '=', answer.uploadId!)
          .executeTakeFirstOrThrow(),
      );
  }

  /** A face on a photo, and the `blob_face` it was found as; returns the face's id. */
  async function seedFace(who: Person, assetId: string, o: FaceSeed = {}): Promise<string> {
    const { familyId } = who.ctx;
    const box = o.box ?? { x: 0.4, y: 0.4, w: 0.2, h: 0.2 };
    return env()
      .app.get(FamilyDb)
      .run(who.ctx, async (trx) => {
        const { blobId } = await trx
          .selectFrom('asset')
          .select('blobId')
          .where('id', '=', assetId)
          .executeTakeFirstOrThrow();
        let blobFaceId: string | null = null;
        if (!o.drawn) {
          const found = await trx
            .insertInto('blobFace')
            .values({
              familyId,
              blobId,
              ...box,
              score: o.score ?? 0.9,
              vector: vectorBytes(o.vector ?? vector(1)),
              model: FACE_MODEL,
              pictureKey: faceKey(familyId, randomUUID()),
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          blobFaceId = found.id;
          await trx
            .updateTable('blob')
            .set({ facesStatus: 'ready', facesModel: FACE_MODEL })
            .where('id', '=', blobId)
            .execute();
        }
        const placed = o.person ?? o.group ?? o.suggested;
        const face = await trx
          .insertInto('face')
          .values({
            familyId,
            assetId,
            blobFaceId,
            ...box,
            source: o.drawn ? 'drawn' : 'found',
            createdBy: o.createdBy ?? null,
            pictureKey: o.pictureKey ?? null,
            state: o.state ?? (o.person ? 'named' : 'open'),
            personId: o.person ?? null,
            groupId: o.group ?? null,
            suggestedId: o.suggested ?? null,
            placedAt: o.placedAt === undefined ? (placed ? new Date() : null) : o.placedAt,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return face.id;
      });
  }

  /** A nameless group for `seedFace`, the family's or `ownerId`'s; its average is made up. */
  const seedGroup = (who: Person, ownerId: string | null = null): Promise<string> =>
    env()
      .app.get(FamilyDb)
      .run(who.ctx, async (trx) => {
        const { id } = await trx
          .insertInto('faceGroup')
          .values({
            familyId: who.ctx.familyId,
            ownerId,
            vector: vectorBytes(vector(1)),
            size: 1,
            model: FACE_MODEL,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return id;
      });

  /** A person's card, made by `who` (a member or above); returns its id. */
  const seedPerson = async (who: Person, name: string): Promise<string> =>
    ((await who.post('/people', { name }).expect(201)).body as { id: string }).id;

  const inFamily = <T>(who: Person, fn: (trx: Transaction<DB>) => Promise<T>) =>
    env().app.get(FamilyDb).run(who.ctx, fn);

  /** A face on a photo of its own, which last changed long ago: see `touched`. */
  async function lone(who: Person, o: FaceSeed = {}, photo: Seed = {}) {
    const { id: assetId, blobId } = await kit.seed(who, photo);
    const id = await seedFace(who, assetId, o);
    await inFamily(who, (trx) =>
      trx.updateTable('asset').set({ updatedAt: LONG_AGO }).where('id', '=', assetId).execute(),
    );
    return { id, assetId, blobId };
  }

  /** Which of these photos changed since `lone` made them. */
  const touched = async (who: Person, faces: { assetId: string }[]) =>
    (
      await inFamily(who, (trx) =>
        trx
          .selectFrom('asset')
          .select('id')
          .where(
            'id',
            'in',
            faces.map((f) => f.assetId),
          )
          .where('updatedAt', '>', LONG_AGO)
          .execute(),
      )
    )
      .map((r) => r.id)
      .sort();

  /** What answers change of a face; undefined when it is gone. */
  const stateOf = (who: Person, id: string) =>
    inFamily(who, (trx) =>
      trx
        .selectFrom('face')
        .select(['state', 'personId', 'namedBy', 'groupId', 'suggestedId', 'similarity'])
        .select('placedAt')
        .where('id', '=', id)
        .executeTakeFirst(),
    );

  /** The people refused for a face. */
  const refusedFor = async (who: Person, faceId: string) =>
    (
      await inFamily(who, (trx) =>
        trx.selectFrom('faceRefusal').select('personId').where('faceId', '=', faceId).execute(),
      )
    ).map((r) => r.personId);

  /** Jobs of a queue sent for the family. */
  const jobsOf = async (who: Person, queue: string) =>
    (
      await sql<{ data: Record<string, string> }>`select data from pgboss.job
        where name = ${queue} and data->>'familyId' = ${who.ctx.familyId}`.execute(env().db)
    ).rows.map((r) => r.data);

  /** The family's audit events whose code begins so, oldest first. */
  const events = (who: Person, like: string) =>
    inFamily(who, (trx) =>
      trx
        .selectFrom('auditEvent')
        .select(['actorId', 'action', 'targetType', 'targetId', 'params'])
        .where('action', 'like', `${like}%`)
        .orderBy('id')
        .execute(),
    );

  return {
    ...kit,
    ...{ startFacesApp, upload, vector, seedFace, seedGroup, seedPerson, inFamily },
    ...{ lone, touched, stateOf, refusedFor, jobsOf, events },
  };
}
