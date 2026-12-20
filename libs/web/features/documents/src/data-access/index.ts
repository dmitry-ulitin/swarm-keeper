export { DocumentsApi, type DocumentQuery, documentResource, tagsResource } from './documents-api';
export { DocumentsStore } from './documents.store';
export { PeopleApi, peopleResource } from './people-api';
export { codeOf, errorKey, takenPersonId } from './errors';
export type {
  DocumentDetail,
  DocumentPage,
  DocumentPatch,
  DocumentSummary,
  Person,
} from '@swarm-keeper/api-client';
