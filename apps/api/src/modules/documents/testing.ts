// Test helpers for the documents and people routes.
import type { INestApplication } from '@nestjs/common';
import { type Database, FamilyDb } from '../../database/index.js';
// Test helpers of other modules: tests only.
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import type { Auth } from '../identity/create-auth.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { startAuthApp } from '../identity/testing.js';
// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
import { type Person, peopleKit } from '../assets/people.testing.js';
import { AlbumsModule } from '../albums/index.js';
import { AssetsModule } from '../assets/index.js';
import { JobsModule } from '../jobs/index.js';
import { PeopleModule } from '../people/index.js';
import { StorageModule } from '../storage/index.js';
import { TagsModule } from '../tags/index.js';
import { DocumentsModule } from './documents.module.js';

// eslint-disable-next-line @sheriff-arch/sheriff/encapsulation
export type { Person } from '../assets/people.testing.js';

export async function startDocumentsApp(): Promise<{
  app: INestApplication;
  db: Database;
  auth: Auth;
}> {
  return startAuthApp([], {
    imports: [
      StorageModule,
      JobsModule.forRoot({ worker: false }),
      AssetsModule,
      DocumentsModule,
      TagsModule,
      PeopleModule,
      AlbumsModule,
    ],
  });
}

export interface DocumentBody {
  id: string;
  title: string;
  date: string | null;
  tags: string[];
  people: { id: string; name: string }[];
  visibility: 'private' | 'family';
  mine: boolean;
  status: string;
  pageCount: number | null;
  mime: string;
  createdAt: string;
  pictureVersion: number;
  originalName?: string;
  size?: number;
  canEdit?: boolean;
  canChangeVisibility?: boolean;
  canDelete?: boolean;
  canMoveToPhotos?: boolean;
  pdf: 'making' | 'ready' | 'failed' | null;
  pages?:
    | {
        id: string;
        number: number;
        originalName: string;
        size: number;
        pictureVersion: number;
        edits: { turn: number; wanted: number | null; pictureVersion: number };
      }[]
    | null;
  canArrange?: boolean;
  match?: { page: number; morePages: number; text: string; highlights: [number, number][] };
}

/** `peopleKit`, plus documents seeded straight into the database and people made through the API. */
export function documentKit(env: () => { app: INestApplication; db: Database; auth: Auth }) {
  const kit = peopleKit(env);

  const document = (
    who: Person,
    o: {
      title?: string;
      visibility?: 'private' | 'family';
      createdAt?: string;
      mime?: string;
    } = {},
  ) =>
    kit.seed(who, {
      kind: 'document',
      title: o.title ?? 'Paper',
      visibility: o.visibility ?? 'family',
      mime: o.mime ?? 'application/pdf',
      ...(o.createdAt && { createdAt: o.createdAt }),
    });

  async function person(who: Person, name: string): Promise<{ id: string; name: string }> {
    return (await who.post('/people', { name }).expect(201)).body as { id: string; name: string };
  }

  /** A blob's text, page by page from 1, as the text job writes it (status ready). */
  async function pageText(who: Person, blobId: string, pages: string[]): Promise<void> {
    await env()
      .app.get(FamilyDb)
      .run(who.ctx, async (trx) => {
        await trx
          .insertInto('blobPageText')
          .values(
            pages.map((text, i) => ({
              blobId,
              familyId: who.ctx.familyId,
              page: i + 1,
              text,
              source: 'layer',
            })),
          )
          .execute();
        await trx
          .updateTable('blob')
          .set({ textStatus: 'ready', textPages: pages.length })
          .where('id', '=', blobId)
          .execute();
      });
  }

  return { ...kit, document, person, pageText };
}
