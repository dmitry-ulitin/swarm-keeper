// Test factories for albums and a stand-in for the server's tags: tests only.
import type {
  Album,
  AlbumItem,
  AssetsPlaceSummary,
  PlaceChange,
  PlaceChangeResult,
  PlaceNames,
  PlacePoint,
  TagChangeResult,
  TagCounts,
  TagList,
  TownList,
} from '@swarm-keeper/api-client';

export const anAlbum = (id: string, change: Partial<Album> = {}): Album => ({
  id,
  title: `Album ${id}`,
  visibility: 'family',
  authorId: 'me',
  coverAssetId: null,
  coverPictureVersion: 0,
  count: 0,
  ownPrivateCount: 0,
  createdAt: '2026-12-01T10:00:00.000Z',
  canEdit: true,
  canDelete: true,
  canAdd: true,
  canChangeVisibility: true,
  linkOpen: false,
  canOpenLink: true,
  canCloseLink: true,
  ...change,
});

export const anAlbumItem = (id: string, change: Partial<AlbumItem> = {}): AlbumItem => ({
  id,
  kind: 'photo',
  status: 'ready',
  width: 300,
  height: 200,
  durationMs: null,
  takenAt: null,
  sortAt: '2024-03-01T10:00:00.000',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  pictureVersion: 0,
  canRemove: true,
  ...change,
});

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A server that keeps the tags of photos and changes them as the real one: all of `ids` or none. */
export class FakeTagsApi {
  tags: Record<string, string[]> = {};
  /** The tags in use, as suggested. */
  names: string[] = [];

  async list(): Promise<TagList> {
    return { tags: this.names.map((name) => ({ name, photos: 1, documents: 0 })) };
  }

  /** What the counts were asked for. */
  readonly counted: (readonly string[])[] = [];

  async counts(ids: readonly string[]): Promise<TagCounts> {
    this.counted.push(ids);
    const on = new Map<string, { name: string; count: number }>();
    for (const name of ids.flatMap((id) => this.tags[id] ?? [])) {
      const known = on.get(name.toLowerCase());
      on.set(name.toLowerCase(), { name: known?.name ?? name, count: (known?.count ?? 0) + 1 });
    }
    return { tags: [...on.values()].sort((a, b) => b.count - a.count) };
  }

  /** Photos that are there no more. */
  readonly gone = new Set<string>();
  readonly sent: { ids: readonly string[]; add: readonly string[]; remove: readonly string[] }[] =
    [];
  /** Asked before each request is answered: may wait, or throw what the server refuses with. */
  before: (nth: number) => Promise<void> | void = () => undefined;

  async change(
    ids: readonly string[],
    { add, remove }: { add: readonly string[]; remove: readonly string[] },
  ): Promise<TagChangeResult> {
    this.sent.push({ ids, add, remove });
    await this.before(this.sent.length);
    const gone = ids.find((id) => this.gone.has(id));
    if (gone) throw { status: 404, error: { code: 'NOT_FOUND', params: { id: gone } } };
    const removed = new Map<string, string[]>();
    const added = new Map<string, string[]>();
    const note = (to: Map<string, string[]>, name: string, id: string) =>
      to.set(name, [...(to.get(name) ?? []), id]);
    for (const id of ids) {
      const has = this.tags[id] ?? [];
      const lost = has.filter((tag) => remove.some((name) => same(name, tag)));
      const left = has.filter((tag) => !lost.includes(tag));
      const got = add.filter((name) => !left.some((tag) => same(name, tag)));
      for (const name of lost) note(removed, name, id);
      for (const name of got) note(added, name, id);
      this.tags[id] = [...left, ...got];
    }
    const list = (links: Map<string, string[]>) =>
      [...links].map(([name, on]) => ({ name, ids: on }));
    return { added: list(added), removed: list(removed) };
  }
}

/** A server that keeps the places given by hand, all of a request or none. */
export class FakePlacesApi {
  /** By hand. */
  places: Record<string, PlacePoint> = {};
  /** Photos whose file says where they were taken. */
  readonly byFile = new Set<string>();
  /** Photos that are there no more. */
  readonly gone = new Set<string>();
  readonly sent: { changes: readonly PlaceChange[]; onlyMissing: boolean }[] = [];
  /** Asked before each change is answered: may wait, or throw what the server refuses with. */
  before: (nth: number) => Promise<void> | void = () => undefined;

  towns = async (): Promise<TownList['towns']> => [];

  name = async (): Promise<PlaceNames> => ({ town: null, region: null, country: null });

  /** What the summaries were asked for. */
  readonly summed: (readonly string[])[] = [];
  suggestions: AssetsPlaceSummary['suggestions'] = [];

  async summary(ids: readonly string[]): Promise<AssetsPlaceSummary> {
    this.summed.push(ids);
    const byHand = ids.filter((id) => this.places[id]).length;
    const placed = ids.filter((id) => this.places[id] || this.byFile.has(id)).length;
    return { placed, byHand, suggestions: this.suggestions };
  }

  async change(changes: readonly PlaceChange[], onlyMissing: boolean): Promise<PlaceChangeResult> {
    this.sent.push({ changes, onlyMissing });
    await this.before(this.sent.length);
    const gone = changes.flatMap(({ ids }) => ids).find((id) => this.gone.has(id));
    if (gone) throw { status: 404, error: { code: 'NOT_FOUND', params: { id: gone } } };
    const had = new Map<string, PlaceChange>();
    for (const { ids, place } of changes) {
      for (const id of ids) {
        const before = this.places[id] ?? null;
        if (onlyMissing && (before || this.byFile.has(id))) continue;
        if (JSON.stringify(before) === JSON.stringify(place)) continue;
        const key = JSON.stringify(before);
        if (!had.has(key)) had.set(key, { ids: [], place: before });
        had.get(key)!.ids.push(id);
        if (place) this.places[id] = place;
        else delete this.places[id];
      }
    }
    return { changed: [...had.values()] };
  }
}
