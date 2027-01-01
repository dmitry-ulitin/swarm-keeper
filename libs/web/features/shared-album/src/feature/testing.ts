// Test helpers for the shared-album feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { AppearanceService, OPEN_DOWNLOAD, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { of } from 'rxjs';
import type { GuestAlbum, GuestItem } from '../data-access';
import { SHARED_ALBUM_ROUTES } from './shared-album.routes';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'shared-album/en': json('src/i18n/shared-album/en.json'),
  'shared-album/ru': json('src/i18n/shared-album/ru.json'),
};

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

export const aGuestAlbum = (change: Partial<GuestAlbum> = {}): GuestAlbum => ({
  title: 'Baikal, summer 2026',
  count: 48,
  firstDay: '2026-07-03',
  lastDay: '2026-07-09',
  cover: { id: 'cover', pictureVersion: 2 },
  tooLarge: false,
  ...change,
});

export const aGuestItem = (id: string, change: Partial<GuestItem> = {}): GuestItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  mime: 'image/jpeg',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  pictureVersion: 0,
  video: null,
  ...change,
});

/** Template text left after removing markup, interpolations and control flow: must be empty. */
export function literalText(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/@let\s[^;]*;/g, '')
    .replace(/\{\{[\s\S]*?\}\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/@(?:else\s+if|[a-z]+)\s*(\((?:[^()]|\([^()]*\))*\))?\s*\{/gi, '')
    .replace(/[{}]/g, '')
    .trim();
}

export const FEATURE = '../../libs/web/features/shared-album/src/feature';
export const UI = '../../libs/web/features/shared-album/src/ui';

@Component({ template: '' })
class Elsewhere {}

export const LINK = '/api/v1/links/abc';
/** The one 404 about a link or an item. */
const GONE = { code: 'NOT_FOUND', params: {} };

/** The page at `address`, its requests answered by hand. */
export async function setup(lang: 'en' | 'ru' | null = 'en', address = '/s/abc') {
  TestBed.resetTestingModule();
  /** The addresses a download was started from. */
  const opened: string[] = [];
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideIcons(),
      fileLoader,
      { provide: OPEN_DOWNLOAD, useValue: (url: string) => opened.push(url) },
      // A closed dialog is gone at once.
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      provideRouter([
        { path: 's/:secret', children: SHARED_ALBUM_ROUTES },
        { path: 'elsewhere', component: Elsewhere },
      ]),
    ],
  });
  if (lang) TestBed.inject(AppearanceService).setLang(lang);
  const http = TestBed.inject(HttpTestingController);
  /** The address of every request but those for icons and texts. */
  const asked: string[] = [];
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(address);
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await settle();
  const host = harness.fixture.nativeElement as HTMLElement;
  const q = (test: string) => host.querySelector<HTMLElement>(`[data-test="${test}"]`);
  const answer = async (url: string, body: object) => {
    const request = http.expectOne(url);
    asked.push(request.request.url);
    request.flush(body);
    await settle();
  };
  const refuse = async (url: string, status: number) => {
    const request = http.expectOne(url);
    asked.push(request.request.url);
    if (status === 0) request.error(new ProgressEvent('error'));
    else request.flush(GONE, { status, statusText: 'No' });
    await settle();
  };
  const open = async (
    items: GuestItem[] = [aGuestItem('x'), aGuestItem('y')],
    album: GuestAlbum = aGuestAlbum(),
    nextCursor: string | null = null,
  ) => {
    await answer(LINK, album);
    await answer(`${LINK}/items`, { items, nextCursor });
  };
  const click = async (test: string) => {
    q(test)!.click();
    await settle();
  };
  const pictures = () =>
    [...host.querySelectorAll('img')].flatMap((img) => [
      img.getAttribute('src')!,
      ...(img.getAttribute('srcset') ?? '')
        .split(', ')
        .filter(Boolean)
        .map((one) => one.split(' ')[0]!),
    ]);
  return { harness, http, asked, opened, host, q, answer, refuse, open, click, settle, pictures };
}
