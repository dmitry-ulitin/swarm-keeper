/** Every API route lives under this prefix; changes within a version are additive only. */
export const API_PREFIX = 'api/v1';

export {
  DATABASE,
  type DB,
  type Database,
  DatabaseModule,
  createDatabase,
  createMigrator,
  databaseUrl,
} from './database/index.js';
export { AlbumsModule } from './modules/albums/index.js';
export { AssetsModule } from './modules/assets/index.js';
export { AuditModule } from './modules/audit/index.js';
export { DocumentsModule } from './modules/documents/index.js';
export { ExportsModule } from './modules/exports/index.js';
export { FacesModule } from './modules/faces/index.js';
export { IdentityModule } from './modules/identity/index.js';
export { JobsModule } from './modules/jobs/index.js';
export { LinksModule } from './modules/links/index.js';
export { PeopleModule } from './modules/people/index.js';
export { PlacesModule } from './modules/places/index.js';
export { SearchModule } from './modules/search/index.js';
export { TagsModule } from './modules/tags/index.js';
