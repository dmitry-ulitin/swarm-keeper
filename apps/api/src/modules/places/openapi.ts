import type { SchemaObject } from '@nestjs/swagger';
import { ref, PICTURE_VERSION } from '../assets/index.js';

const count: SchemaObject = { type: 'integer', minimum: 0 };
const degrees: SchemaObject = { type: 'number' };
const name: SchemaObject = { allOf: [ref('PlaceName')], nullable: true };
const bounds: SchemaObject = { allOf: [ref('MapBounds')], nullable: true };

const names = { town: name, region: name, country: name };
const NAMES = Object.keys(names);
const spot = {
  latitude: { type: 'number', minimum: -90, maximum: 90 },
  longitude: { type: 'number', minimum: -180, maximum: 180 },
} satisfies Record<string, SchemaObject>;
const SPOT = Object.keys(spot);
const changes: SchemaObject = { type: 'array', items: ref('PlaceChange') };

/** Schemas of the map routes, merged into the document's components. */
export const PLACES_SCHEMAS: Record<string, SchemaObject> = {
  MapBounds: {
    type: 'object',
    description: 'A part of the map; `west` greater than `east`: over the 180th meridian',
    required: ['west', 'south', 'east', 'north'],
    properties: { west: degrees, south: degrees, east: degrees, north: degrees },
  },
  MapSummary: {
    type: 'object',
    required: ['placed', 'unplaced', 'bounds'],
    properties: {
      placed: { ...count, description: 'Photos and videos with a place' },
      unplaced: { ...count, description: 'Those without: the timeline’s under `place=none`' },
      bounds: { ...bounds, description: 'Holds all that have a place; null: none has' },
    },
  },
  MapCircle: {
    type: 'object',
    required: ['place', 'latitude', 'longitude', 'count', 'assetId', 'pictureVersion'],
    properties: {
      place: {
        type: 'string',
        description: 'Its photos are the timeline’s under this `place`',
        example: '12.2048.1361_2049.1361',
      },
      latitude: degrees,
      longitude: degrees,
      count: { type: 'integer', minimum: 1 },
      assetId: {
        type: 'string',
        format: 'uuid',
        nullable: true,
        description: 'The newest one with a preview; null: none is ready yet',
      },
      pictureVersion: { type: 'integer', description: PICTURE_VERSION },
    },
  },
  MapCircles: {
    type: 'object',
    required: ['circles'],
    properties: {
      circles: { type: 'array', items: ref('MapCircle'), description: 'Those with most first' },
    },
  },
  MapPlace: {
    type: 'object',
    required: ['count', 'town', 'region', 'country', 'towns', 'otherTowns', 'bounds'],
    properties: {
      count,
      town: { ...name, description: 'Null when its photos are of several, or have no names' },
      region: name,
      country: name,
      towns: {
        type: 'array',
        maxItems: 3,
        description: 'Those with the most photos',
        items: {
          type: 'object',
          required: ['name', 'count'],
          properties: { name: ref('PlaceName'), count: { type: 'integer', minimum: 1 } },
        },
      },
      otherTowns: { ...count, description: 'How many more towns there are' },
      bounds: { ...bounds, description: 'West equal to east: all were taken at one point' },
    },
  },
  PlaceNames: {
    type: 'object',
    description: 'Null: nothing to say, far from every town',
    required: NAMES,
    properties: names,
  },
  TownList: {
    type: 'object',
    required: ['towns'],
    properties: {
      towns: {
        type: 'array',
        maxItems: 10,
        items: {
          type: 'object',
          required: ['id', ...SPOT, ...NAMES],
          properties: { id: { type: 'integer' }, ...spot, ...names },
        },
      },
    },
  },
  AssetsPlaceSummary: {
    type: 'object',
    required: ['placed', 'byHand', 'suggestions'],
    properties: {
      placed: { ...count, description: 'How many of them have a place' },
      byHand: { ...count, description: 'How many of these were given it by a person' },
      suggestions: {
        type: 'array',
        maxItems: 3,
        description: 'Places of other photos of the same days, the nearest in time first',
        items: {
          type: 'object',
          required: [...SPOT, ...NAMES, 'minutes'],
          properties: {
            ...spot,
            ...names,
            minutes: { ...count, description: 'Between the photos, by the time as shot' },
          },
        },
      },
    },
  },
  PlacePoint: {
    type: 'object',
    description: 'Exactly 0, 0 is no place',
    required: SPOT,
    properties: spot,
  },
  PlaceChange: {
    type: 'object',
    required: ['ids', 'place'],
    properties: {
      ids: { type: 'array', minItems: 1, items: { type: 'string', format: 'uuid' } },
      place: {
        allOf: [ref('PlacePoint')],
        nullable: true,
        description: 'Null: none by hand; that of the file counts, if it has one',
      },
    },
  },
  PlaceChangeInput: {
    type: 'object',
    required: ['changes'],
    properties: {
      changes: { ...changes, minItems: 1, description: 'Up to 500 photos in all, each once' },
      onlyMissing: {
        type: 'boolean',
        default: false,
        description: 'Leave alone those that have a place, by hand or by file',
      },
    },
  },
  PlaceChangeResult: {
    type: 'object',
    required: ['changed'],
    properties: {
      changed: {
        ...changes,
        description: 'What the changed photos had by hand; as `changes`, it restores them',
      },
    },
  },
};
