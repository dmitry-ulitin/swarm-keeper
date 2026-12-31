import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { type FamilyContext, FamilyDb } from '../../database/index.js';
import { pictureVersions } from './picture-edits.js';
import { type FilterQuery, matchingAssets, parseFilter, resolveFilter } from './timeline-filter.js';

interface Cover {
  assetId: string;
  pictureVersion: number;
}

/** The asset whose preview stands for each year and month; periods without one are left out. */
export interface TimelineCovers {
  years: ({ year: string } & Cover)[];
  months: ({ month: string } & Cover)[];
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
    const { rows, versions } = await this.familyDb.run(ctx, async (trx) => {
      // Compiling the plan would take longer than running it: 0.4 s of 0.6 s for 50,000 photos.
      await sql`select set_config('jit', 'off', true)`.execute(trx);
      // Stars and previews are joined, one row at most for a photo, and periods compared as bytes: a
      // lookup for every photo would take the covers of a search over 0.3 s for 50,000 of them.
      // `in (select …)` in the list of columns would do, but is no longer hashed at about 200,000.
      const asked = await resolveFilter(trx, ctx, filter);
      // PostgreSQL expects a search to find few photos and would look their previews up one by one.
      await sql`select set_config('enable_nestloop', 'off', true)`.execute(trx);
      const seen = matchingAssets(trx, ctx, asked)
        .leftJoin('photoMeta', 'photoMeta.blobId', 'asset.blobId')
        .leftJoin('favorite', (join) =>
          join
            .onRef('favorite.assetId', '=', 'asset.id')
            .on('favorite.userId', '=', ctx.userId)
            .on('favorite.marked', '=', true),
        )
        .leftJoin('blobDerivative', (join) =>
          join
            .onRef('blobDerivative.blobId', '=', 'asset.blobId')
            .on('blobDerivative.familyId', '=', ctx.familyId)
            .on('blobDerivative.kind', '=', 'thumb_512'),
        )
        .select([
          'asset.id',
          'asset.sortAt',
          sql`asset.sort_at::date`.as('day'),
          sql`count(*) over (partition by asset.sort_at::date)`.as('busy'),
          sql`case
            when favorite.asset_id is not null then 0
            when asset.kind = 'photo'
              and coalesce(photo_meta.camera_make, photo_meta.camera_model) is not null then 1
            when asset.kind = 'photo' then 2
            else 3 end`.as('grade'),
          sql`blob_derivative.blob_id is not null`.as('shown'),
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
      const ids = rows.map(({ id }) => id);
      return { rows, versions: await pictureVersions(trx, ids) };
    });
    const covers: TimelineCovers = { years: [], months: [] };
    for (const { period, id } of rows) {
      const cover = { assetId: id, pictureVersion: versions.get(id) ?? 0 };
      if (period.includes('-')) covers.months.push({ month: period, ...cover });
      else covers.years.push({ year: period, ...cover });
    }
    return covers;
  }
}
