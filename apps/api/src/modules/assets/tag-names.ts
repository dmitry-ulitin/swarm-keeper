import { sql } from 'kysely';

/** The row's asset's tags, each in the spelling it was given there, by name in any case. */
export const tagNames = sql<string[]>`coalesce((
  select array_agg(at.name order by lower(at.name), at.tag_id)
  from asset_tag at where at.asset_id = asset.id), '{}')`;
