import { type OutgoingMail, renderLayout } from '../mail/index.js';
import en from './mail/i18n/en.json' with { type: 'json' };
import ru from './mail/i18n/ru.json' with { type: 'json' };

export type EmailLocale = 'en' | 'ru';

type Texts = typeof en;
const TEXTS: Record<EmailLocale, Texts> = { en, ru };

/** `ru`, `ru-RU`, `RU_ru` → `ru`; anything else, including missing values, → `en`. */
export function emailLocale(value: unknown): EmailLocale {
  if (typeof value !== 'string') {
    return 'en';
  }
  return value.toLowerCase().split(/[-_]/)[0] === 'ru' ? 'ru' : 'en';
}

type Vars = Record<string, string>;

function fill(template: string, vars: Vars): string {
  // One pass, so a name that looks like a placeholder is never expanded.
  // A Russian date ends with `г.`: at the end of a sentence one full stop is enough.
  return template.replace(/\{(\w+)\}(\.?)/g, (match, key: string, stop: string) => {
    const value = vars[key];
    if (value === undefined) return match;
    return value.endsWith('.') ? value : value + stop;
  });
}

/** The texts of an email with one button. */
export interface EmailParts {
  subject: string;
  heading: string;
  body: string;
  action: string;
  ignore: string;
  expires?: string;
}

/** An email with one button; `{name}` placeholders in the texts come from `vars`. */
export function composeEmail(
  to: string,
  url: string,
  locale: EmailLocale,
  parts: EmailParts,
  vars: Vars,
): OutgoingMail {
  const t = (s: string) => fill(s, vars);
  const heading = t(parts.heading);
  const paragraphs = [t(parts.body)];
  const notes = [...(parts.expires ? [t(parts.expires)] : []), t(parts.ignore)];
  const footer = TEXTS[locale].footer;
  const action = { label: t(parts.action), url };
  return {
    to,
    // Names are typed by people: no line breaks may reach the header.
    subject: t(parts.subject).replace(/[\r\n]+/g, ' '),
    html: renderLayout({ lang: locale, heading, paragraphs, action, notes, footer }),
    text: [heading, ...paragraphs, `${action.label}: ${url}`, ...notes, footer].join('\n\n') + '\n',
  };
}

export function invitationEmail(input: {
  to: string;
  url: string;
  locale: unknown;
  inviterName: string;
  familyName: string;
  expiresAt: Date;
}): OutgoingMail {
  const locale = emailLocale(input.locale);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(input.expiresAt);
  return composeEmail(input.to, input.url, locale, TEXTS[locale].invitation, {
    inviter: input.inviterName,
    family: input.familyName,
    date,
  });
}

export function verifyEmailEmail(input: {
  to: string;
  url: string;
  locale: unknown;
}): OutgoingMail {
  const locale = emailLocale(input.locale);
  return composeEmail(input.to, input.url, locale, TEXTS[locale].verifyEmail, {});
}

export function resetPasswordEmail(input: {
  to: string;
  url: string;
  locale: unknown;
}): OutgoingMail {
  const locale = emailLocale(input.locale);
  return composeEmail(input.to, input.url, locale, TEXTS[locale].resetPassword, {});
}

interface ExitParts {
  subject: string;
  heading: string;
  body: string;
  files: string;
  download: string;
  action: string;
  back: string;
}

/**
 * Leaving a family, by one's own choice or not: the date the private files go, and where to
 * download them until then. The text is the same for someone who had none.
 */
function exitEmail(
  locale: EmailLocale,
  parts: ExitParts,
  { to, familyName, filesDeleteAt, url }: FamilyExitInput,
): OutgoingMail {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    filesDeleteAt,
  );
  const t = (s: string) => fill(s, { family: familyName, date });
  const heading = t(parts.heading);
  const paragraphs = [t(parts.body), t(parts.files), t(parts.download), t(parts.back)];
  const footer = TEXTS[locale].footer;
  const action = { label: t(parts.action), url };
  return {
    to,
    subject: t(parts.subject).replace(/[\r\n]+/g, ' '),
    html: renderLayout({ lang: locale, heading, paragraphs, action, notes: [], footer }),
    text: [heading, ...paragraphs, `${action.label}: ${url}`, footer].join('\n\n') + '\n',
  };
}

export interface FamilyExitInput {
  to: string;
  locale: unknown;
  familyName: string;
  filesDeleteAt: Date;
  /** Their private files, for as long as they last. */
  url: string;
}

export function memberRemovedEmail(input: FamilyExitInput): OutgoingMail {
  const locale = emailLocale(input.locale);
  return exitEmail(locale, TEXTS[locale].memberRemoved, input);
}

export function memberLeftEmail(input: FamilyExitInput): OutgoingMail {
  const locale = emailLocale(input.locale);
  return exitEmail(locale, TEXTS[locale].memberLeft, input);
}
