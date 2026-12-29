/** A town as the index needs it: where it is, and the GeoNames ids of what it is in. */
export interface Town {
  id: number;
  latitude: number;
  longitude: number;
  regionId: number | null;
  countryId: number | null;
}

/** The names of coordinates, as GeoNames ids; null where nothing can be said. */
export interface Named {
  townId: number | null;
  regionId: number | null;
  countryId: number | null;
}

/** A photo farther than this from every town is not said to be in one. */
export const TOWN_KM = 25;
/** Then it is in the region and in the country that all the towns this near agree on, if any. */
export const AROUND_KM = 100;

const EARTH_KM = 6371.0088;
const RADIANS = Math.PI / 180;
const AROUND_DEGREES = AROUND_KM / EARTH_KM / RADIANS;
const ROWS = 180;
const COLUMNS = 360;
/** No id, in the arrays of numbers. */
const NONE = 0;

/** The towns of the world in memory, in buckets of one degree: some 200,000 take a few megabytes. */
export class TownIndex {
  private readonly ids: Int32Array;
  private readonly regions: Int32Array;
  private readonly countries: Int32Array;
  private readonly latitudes: Float64Array;
  private readonly longitudes: Float64Array;
  /** The towns of a bucket are those from its start to the next one's. */
  private readonly starts = new Int32Array(ROWS * COLUMNS + 1);

  constructor(towns: Iterable<Town>) {
    const sorted = [...towns]
      .map((town) => ({ town, bucket: bucketOf(rowOf(town.latitude), Math.floor(town.longitude)) }))
      .sort((a, b) => a.bucket - b.bucket);
    this.ids = Int32Array.from(sorted, ({ town }) => town.id);
    this.regions = Int32Array.from(sorted, ({ town }) => town.regionId ?? NONE);
    this.countries = Int32Array.from(sorted, ({ town }) => town.countryId ?? NONE);
    this.latitudes = Float64Array.from(sorted, ({ town }) => town.latitude);
    this.longitudes = Float64Array.from(sorted, ({ town }) => town.longitude);
    for (const { bucket } of sorted) this.starts[bucket + 1]! += 1;
    for (let i = 1; i < this.starts.length; i++) this.starts[i]! += this.starts[i - 1]!;
  }

  name(latitude: number, longitude: number): Named {
    let nearest = -1;
    let nearestKm = Infinity;
    const regions = new Set<number>();
    const countries = new Set<number>();
    for (const bucket of bucketsAround(latitude, longitude)) {
      for (let i = this.starts[bucket]!; i < this.starts[bucket + 1]!; i++) {
        const km = distance(latitude, longitude, this.latitudes[i]!, this.longitudes[i]!);
        if (km > AROUND_KM) continue;
        regions.add(this.regions[i]!);
        countries.add(this.countries[i]!);
        if (km < nearestKm) {
          nearest = i;
          nearestKm = km;
        }
      }
    }
    if (nearestKm <= TOWN_KM) {
      return {
        townId: this.ids[nearest]!,
        regionId: this.regions[nearest]! || null,
        countryId: this.countries[nearest]! || null,
      };
    }
    return { townId: null, regionId: theOnly(regions), countryId: theOnly(countries) };
  }
}

/** The id all agree on; one of them knowing none is a disagreement too. */
function theOnly(ids: Set<number>): number | null {
  const [first] = ids;
  return ids.size === 1 ? first! || null : null;
}

const rowOf = (latitude: number) => Math.min(Math.max(Math.floor(latitude) + 90, 0), ROWS - 1);

/** `column` in degrees, also past the 180th meridian. */
const bucketOf = (row: number, column: number) =>
  row * COLUMNS + ((((column + 180) % COLUMNS) + COLUMNS) % COLUMNS);

/** Every bucket that can hold a town within `AROUND_KM`. */
function* bucketsAround(latitude: number, longitude: number): Iterable<number> {
  const [south, north] = [latitude - AROUND_DEGREES, latitude + AROUND_DEGREES];
  // How far east and west the circle goes; around a pole, everywhere.
  const reach =
    south <= -90 || north >= 90
      ? 180
      : Math.asin(Math.sin(AROUND_DEGREES * RADIANS) / Math.cos(latitude * RADIANS)) / RADIANS;
  const west = Math.floor(longitude - reach);
  const east = Math.min(Math.floor(longitude + reach), west + COLUMNS - 1);
  for (let row = rowOf(south); row <= rowOf(north); row++) {
    for (let column = west; column <= east; column++) yield bucketOf(row, column);
  }
}

/** Kilometres over the ground (haversine). */
function distance(latA: number, lonA: number, latB: number, lonB: number): number {
  const lat = Math.sin(((latB - latA) * RADIANS) / 2);
  const lon = Math.sin(((lonB - lonA) * RADIANS) / 2);
  const h = lat * lat + Math.cos(latA * RADIANS) * Math.cos(latB * RADIANS) * lon * lon;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
