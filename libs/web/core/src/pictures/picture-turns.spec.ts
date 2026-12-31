import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  type TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { EnvironmentInjector, createEnvironmentInjector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Edits } from '@swarm-keeper/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../auth/auth.service';
import { type PictureChange, PictureChanges } from './picture-changes';
import { PICTURE_LOADER, PictureTurns } from './picture-turns';

const edits = (change: Partial<Edits> = {}): Edits => ({
  ...{ turn: 0, wanted: null, failed: false, pictureVersion: 0, width: 300, height: 200 },
  ...change,
});
const URL = '/api/v1/assets/a/edits';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const family = signal({ id: 'f1' });
  /** Previews being loaded: the test lets each in, or not. */
  const loading: { url: string; come: () => void; fail: () => void }[] = [];
  const load = (url: string) =>
    new Promise<void>((resolve, reject) =>
      loading.push({ url, come: resolve, fail: () => reject(new Error('offline')) }),
    );
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: PICTURE_LOADER, useValue: load },
      { provide: AuthService, useValue: { user: () => ({ id: 'u1' }), activeFamily: family } },
    ],
  });
  const turns = TestBed.inject(PictureTurns);
  const http = TestBed.inject(HttpTestingController);
  const page = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
  const changed = vi.fn<(change: PictureChange) => void>();
  const failed = vi.fn<(id: string) => void>();
  page.runInContext(() => {
    TestBed.inject(PictureChanges).listen(changed);
    turns.onFailed(failed);
  });
  TestBed.tick();
  const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const answer = async (request: TestRequest, body: Edits) => {
    request.flush(body);
    await pass();
  };
  const put = () => http.expectOne({ method: 'PUT', url: URL });
  const get = () => http.expectOne({ method: 'GET', url: URL });
  const sees = () => [turns.angle('a'), turns.busy('a')];
  return { turns, http, page, changed, failed, family, loading, pass, answer, put, get, sees };
}

/** Pressed once and sent: a copy turned by 90° is being made. */
async function asked() {
  const t = setup();
  t.turns.press('a', edits());
  t.turns.flush('a');
  await t.answer(t.put(), edits({ wanted: 90 }));
  return t;
}

describe('PictureTurns', () => {
  describe('gathering', () => {
    it('three presses in a row are one request, and seen at once', async () => {
      const { turns, http, pass, put, sees } = setup();
      for (const angle of [90, 180, 270]) {
        turns.press('a', edits());
        expect(turns.angle('a')).toBe(angle);
        await pass(500);
      }
      http.expectNone(URL);
      await pass(100);
      expect(put().request.body).toEqual({ turn: 270 });
      expect(sees()).toEqual([270, true]);
    });

    it('a full circle asks for nothing', async () => {
      const { turns, http, pass, sees } = setup();
      for (let n = 0; n < 4; n++) turns.press('a', edits());
      expect(turns.angle('a')).toBe(360);
      await pass(600);
      http.expectNone(URL);
      expect(sees()).toEqual([0, false]);
    });

    it('goes on from the turn the picture has', async () => {
      const { turns, pass, put } = setup();
      turns.press('a', edits({ turn: 270, pictureVersion: 1 }));
      expect(turns.angle('a')).toBe(90);
      await pass(600);
      expect(put().request.body).toEqual({ turn: 0 });
    });

    it('flush sends at once, and only what is gathered', async () => {
      const { turns, http, pass, put } = setup();
      turns.flush('a');
      turns.press('a', edits());
      turns.flush('a');
      expect(put().request.body).toEqual({ turn: 90 });
      turns.flush('a');
      await pass(600);
      http.expectNone(URL);
    });

    it('a press while a request is on its way is sent after it, with the whole turn', async () => {
      const { turns, http, pass, answer, put, sees } = setup();
      turns.press('a', edits());
      turns.flush('a');
      const first = put();
      turns.press('a', edits());
      await pass(600);
      http.expectNone(URL);
      await answer(first, edits({ wanted: 90 }));
      expect(put().request.body).toEqual({ turn: 180 });
      expect(sees()).toEqual([180, true]);
    });

    it('photos are turned apart from each other', async () => {
      const { turns, http, pass } = setup();
      turns.press('a', edits());
      turns.press('b', edits());
      turns.press('b', edits());
      await pass(600);
      expect(http.expectOne(URL).request.body).toEqual({ turn: 90 });
      expect(http.expectOne('/api/v1/assets/b/edits').request.body).toEqual({ turn: 180 });
    });
  });

  describe('waiting for the copy', () => {
    it('asks every second for 30 s, then every 5 s, and stops after 10 minutes', async () => {
      const { http, pass, answer, get, sees } = await asked();
      for (let n = 0; n < 30; n++) {
        await pass(1000);
        await answer(get(), edits({ wanted: 90 }));
      }
      await pass(4900);
      http.expectNone(URL);
      await pass(100);
      await answer(get(), edits({ wanted: 90 }));
      let asks = 0;
      for (let s = 0; s < 700; s += 5) {
        await pass(5000);
        const more = http.match(URL);
        asks += more.length;
        for (const one of more) await answer(one, edits({ wanted: 90 }));
      }
      expect(asks).toBeGreaterThan(100);
      expect(asks).toBeLessThan(120);
      // It is still being made, as far as anybody knows.
      expect(sees()).toEqual([90, true]);
    });

    it('opened again after that, it asks again', async () => {
      const { turns, http, pass, answer, get } = await asked();
      for (let s = 0; s < 700; s++) {
        await pass(1000);
        for (const one of http.match(URL)) await answer(one, edits({ wanted: 90 }));
      }
      turns.follow('a', edits({ wanted: 90 }));
      await pass(1000);
      get();
    });

    it('a request that fails on the way is asked again', async () => {
      const { pass, get, sees } = await asked();
      await pass(1000);
      get().error(new ProgressEvent('offline'));
      await pass(1000);
      get();
      expect(sees()).toEqual([90, true]);
    });

    it('a photo that is gone is forgotten', async () => {
      const { http, pass, get, sees, failed } = await asked();
      await pass(1000);
      get().flush({ code: 'NOT_FOUND' }, { status: 404, statusText: 'Not Found' });
      await pass(5000);
      http.expectNone(URL);
      expect(sees()).toEqual([0, false]);
      expect(failed).not.toHaveBeenCalled();
    });

    it('the new preview is there before the page is told and the angle falls', async () => {
      const { pass, answer, get, sees, changed, loading, http } = await asked();
      const done = edits({ turn: 90, pictureVersion: 1, width: 200, height: 300 });
      await pass(1000);
      await answer(get(), done);
      expect(loading.map(({ url }) => url)).toEqual(['/api/v1/assets/a/preview?v=1']);
      expect(changed).not.toHaveBeenCalled();
      expect(sees()).toEqual([90, true]);
      loading[0]!.come();
      await pass();
      expect(changed).toHaveBeenCalledExactlyOnceWith({ id: 'a', edits: done });
      expect(sees()).toEqual([0, false]);
      await pass(5000);
      http.expectNone(URL);
    });

    it('a preview that does not load holds nothing up', async () => {
      const { pass, answer, get, sees, changed, loading } = await asked();
      await pass(1000);
      await answer(get(), edits({ turn: 90, pictureVersion: 1 }));
      loading[0]!.fail();
      await pass();
      expect(changed).toHaveBeenCalledOnce();
      expect(sees()).toEqual([0, false]);
    });

    it('turned back to the uploaded file, there is nothing to wait for but its preview', async () => {
      const { turns, http, pass, answer, put, changed, loading } = setup();
      turns.press('a', edits({ turn: 270, pictureVersion: 1 }));
      turns.flush('a');
      const back = edits({ pictureVersion: 2 });
      await answer(put(), back);
      loading[0]!.come();
      await pass(2000);
      http.expectNone(URL);
      expect(changed).toHaveBeenCalledExactlyOnceWith({ id: 'a', edits: back });
    });

    it('pressed again while the preview loads, the whole turn is asked for', async () => {
      const { turns, pass, answer, get, put, changed, loading } = await asked();
      await pass(1000);
      await answer(get(), edits({ turn: 90, pictureVersion: 1 }));
      turns.press('a', edits());
      loading[0]!.come();
      await pass();
      // The page still shows the first picture, so the angle is from that one.
      expect(changed).not.toHaveBeenCalled();
      expect(turns.angle('a')).toBe(180);
      await pass(600);
      expect(put().request.body).toEqual({ turn: 180 });
    });

    it("another's turn made meanwhile is shown, not fought", async () => {
      const { http, pass, answer, get, sees } = await asked();
      await pass(1000);
      await answer(get(), edits({ wanted: 180 }));
      expect(sees()).toEqual([180, true]);
      await pass(1000);
      expect(http.expectOne(URL).request.method).toBe('GET');
    });
  });

  describe('a copy asked for earlier or elsewhere', () => {
    it('is waited for, with the picture shown as it will be', async () => {
      const { turns, pass, get, sees } = setup();
      turns.follow('a', edits({ turn: 90, wanted: 180, pictureVersion: 1 }));
      expect(sees()).toEqual([90, true]);
      await pass(1000);
      get();
    });

    it('is not there when nothing is wanted', async () => {
      const { turns, http, pass, sees } = setup();
      turns.follow('a', edits({ turn: 90, pictureVersion: 1 }));
      await pass(5000);
      http.expectNone(URL);
      expect(sees()).toEqual([0, false]);
    });

    it('a page that has read the new picture itself is not shown turned twice', async () => {
      const { turns, http, pass, sees, changed } = await asked();
      const read = edits({ turn: 90, pictureVersion: 1 });
      turns.follow('a', read);
      expect(sees()).toEqual([0, false]);
      expect(changed).toHaveBeenCalledExactlyOnceWith({ id: 'a', edits: read });
      await pass(5000);
      http.expectNone(URL);
    });
  });

  describe('a turn that fails', () => {
    it('could not be made: the picture is as it was, told once, and retry asks for the same', async () => {
      const { turns, http, pass, answer, get, put, sees, changed, failed } = await asked();
      await pass(1000);
      await answer(get(), edits({ failed: true }));
      expect(sees()).toEqual([0, false]);
      expect(failed).toHaveBeenCalledExactlyOnceWith('a');
      expect(changed).not.toHaveBeenCalled();
      await pass(5000);
      http.expectNone(URL);
      turns.retry('a');
      expect(sees()).toEqual([90, true]);
      expect(put().request.body).toEqual({ turn: 90 });
    });

    it('was refused: the same', async () => {
      const { turns, pass, put, sees, failed } = setup();
      turns.press('a', edits());
      turns.press('a', edits());
      turns.flush('a');
      put().flush({ code: 'FORBIDDEN' }, { status: 403, statusText: 'Forbidden' });
      await pass();
      expect(sees()).toEqual([0, false]);
      expect(failed).toHaveBeenCalledExactlyOnceWith('a');
      turns.retry('a');
      expect(put().request.body).toEqual({ turn: 180 });
    });

    it('a press after it begins from the picture as it is, whatever the page last read', async () => {
      const { turns, pass, answer, get, put } = setup();
      const read = edits({ wanted: 90 });
      turns.follow('a', read);
      await pass(1000);
      await answer(get(), edits({ failed: true }));
      turns.press('a', read);
      expect(turns.angle('a')).toBe(90);
      turns.flush('a');
      expect(put().request.body).toEqual({ turn: 90 });
    });

    it('after an earlier one was made: the page gets that one', async () => {
      const { turns, pass, answer, get, put, changed, failed } = await asked();
      const first = edits({ turn: 90, pictureVersion: 1 });
      await pass(1000);
      await answer(get(), first);
      turns.press('a', edits());
      turns.flush('a');
      await answer(put(), { ...first, wanted: 180 });
      await pass(1000);
      const left = { ...first, failed: true };
      await answer(get(), left);
      expect(changed).toHaveBeenCalledExactlyOnceWith({ id: 'a', edits: left });
      expect(failed).toHaveBeenCalledOnce();
      expect(turns.angle('a')).toBe(0);
    });

    it('retry of what did not fail does nothing', () => {
      const { turns, http } = setup();
      turns.retry('a');
      http.expectNone(URL);
    });
  });

  it('forgets everything when the account changes', async () => {
    const { turns, http, pass, sees, family, changed } = await asked();
    turns.press('b', edits());
    family.set({ id: 'f2' });
    TestBed.tick();
    expect(sees()).toEqual([0, false]);
    expect(turns.angle('b')).toBe(0);
    await pass(5000);
    http.expectNone(URL);
    http.expectNone('/api/v1/assets/b/edits');
    expect(changed).not.toHaveBeenCalled();
  });

  it('a page that is gone is told nothing', async () => {
    const { page, pass, answer, get, changed, loading } = await asked();
    page.destroy();
    await pass(1000);
    await answer(get(), edits({ turn: 90, pictureVersion: 1 }));
    loading[0]!.come();
    await pass();
    expect(changed).not.toHaveBeenCalled();
  });
});
