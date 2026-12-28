import type { SchemaObject } from '@nestjs/swagger';
import { ref } from '../assets/index.js';

const count: SchemaObject = { type: 'integer', minimum: 0 };
const degrees: SchemaObject = { type: 'number' };
const name: SchemaObject = { allOf: [ref('PlaceName')], nullable: true };
const bounds: SchemaObject = { allOf: [ref('MapBounds')], nullable: true };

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
    required: ['place', 'latitude', 'longitude', 'count', 'assetId'],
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
};
