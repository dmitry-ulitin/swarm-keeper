import type { AssetDetails, MapPlace } from '@swarm-keeper/api-client';

type Lang = 'en' | 'ru';
type Name = { en: string; ru: string } | null;

/** From the narrowest, each once: a city and its region are often called the same. */
const said = (names: readonly Name[], lang: Lang): string[] => [
  ...new Set(names.flatMap((name) => (name ? [name[lang]] : []))),
];

/** What a place of the map is called. */
export interface PlaceTitle {
  /** The narrowest name its photos share; null: they share none, or (without `towns`) have none. */
  title: string | null;
  /** Where that is. */
  under: string;
  /** Unless it is one town: those with the most photos, and how many more there are. */
  towns: string[];
  others: number;
}

export function placeTitle(place: MapPlace, lang: Lang): PlaceTitle {
  const [title, ...around] = said([place.town, place.region, place.country], lang);
  return {
    title: title ?? null,
    under: around.join(', '),
    towns: place.town ? [] : place.towns.map(({ name }) => name[lang]),
    others: place.town ? 0 : place.otherTowns,
  };
}

/** A point and what it is called, by hand or by the file. */
export type NamedSpot = Pick<
  NonNullable<AssetDetails['place']>,
  'latitude' | 'longitude' | 'town' | 'region' | 'country'
>;

/** Where a photo was taken in one line: "Varenna, Lombardy, Italy", else its coordinates. */
export function placeLine(place: NamedSpot, lang: Lang): string {
  const names = said([place.town, place.region, place.country], lang);
  // With points in every language: they are for pasting into some other map.
  const numbers = [place.latitude, place.longitude].map((degrees) => degrees.toFixed(4));
  return (names.length > 0 ? names : numbers).join(', ');
}
