import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Export } from '@swarm-keeper/api-client';
import { AuthService } from '@swarm-keeper/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportsApi } from './exports-api';
import { ExportQueue, OPEN_DOWNLOAD, POLL_MS } from './export-queue';
import { exported } from './testing';

function setup() {
  TestBed.resetTestingModule();
  const states: Export[] = [];
  const api = {
    get: vi.fn(async (id: string) => states.shift() ?? exported(id, { status: 'ready' })),
    remove: vi.fn(async () => undefined),
    fileUrl: (id: string) => `/api/v1/exports/${id}/file`,
  };
  const opened = vi.fn();
  const user = signal<{ id: string } | null>({ id: 'u1' });
  const family = signal<{ id: string } | null>({ id: 'f1' });
  TestBed.configureTestingModule({
    providers: [
      { provide: ExportsApi, useValue: api },
      { provide: OPEN_DOWNLOAD, useValue: opened },
      { provide: AuthService, useValue: { user, activeFamily: family } },
    ],
  });
  const queue = TestBed.inject(ExportQueue);
  TestBed.tick();
  return { queue, api, opened, states, family };
}

describe('ExportQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('polls an export until ready, then downloads it once', async () => {
    const { queue, api, opened, states } = setup();
    states.push(exported('e1', { status: 'building', done: 1 }));
    states.push(exported('e1', { status: 'building', done: 2 }));
    queue.track(exported('e1'));
    expect(queue.current()?.status).toBe('queued');

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()).toMatchObject({ status: 'building', done: 1 });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()?.done).toBe(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()?.status).toBe('ready');
    expect(opened).toHaveBeenCalledExactlyOnceWith('/api/v1/exports/e1/file');

    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(opened).toHaveBeenCalledOnce();
  });

  it('shows the oldest unfinished export first', async () => {
    const { queue, states } = setup();
    states.push(exported('e1', { status: 'building' }), exported('e2', { status: 'queued' }));
    queue.track(exported('e1'));
    queue.track(exported('e2'));
    expect(queue.current()?.id).toBe('e1');
  });

  it('cancel deletes the export and stops polling', async () => {
    const { queue, api } = setup();
    queue.track(exported('e1'));
    await queue.cancel('e1');
    expect(api.remove).toHaveBeenCalledWith('e1');
    expect(queue.current()).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('a failed export stops polling and says so', async () => {
    const { queue, api, opened, states } = setup();
    states.push(exported('e1', { status: 'failed', error: 'STORAGE_FAILED' }));
    queue.track(exported('e1'));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()).toMatchObject({ status: 'failed' });
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(api.get).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
  });

  it('keeps polling through a failed request', async () => {
    const { queue, api } = setup();
    api.get.mockRejectedValueOnce(new Error('offline'));
    queue.track(exported('e1'));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()?.status).toBe('queued');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()?.status).toBe('ready');
  });

  it('dismissing a finished export clears the note', async () => {
    const { queue } = setup();
    queue.track(exported('e1'));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(queue.current()?.status).toBe('ready');
    queue.dismiss('e1');
    expect(queue.current()).toBeNull();
  });

  it('an account change drops the queue', async () => {
    const { queue, api, family } = setup();
    queue.track(exported('e1'));
    family.set({ id: 'f2' });
    TestBed.tick();
    expect(queue.current()).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(api.get).not.toHaveBeenCalled();
  });
});
