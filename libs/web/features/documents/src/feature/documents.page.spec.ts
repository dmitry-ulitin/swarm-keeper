import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  PeopleApi,
  UploadHub,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { describe, expect, it, vi } from 'vitest';
import { type DocumentPage, DocumentsApi, DocumentsStore } from '../data-access';
import { DocumentsPage } from './documents.page';
import { FEATURE, doc, fileLoader, literalText } from './testing';

const MEMBER = ['asset:read', 'asset:create', 'asset:delete'];

async function render(
  o: {
    page?: DocumentPage;
    tags?: { name: string; count: number }[];
    personal?: boolean;
    permissions?: string[];
    lang?: 'en' | 'ru';
    fail?: boolean;
    tag?: string;
    person?: string;
    /** Found earlier in the same list, which outlives the page. */
    before?: { q: string; tag: string };
    trigger?: 'imperative' | 'popstate';
  } = {},
) {
  TestBed.resetTestingModule();
  const api = {
    list: vi.fn(async () => {
      if (o.fail) throw new Error('offline');
      return o.page ?? { items: [doc('a', { tags: ['Паспорт'] }), doc('b')], nextCursor: null };
    }),
    tags: vi.fn(async () => ({ tags: o.tags ?? [{ name: 'Паспорт', count: 1 }] })),
  };
  const people = {
    list: vi.fn(async () => ({ people: [{ id: 'p1', name: 'Иван', documentCount: 1 }] })),
  };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('documents'),
      DocumentsStore,
      { provide: DocumentsApi, useValue: api },
      { provide: PeopleApi, useValue: people },
      {
        provide: AuthService,
        useValue: {
          user: () => ({ id: 'u1' }),
          activeFamily: () => ({ id: 'f1', name: 'Ивановы', role: 'member' }),
          permissions: () => o.permissions ?? MEMBER,
          personal: () => o.personal ?? false,
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  if (o.before) {
    const store = TestBed.inject(DocumentsStore);
    await store.setTag(o.before.tag);
    await store.setQuery(o.before.q);
  }
  if (o.trigger) {
    const currentNavigation = () => ({ trigger: o.trigger });
    Object.assign(TestBed.inject(Router), { currentNavigation });
  }
  const fixture = TestBed.createComponent(DocumentsPage);
  if (o.tag) fixture.componentRef.setInput('tag', o.tag);
  if (o.person) fixture.componentRef.setInput('person', o.person);
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const q = (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`);
  return { el, q, api, settle, fixture };
}

describe('DocumentsPage', () => {
  it('lists the documents as cards', async () => {
    const { el } = await render();
    expect(el.querySelectorAll('[data-test="document-card"]').length).toBe(2);
  });

  it('leaves uploading to the header, which makes documents here', async () => {
    const { q } = await render();
    expect(q('documents-upload')).toBeNull();
    expect(TestBed.inject(UploadHub).pageKind()).toBe('document');
  });

  it('an empty archive invites an upload', async () => {
    const { q } = await render({ page: { items: [], nextCursor: null }, tags: [] });
    expect(q('documents-empty')?.textContent).toContain('No documents yet');
    expect(q('documents-empty')?.querySelector('[data-test="documents-upload"]')).not.toBeNull();
  });

  it('in a personal archive cards have no lock, and an empty one does not speak of family', async () => {
    const page = { items: [doc('a', { visibility: 'private' })], nextCursor: null };
    const together = await render({ page });
    expect(together.q('document-private')).not.toBeNull();
    TestBed.resetTestingModule();
    const alone = await render({ page, personal: true });
    expect(alone.q('document-card')).not.toBeNull();
    expect(alone.q('document-private')).toBeNull();
    TestBed.resetTestingModule();
    const empty = await render({ page: { items: [], nextCursor: null }, tags: [], personal: true });
    expect(empty.q('documents-empty')?.textContent).toContain('passports, certificates');
    expect(empty.q('documents-empty')?.textContent).not.toMatch(/family|only you/i);
  });

  it('says nothing matches when a filter leaves no documents', async () => {
    const { q, api, settle } = await render();
    api.list.mockResolvedValue({ items: [], nextCursor: null });
    q('tag-chip')!.click();
    await settle();
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'Паспорт' }));
    expect(q('documents-no-match')?.textContent).toMatch(/Nothing/);
  });

  it('tag chips toggle the tag filter', async () => {
    const { q, api, settle } = await render();
    const chip = q('tag-chip')!;
    expect(chip.textContent).toContain('Паспорт');
    chip.click();
    await settle();
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    chip.click();
    await settle();
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ tag: null }));
  });

  it('opens filtered by the tag in the link (a tag on a document page)', async () => {
    const { api, q } = await render({ tag: 'Паспорт' });
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'Паспорт' }));
    expect(q('tag-chip')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a link from a card shows all their documents, whatever was looked for before', async () => {
    const before = { q: 'passport', tag: 'Паспорт' };
    const { api, q } = await render({ person: 'p1', before, trigger: 'imperative' });
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ person: 'p1', q: '', tag: null }),
    );
    expect((q('documents-search') as HTMLInputElement).value).toBe('');
  });

  it('Back to such a list keeps what was looked for in it', async () => {
    const before = { q: 'passport', tag: 'Паспорт' };
    const { api, q } = await render({ person: 'p1', before, trigger: 'popstate' });
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ person: 'p1', q: 'passport', tag: 'Паспорт' }),
    );
    expect((q('documents-search') as HTMLInputElement).value).toBe('passport');
  });

  it('opens filtered by the person in the link (Documents on their card)', async () => {
    const { api, q } = await render({ person: 'p1' });
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ person: 'p1' }));
    expect(q('documents-person')?.textContent).toContain('Иван');
  });

  it('a tag link in another case presses the chip, and a click clears it', async () => {
    const { api, q, settle } = await render({ tag: 'паспорт' });
    const chip = q('tag-chip')!;
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    chip.click();
    await settle();
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ tag: null }));
  });

  it('shows the search it still filters by when the list is opened again', async () => {
    const { fixture, settle } = await render();
    await TestBed.inject(DocumentsStore).setQuery('свид');
    fixture.destroy();
    const again = TestBed.createComponent(DocumentsPage);
    await settle();
    await again.whenStable();
    const el = again.nativeElement as HTMLElement;
    const box = el.querySelector<HTMLInputElement>('[data-test="documents-search"]')!;
    expect(box.value).toBe('свид');
    expect(el.querySelector('[data-test="documents-clear-search"]')).not.toBeNull();
  });

  it('links to Tags next to People', async () => {
    const { q } = await render();
    expect(q('documents-tags-link')?.getAttribute('href')).toBe('/tags');
  });

  it('hands picked files to the upload queue as documents', async () => {
    const { q } = await render();
    const hub = TestBed.inject(UploadHub);
    const got: unknown[] = [];
    hub.requests.subscribe((request) => got.push(request));
    const input = q('documents-file-input') as unknown as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('application/pdf,image/*,.zip');
    const file = new File(['x'], 'scan.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    expect(got).toEqual([{ files: [file], kind: 'document', taken: expect.any(Function) }]);
  });

  it('a viewer gets no upload button', async () => {
    const { q } = await render({ permissions: ['asset:read'] });
    expect(q('documents-upload')).toBeNull();
  });

  it('shows a load error with a retry, in ru too', async () => {
    const { q } = await render({ fail: true, lang: 'ru' });
    expect(q('documents-error')?.textContent).toMatch(/[а-я]/);
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${FEATURE}/documents.page.html`)).toBe('');
  });
});
