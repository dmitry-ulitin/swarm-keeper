import type { SchemaObject } from '@nestjs/swagger';
import { ref } from '../assets/index.js';
import {
  CONTACT_KINDS,
  CONTACT_TYPES,
  MAX_CONTACT,
  MAX_CONTACTS,
  MAX_LABEL,
  MAX_NAME,
  MAX_NAME_PART,
  MAX_NOTE,
} from './card-input.js';

const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const text: SchemaObject = { type: 'string', nullable: true };
const birthDate: SchemaObject = {
  ...text,
  description: '`1921`, `1921-03`, `1921-03-12`, or `--03-12` without a year',
};
const deathDate: SchemaObject = { ...text, description: '`1921`, `1921-03` or `1921-03-12`' };
const part: SchemaObject = { ...text, maxLength: MAX_NAME_PART };

const SUMMARY: Record<string, SchemaObject> = {
  id: uuid,
  name: { type: 'string', description: 'What the family calls them; unique in the family' },
  surname: text,
  firstName: text,
  middleName: text,
  birthDate,
  deathDate,
  documentCount: { type: 'integer', description: 'Documents the caller sees' },
  photoCount: { type: 'integer', description: 'Photos the caller sees that they are named on' },
  faceId: {
    ...uuid,
    nullable: true,
    description: 'The face to show for them, on a photo the caller sees: `/faces/:id/picture`',
  },
  faceVersion: {
    type: 'integer',
    description: 'The `pictureVersion` of the photo that face is on; 0 without one',
  },
  userId: { ...uuid, nullable: true, description: 'The account, while it is a member' },
};

const INPUT: Record<string, SchemaObject> = {
  name: { type: 'string', minLength: 1, maxLength: MAX_NAME },
  surname: part,
  firstName: part,
  middleName: part,
  birthSurname: part,
  birthDate,
  deathDate,
  note: { ...text, maxLength: MAX_NOTE },
};

const contacts: SchemaObject = {
  type: 'array',
  maxItems: MAX_CONTACTS,
  items: ref('PersonContact'),
};

/** Schemas of the people routes, merged into the document's components. */
export const PEOPLE_SCHEMAS: Record<string, SchemaObject> = {
  Person: { type: 'object', required: Object.keys(SUMMARY), properties: SUMMARY },
  PersonList: {
    type: 'object',
    required: ['people'],
    properties: { people: { type: 'array', items: ref('Person') } },
  },
  PersonContact: {
    type: 'object',
    required: ['kind', 'value'],
    properties: {
      kind: { type: 'string', enum: [...CONTACT_KINDS] },
      value: { type: 'string', minLength: 1, maxLength: MAX_CONTACT },
      type: {
        type: 'string',
        enum: [...CONTACT_TYPES],
        nullable: true,
        description: 'A ready-made label; not together with `label`',
      },
      label: { ...text, maxLength: MAX_LABEL, description: 'One’s own label' },
    },
  },
  PersonAccount: {
    type: 'object',
    required: ['userId', 'name', 'role'],
    properties: { userId: uuid, name: { type: 'string' }, role: { type: 'string' } },
  },
  PersonAccountInput: {
    type: 'object',
    required: ['userId'],
    properties: { userId: uuid },
  },
  PersonChoice: {
    description: 'Somebody’s card, or a name: whoever has it, in any case, or a new card',
    oneOf: [
      { type: 'object', required: ['personId'], properties: { personId: uuid } },
      {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string', minLength: 1, maxLength: MAX_NAME } },
      },
    ],
  },
  PersonFaceInput: {
    type: 'object',
    required: ['faceId'],
    properties: { faceId: { ...uuid, nullable: true } },
  },
  PersonCard: {
    type: 'object',
    required: [
      ...Object.keys(SUMMARY),
      ...['suggestedCount', 'birthSurname', 'note', 'contacts', 'version', 'account'],
    ],
    properties: {
      ...SUMMARY,
      suggestedCount: {
        type: 'integer',
        description: 'Faces the caller sees that may be them: the size of their suggestion',
      },
      birthSurname: text,
      note: text,
      contacts,
      version: { type: 'string', description: 'Opaque; sent back with a change' },
      account: { allOf: [ref('PersonAccount')], nullable: true },
    },
  },
  NewPersonInput: {
    type: 'object',
    required: ['name'],
    properties: { ...INPUT, contacts },
  },
  PersonInput: {
    type: 'object',
    properties: {
      ...INPUT,
      contacts: { ...contacts, description: 'Replaces the list; needs `version`' },
      version: { type: 'string', description: 'The version the change was made from' },
    },
  },
};
