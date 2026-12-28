import { Location } from '@angular/common';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, AuthService, UploadHub, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmTagMergeDialog } from '../ui';
import { TagsPage } from './tags.page';
import { FEATURE, UI, fileLoader, literalText } from './testing';

const MEMBER = ['asset:read', 'asset:create', 'asset:delete'];
const TAGS = [
  { name: 'Паспорт', photos: 0, documents: 2 },
  { name: 'паспорта', photos: 3, documents: 1 },
];
const TAGS_URL = '/api/v1/tags';
const RENAME = '/api/v1/tags/rename';

async function render(
  o: { permissions?: string[]; tags?: typeof TAGS; confirm?: boolean; from?: string } = {},
) {
  TestBed.resetTestingModule();
  const dialog = vi.fn(() => ({ afterClosed: () => of(o.confirm ?? true) }));
  const snack = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('documents'),
      {
        provide: AuthService,
        useValue: {
          activeFamily: () => ({ id: 'f1', name: 'Ивановы', role: 'member' }),
          permissions: () => o.permissions ?? MEMBER,
        },
      },
      { provide: MatDialog, useValue: { open: dialog } },
      { provide: MatSnackBar, useValue: { open: snack } },
    ],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const http = TestBed.inject(HttpTestingController);
  TestBed.inject(Location).replaceState('/tags', '', { from: o.from });
  const fixture = TestBed.createComponent(TagsPage);
  TestBed.tick();
  http.expectOne(TAGS_URL).flush({ tags: o.tags ?? TAGS });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const rows = () => [...el.querySelectorAll<HTMLElement>('[data-test="tag-row"]')];
  /** Lets promises run while a request is pending (whenStable would wait for it). */
  const tick = async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve));
  };
  /** Opens the rename field on row `index`, types `name` and saves. */
  const renameTo = async (index: number, name: string) => {
    rows()[index]!.querySelector<HTMLElement>('[data-test="tag-rename"]')!.click();
    await settle();
    const input = rows()[index]!.querySelector<HTMLInputElement>('[data-test="tag-name-input"]')!;
    input.value = name;
    input.dispatchEvent(new Event('input'));
    await settle();
    rows()[index]!.querySelector<HTMLElement>('[data-test="tag-save"]')!.click();
    await tick();
  };
  return { el, rows, http, settle, tick, dialog, snack, renameTo };
}

describe('TagsPage', () => {
  it('shows both counts; a zero one is left out', async () => {
    const { rows } = await render();
    expect(rows().map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Паспорт 2 documents',
      'паспорта 3 photos and videos 1 document',
    ]);
  });

  it('a count of photos leads to the photos with the tag, of documents to the documents', async () => {
    const name = 'Дача, лето & Co';
    const { rows } = await render({ tags: [{ name, photos: 1, documents: 1 }] });
    const links = [...rows()[0]!.querySelectorAll('a')].map((a) => {
      const url = new URL(a.getAttribute('href')!, 'http://x');
      return [url.pathname, url.searchParams.get('tag')];
    });
    expect(links).toEqual([
      ['/', name],
      ['/documents', name],
    ]);
  });

  it('opened from the photos goes back there and leaves Upload to them, else to Documents', async () => {
    const back = (el: HTMLElement) => el.querySelector('[data-test="tags-back"]')!;
    const { el } = await render({ from: 'photos' });
    expect(back(el).getAttribute('href')).toBe('/');
    expect(back(el).textContent).toContain('Photos');
    expect(TestBed.inject(UploadHub).pageKind()).not.toBe('document');
    const { el: other } = await render();
    expect(back(other).getAttribute('href')).toBe('/documents');
    expect(back(other).textContent).toContain('Documents');
  });

  it('an empty list explains where tags come from', async () => {
    const { el } = await render({ tags: [] });
    expect(el.querySelector('[data-test="tags-empty"]')?.textContent).toContain('No tags yet');
  });

  it('renames a tag in place', async () => {
    const { rows, http, settle, tick, renameTo, dialog } = await render();
    await renameTo(0, ' Паспорт РФ ');
    expect(dialog).not.toHaveBeenCalled();
    const req = http.expectOne({ method: 'POST', url: RENAME });
    expect(req.request.body).toEqual({ from: 'Паспорт', to: 'Паспорт РФ' });
    req.flush({ name: 'Паспорт РФ', photos: 0, documents: 2 });
    await tick();
    http
      .expectOne(TAGS_URL)
      .flush({ tags: [{ name: 'Паспорт РФ', photos: 0, documents: 2 }, TAGS[1]!] });
    await settle();
    expect(rows()[0]!.textContent).toContain('Паспорт РФ');
  });

  it('asks before merging into another tag and sends that tag’s spelling', async () => {
    const { http, renameTo, dialog } = await render();
    await renameTo(1, 'ПАСПОРТ');
    expect(dialog).toHaveBeenCalledWith(ConfirmTagMergeDialog, {
      data: { from: 'паспорта', into: 'Паспорт', on: '3 photos and videos, 1 document' },
    });
    const req = http.expectOne({ method: 'POST', url: RENAME });
    expect(req.request.body).toEqual({ from: 'паспорта', to: 'Паспорт' });
  });

  it('sends nothing when the merge is cancelled', async () => {
    const { http, renameTo, dialog } = await render({ confirm: false });
    await renameTo(1, 'Паспорт');
    expect(dialog).toHaveBeenCalled();
    http.expectNone(RENAME);
  });

  it('a case-only rename does not ask', async () => {
    const { http, renameTo, dialog } = await render({
      tags: [{ name: 'паспорт', photos: 0, documents: 1 }],
    });
    await renameTo(0, 'Паспорт');
    expect(dialog).not.toHaveBeenCalled();
    expect(http.expectOne(RENAME).request.body).toEqual({ from: 'паспорт', to: 'Паспорт' });
  });

  it('a viewer sees no rename buttons', async () => {
    const { rows } = await render({ permissions: ['asset:read'] });
    expect(rows()[0]!.querySelector('[data-test="tag-rename"]')).toBeNull();
  });

  it('says a tag is gone and reloads the list', async () => {
    const { http, renameTo, snack, tick } = await render();
    await renameTo(0, 'Документ');
    http
      .expectOne(RENAME)
      .flush({ code: 'TAG_NOT_FOUND', params: {} }, { status: 404, statusText: 'Not Found' });
    await tick();
    expect(snack).toHaveBeenCalledWith('This tag is gone. The list is refreshed.', undefined, {
      duration: 6000,
    });
    http.expectOne(TAGS_URL);
  });

  it("the header's Upload makes documents here", async () => {
    await render();
    expect(TestBed.inject(UploadHub).pageKind()).toBe('document');
  });

  it('has no literal text in its templates', () => {
    expect(literalText(`${FEATURE}/tags.page.html`)).toBe('');
    expect(literalText(`${UI}/confirm-tag-merge.dialog.html`)).toBe('');
  });
});
