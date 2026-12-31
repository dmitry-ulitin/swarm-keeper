import { computed, effect, inject, untracked } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
  withHooks,
  withMethods,
  withState,
} from '@ngrx/signals';
import type { DocumentSummary } from '@swarm-keeper/api-client';
import { PictureChanges, UploadHub, onAccountChange } from '@swarm-keeper/web-core';
import { DocumentsApi } from './documents-api';

interface DocumentsState {
  items: DocumentSummary[];
  nextCursor: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Only documents with this tag (any case). */
  tag: string | null;
  /** Only documents naming this person (id). */
  person: string | null;
  /** Part of a title, tag or person name; trimmed. */
  q: string;
  /** Tags on the documents the caller sees, most used first. */
  tags: { name: string; count: number }[];
}

const initial: DocumentsState = {
  items: [],
  nextCursor: null,
  status: 'idle',
  tag: null,
  person: null,
  q: '',
  tags: [],
};

/** The documents list: pages, the filters, and the tags to filter by. */
export const DocumentsStore = signalStore(
  withState(initial),
  withComputed(({ tag, person, q }) => ({
    /** A filter narrows the list: an empty result means "nothing matches", not "no documents". */
    filtered: computed(() => tag() !== null || person() !== null || q() !== ''),
  })),
  withMethods((store, api = inject(DocumentsApi)) => {
    /** Bumped by every load from the top: a page requested before it is dropped. */
    let generation = 0;
    const query = (cursor: string | null) => ({
      cursor,
      tag: store.tag(),
      person: store.person(),
      q: store.q(),
    });

    async function load(): Promise<void> {
      const mine = ++generation;
      patchState(store, { status: 'loading' });
      try {
        const [page, tags] = await Promise.all([api.list(query(null)), api.tags()]);
        if (mine !== generation) return;
        patchState(store, {
          items: page.items,
          nextCursor: page.nextCursor,
          tags: tags.tags,
          status: 'ready',
        });
      } catch {
        if (mine === generation) patchState(store, { status: 'error' });
      }
    }

    /** A document was turned: its card shows the new picture. */
    inject(PictureChanges).listen(({ id, edits: { pictureVersion } }) => {
      patchState(store, {
        items: store
          .items()
          .map((item) =>
            item.id === id && item.pictureVersion < pictureVersion
              ? { ...item, pictureVersion }
              : item,
          ),
      });
    });

    return {
      load,

      /** Forgets the list and the filters; answers still on their way are dropped. */
      reset(): void {
        generation++;
        patchState(store, initial);
      },

      async loadMore(): Promise<void> {
        const cursor = store.nextCursor();
        if (!cursor || store.status() === 'loading') return;
        const mine = generation;
        patchState(store, { status: 'loading' });
        try {
          const page = await api.list(query(cursor));
          if (mine !== generation) return;
          patchState(store, {
            items: [...store.items(), ...page.items],
            nextCursor: page.nextCursor,
            status: 'ready',
          });
        } catch {
          if (mine === generation) patchState(store, { status: 'error' });
        }
      },

      setTag(tag: string | null): Promise<void> {
        patchState(store, { tag });
        return load();
      },

      setPerson(person: string | null): Promise<void> {
        patchState(store, { person });
        return load();
      },

      /** Everything of one person, whatever was looked for before. */
      showPerson(person: string): Promise<void> {
        patchState(store, { person, tag: null, q: '' });
        return load();
      },

      setQuery(q: string): Promise<void> {
        patchState(store, { q: q.trim() });
        return load();
      },

      /** Drops documents that left the list (made photos, deleted) without a reload. */
      removeLocally(ids: readonly string[]): void {
        const gone = new Set(ids);
        patchState(store, { items: store.items().filter((item) => !gone.has(item.id)) });
      },
    };
  }),
  withHooks({
    onInit(store, hub = inject(UploadHub)) {
      // The store outlives the page: another family starts with an empty list and no filters.
      onAccountChange(() => store.reset());
      // A finished upload (from this page or another) may have brought new documents.
      let seen = untracked(hub.changed);
      effect(() => {
        const changed = hub.changed();
        if (changed === seen) return;
        seen = changed;
        untracked(() => void store.load());
      });
    },
  }),
);
