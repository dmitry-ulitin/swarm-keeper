// pnpm places:load [--from <folder>] — puts the names of places (GeoNames, downloaded by
// pnpm map:fetch into MAP_DIR/places) into the database in place of those there are, as the
// schema owner (DATABASE_OWNER_URL). The worker then names all photos with coordinates again.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { createDatabase, databaseOwnerUrl } from './database/index.js';
import { loadPlaces, mapDir, readGeoNames } from './modules/places/index.js';

const logger = new Logger('PlacesLoad');
const { values } = parseArgs({ options: { from: { type: 'string' } } });
// pnpm runs this from the package; a relative folder is the one the operator stands in.
const from = values.from
  ? path.resolve(process.env['INIT_CWD'] ?? process.cwd(), values.from)
  : path.join(mapDir(), 'places');

const version = (await readFile(path.join(from, 'version'), 'utf8')).trim();
const rows = await readGeoNames(from);
const db = createDatabase(databaseOwnerUrl());
try {
  await loadPlaces(db, rows, version);
  const towns = rows.filter((row) => row.kind === 'town').length;
  logger.log(
    `Loaded ${towns} towns of ${version}. Photos get their names within the hour, or when the worker starts`,
  );
} finally {
  await db.destroy();
}
