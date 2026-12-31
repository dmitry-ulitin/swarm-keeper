// Test helpers for the document page (not exported from the library).
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  PictureTurns,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { Subject, of } from 'rxjs';
import { vi } from 'vitest';
import type { DocumentDetail } from '../data-access';
import { DocumentPage } from './document.page';
import { FakeTurns, doc, fileLoader } from './testing';

/** A document as `/documents/:id` answers. */
export const detail = (change: Partial<DocumentDetail> = {}): DocumentDetail => ({
  ...doc('d1', {
    title: 'Паспорт Ивана',
    date: '1931-03-02',
    tags: ['Паспорт'],
    people: [{ id: 'p1', name: 'Иван' }],
  }),
  text: { status: null, pagesRead: null, pagesWithText: null },
  originalName: 'scan.pdf',
  size: 1234,
  canEdit: true,
  canChangeVisibility: true,
  canDelete: true,
  canMoveToPhotos: false,
  edits: null,
  pages: null,
  canArrange: false,
  ...change,
});

/** The document page for `d1`, answered with `answer`. */
export async function render(
  answer: DocumentDetail | 404 = detail(),
  lang: 'en' | 'ru' = 'en',
  personal = false,
) {
  TestBed.resetTestingModule();
  const action = new Subject<void>();
  const snack = { open: vi.fn(() => ({ onAction: () => action })) };
  const account = { user: () => ({ id: 'u' }), activeFamily: () => ({ id: 'f' }) };
  const dialog = { open: vi.fn(() => ({ afterClosed: () => of(true) })) };
  const turns = new FakeTurns();
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideHttpClientTesting(),
      provideRouter([]),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('documents'),
      { provide: MatSnackBar, useValue: snack },
      { provide: MatDialog, useValue: dialog },
      { provide: PictureTurns, useValue: turns },
      { provide: AuthService, useValue: { personal: () => personal, ...account } },
    ],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const http = TestBed.inject(HttpTestingController);
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(DocumentPage);
  fixture.componentRef.setInput('id', 'd1');
  TestBed.tick();
  const req = http.expectOne('/api/v1/documents/d1');
  if (answer === 404) {
    req.flush({ code: 'DOCUMENT_NOT_FOUND', params: {} }, { status: 404, statusText: 'Not Found' });
  } else {
    req.flush(answer);
  }
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(test: string) =>
    el.querySelector<T>(`[data-test="${test}"]`);
  return { el, q, http, settle, fixture, snack, action, navigate, turns, dialog };
}
