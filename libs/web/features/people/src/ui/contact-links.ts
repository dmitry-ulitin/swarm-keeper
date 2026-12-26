const DIGITS = 3;

/** The number to dial: up to an extension, if what stands before it is a number. */
function telHref(value: string): string {
  const number = /\+?\d[\d\s().\-\u2010-\u2015/]*/.exec(value)?.[0] ?? '';
  const short = number.replace(/\D/g, '').length < DIGITS;
  const dialled = short ? value : number;
  const plus = dialled.trim().startsWith('+') ? '+' : '';
  return `tel:${plus}${dialled.replace(/\D/g, '')}`;
}

/** What a contact opens: a call, a letter or a page; a messenger and an address open nothing. */
export function contactHref(contact: { kind: string; value: string }): string | null {
  switch (contact.kind) {
    case 'phone':
      return telHref(contact.value);
    case 'email':
      return `mailto:${encodeURIComponent(contact.value).replace(/%40/g, '@')}`;
    case 'link':
      return contact.value;
    default:
      return null;
  }
}
