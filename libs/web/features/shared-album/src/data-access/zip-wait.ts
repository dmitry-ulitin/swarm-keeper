import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import type { GuestZip } from '@swarm-keeper/api-client';
import { OPEN_DOWNLOAD } from '@swarm-keeper/web-core';
import { GuestApi, isMissing } from './guest-api';
import { SharedAlbumStore } from './shared-album.store';

/** How long after one answer about the ZIP the next is asked. */
export const POLL_MS = 2000;

export type ZipState = 'idle' | 'queued' | 'building' | 'failed' | 'tooLarge' | 'missing';

const none = { done: 0, total: 0 };

/** No answer, or one that says "not now": asked again later. */
const passing = (status: number) =>
  status === 0 || status === 408 || status === 429 || status >= 500;

/**
 * The wait for the ZIP of the whole album, which starts downloading once ready; provided on the
 * route. Every 2 s (`POLL_MS`) it asks about the ZIP while it has one to follow, and asks for one
 * while told to wait or that the album has changed. `idle` also before the first answer: a ZIP
 * that is ready is downloaded with nothing shown.
 */
@Injectable()
export class ZipWait {
  private readonly api = inject(GuestApi);
  private readonly open = inject(OPEN_DOWNLOAD);
  private readonly store = inject(SharedAlbumStore);

  private readonly current = signal<ZipState>('idle');
  readonly state = this.current.asReadonly();
  private readonly packed = signal(none);
  /** The files packed so far, while `building`. */
  readonly progress = this.packed.asReadonly();

  private waiting = false;
  /** Bumped by every start and stop: late answers are dropped. */
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Asks for the ZIP and waits for it; resolves with the first answer. */
  start(secret: string): Promise<void> {
    if (this.waiting) return Promise.resolve();
    this.waiting = true;
    if (this.state() === 'failed') this.current.set('queued');
    this.packed.set(none);
    return this.ask(secret, null, ++this.generation);
  }

  /** Only stops waiting: the server goes on with the ZIP. */
  stop(): void {
    this.generation++;
    clearTimeout(this.timer);
    this.packed.set(none);
    this.end('idle');
  }

  /** `id` is the ZIP followed; null asks for one. */
  private async ask(secret: string, id: string | null, mine: number): Promise<void> {
    let zip: GuestZip;
    try {
      zip = id ? await this.api.zip(secret, id) : await this.api.prepareZip(secret);
    } catch (error) {
      if (mine === this.generation) this.refused(error, secret, id, mine);
      return;
    }
    if (mine !== this.generation) return;

    if (zip.status === 'ready' && zip.id) {
      this.end('idle');
      this.open(this.api.zipUrl(secret, zip.id));
    } else if (zip.status === 'failed') {
      this.end('failed');
    } else if (zip.status === 'queued' || zip.status === 'building') {
      this.current.set(zip.status);
      this.packed.set({ done: zip.done, total: zip.total });
      this.later(secret, zip.id, mine);
    } else {
      // `waiting` or `outdated`: nothing of one's own to follow.
      this.current.set('queued');
      this.packed.set(none);
      this.later(secret, null, mine);
    }
  }

  private refused(error: unknown, secret: string, id: string | null, mine: number): void {
    const { status, error: body } = error as HttpErrorResponse;
    if (isMissing(error)) {
      // An old ZIP may have been cleared away: only asking for one anew says the link is closed.
      if (id) return this.later(secret, null, mine);
      this.end('missing');
      this.store.gone();
    } else if (passing(status)) {
      if (this.state() !== 'building') this.current.set('queued');
      this.later(secret, id, mine);
    } else if (body?.code === 'EXPORT_TOO_LARGE') {
      this.end('tooLarge');
    } else if (body?.code === 'EXPORT_EMPTY') {
      // Friends see nothing of it any more: the album anew says so.
      this.end('idle');
      void this.store.refresh();
    } else {
      this.end('failed');
    }
  }

  private later(secret: string, id: string | null, mine: number): void {
    this.timer = setTimeout(() => void this.ask(secret, id, mine), POLL_MS);
  }

  private end(state: ZipState): void {
    this.waiting = false;
    this.current.set(state);
  }
}
