export const CONTACT_KINDS = ['phone', 'email', 'messenger', 'address', 'link'] as const;
export const CONTACT_TYPES = ['mobile', 'home', 'work'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export type ContactType = (typeof CONTACT_TYPES)[number];

export const MAX_CONTACTS = 30;
export const MAX_LABEL = 50;
/** As the server limits them. */
export const VALUE_LIMITS: Record<ContactKind, number> = {
  phone: 50,
  email: 254,
  messenger: 200,
  address: 500,
  link: 2000,
};

/** A contact as the API takes it. */
interface Contact {
  kind: ContactKind;
  value: string;
  type: ContactType | null;
  label: string | null;
}

/** A row of the form. The label is a ready-made one (`type`) or what is typed. */
export interface ContactDraft {
  /** The row's own, while the form is open. */
  id: number;
  kind: ContactKind;
  value: string;
  type: ContactType | null;
  label: string;
}

let lastId = 0;

export const newDraft = (kind: ContactKind): ContactDraft => ({
  id: ++lastId,
  kind,
  value: '',
  type: null,
  label: '',
});

export function draftsOf(
  contacts: readonly {
    kind: ContactKind;
    value: string;
    type?: ContactType | null;
    label?: string | null;
  }[],
): ContactDraft[] {
  return contacts.map((c) => ({
    ...newDraft(c.kind),
    value: c.value,
    type: c.type ?? null,
    label: c.label ?? '',
  }));
}

/** A link typed without its beginning (`vk.com/valya`) gets one. */
const withScheme = (link: string) => (/^[a-z][a-z\d+.-]*:/i.test(link) ? link : `https://${link}`);

function valueOf(draft: ContactDraft): string {
  const value = draft.value.trim();
  return draft.kind === 'link' && value ? withScheme(value) : value;
}

/**
 * The contacts of the rows that are filled in, and the row each came from. A label typed like one
 * of the ready-made ones (`words`, in the interface's language) is that one.
 */
export function contactsOf(
  drafts: readonly ContactDraft[],
  words: Record<ContactType, string>,
): { contacts: Contact[]; rows: number[] } {
  const contacts: Contact[] = [];
  const rows: number[] = [];
  drafts.forEach((draft, row) => {
    const value = valueOf(draft);
    if (!value) return;
    const label = draft.label.trim();
    const same = (word: string) => word.toLowerCase() === label.toLowerCase();
    const type = draft.type ?? CONTACT_TYPES.find((t) => same(words[t])) ?? null;
    contacts.push({ kind: draft.kind, value, type, label: type ? null : label || null });
    rows.push(row);
  });
  return { contacts, rows };
}

function isWebLink(value: string): boolean {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.');
  } catch {
    return false;
  }
}

/**
 * What is wrong with a row, as a translation key; an empty row is dropped, so nothing is.
 * t(people.contacts.errors.phone, people.contacts.errors.email, people.contacts.errors.link, people.contacts.errors.long, people.contacts.errors.refused)
 */
export function contactError(draft: ContactDraft): string | null {
  const value = valueOf(draft);
  if (!value) return null;
  const wrong = (reason: string) => `people.contacts.errors.${reason}`;
  if (value.length > VALUE_LIMITS[draft.kind]) return wrong('long');
  if (draft.kind === 'phone' && value.replace(/\D/g, '').length < 3) return wrong('phone');
  if (draft.kind === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value)) return wrong('email');
  if (draft.kind === 'link' && !isWebLink(value)) return wrong('link');
  return null;
}
