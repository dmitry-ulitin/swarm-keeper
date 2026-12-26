import { type RawBuilder, sql } from 'kysely';

const PHONE = /^[\d\s()+.-]+$/;
const MIN_DIGITS = 3;

const and = (parts: RawBuilder<boolean>[]) => sql<boolean>`(${sql.join(parts, sql` and `)})`;

/** Lower case, `ё` as `е`: how names, contacts and labels are compared. */
const plain = (text: RawBuilder<unknown>) => sql`translate(lower(${text}), 'ё', 'е')`;

/** The word somewhere in the names, a contact or one's own label. */
function textHas(word: string): RawBuilder<boolean> {
  const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
  return sql<boolean>`(${plain(sql`concat_ws(' ', person.name, person.surname, person.first_name,
      person.middle_name, person.birth_surname)`)} like ${like}
    or exists (select 1 from person_contact c where c.person_id = person.id
      and ${plain(sql`concat_ws(' ', c.value, c.label)`)} like ${like}))`;
}

/**
 * The digits of a phone, however either is written. A first 7 or 8 of the search may be the
 * country or trunk prefix, which the saved phone writes the other way: tried without it too.
 */
function phoneHas(text: string): RawBuilder<boolean> | null {
  const digits = text.replace(/\D/g, '');
  if (!PHONE.test(text) || digits.length < MIN_DIGITS) return null;
  const tries = /^[78]\d{3}/.test(digits) ? [digits, digits.slice(1)] : [digits];
  const phone = sql`regexp_replace(c.value, '\\D', '', 'g')`;
  return sql<boolean>`exists (select 1 from person_contact c
    where c.person_id = person.id and c.kind = 'phone'
      and (${sql.join(
        tries.map((t) => sql`${phone} like ${`%${t}%`}`),
        sql` or `,
      )}))`;
}

/**
 * People whose names or contacts have every word of `q`, or whose phone `q` is as a whole. Null
 * when there is nothing to search by. For queries over `person`.
 */
export function matches(q: string): RawBuilder<boolean> | null {
  const words = q.toLowerCase().replaceAll('ё', 'е').split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const every = and(
    words.map((word) => {
      const phone = phoneHas(word);
      return phone ? sql<boolean>`(${textHas(word)} or ${phone})` : textHas(word);
    }),
  );
  const whole = phoneHas(q);
  return whole ? sql<boolean>`(${every} or ${whole})` : every;
}
