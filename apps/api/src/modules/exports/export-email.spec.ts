import { describe, expect, it } from 'vitest';
import { archiveReadyEmail } from './export-email.js';

const base = {
  to: 'a@example.test',
  familyName: 'Ивановы & Co',
  parts: 3,
  expiresAt: new Date('2026-12-29T10:00:00Z'),
  url: 'https://archive.test/settings/downloads',
};

describe('archiveReadyEmail', () => {
  it('says in English how many parts there are, until when, and where', () => {
    const mail = archiveReadyEmail({ ...base, locale: 'en' });
    expect(mail.subject).toBe('Your archive is ready');
    expect(mail.text).toContain('parts: 3');
    expect(mail.text).toContain('the family “Ивановы & Co”');
    expect(mail.html).toContain('Ивановы &amp; Co');
    expect(mail.text).toContain('before December 29, 2026');
    expect(mail.text).toContain(`Open downloads: ${base.url}`);
    expect(mail.html).toContain(base.url);
  });

  it('says the same in Russian', () => {
    const mail = archiveReadyEmail({ ...base, locale: 'ru' });
    expect(mail.subject).toBe('Ваш архив готов');
    expect(mail.text).toContain('частей: 3');
    expect(mail.text).toContain('семьи «Ивановы & Co»');
    // The date ends with a full stop of its own.
    expect(mail.text).toMatch(/до 29 декабря 2026\sг\.\n/);
    expect(mail.text).toContain(`Открыть выгрузки: ${base.url}`);
  });
});
