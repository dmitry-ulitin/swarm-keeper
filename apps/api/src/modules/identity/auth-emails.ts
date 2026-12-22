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
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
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
  back: string;
}

/** Leaving a family, by one's own choice or not: no link, the date the private files go. */
function exitEmail(
  to: string,
  locale: EmailLocale,
  parts: ExitParts,
  familyName: string,
  filesDeleteAt: Date,
): OutgoingMail {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    filesDeleteAt,
  );
  const t = (s: string) => fill(s, { family: familyName, date });
  const heading = t(parts.heading);
  const paragraphs = [t(parts.body), t(parts.files), t(parts.back)];
  const footer = TEXTS[locale].footer;
  return {
    to,
    subject: t(parts.subject).replace(/[\r\n]+/g, ' '),
    html: renderLayout({ lang: locale, heading, paragraphs, notes: [], footer }),
    text: [heading, ...paragraphs, footer].join('\n\n') + '\n',
  };
}

export interface FamilyExitInput {
  to: string;
  locale: unknown;
  familyName: string;
  filesDeleteAt: Date;
}

export function memberRemovedEmail(input: FamilyExitInput): OutgoingMail {
  const locale = emailLocale(input.locale);
  return exitEmail(
    input.to,
    locale,
    TEXTS[locale].memberRemoved,
    input.familyName,
    input.filesDeleteAt,
  );
}

export function memberLeftEmail(input: FamilyExitInput): OutgoingMail {
  const locale = emailLocale(input.locale);
  return exitEmail(
    input.to,
    locale,
    TEXTS[locale].memberLeft,
    input.familyName,
    input.filesDeleteAt,
  );
}
