import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, InjectionToken, inject, signal } from '@angular/core';
import type { Edits } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';
import { onAccountChange } from '../auth/on-account-change';
import { previewUrl } from './preview-url';

/** Presses this close to each other are one turn. */
const GATHER_MS = 600;
/** How often a copy being made is asked about: at first, and after `SOON_MS`. */
const ASK_MS = 1000;
const ASK_LATER_MS = 5000;
const SOON_MS = 30_000;
/** After this long nobody asks any more, until the picture is opened again. */
const GIVE_UP_MS = 10 * 60_000;

/** Loads a picture into the browser's cache, decoded, so that it takes another's place at once. */
export const PICTURE_LOADER = new InjectionToken<(url: string) => Promise<void>>('PictureLoader', {
  providedIn: 'root',
  factory: () => (url) => {
    const image = new Image();
    image.src = url;
    return image.decode();
  },
});

/** An asset shows another picture. */
export interface PictureChange {
  id: string;
  edits: Edits;
}

interface Listener {
  changed: (change: PictureChange) => void;
  failed?: (id: string) => void;
}

type Turn = Edits['turn'];

/** One picture being turned. */
interface Turning {
  /** The picture on the screen, as the pages have it. */
  shown: Edits;
  /** What the server last said of it. */
  server: Edits;
  /** From the picture on the screen to the one wanted; only a page's `changed` brings it down. */
  angle: number;
  /** Grows with every press: what was waited for before it no longer counts. */
  press: number;
  /** Runs while presses are gathered. */
  gathering?: ReturnType<typeof setTimeout>;
  /** A request to turn is on its way. */
  sending: boolean;
  /** The next question about the copy. */
  asking?: ReturnType<typeof setTimeout>;
  /** Since when the copy is waited for. */
  since: number;
}

/** A turn that failed. */
interface Lost {
  server: Edits;
  turn: Turn;
}

const turnBy = (from: Turn, angle: number) => ((from + angle) % 360) as Turn;
const between = (from: Turn, to: Turn) => (to - from + 360) % 360;
/** The turn the server has or is working on. */
const settled = ({ turn, wanted }: Edits) => wanted ?? turn;

/**
 * Turns pictures (A8c) for the gallery and the documents. Presses in a row are one request; until
 * the turned copy is made, whoever shows the picture turns it on the screen by `angle`. Then the
 * new preview is loaded, and only after that the listeners are told, so nothing blinks. Lives in
 * root: a page may close at once, and the turn is still saved and waited for.
 */
@Injectable({ providedIn: 'root' })
export class PictureTurns {
  private readonly http = inject(HttpClient);
  private readonly load = inject(PICTURE_LOADER);
  private readonly listeners = new Set<Listener>();
  private readonly turning = new Map<string, Turning>();
  private readonly lost = new Map<string, Lost>();
  /** What the screen needs of `turning`. */
  private readonly view = signal<ReadonlyMap<string, { angle: number; busy: boolean }>>(new Map());

  constructor() {
    onAccountChange(() => {
      for (const id of [...this.turning.keys()]) this.forget(id);
      this.lost.clear();
    });
  }

  /** Until the caller's injection context is destroyed. */
  listen(listener: Listener): void {
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  /** Degrees from the picture shown to the one wanted: past 360 too, so that it never turns back. */
  angle(id: string): number {
    return this.view().get(id)?.angle ?? 0;
  }

  /** A turn is being saved, or its copy made. */
  busy(id: string): boolean {
    return this.view().get(id)?.busy ?? false;
  }

  /** 90° more, clockwise. `edits` are those of the picture the page shows. */
  press(id: string, edits: Edits): void {
    this.catchUp(id, edits);
    const one = this.turning.get(id) ?? this.begin(id, edits);
    one.angle += 90;
    one.press++;
    clearTimeout(one.asking);
    clearTimeout(one.gathering);
    one.gathering = setTimeout(() => this.gathered(id, one), GATHER_MS);
    this.show(id, one);
  }

  /** Sends what is gathered now: the page is about to go. */
  flush(id: string): void {
    const one = this.turning.get(id);
    if (one?.gathering !== undefined) this.gathered(id, one);
  }

  /** A picture just read: a copy asked for earlier, or by somebody else, is waited for. */
  follow(id: string, edits: Edits): void {
    this.catchUp(id, edits);
    const one = this.turning.get(id);
    if (one) {
      // It was given up on.
      if (one.asking === undefined && this.idle(one)) this.wait(id, one);
      return;
    }
    if (edits.wanted === null || this.lost.get(id)?.turn === edits.wanted) return;
    const begun = this.begin(id, edits);
    this.wait(id, begun);
  }

  /** The turn that failed, again. */
  retry(id: string): void {
    const lost = this.lost.get(id);
    if (!lost || this.turning.has(id)) return;
    const one = this.begin(id, lost.server);
    one.angle = between(lost.server.turn, lost.turn);
    this.proceed(id, one);
  }

  private begin(id: string, edits: Edits): Turning {
    const lost = this.lost.get(id);
    this.lost.delete(id);
    // After a failure the screen shows the picture as it is, whatever the page read before it.
    const known = lost && lost.server.pictureVersion >= edits.pictureVersion ? lost.server : null;
    const from = known ?? edits;
    const one: Turning = {
      ...{ shown: from, server: from, press: 0, sending: false, since: Date.now() },
      angle: known ? 0 : between(from.turn, settled(from)),
    };
    this.turning.set(id, one);
    return one;
  }

  /** A page has read a newer picture by itself: what is left to turn is counted from that one. */
  private catchUp(id: string, edits: Edits): void {
    const one = this.turning.get(id);
    if (!one || edits.pictureVersion <= one.shown.pictureVersion) return;
    this.replace(id, one, edits);
    if (this.idle(one)) this.proceed(id, one);
  }

  /** Nothing is gathered and nothing sent. */
  private idle(one: Turning): boolean {
    return one.gathering === undefined && !one.sending;
  }

  private gathered(id: string, one: Turning): void {
    clearTimeout(one.gathering);
    one.gathering = undefined;
    if (!one.sending) this.proceed(id, one);
  }

  /** The next step after presses or an answer. */
  private proceed(id: string, one: Turning): void {
    clearTimeout(one.asking);
    one.asking = undefined;
    const turn = turnBy(one.shown.turn, one.angle);
    if (turn !== settled(one.server)) void this.send(id, one, turn);
    else if (one.server.wanted !== null) this.wait(id, one);
    else if (one.server.pictureVersion > one.shown.pictureVersion) void this.finish(id, one);
    else this.forget(id);
  }

  private async send(id: string, one: Turning, turn: Turn): Promise<void> {
    one.sending = true;
    this.show(id, one);
    try {
      const url = `/api/v1/assets/${id}/edits`;
      one.server = await firstValueFrom(this.http.put<Edits>(url, { turn }));
    } catch {
      if (this.turning.get(id) === one) this.fail(id, one);
      return;
    }
    one.sending = false;
    if (this.turning.get(id) === one && one.gathering === undefined) this.proceed(id, one);
  }

  /** Asks about the copy again and again until it is there. */
  private wait(id: string, one: Turning): void {
    one.since = Date.now();
    this.askSoon(id, one);
    this.show(id, one);
  }

  private askSoon(id: string, one: Turning): void {
    const waited = Date.now() - one.since;
    one.asking = undefined;
    if (waited >= GIVE_UP_MS) return;
    const pause = waited < SOON_MS ? ASK_MS : ASK_LATER_MS;
    one.asking = setTimeout(() => void this.ask(id, one), pause);
  }

  private async ask(id: string, one: Turning): Promise<void> {
    const { press } = one;
    const current = () => this.turning.get(id) === one && one.press === press && this.idle(one);
    let edits: Edits;
    try {
      edits = await firstValueFrom(this.http.get<Edits>(`/api/v1/assets/${id}/edits`));
    } catch (error) {
      if (!current()) return;
      if (error instanceof HttpErrorResponse && error.status === 404) this.forget(id);
      else this.askSoon(id, one);
      return;
    }
    if (!current()) return;
    const asked = turnBy(one.shown.turn, one.angle);
    one.server = edits;
    if (edits.failed && settled(edits) !== asked) {
      this.fail(id, one);
      return;
    }
    // Somebody else may have turned it since: theirs is the last word.
    one.angle += between(asked, settled(edits));
    this.show(id, one);
    if (edits.wanted !== null) this.askSoon(id, one);
    else this.proceed(id, one);
  }

  /** The server shows another picture: it is loaded, then takes the place of the one shown. */
  private async finish(id: string, one: Turning): Promise<void> {
    const { press, server } = one;
    this.show(id, one);
    await this.load(previewUrl(id, server.pictureVersion)).catch(() => undefined);
    if (this.turning.get(id) !== one || one.press !== press || one.server !== server) return;
    this.replace(id, one, server);
    this.forget(id);
  }

  /** The pages show the picture of `edits` from now on. */
  private replace(id: string, one: Turning, edits: Edits): void {
    const wanted = turnBy(one.shown.turn, one.angle);
    one.shown = edits;
    if (edits.pictureVersion > one.server.pictureVersion) one.server = edits;
    one.angle = between(edits.turn, wanted);
    this.show(id, one);
    for (const { changed } of [...this.listeners]) changed({ id, edits });
  }

  private fail(id: string, one: Turning): void {
    this.lost.set(id, { server: one.server, turn: turnBy(one.shown.turn, one.angle) });
    // An earlier turn may have been made meanwhile.
    if (one.server.pictureVersion > one.shown.pictureVersion) this.replace(id, one, one.server);
    this.forget(id);
    for (const { failed } of [...this.listeners]) failed?.(id);
  }

  private forget(id: string): void {
    const one = this.turning.get(id);
    clearTimeout(one?.gathering);
    clearTimeout(one?.asking);
    this.turning.delete(id);
    this.view.update((view) => new Map([...view].filter(([known]) => known !== id)));
  }

  private show(id: string, one: Turning): void {
    if (this.turning.get(id) !== one) return;
    const waits = one.sending || one.server.wanted !== null;
    const busy = waits || one.server.pictureVersion > one.shown.pictureVersion;
    this.view.update((view) => new Map([...view, [id, { angle: one.angle, busy }]]));
  }
}
