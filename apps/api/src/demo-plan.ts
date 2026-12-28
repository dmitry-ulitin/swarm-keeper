export interface DemoItem {
  /** `YYYY-MM-DDTHH:MM:SS`, as shot. */
  takenAtLocal: string;
  /** Index into `SHAPES`. */
  shape: number;
  video: boolean;
  /** Shown to the family; else private. */
  family: boolean;
  /** Uploaded by another member, always for the family. */
  others: boolean;
  uploadedDaysAgo: number;
  /** A favorite of the member the archive is made for. */
  favorite: boolean;
  /** None to three of `TAGS`. */
  tags: string[];
  description: string | null;
}

/** 3:2, 4:3, 3:4, 16:9, 9:16, 1:1, 5:2. */
export const SHAPES: readonly { width: number; height: number }[] = [
  { width: 6000, height: 4000 },
  { width: 4032, height: 3024 },
  { width: 3024, height: 4032 },
  { width: 3840, height: 2160 },
  { width: 2160, height: 3840 },
  { width: 3024, height: 3024 },
  { width: 8000, height: 3200 },
];
/** How often each shape comes up. */
const SHAPE_WEIGHTS = [20, 38, 22, 5, 10, 4, 1];
const VIDEO_SHAPES = [3, 4];
const VIDEO_SHARE = 0.02;
const FAMILY_SHARE = 0.4;
/** Of the family's photos. */
const OTHERS_SHARE = 0.25;
/** Uploaded in the last 24 hours, and in the last 30 days; the rest within two years. */
const DAY_SHARE = 0.01;
const MONTH_SHARE = 0.05;
const FAVORITE_SHARE = 0.04;
const TAGGED_SHARE = 0.35;
const DESCRIBED_SHARE = 0.1;

/** Most used first: a few on a lot of photos, many on a little. */
export const TAGS: readonly string[] = [
  'Dacha',
  'Summer',
  'Children',
  'Birthday',
  'Sea',
  'New Year',
  'Forest',
  'Garden',
  'Grandparents',
  'Fishing',
  'School',
  'Mountains',
  'Cat',
  'Winter',
  'Trip',
  'River',
  'Wedding',
  'Theatre',
  'Skiing',
  'Mushrooms',
  'Boat',
  'Old album',
  'Museum',
  'Bicycles',
  'Friends',
  'Snowman',
  'Concert',
  'Harvest',
  'Kindergarten',
  'Train',
];
const TAG_WEIGHTS = TAGS.map((_, i) => 1 / (i + 1));
const DESCRIPTIONS = [
  'Grandfather mends the boat.',
  'The first day at the dacha.\nIt rained until the evening.',
  'Everyone together, for the first time in years.',
  'Nobody remembers who took this one.',
];

const FIRST_YEAR = 1978;
const LAST_YEAR = 2026;
/** Years nobody has photos of. */
const EMPTY_YEARS = new Set([1979, 1981, 1985, 1986, 1993, 1997]);
/** January to December: summers and New Year have more. */
const MONTH_WEIGHTS = [6, 3, 4, 4, 8, 9, 16, 15, 7, 5, 3, 10];
const DAY_MS = 24 * 60 * 60 * 1000;

function yearWeight(year: number): number {
  if (EMPTY_YEARS.has(year)) return 0;
  // Scans from the album, then a first digital camera, then phones.
  if (year < 2000) return 2 + (year % 5) * 3;
  if (year < 2017) return 20 + (year - 2000) * 12 + (year % 3) * 25;
  return 380 + (year % 4) * 130;
}

/** mulberry32: small, and the same numbers on every machine. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function pick(weights: readonly number[], at: number): number {
  let left = at * weights.reduce((sum, weight) => sum + weight, 0);
  const index = weights.findIndex((weight) => (left -= weight) < 0);
  return index === -1 ? weights.length - 1 : index;
}

/** When it was uploaded, in days ago. An import holds photos of many years, so the date is no guide. */
function uploaded(next: () => number): number {
  const share = next();
  if (share < DAY_SHARE) return next();
  return share < MONTH_SHARE ? 1 + next() * 29 : 30 + next() * 700;
}

/** One to three different tags. */
function tagsOf(next: () => number): string[] {
  const wanted = 1 + pick([60, 30, 10], next());
  const tags = new Set<string>();
  while (tags.size < wanted) tags.add(TAGS[pick(TAG_WEIGHTS, next())]!);
  return [...tags];
}

/** The same list every time, oldest year first: 1978 to 2026, uneven, with empty years. */
export function demoPlan(count: number): DemoItem[] {
  const next = random(1978);
  // Streams of their own: everything else stays what it was without them.
  const access = random(2026);
  const stars = random(4);
  const words = random(30);
  const years = Array.from({ length: LAST_YEAR - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const all = years.reduce((sum, year) => sum + yearWeight(year), 0);
  const items: DemoItem[] = [];
  let passed = 0;
  for (const year of years) {
    passed += yearWeight(year);
    // Rounding the running total, not each year, adds up to exactly `count`.
    const until = Math.round((passed / all) * count);
    const end = Date.UTC(year + 1, 0, 1);
    let at = 0;
    while (items.length < until) {
      // Photos come in bursts: most follow the one before by minutes.
      if (at === 0 || next() < 0.08) {
        const month = pick(MONTH_WEIGHTS, next());
        const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
        at = Date.UTC(year, month, 1) + Math.floor(next() * days) * DAY_MS;
        at += (8 + next() * 12) * (DAY_MS / 24);
      } else {
        at = Math.min(at + next() * 20 * 60 * 1000, end - 1000);
      }
      const video = next() < VIDEO_SHARE;
      const family = access() < FAMILY_SHARE;
      items.push({
        takenAtLocal: new Date(at).toISOString().slice(0, 19),
        shape: video ? VIDEO_SHAPES[next() < 0.5 ? 0 : 1]! : pick(SHAPE_WEIGHTS, next()),
        video,
        family,
        others: family && access() < OTHERS_SHARE,
        uploadedDaysAgo: uploaded(access),
        favorite: stars() < FAVORITE_SHARE,
        tags: words() < TAGGED_SHARE ? tagsOf(words) : [],
        description:
          words() < DESCRIBED_SHARE
            ? DESCRIPTIONS[Math.floor(words() * DESCRIPTIONS.length)]!
            : null,
      });
    }
  }
  return items;
}
