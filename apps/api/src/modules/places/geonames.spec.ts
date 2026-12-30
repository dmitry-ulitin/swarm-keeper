import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createDatabase, databaseUrl } from '../../database/index.js';
// Test helpers of another module: tests only.
/* eslint-disable @sheriff-arch/sheriff/encapsulation */
import { fixture } from '../assets/testing.js';
import { ownerDatabase } from '../identity/testing.js';
/* eslint-enable @sheriff-arch/sheriff/encapsulation */
import { type PlaceRow, loadPlaces, readGeoNames } from './geonames.js';
import { unloadPlaces } from './testing.js';

const byName = (rows: PlaceRow[], kind: PlaceRow['kind'], name: string) =>
  rows.find((row) => row.kind === kind && row.name === name);

describe('readGeoNames', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
  });
  /** A folder with these lines; fields are parted by `|`. */
  async function folder(files: Record<string, string[]>): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'places-'));
    dirs.push(dir);
    for (const name of ['towns', 'regions', 'countries', 'names']) {
      const lines = (files[name] ?? []).map((line) => `${line.replaceAll('|', '\t')}\n`);
      await writeFile(path.join(dir, `${name}.txt`), lines.join(''));
    }
    return dir;
  }
  const townLine = (id: number, name: string, code = 'PPL', region = '01') =>
    `${id}|${name}|${name}||45.5|9.5|P|${code}|IT||${region}||||1000||10|Europe/Rome|2024-01-01`;

  it('reads towns, regions and countries, and how they hang together', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    const varenna = byName(rows, 'town', 'Varenna')!;
    const lombardy = byName(rows, 'region', 'Lombardy')!;
    const italy = byName(rows, 'country', 'Italy')!;
    expect(varenna).toMatchObject({
      ...{ latitude: 46.01078, longitude: 9.28465, nameEn: 'Varenna', nameRu: 'Варенна' },
      ...{ regionId: lombardy.id, countryId: italy.id },
    });
    expect(lombardy).toMatchObject({ nameRu: 'Ломбардия', countryId: italy.id, latitude: null });
    expect(italy).toMatchObject({ nameEn: 'Italy', nameRu: 'Италия', countryId: null });
    expect(byName(rows, 'town', 'Rome')?.nameRu).toBe('Рим');
    expect(byName(rows, 'country', 'Russia')?.nameRu).toBe('Россия');
  });

  it('knows how many live in a town', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    expect(byName(rows, 'town', 'Varenna')?.population).toBe(764);
    expect(byName(rows, 'region', 'Lombardy')?.population).toBe(0);
    expect(byName(rows, 'country', 'Italy')?.population).toBe(0);
  });

  it('leaves city districts out', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    expect(byName(rows, 'town', 'Trastevere')).toBeUndefined();
  });

  it('gives the local name where there is no Russian one', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    expect(byName(rows, 'town', 'Esino Lario')).toMatchObject({ nameRu: 'Esino Lario' });
  });

  it('takes the preferred name, then an ordinary one, then whatever there is', async () => {
    // id | place | language | name | preferred | short | colloquial | historic
    const dir = await folder({
      towns: [townLine(1, 'Uno'), townLine(2, 'Due'), townLine(3, 'Tre')],
      names: [
        ...['1|1|ru|Первый||||', '2|1|ru|Главный|1|||'],
        ...['3|2|ru|Старый||||1', '4|2|ru|Кличка|||1|', '5|2|ru|Кратко||1||', '6|2|ru|Обычный||||'],
        '7|3|ru|Старый||||1',
      ],
    });
    const names = (await readGeoNames(dir)).map((row) => row.nameRu);
    expect(names).toEqual(['Главный', 'Обычный', 'Старый']);
  });

  it('keeps the name of the list when it is one of the English ones', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    // Also "Latium", "Roma", and "Provence-Alpes-Côte d'Azur Region", preferred too.
    expect(byName(rows, 'region', 'Lazio')?.nameEn).toBe('Lazio');
    expect(byName(rows, 'region', "Provence-Alpes-Côte d'Azur")?.nameEn).toBe(
      "Provence-Alpes-Côte d'Azur",
    );
    const dir = await folder({ towns: [townLine(1, 'Sevilla')], names: ['1|1|en|Seville||||'] });
    expect((await readGeoNames(dir))[0]).toMatchObject({ name: 'Sevilla', nameEn: 'Seville' });
  });

  it('knows no region where the code says nothing', async () => {
    const dir = await folder({ towns: [townLine(1, 'Uno', 'PPL', '99')] });
    expect(await readGeoNames(dir)).toMatchObject([{ regionId: null, countryId: null }]);
  });
});

describe('loadPlaces', () => {
  const owner = ownerDatabase();
  const db = createDatabase(databaseUrl());
  afterAll(async () => {
    await unloadPlaces(owner);
    await Promise.all([owner.destroy(), db.destroy()]);
  });

  it('replaces the whole list, for the application to read and not to change', async () => {
    const rows = await readGeoNames(fixture('map/places'));
    await loadPlaces(owner, rows, 'one');
    await loadPlaces(owner, rows.slice(0, 3), 'two');
    expect(await db.selectFrom('placeList').select('version').execute()).toEqual([
      { version: 'two' },
    ]);
    const ids = await db.selectFrom('place').select('id').orderBy('id').execute();
    expect(ids.map(({ id }) => id)).toEqual(
      rows
        .slice(0, 3)
        .map(({ id }) => id)
        .sort((a, b) => a - b),
    );
    await loadPlaces(owner, rows, 'three');
    const rome = db.selectFrom('place').where('name', '=', 'Rome').select('population');
    expect(await rome.executeTakeFirst()).toEqual({ population: 2318895 });
    await expect(db.deleteFrom('place').execute()).rejects.toThrow('permission denied');
  });
});
