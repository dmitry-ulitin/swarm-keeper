// Test helpers for the upload feature (not exported from the library).
import { readFileSync } from 'node:fs';
import { computed, signal } from '@angular/core';
import { TRANSLOCO_LOADER, type Translation, type TranslocoLoader } from '@jsverse/transloco';
import { Subject, of } from 'rxjs';
import { vi } from 'vitest';
import type { SkipPlace, SkippedAlone, UploadItemState, UploadSummary } from '../data-access';

// ng test runs from apps/web.
const json = (path: string): Translation => JSON.parse(readFileSync(path, 'utf8'));
const files: Record<string, Translation> = {
  en: json('src/i18n/en.json'),
  ru: json('src/i18n/ru.json'),
  'upload/en': json('src/i18n/upload/en.json'),
  'upload/ru': json('src/i18n/upload/ru.json'),
};

class FileLoader implements TranslocoLoader {
  getTranslation(path: string) {
    return of(files[path] ?? {});
  }
}
export const fileLoader = { provide: TRANSLOCO_LOADER, useClass: FileLoader };

export function item(change: Partial<UploadItemState> = {}): UploadItemState {
  return {
    id: change.id ?? `i-${Math.random()}`,
    name: 'IMG_1.jpg',
    size: 4_200_000,
    kind: 'photo',
    step: 'uploading',
    progress: 0.5,
    error: null,
    stillProcessing: false,
    assetId: null,
    convertible: false,
    page: false,
    ...change,
  };
}

/** A stand-in UploadQueue with writable items and the real summary arithmetic. */
export function fakeQueue(
  initial: UploadItemState[] = [],
  skipped = 0,
  archives: readonly string[] = [],
) {
  const items = signal<readonly UploadItemState[]>(initial);
  const progress = signal<number | null>(null);
  /** ZIPs that could not be opened, in the summary and in the run. */
  const unopened = signal<readonly string[]>([]);
  /** Archives found inside the run's ZIPs. */
  const runArchives = signal<readonly string[]>([]);
  /** A ZIP is being read: no run is over. */
  const reading = signal(false);
  const summary = computed<UploadSummary>(() => {
    const list = items();
    const count = (step: string) => list.filter((i) => i.step === step).length;
    return {
      total: list.length,
      done: count('done'),
      duplicates: count('duplicate'),
      failed: count('failed'),
      skipped,
      archives,
      unopened: unopened(),
      active: list.filter((i) => ['waiting', 'hashing', 'uploading', 'verifying'].includes(i.step))
        .length,
    };
  });
  const shared = signal(false);
  /** The run's skipped files, as the real queue counts them per run. */
  const runSkipped = signal<{ count: number; place: SkipPlace }>({ count: 0, place: 'media' });
  const skippedAlone = new Subject<SkippedAlone>();
  let id = 0;
  let running = false;
  const lastRun = computed(() => {
    const now = summary();
    if (now.active > 0) running = true;
    if (now.active > 0 || now.total === 0 || reading()) return null;
    // Each time the work ends, another run has.
    if (running) id++;
    running = false;
    const assetIds = items().flatMap((i) => (i.step === 'done' && i.assetId ? [i.assetId] : []));
    return {
      id,
      total: now.total,
      done: now.done,
      duplicates: now.duplicates,
      failed: now.failed,
      assetIds,
      shared: shared(),
      documents: items().every((i) => i.kind === 'document'),
      convertible: items().filter((i) => i.convertible).length,
      skipped: runSkipped().count,
      skippedPlace: runSkipped().place,
      unopened: unopened(),
      archives: runArchives(),
    };
  });
  return {
    items,
    progress,
    summary,
    lastRun,
    runSkipped,
    skippedAlone,
    unopened,
    runArchives,
    reading,
    add: vi.fn(async () => 0),
    retry: vi.fn(),
    retryFailed: vi.fn(),
    shared,
    shareLastRun: vi.fn(async () => {
      shared.set(true);
      return lastRun()?.assetIds ?? [];
    }),
    unshare: vi.fn(async () => shared.set(false)),
  };
}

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

export const FEATURE = '../../libs/web/features/upload/src/feature';
export const UI = '../../libs/web/features/upload/src/ui';
