import { composeEmail, emailLocale } from '../identity/index.js';
import type { OutgoingMail } from '../mail/index.js';
import en from './mail/i18n/en.json' with { type: 'json' };
import ru from './mail/i18n/ru.json' with { type: 'json' };

const TEXTS = { en, ru };

/** Every part of an archive export is ready to download. */
export function archiveReadyEmail(input: {
  to: string;
  locale: unknown;
  familyName: string;
  parts: number;
  expiresAt: Date;
  url: string;
}): OutgoingMail {
  const locale = emailLocale(input.locale);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    input.expiresAt,
  );
  return composeEmail(input.to, input.url, locale, TEXTS[locale].archiveReady, {
    family: input.familyName,
    parts: String(input.parts),
    date,
  });
}
