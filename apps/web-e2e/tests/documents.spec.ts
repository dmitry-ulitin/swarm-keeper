import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { createMember, signInPage, uniqueEmail } from '../support/api.js';
import { expect, hook, t, test, text } from '../support/fixtures.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../api/test/fixtures/${name}`, import.meta.url));

/** A comment after a PDF's end is ignored by readers: a fresh sha256, the same document. */
const uniquePdf = (tag: string) => Buffer.concat([fixture('scan.pdf'), Buffer.from(`\n%${tag}\n`)]);
/** Bytes after a JPEG's end marker are ignored by decoders. */
const uniqueJpeg = (tag: string) => Buffer.concat([fixture('no-offset.jpg'), Buffer.from(tag)]);

async function signedIn(page: Page, lang: string, prefix: string): Promise<void> {
  const email = uniqueEmail(prefix);
  const password = 'documents password 2026';
  await createMember(email, password, lang, 'member');
  await signInPage(page, email, password);
}

const card = (page: Page, title: string) =>
  page.locator(hook('document-card')).filter({ has: page.getByText(title, { exact: true }) });

test('a member uploads a scan, describes it, and finds it by its tag', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const title = `Test certificate ${tag}`;
  const person = `Great-grandfather ${tag}`;
  await signedIn(page, lang, 'docs');

  await page.goto('/');
  await page.locator(hook('nav-documents')).click();
  await expect(page).toHaveURL(/\/documents$/);
  await page
    .locator(hook('documents-file-input'))
    .setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: uniquePdf(tag) });
  // The browser uploads it (a reload now would cut that short), then the worker renders the
  // first page and the card gets a thumbnail.
  await expect(card(page, 'scan')).toHaveCount(1, { timeout: 60_000 });
  await expect(async () => {
    await page.reload();
    await expect(card(page, 'scan').locator('img')).toHaveCount(1);
  }).toPass({ timeout: 60_000 });

  await card(page, 'scan').click();
  await expect(page).toHaveURL(/\/documents\/[0-9a-f-]+$/);
  await expect(page.locator(hook('doc-preview'))).toBeVisible();
  await page.locator(hook('doc-edit')).click();
  await page.locator(hook('doc-title-input')).fill(title);
  await page.locator(hook('tag-input')).fill('certificate');
  await page.locator(hook('tag-input')).press('Enter');
  await expect(page.locator(hook('tag'))).toHaveCount(1);
  await page.locator(hook('person-input')).fill(person);
  await page.locator(hook('person-add')).click();
  await expect(page.locator(hook('person'))).toHaveCount(1);
  await page.locator(hook('doc-save')).click();
  await expect(page.locator(hook('doc-title'))).toHaveText(title);
  await expect(page.locator(hook('doc-tag'))).toHaveText(['certificate']);
  await expect(page.locator(hook('doc-people'))).toContainText(person);

  // The tag on the page leads to the list, filtered by it.
  await page.locator(hook('doc-tag')).click();
  await expect(page).toHaveURL(/\/documents\?tag=certificate$/);
  await expect(page.locator(hook('document-card'))).toHaveCount(1);
  await expect(card(page, title)).toHaveCount(1);
  const chip = page.locator(hook('tag-chip'), { hasText: 'certificate' });
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  // Off and on again from the chips.
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await chip.click();
  await expect(page.locator(hook('document-card'))).toHaveCount(1);

  // The person is among the People, and their card leads back to the document.
  await page.locator(hook('nav-people')).click();
  await page.locator(hook('person-row'), { hasText: person }).click();
  await expect(page.locator(hook('card-name'))).toHaveText(person);
  await expect(page.locator(hook('card-documents'))).toHaveText('1');
  await page.locator(hook('card-documents')).click();
  await expect(page).toHaveURL(/\/documents\?person=[0-9a-f-]+$/);
  await expect(page.locator(hook('document-card'))).toHaveCount(1);
  await expect(card(page, title)).toHaveCount(1);
});

test('a photo from the timeline becomes a document, and Undo puts it back', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const name = `paper-${tag}.jpg`;
  const gallery = text(lang, 'gallery');
  await signedIn(page, lang, 'make-doc');

  await page.goto('/upload');
  await page
    .locator(hook('files-input'))
    .setInputFiles({ name, mimeType: 'image/jpeg', buffer: uniqueJpeg(tag) });
  await expect(page.locator(hook('done-collapsed'))).toBeVisible({ timeout: 60_000 });
  const tile = page.locator(hook('photo-link')).filter({
    has: page.locator(`${hook('photo-tile')}[data-status="ready"] img[alt^="${name},"]`),
  });
  await page.goto('/');
  await expect(async () => {
    await page.reload();
    await expect(tile).toHaveCount(1);
  }).toPass({ timeout: 60_000 });

  const select = async () => {
    await tile.hover();
    await tile.locator(hook('tile-check')).click();
    await page.locator(hook('selection-more')).click();
    await page.locator(hook('selection-make-document')).click();
  };
  await select();
  await expect(tile).toHaveCount(0);
  const snack = page.locator(hook('snack-action'));
  await expect(snack).toHaveText([t(gallery, 'trash.undo'), t(gallery, 'documents.open')]);
  await snack.first().click();
  await expect(tile).toHaveCount(1, { timeout: 10_000 });

  // Again, and this time open it among the documents.
  await select();
  await expect(tile).toHaveCount(0);
  await page.locator(hook('snack-action')).nth(1).click();
  await expect(page).toHaveURL(/\/documents\/[0-9a-f-]+$/);
  await expect(page.locator(hook('doc-title'))).toHaveText(`paper-${tag}`);
  await page.locator(hook('doc-back')).click();
  await expect(card(page, `paper-${tag}`)).toHaveCount(1);
});

test('a PDF picked with the header Upload goes to Documents; other files are explained', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const root = text(lang, 'root');
  // The reason after the counted part of "N files skipped: …".
  const reason = t(root, 'shell.uploadSkipped').split('}}')[1]!;
  await signedIn(page, lang, 'pdf-header');

  await page.goto('/');
  await page.locator(hook('upload-input')).setInputFiles([
    { name: `header-${tag}.pdf`, mimeType: 'application/pdf', buffer: uniquePdf(tag) },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') },
  ]);
  await expect(page.getByText(reason)).toBeVisible({ timeout: 60_000 });

  await page.locator(hook('nav-documents')).click();
  await expect(card(page, `header-${tag}`)).toHaveCount(1, { timeout: 60_000 });
});

test('the header Upload makes an image a document while Documents is open', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  await signedIn(page, lang, 'header-docs');

  await page.goto('/documents');
  await page.locator(hook('upload-input')).setInputFiles({
    name: `passport-${tag}.jpg`,
    mimeType: 'image/jpeg',
    buffer: uniqueJpeg(tag),
  });
  await expect(card(page, `passport-${tag}`)).toHaveCount(1, { timeout: 60_000 });
});

test('renaming a tag into another one merges them', async ({ page, lang }, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const [first, second] = [`A-${tag}`, `B-${tag}`];
  await signedIn(page, lang, 'tag-merge');

  // Two documents, each with its own tag.
  await page.goto('/documents');
  for (const [i, name] of [first, second].entries()) {
    await page.locator(hook('documents-file-input')).setInputFiles({
      name: `merge-${i}.pdf`,
      mimeType: 'application/pdf',
      buffer: uniquePdf(`${tag}-${i}`),
    });
    await expect(card(page, `merge-${i}`)).toHaveCount(1, { timeout: 60_000 });
    await card(page, `merge-${i}`).click();
    await page.locator(hook('doc-edit')).click();
    await page.locator(hook('tag-input')).fill(name);
    await page.locator(hook('tag-input')).press('Enter');
    await page.locator(hook('doc-save')).click();
    await expect(page.locator(hook('doc-tag'))).toHaveText([name]);
    await page.locator(hook('doc-back')).click();
  }

  await page.locator(hook('documents-tags-link')).click();
  await expect(page).toHaveURL(/\/tags$/);
  const row = page.locator(hook('tag-row'), { hasText: second });
  await row.locator(hook('tag-rename')).click();
  // The row's name moves into the field, so it no longer matches by text: one field is open.
  await page.locator(hook('tag-name-input')).fill(first.toLowerCase());
  await page.locator(hook('tag-save')).click();
  await page.locator(hook('tag-merge-confirm')).click();
  // The list reloads once the merge is done: one tag left, on both documents.
  await expect(page.locator(hook('tag-row'))).toHaveCount(1);
  await expect(page.locator(hook('tag-row'))).toContainText(first);

  await page.goto('/documents');
  await expect(page.locator(hook('tag-chip'))).toHaveText([first]);
  await page.locator(hook('tag-chip')).click();
  await expect(page.locator(hook('document-card'))).toHaveCount(2);
});

test('a member finds a PDF by a word inside it and opens it at that page', async ({
  page,
  lang,
}, info) => {
  const tag = `${info.project.name}-${Date.now()}`;
  const texts = text(lang, 'documents');
  await signedIn(page, lang, 'docs-text');

  await page.goto('/documents');
  // text.pdf says "Swarm Keeper test" on both of its pages: its text layer is read, no OCR.
  await page.locator(hook('documents-file-input')).setInputFiles({
    name: `text-${tag}.pdf`,
    mimeType: 'application/pdf',
    buffer: Buffer.concat([fixture('text.pdf'), Buffer.from(`\n%${tag}\n`)]),
  });
  await expect(card(page, `text-${tag}`)).toHaveCount(1, { timeout: 60_000 });

  // The worker previews it, then reads its text: search until the fragment shows.
  const snippet = card(page, `text-${tag}`).locator(hook('document-snippet'));
  await expect(async () => {
    await page.reload();
    await page.locator(hook('documents-search')).fill('keeper');
    await expect(snippet).toHaveCount(1, { timeout: 3_000 });
  }).toPass({ timeout: 90_000 });
  await expect(snippet.locator('mark')).toHaveText([/keeper/i]);
  const pageText = t(texts, 'card.pageMore').replace('{page}', '1').replace('{more}', '1');
  await expect(snippet).toContainText(pageText);
  await expect(snippet).toHaveAttribute('href', /\/original\?inline=1#page=1$/);
  await expect(snippet).toHaveAttribute('target', '_blank');

  // A word that is nowhere finds nothing.
  await page.locator(hook('documents-search')).fill(`nowhere${Date.now()}`);
  await expect(page.locator(hook('document-card'))).toHaveCount(0);
});
