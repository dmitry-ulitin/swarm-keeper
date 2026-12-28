/** The name of a town, a region or a country in the languages of the app; both always there. */
export interface PlaceName {
  en: string;
  ru: string;
}

/** A name joined from `place`, which may not be there. */
export const placeName = (en: string | null, ru: string | null): PlaceName | null =>
  en === null || ru === null ? null : { en, ru };
