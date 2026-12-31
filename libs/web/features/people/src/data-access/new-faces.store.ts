import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type {
  FaceAnswer,
  FaceGroup,
  FaceGroupPage,
  FaceRef,
  Person,
} from '@swarm-keeper/api-client';
import { FacesApi, type FaceTarget, PeopleApi, type Who } from '@swarm-keeper/web-core';
import { codeOf } from './errors';

/** Asked for again without a word: as many groups as one request gives. */
const REFRESHED = 100;
/** A nameless group of fewer faces is rare; the server keeps those apart. */
const COMMON = 3;

export type FaceSection = 'confirm' | 'name' | 'rare';

/** A group of new faces as the page shows it. */
export interface FaceRow {
  /** The row itself: its key changes when a suggestion is refused. */
  id: number;
  key: string;
  /** Up to when its faces were listed: an answer reaches no later ones. */
  asOf: string;
  /** Where it stands: a refused suggestion stays among the suggestions. */
  section: FaceSection;
  /** Who is suggested; null: nobody knows who this is. */
  person: { id: string; name: string } | null;
  count: number;
  /** The best few, or while it is open all that are loaded. */
  faces: FaceRef[];
  /** Taken out: not this person. */
  out: ReadonlySet<string>;
  open: boolean;
  /** Where the faces go on, while it is open. */
  next: string | null;
  reading: 'idle' | 'loading' | 'error';
  /** The name of an answer that failed or was undone, to be corrected. */
  typed: string;
  /** Answered: out of sight, but its place is kept for Undo. */
  gone: boolean;
  /** Not on the server's list any more: here only while it is in use. */
  lost: boolean;
}

/** Somebody to pick from. */
export type KnownPerson = Pick<Person, 'id' | 'name' | 'faceId' | 'faceVersion'>;

type Status = 'idle' | 'loading' | 'ready' | 'error';

interface NewFacesState {
  rows: FaceRow[];
  /** Only the suggestion of this person. */
  person: string | null;
  /** Groups left, without the rare ones. */
  total: number;
  rareTotal: number;
  rareOpen: boolean;
  /** Photos nobody has looked at yet. */
  waiting: number;
  status: Status;
  rareStatus: Status;
  /** Where each list goes on; null: all of it is here. */
  next: string | null;
  rareNext: string | null;
  /** Who can be picked: a new array only when somebody came or went. */
  people: KnownPerson[];
}

const initial: NewFacesState = {
  rows: [],
  person: null,
  total: 0,
  rareTotal: 0,
  rareOpen: false,
  waiting: 0,
  status: 'idle',
  rareStatus: 'idle',
  next: null,
  rareNext: null,
  people: [],
};

/** What Undo takes back. */
interface Answered {
  before: FaceRow;
  /** The card the answer made. */
  created: string | null;
}

/** How the page is used when a refresh arrives. */
export interface InUse {
  /** Nobody is doing anything: only then rows may change. */
  calm: () => boolean;
  /** The row with the focus. */
  row: () => number | null;
}

/** Whether the server lists the row among its nameless rare ones, wherever it stands here. */
const isRare = (row: FaceRow) => row.person === null && row.count < COMMON;

/**
 * New faces: the groups the caller has yet to answer about, and the answers. An answered row goes
 * at once and comes back to its place when the answer fails or is undone. Failures rethrow.
 */
export const NewFacesStore = signalStore(
  withState<NewFacesState>(initial),
  withComputed(({ rows }) => {
    const shown = computed(() => rows().filter((row) => !row.gone));
    return {
      /** Suggestions first, then nameless ones. */
      groups: computed(() => [
        ...shown().filter((row) => row.section === 'confirm'),
        ...shown().filter((row) => row.section === 'name'),
      ]),
      /** The rare ones loaded so far. */
      rare: computed(() => shown().filter((row) => row.section === 'rare')),
      /** Something on the page is no more, and waits to be let go. */
      lost: computed(() => shown().some((row) => row.lost)),
    };
  }),
  withMethods((store, api = inject(FacesApi), peopleApi = inject(PeopleApi)) => {
    let ids = 0;
    /** Bumped by every load from the top: what was asked for before is dropped. */
    let loads = 0;
    /** Bumped by every answer: a refresh asked for before it knows nothing of it. */
    let answers = 0;
    let answering = 0;
    /** By the action that Undo takes back: it may be asked for when the list is another one. */
    const answered = new Map<string, Answered>();
    /** The latest reading of a group's faces, by row: one before it is dropped. */
    const readings = new Map<number, symbol>();
    /** Refusals under way, by row: what is said next of the faces waits for the new key. */
    const refusals = new Map<number, Promise<unknown>>();
    /** The `asOf` of each list's first page, which its later pages keep. */
    const asOf = { main: '', rare: '' };

    const byId = (id: number) => store.rows().find((row) => row.id === id);
    const byKey = (key: string) => store.rows().find((row) => row.key === key && !row.gone);

    function change(id: number, to: Partial<FaceRow>): void {
      patchState(store, ({ rows }) => ({
        rows: rows.map((row) => (row.id === id ? { ...row, ...to } : row)),
      }));
    }

    function rowOf(group: FaceGroup, asOf: string, rare: boolean): FaceRow {
      return {
        id: ++ids,
        ...{ key: group.key, asOf, person: group.person, count: group.count, faces: group.faces },
        section: rare ? 'rare' : group.person ? 'confirm' : 'name',
        ...{ out: new Set<string>(), open: false, next: null, reading: 'idle', typed: '' },
        ...{ gone: false, lost: false },
      };
    }

    /** One row fewer or more on its list. */
    function count(row: FaceRow, by: 1 | -1): void {
      if (row.section === 'rare') patchState(store, (s) => ({ rareTotal: s.rareTotal + by }));
      else patchState(store, (s) => ({ total: s.total + by }));
    }

    /** The first page of a list, or its next one. */
    async function read(list: 'main' | 'rare', first: boolean): Promise<void> {
      const rare = list === 'rare';
      const cursor = rare ? store.rareNext() : store.next();
      if (!first && (cursor === null || (rare ? store.rareStatus() : store.status()) === 'loading'))
        return;
      const mine = loads;
      const set = (status: Status) => patchState(store, rare ? { rareStatus: status } : { status });
      set('loading');
      try {
        const page = await api.groups({
          ...(rare ? { rare } : { person: store.person() ?? undefined }),
          ...(first ? {} : { cursor: cursor! }),
        });
        if (mine !== loads) return;
        if (first) asOf[list] = page.asOf;
        // One may be here already from a refresh, or even answered.
        const known = new Set(store.rows().map((row) => row.key));
        const rows = page.groups
          .filter((group) => !known.has(group.key))
          .map((group) => rowOf(group, asOf[list], rare));
        patchState(store, { rows: [...store.rows(), ...rows] });
        patchState(store, rare ? { rareNext: page.nextCursor } : { next: page.nextCursor });
        if (first && !rare) {
          patchState(store, {
            ...{ total: page.total, rareTotal: page.rare, waiting: page.waiting },
          });
        }
        set('ready');
      } catch {
        if (mine === loads) set('error');
      }
    }

    /**
     * What a list says now: counts of the rows nobody has touched, new rows at the end, and
     * without those that are no more (answered by somebody else, or suggested to be somebody).
     * The row in use stays as it is.
     */
    function merge(page: FaceGroupPage, list: 'main' | 'rare', inUse: number | null): void {
      const now = new Map(page.groups.map((group) => [group.key, group]));
      const end = page.groups.at(-1);
      const place = (g: { person: unknown; count: number }) => [g.person ? 0 : 1, -g.count];
      /** The page would have it, were it still there. */
      const listed = (row: FaceRow) => {
        if ((row.section === 'rare') !== (list === 'rare')) return false;
        if (list === 'main' && (store.person() ? !row.person : isRare(row))) return false;
        if (page.nextCursor === null || !end) return true;
        const [a, b] = [place(row), place(end)];
        return a[0]! < b[0]! || (a[0] === b[0] && a[1]! < b[1]!);
      };
      const rows = store.rows().flatMap((row) => {
        if (row.gone) return [row];
        const group = now.get(row.key);
        const touched =
          row.id === inUse || row.open || row.reading === 'loading' || row.out.size > 0;
        if (touched) return [{ ...row, lost: !group && (row.lost || listed(row)) }];
        if (group && (row.section === 'rare') === (list === 'rare')) {
          return [{ ...row, count: group.count, faces: group.faces, asOf: page.asOf, lost: false }];
        }
        return row.lost || listed(row) ? [] : [row];
      });
      const shown = new Set(rows.filter((row) => !row.gone).map((row) => row.key));
      const added = page.groups
        .filter((group) => !shown.has(group.key))
        .map((group) => rowOf(group, page.asOf, list === 'rare'));
      patchState(store, { rows: [...rows, ...added] });
    }

    /** The faces still in the row. */
    function target(row: FaceRow): FaceTarget {
      const except = [...row.out];
      return { group: row.key, asOf: row.asOf, ...(except.length > 0 ? { except } : {}) };
    }

    /** Sends an answer; whatever a refresh learned before it no longer counts. */
    async function send<T>(ask: () => Promise<T>): Promise<T> {
      answers++;
      answering++;
      try {
        return await ask();
      } finally {
        answering--;
      }
    }

    /** Takes the row away at once; it comes back if the answer fails, unless its faces are gone. */
    async function settle(
      key: string,
      ask: (row: FaceRow) => Promise<FaceAnswer>,
      typed = '',
    ): Promise<FaceAnswer> {
      const asked = byKey(key)!;
      const { id } = asked;
      change(id, { gone: true });
      count(asked, -1);
      try {
        const answer = await send(async () => {
          await refusals.get(id);
          return ask(byId(id) ?? asked);
        });
        answered.set(answer.actionId, { before: { ...(byId(id) ?? asked), typed }, created: null });
        return answer;
      } catch (error) {
        const row = byId(id);
        if (row && codeOf(error) !== 'FACES_GONE') {
          change(id, { gone: false, typed });
          count(row, 1);
        }
        throw error;
      }
    }

    /** Somebody new comes first: more of their faces are likely to follow. */
    function meet({ id, name }: { id: string; name: string }): boolean {
      const people = store.people();
      if (people.some((person) => person.id === id)) return false;
      patchState(store, { people: [{ id, name, faceId: null, faceVersion: 0 }, ...people] });
      return true;
    }

    return {
      /** Reads the list from the top; with a person, only their suggestion. */
      async load(person: string | null = null): Promise<void> {
        loads++;
        refusals.clear();
        readings.clear();
        patchState(store, { ...initial, people: store.people(), person, status: 'loading' });
        // Without them a name is typed in full, and the server knows whose it is.
        const people = peopleApi.list().then(
          (list) => patchState(store, { people: list.people }),
          () => undefined,
        );
        await Promise.all([read('main', true), people]);
      },

      /** The next groups, if there are more. */
      more: () => read('main', false),
      moreRare: () => read('rare', false),

      /** Unfolds the rare ones, asking for them the first time, or folds them. */
      async toggleRare(): Promise<void> {
        const rareOpen = !store.rareOpen();
        patchState(store, { rareOpen });
        if (rareOpen && ['idle', 'error'].includes(store.rareStatus())) await read('rare', true);
      },

      retryRare: () => read('rare', store.rareNext() === null),

      /**
       * What changed on the server meanwhile, without touching a row in use. Does nothing while an
       * answer is under way; what cannot be had is left for the next time. False: it came when
       * somebody was busy with the page, and was dropped.
       */
      async refresh(use: InUse): Promise<boolean> {
        const ready = () => store.status() === 'ready' && store.rareStatus() !== 'loading';
        if (answering > 0 || !ready()) return true;
        const [mine, said] = [loads, answers];
        const withRare = store.rareStatus() === 'ready';
        try {
          const [page, rare] = await Promise.all([
            api.groups({ person: store.person() ?? undefined, limit: REFRESHED }),
            withRare ? api.groups({ rare: true, limit: REFRESHED }) : null,
          ]);
          if (mine !== loads || said !== answers || !ready()) return true;
          if (!use.calm()) return false;
          // First: one that is rare no longer goes from there, and then comes here.
          const inUse = use.row();
          if (rare) merge(rare, 'rare', inUse);
          merge(page, 'main', inUse);
          const strays = store.groups().filter((row) => !row.lost && isRare(row)).length;
          const lost = (rows: FaceRow[]) => rows.filter((row) => row.lost).length;
          patchState(store, {
            total: page.total + strays + lost(store.groups()),
            rareTotal: Math.max(page.rare - strays, 0) + lost(store.rare()),
            waiting: page.waiting,
          });
        } catch {
          // Nobody asked for it.
        }
        return true;
      },

      /** Opens a group in place; already open: its next faces. */
      async expand(key: string): Promise<void> {
        const row = byKey(key);
        if (!row || row.reading === 'loading' || (row.open && row.next === null)) return;
        const { id } = row;
        const mine = Symbol();
        readings.set(id, mine);
        change(id, { reading: 'loading' });
        try {
          await refusals.get(id);
          const cursor = (row.open && row.next) || undefined;
          const page = await api.groupFaces(byId(id)!.key, cursor);
          const now = byId(id);
          if (readings.get(id) !== mine || !now) return;
          const known = new Set(cursor ? now.faces.map((face) => face.id) : []);
          change(id, {
            faces: [
              ...(cursor ? now.faces : []),
              ...page.faces.filter((face) => !known.has(face.id)),
            ],
            ...{ open: true, next: page.nextCursor, reading: 'idle' },
          });
        } catch (error) {
          const now = byId(id);
          if (readings.get(id) !== mine || !now) return;
          if (codeOf(error) === 'NOT_FOUND') {
            if (!now.gone) count(now, -1);
            change(id, { gone: true, reading: 'idle' });
          } else change(id, { reading: 'error' });
          throw error;
        }
      },

      fold(key: string): void {
        const row = byKey(key);
        if (!row) return;
        readings.delete(row.id);
        change(row.id, { open: false, reading: 'idle' });
      },

      /** Takes a face out of its group, or puts it back. */
      toggle(key: string, faceId: string): void {
        const row = byKey(key);
        if (!row) return;
        const out = new Set(row.out);
        if (!out.delete(faceId)) out.add(faceId);
        change(row.id, { out });
      },

      /** Yes: the faces left in the row are the person suggested. */
      confirm: (key: string) =>
        settle(key, (row) => api.name(target(row), { personId: row.person!.id })),

      async name(key: string, who: Who): Promise<FaceAnswer> {
        const typed =
          'name' in who ? who.name : store.people().find((p) => p.id === who.personId)?.name;
        const answer = await settle(key, (row) => api.name(target(row), who), typed);
        if (answer.person && meet(answer.person)) {
          answered.get(answer.actionId)!.created = answer.person.id;
        }
        return answer;
      },

      remove: (key: string) => settle(key, (row) => api.remove(target(row))),

      /**
       * No: none of the faces is the person suggested, and who it is can be said at once. Those
       * taken out stay so for that.
       */
      async refuse(key: string): Promise<FaceAnswer> {
        const before = byKey(key)!;
        const { id, asOf } = before;
        const person = before.person!;
        change(id, { person: null });
        const sent = send(() => api.refuse({ group: key, asOf }, person.id));
        refusals.set(id, sent);
        try {
          const answer = await sent;
          answered.set(answer.actionId, { before, created: null });
          const now = byId(id);
          if (answer.key && answer.asOf) {
            change(id, { key: answer.key, asOf: answer.asOf, count: answer.count });
          } else if (now && !now.gone) {
            // Nothing to know them by: they wait for the archive to look at them again.
            change(id, { gone: true });
            count(now, -1);
          }
          return answer;
        } catch (error) {
          const now = byId(id);
          if (now && codeOf(error) === 'FACES_GONE') {
            if (!now.gone) count(now, -1);
            change(id, { gone: true });
          } else change(id, { person });
          throw error;
        } finally {
          refusals.delete(id);
        }
      },

      /**
       * Takes an answer back; its row returns to its place, also to a list read anew since. The
       * row, or null when it does not belong there. A failed one can be tried again.
       */
      async undo(actionId: string): Promise<number | null> {
        const taken = answered.get(actionId);
        if (!taken) return null;
        await send(() => api.undo(actionId));
        answered.delete(actionId);
        const { created } = taken;
        if (created !== null) {
          patchState(store, (s) => ({ people: s.people.filter((p) => p.id !== created) }));
        }
        const before: FaceRow = { ...taken.before, gone: false, lost: false, reading: 'idle' };
        const { id, key, person, section } = before;
        readings.delete(id);
        const row = byId(id);
        const twin = store.rows().find((r) => r.id !== id && !r.gone && r.key === key);
        if (!row) {
          if (twin) return twin.id;
          if (store.person() !== null && store.person() !== person?.id) return null;
          count(before, 1);
          patchState(store, ({ rows }) => {
            const at = rows.findIndex((r) => r.section === section && r.count < before.count);
            return { rows: at < 0 ? [...rows, before] : rows.toSpliced(at, 0, before) };
          });
          return id;
        }
        if (row.gone) count(row, 1);
        // Similar faces may have come meanwhile as a row of their own: they are one again.
        if (twin) count(twin, -1);
        patchState(store, ({ rows }) => ({
          rows: rows.filter((r) => r !== twin).map((r) => (r.id === id ? before : r)),
        }));
        return id;
      },
    };
  }),
);
