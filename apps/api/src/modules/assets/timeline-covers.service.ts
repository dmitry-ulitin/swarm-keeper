import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { type FilterQuery, matchingAssets, parseFilter, resolveFilter } from './timeline-filter.js';

/** The asset whose preview stands for each year and month; periods without one are left out. */
export interface TimelineCovers {
  years: { year: string; assetId: string }[];
  months: { month: string; assetId: string }[];
}

/**
 * Covers for the overview of the timeline, chosen anew for each caller and filter. In each year
 * and month: the caller's own favorites, else photos taken with a camera, else any photo, else a
 * video; of those, the ones from the day with the most photos and videos (the later of equal
 * days), and of that day the middle one in time.
 */
@Injectable()
export class TimelineCoversService {
  constructor(private readonly familyDb: FamilyDb) {}

  async covers(ctx: FamilyContext, query: FilterQuery = {}): Promise<TimelineCovers> {
    const filter = parseFilter(query);
    const rows = await this.familyDb.run(ctx, async (trx) => {
      // Compiling the plan would take longer than running it: 0.4 s of 0.6 s for 50,000 photos.
      await sql`select set_config('jit', 'off', true)`.execute(trx);
      // Stars and previews are read whole, not photo by photo, and periods compared as bytes: with a
      // search on top the covers of 50,000 photos would take longer than 0.3 s.
      const seen = matchingAssets(trx, ctx, await resolveFilter(trx, ctx, filter))
        .leftJoin('photoMeta', 'photoMeta.blobId', 'asset.blobId')
        .select([
          'asset.id',
          'asset.sortAt',
          sql`asset.sort_at::date`.as('day'),
          sql`count(*) over (partition by asset.sort_at::date)`.as('busy'),
          sql`case
            when asset.id in (select asset_id from favorite
              where user_id = ${ctx.userId} and marked) then 0
            when asset.kind = 'photo'
              and coalesce(photo_meta.camera_make, photo_meta.camera_model) is not null then 1
            when asset.kind = 'photo' then 2
            else 3 end`.as('grade'),
          sql`asset.blob_id in (select blob_id from blob_derivative
            where family_id = ${ctx.familyId} and kind = 'thumb_512')`.as('shown'),
        ]);
      const { rows } = await sql<{ period: string; id: string }>`
        with seen as (${seen}), ranked as (
          -- Each asset once for its month and once for its year.
          select id, sort_at, period,
            rank() over (partition by period order by grade, busy desc, day desc) as place
          from seen cross join lateral
            (values (to_char(sort_at, 'YYYY-MM') collate "C"), (to_char(sort_at, 'YYYY') collate "C"))
              as p (period)
          where shown
        ), middle as (
          select id, period,
            row_number() over (partition by period order by sort_at, id) as n,
            count(*) over (partition by period) as total
          from ranked where place = 1
        )
        select period, id from middle where n = (total + 1) / 2 order by period desc`.execute(trx);
      return rows;
    });
    const covers: TimelineCovers = { years: [], months: [] };
    for (const { period, id } of rows) {
      if (period.includes('-')) covers.months.push({ month: period, assetId: id });
      else covers.years.push({ year: period, assetId: id });
    }
    return covers;
  }
}
