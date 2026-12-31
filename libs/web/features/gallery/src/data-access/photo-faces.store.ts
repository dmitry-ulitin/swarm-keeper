import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { FaceAnswer, Person, PhotoFace, PhotoFaces } from '@swarm-keeper/api-client';
import { type Box, FacesApi, PeopleApi, PictureChanges, type Who } from '@swarm-keeper/web-core';
import { FaceChanges } from './face-changes';

/** The id of a frame just drawn: it has no name yet, and the server knows nothing of it. */
export const DRAFT = 'draft';

/** An answer the server took: what it was about, and what Undo takes back. */
export interface Said {
  actionId: string;
  assetId: string;
  faceId: string;
  person: { id: string; name: string } | null;
}

interface PhotoFacesState {
  /** The photo whose faces are shown; null: none are. */
  assetId: string | null;
  /** `waiting`: nobody has looked for faces yet; `failed`: looking for them did. */
  status: 'idle' | 'loading' | 'error' | PhotoFaces['status'];
  /** What the server has, left to right. */
  found: PhotoFace[];
  selected: string | null;
  /** A frame is to be drawn over the photo. */
  drawing: boolean;
  /** Drawn, and waiting for a name. */
  draft: Box | null;
  /** Faces whose answers are on their way. */
  busy: string[];
  /** Who can be picked, and whose card is whose. */
  people: Person[];
}

const nothing = {
  status: 'idle',
  found: [],
  selected: null,
  drawing: false,
  draft: null,
  busy: [],
} as const satisfies Partial<PhotoFacesState>;

const leftToRight = (faces: PhotoFace[]) => faces.toSorted((a, b) => a.x - b.x || a.y - b.y);

const isGone = (error: unknown) =>
  (error as { error?: { code?: string } } | null)?.error?.code === 'FACES_GONE';

/**
 * Who is on the photo the viewer shows, and the answers about them. A face changes when the server
 * has taken the answer; an answer that comes after the photo was left changes nothing on the next
 * one. Failures rethrow.
 */
export const PhotoFacesStore = signalStore(
  withState<PhotoFacesState>(() => ({
    assetId: null,
    people: [],
    ...nothing,
    found: [],
    busy: [],
  })),
  withComputed(({ assetId, found, draft, drawing, selected }) => {
    /** With the frame just drawn, as a face nobody has named. */
    const faces = computed(() => {
      const [id, box] = [assetId(), draft()];
      if (!id || !box) return found();
      const drawn: PhotoFace = {
        ...{ id: DRAFT, assetId: id, pictureVersion: 0, ...box },
        ...{ state: 'open', person: null, canName: true, canDelete: true },
      };
      return leftToRight([...found(), drawn]);
    });
    return {
      faces,
      /** The one whose name is asked for. */
      asked: computed(
        () =>
          faces().find((face) => face.id === selected() && face.state === 'open' && face.canName) ??
          null,
      ),
      /** A mark is being made: the viewer's keys and swipes rest. */
      engaged: computed(() => drawing() || draft() !== null),
    };
  }),
  withMethods(
    (
      store,
      api = inject(FacesApi),
      peopleApi = inject(PeopleApi),
      changes = inject(FaceChanges),
    ) => {
      /** Bumped by every photo shown: an answer about one before it is not for this one. */
      let shows = 0;
      /** Bumped by every reading of the faces: only the last one counts. */
      let readings = 0;
      let reading = false;
      let peopleReadings = 0;
      /** The people were asked for since the viewer was opened. */
      let met = false;

      /**
       * Reads the shown photo's faces; `quiet`: those shown stay until then, or if it fails.
       * Returns whether they are shown now.
       */
      async function read(quiet: boolean): Promise<boolean> {
        const id = store.assetId();
        if (!id) return false;
        const mine = ++readings;
        reading = true;
        if (!quiet) patchState(store, { status: 'loading' });
        try {
          const { status, faces } = await api.ofPhoto(id);
          if (mine !== readings) return false;
          const stays = [DRAFT, ...faces.map((face) => face.id)].includes(store.selected() ?? '');
          patchState(store, { status, found: faces, ...(stays ? {} : { selected: null }) });
          reading = false;
          return true;
        } catch {
          // A quiet one may have taken over from the first.
          if (mine === readings && (!quiet || store.status() === 'loading')) {
            patchState(store, { status: 'error' });
          }
        }
        if (mine === readings) reading = false;
        return false;
      }

      /** Who is named on the shown photo, once each. */
      const named = () => [
        ...new Set(
          store
            .found()
            .flatMap(({ state, person }) => (state === 'named' && person ? person.id : [])),
        ),
      ];

      async function readPeople(): Promise<void> {
        const mine = ++peopleReadings;
        met = true;
        try {
          const { people } = await peopleApi.list();
          if (mine === peopleReadings) patchState(store, { people });
        } catch {
          // Without them a name is typed in full, and the server knows whose it is.
        }
      }

      /** An answer may have changed them. After the viewer was left, the next visit asks. */
      function peopleChanged(): void {
        if (met) void readPeople();
      }

      /** Sends an answer about a face, and changes it when it is taken. Null: one is on its way. */
      async function send(
        faceId: string,
        ask: () => Promise<Pick<FaceAnswer, 'actionId' | 'person'>>,
        change: () => void,
      ): Promise<Said | null> {
        const assetId = store.assetId();
        if (!assetId || store.busy().includes(faceId)) return null;
        const mine = shows;
        patchState(store, ({ busy }) => ({ busy: [...busy, faceId] }));
        try {
          const { actionId, person } = await ask();
          if (mine === shows) change();
          const known = mine === shows && !reading && store.status() !== 'error';
          changes.tell(assetId, known ? named() : null);
          // Read before the answer was taken, the photo does not have it.
          if (store.assetId() === assetId && (mine !== shows || reading)) {
            void read(true).then((shown) => {
              if (shown) changes.tell(assetId, named());
            });
          }
          peopleChanged();
          return { actionId, assetId, faceId, person };
        } catch (error) {
          if (isGone(error) && store.assetId() === assetId) void read(true);
          throw error;
        } finally {
          if (mine === shows) {
            patchState(store, ({ busy }) => ({ busy: busy.filter((id) => id !== faceId) }));
          }
        }
      }

      const byId = (id: string) => store.found().find((face) => face.id === id);
      function change(id: string, to: Partial<PhotoFace>): void {
        patchState(store, ({ found }) => ({
          found: found.map((face) => (face.id === id ? { ...face, ...to } : face)),
        }));
      }

      /** Shows the faces of a photo, or of none. */
      async function show(assetId: string | null): Promise<void> {
        if (assetId === store.assetId()) return;
        shows++;
        readings++;
        reading = false;
        patchState(store, { assetId, ...nothing, found: [], busy: [] });
        if (!assetId) return;
        await Promise.all([read(false), met ? null : readPeople()]);
      }

      // Turned, the photo has them elsewhere; none is shown where it was.
      inject(PictureChanges).listen(({ id }) => {
        if (id !== store.assetId()) return;
        patchState(store, { found: [], selected: null, draft: null, drawing: false });
        void read(false);
        // Whom one can pick may be shown by a face on it.
        peopleChanged();
      });

      return {
        show,
        retry: () => read(false),

        /** The viewer is left: people may be others when it is opened again. */
        leave(): void {
          void show(null);
          met = false;
        },

        /** Selecting ends drawing, and drops a frame without a name. */
        select(selected: string | null): void {
          patchState(store, { selected, drawing: false, draft: null });
        },

        draw(drawing: boolean): void {
          patchState(store, { drawing, draft: null, selected: null });
        },

        /** Takes the frame drawn; it is kept only once it has a name. */
        drawn(draft: Box): void {
          patchState(store, { drawing: false, draft, selected: DRAFT });
        },

        /** Ends drawing, drops a frame or leaves the name field. False: there is none of them. */
        cancel(): boolean {
          if (!store.engaged() && !store.asked()) return false;
          patchState(store, { drawing: false, draft: null, selected: null });
          return true;
        },

        name: (id: string, who: Who) => {
          let person: PhotoFace['person'] = null;
          return send(
            id,
            async () => {
              const answer = await api.name({ faceIds: [id] }, who);
              ({ person } = answer);
              return answer;
            },
            () => change(id, { state: 'named', person }),
          );
        },

        /** It is not the person named or suggested, who is not suggested for it again. */
        refuse: (id: string) =>
          send(
            id,
            () => api.refuse({ faceIds: [id] }, byId(id)!.person!.id),
            () => change(id, { state: 'open', person: null }),
          ),

        /** Takes the face off the photo, for everybody. */
        remove: (id: string) =>
          send(
            id,
            () => api.remove({ faceIds: [id] }),
            () =>
              patchState(store, ({ found, selected }) => ({
                found: found.filter((face) => face.id !== id),
                selected: selected === id ? null : selected,
              })),
          ),

        /** Saves the frame drawn, with its name. */
        async mark(box: Box, who: Who): Promise<Said | null> {
          let marked: PhotoFace | null = null;
          const said = await send(
            DRAFT,
            async () => {
              const { actionId, ...face } = await api.mark(store.assetId()!, box, who);
              marked = face;
              return { actionId, person: face.person };
            },
            () =>
              patchState(store, ({ found, draft, selected }) => ({
                found: leftToRight([...found, marked!]),
                draft: draft === box ? null : draft,
                selected: draft === box && selected === DRAFT ? marked!.id : selected,
              })),
          );
          return said && { ...said, faceId: marked!.id };
        },

        /** Shows the face on the card of the person it is named as. */
        async useOnCard(id: string): Promise<void> {
          const { person, pictureVersion: faceVersion } = byId(id)!;
          const personId = person!.id;
          await api.useOnCard(personId, id);
          patchState(store, ({ people }) => ({
            people: people.map((one) =>
              one.id === personId ? { ...one, faceId: id, faceVersion } : one,
            ),
          }));
          peopleChanged();
        },

        /** Takes an answer back, whatever is shown by now. */
        async undo({ actionId, assetId, faceId }: Said): Promise<void> {
          await api.undo(actionId);
          peopleChanged();
          const known = store.assetId() === assetId && (await read(true));
          changes.tell(assetId, known ? named() : null);
          if (store.assetId() !== assetId) return;
          if (store.selected() === null && !store.engaged() && byId(faceId)) {
            patchState(store, { selected: faceId });
          }
        },
      };
    },
  ),
);
