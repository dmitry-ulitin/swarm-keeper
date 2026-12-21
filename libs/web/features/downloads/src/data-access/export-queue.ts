import {
  DOCUMENT,
  Injectable,
  InjectionToken,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import type { Export } from '@swarm-keeper/api-client';
import { AuthService } from '@swarm-keeper/web-core';
import { ExportsApi } from './exports-api';

/** How often an export being prepared is asked again. */
export const POLL_MS = 2000;

/** Starts a file download; the page stays (the answer is an attachment). */
export const OPEN_DOWNLOAD = new InjectionToken<(url: string) => void>('OPEN_DOWNLOAD', {
  providedIn: 'root',
  factory: () => {
    const location = inject(DOCUMENT).defaultView?.location;
    return (url: string) => location?.assign(url);
  },
});

const working = (e: Export) => e.status === 'queued' || e.status === 'building';

/**
 * The exports started in this tab: each is asked again every 2 s while it is prepared, and its
 * ZIP starts downloading once ready. `current` is what the progress note shows: the oldest one
 * still being prepared, else the last one finished until it is dismissed. A reload forgets them
 * (Settings → Downloads still lists them); another account or family drops them.
 */
@Injectable({ providedIn: 'root' })
export class ExportQueue {
  private readonly api = inject(ExportsApi);
  private readonly auth = inject(AuthService);
  private readonly open = inject(OPEN_DOWNLOAD);
  private readonly exports = signal<readonly Export[]>([]);
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Bumped on every reset: answers to an older generation are dropped. */
  private generation = 0;

  readonly current = computed<Export | null>(() => {
    const list = this.exports();
    return list.find(working) ?? list.at(-1) ?? null;
  });

  constructor() {
    let owner: string | null = null;
    effect(() => {
      const key = `${this.auth.user()?.id ?? ''}|${this.auth.activeFamily()?.id ?? ''}`;
      if (owner !== null && key !== owner) this.reset();
      owner = key;
    });
  }

  /** Follows an export just created. */
  track(created: Export): void {
    this.upsert(created);
    if (working(created)) this.schedule(created.id);
  }

  async cancel(id: string): Promise<void> {
    this.stop(id);
    this.drop(id);
    await this.api.remove(id);
  }

  /** The note of a finished export goes away. */
  dismiss(id: string): void {
    const found = this.exports().find((e) => e.id === id);
    if (found && !working(found)) this.drop(id);
  }

  private schedule(id: string): void {
    const generation = this.generation;
    this.timers.set(
      id,
      setTimeout(() => void this.poll(id, generation), POLL_MS),
    );
  }

  private async poll(id: string, generation: number): Promise<void> {
    this.timers.delete(id);
    let fresh: Export | null = null;
    try {
      fresh = await this.api.get(id);
    } catch {
      // Offline for a moment, say: ask again next time.
    }
    if (generation !== this.generation || !this.exports().some((e) => e.id === id)) return;
    if (!fresh) {
      this.schedule(id);
      return;
    }
    this.upsert(fresh);
    if (working(fresh)) this.schedule(id);
    else if (fresh.status === 'ready') this.open(this.api.fileUrl(id));
  }

  private upsert(e: Export): void {
    this.exports.update((list) =>
      list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [...list, e],
    );
  }

  private drop(id: string): void {
    this.exports.update((list) => list.filter((e) => e.id !== id));
  }

  private stop(id: string): void {
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
  }

  private reset(): void {
    this.generation++;
    for (const id of [...this.timers.keys()]) this.stop(id);
    this.exports.set([]);
  }
}
