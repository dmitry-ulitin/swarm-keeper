import { TestBed } from '@angular/core/testing';
import type { MarkedFace, Person, PhotoFace, PhotoFaces } from '@swarm-keeper/api-client';
import { PictureChanges, FacesApi, PeopleApi } from '@swarm-keeper/web-core';
import { describe, expect, it, vi } from 'vitest';
import { FaceChanges } from './face-changes';
import { DRAFT, PhotoFacesStore } from './photo-faces.store';

const VALYA = { id: 'valya', name: 'Grandma Valya' };
const KOLYA = { id: 'kolya', name: 'Uncle Kolya' };

const face = (id: string, x: number, change: Partial<PhotoFace> = {}): PhotoFace => ({
  id,
  assetId: 'a',
  pictureVersion: 0,
  ...{ x, y: 0.2, w: 0.1, h: 0.2 },
  state: 'open',
  person: null,
  canName: true,
  canDelete: true,
  ...change,
});
const NAMED = face('named', 0.1, { state: 'named', person: VALYA });
const MAYBE = face('maybe', 0.4, { state: 'suggested', person: KOLYA });
const NOBODY = face('nobody', 0.7);

const someone = (who: { id: string; name: string }, faceId: string | null = null): Person => ({
  ...who,
  ...{ surname: null, firstName: null, middleName: null, birthDate: null, deathDate: null },
  ...{ documentCount: 0, photoCount: 0, faceId, faceVersion: 0, userId: null },
});

/** A promise the test settles itself. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => ([resolve, reject] = [yes, no]));
  return { promise, resolve, reject };
}

function setup(of: Record<string, PhotoFaces> = {}) {
  const photos: Record<string, PhotoFaces> = {
    a: { status: 'ready', faces: [NAMED, MAYBE, NOBODY] },
    b: { status: 'waiting', faces: [] },
    ...of,
  };
  const faces = {
    ofPhoto: vi.fn(async (id: string) => photos[id]!),
    name: vi.fn(async () => ({ actionId: 'n1', count: 1, person: VALYA })),
    refuse: vi.fn(async () => ({
      ...{ actionId: 'r1', count: 1, person: KOLYA, key: null, asOf: null },
    })),
    remove: vi.fn(async () => ({ actionId: 'd1', count: 1, person: null })),
    undo: vi.fn(async () => undefined),
    mark: vi.fn(async (): Promise<MarkedFace> => ({
      ...face('drawn', 0.5, { state: 'named', person: VALYA }),
      actionId: 'm1',
    })),
    useOnCard: vi.fn(async () => ({})),
  };
  const people = { list: vi.fn(async () => ({ people: [someone(VALYA), someone(KOLYA)] })) };
  TestBed.configureTestingModule({
    providers: [
      PhotoFacesStore,
      { provide: FacesApi, useValue: faces },
      { provide: PeopleApi, useValue: people },
    ],
  });
  const store = TestBed.inject(PhotoFacesStore);
  /** What whoever shows photos hears. */
  const told = vi.fn<(assetId: string, people: readonly string[] | null) => void>();
  TestBed.runInInjectionContext(() => TestBed.inject(FaceChanges).listen(told));
  const ids = () => store.faces().map((one) => one.id);
  const one = (id: string) => store.faces().find((f) => f.id === id);
  return { store, faces, people, told, photos, ids, one };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('PhotoFacesStore', () => {
  it('asks for the faces of the photo shown, once, and forgets them with it', async () => {
    const { store, faces, ids } = setup();
    expect(store.status()).toBe('idle');
    void store.show('a');
    void store.show('a');
    expect(store.status()).toBe('loading');
    await settle();
    expect(faces.ofPhoto).toHaveBeenCalledExactlyOnceWith('a');
    expect(store.status()).toBe('ready');
    expect(ids()).toEqual(['named', 'maybe', 'nobody']);
    store.select('maybe');
    void store.show(null);
    expect([store.status(), ids(), store.selected()]).toEqual(['idle', [], null]);
  });

  it('faces that come after the photo was left are dropped', async () => {
    const { store, faces, photos, ids } = setup();
    const slow = later<PhotoFaces>();
    faces.ofPhoto.mockReturnValueOnce(slow.promise);
    void store.show('a');
    void store.show('b');
    await settle();
    slow.resolve(photos['a']!);
    await settle();
    expect(store.status()).toBe('waiting');
    expect(ids()).toEqual([]);
  });

  it('a failure can be tried again', async () => {
    const { store, faces, ids } = setup();
    faces.ofPhoto.mockRejectedValueOnce({ status: 500 });
    await store.show('a');
    expect(store.status()).toBe('error');
    await store.retry();
    expect(ids()).toHaveLength(3);
  });

  it('a photo turned: its faces are elsewhere on it, so they are read again', async () => {
    const { store, faces, people, ids, photos } = setup();
    await store.show('a');
    store.select('maybe');
    const moved = { ...NAMED, x: 0.6 };
    photos['a'] = { status: 'ready', faces: [moved] };
    const edits = {
      turn: 90,
      wanted: null,
      failed: false,
      pictureVersion: 1,
      width: 200,
      height: 300,
    } as const;
    const changes = TestBed.inject(PictureChanges);
    changes.tell({ id: 'b', edits });
    expect(ids()).toHaveLength(3);
    changes.tell({ id: 'a', edits });
    // Not for a moment where they were.
    expect([ids(), store.selected()]).toEqual([[], null]);
    await settle();
    expect(store.faces()).toEqual([moved]);
    expect(faces.ofPhoto).toHaveBeenCalledTimes(2);
    // Somebody may be shown to pick by a face on this photo.
    expect(people.list).toHaveBeenCalledTimes(2);
  });

  it('a naming, a refusal and a deletion change the face when the server has taken them', async () => {
    const { store, faces, told, ids, one } = setup();
    await store.show('a');
    const slow = later<{ actionId: string; count: number; person: typeof VALYA }>();
    faces.name.mockReturnValueOnce(slow.promise);
    const naming = store.name('nobody', { personId: 'valya' });
    expect(store.busy()).toEqual(['nobody']);
    expect(one('nobody')!.state).toBe('open');
    // Pressed twice, it is asked for once.
    expect(await store.name('nobody', { personId: 'valya' })).toBeNull();
    slow.resolve({ actionId: 'n1', count: 1, person: VALYA });
    expect(await naming).toEqual({
      ...{ actionId: 'n1', assetId: 'a', faceId: 'nobody', person: VALYA },
    });
    expect(faces.name).toHaveBeenCalledExactlyOnceWith(
      { faceIds: ['nobody'] },
      { personId: 'valya' },
    );
    expect(one('nobody')).toMatchObject({ state: 'named', person: VALYA });
    expect(store.busy()).toEqual([]);

    await store.refuse('maybe');
    expect(faces.refuse).toHaveBeenCalledWith({ faceIds: ['maybe'] }, 'kolya');
    expect(one('maybe')).toMatchObject({ state: 'open', person: null });

    store.select('named');
    await store.remove('named');
    expect(faces.remove).toHaveBeenCalledWith({ faceIds: ['named'] });
    expect(ids()).toEqual(['maybe', 'nobody']);
    expect(store.selected()).toBeNull();
    // The names left on the photo after each.
    expect(told.mock.calls).toEqual([
      ['a', ['valya']],
      ['a', ['valya']],
      ['a', ['valya']],
    ]);
  });

  it('an answer that ends when its faces are not known says so', async () => {
    const { store, faces, photos, told } = setup();
    await store.show('a');
    const slow = later<{ actionId: string; count: number; person: null }>();
    faces.remove.mockReturnValueOnce(slow.promise);
    const removing = store.remove('named');
    await store.show('b');
    slow.resolve({ actionId: 'd1', count: 1, person: null });
    const said = (await removing)!;
    expect(told.mock.calls).toEqual([['a', null]]);
    await store.undo(said);
    expect(told).toHaveBeenLastCalledWith('a', null);

    await store.show('a');
    const again = (await store.remove('named'))!;
    expect(told).toHaveBeenLastCalledWith('a', []);
    faces.ofPhoto.mockRejectedValueOnce({ status: 500 });
    await store.undo(again);
    expect(told).toHaveBeenLastCalledWith('a', null);

    // Drawn before the faces came.
    const reading = later<PhotoFaces>();
    faces.ofPhoto.mockReturnValueOnce(reading.promise);
    void store.show('b');
    await store.mark({ x: 0.5, y: 0.1, w: 0.1, h: 0.1 }, { name: 'X' });
    // Then what the reading after it has.
    await settle();
    expect(told.mock.calls.slice(-2)).toEqual([
      ['b', null],
      ['b', []],
    ]);
    reading.resolve(photos['b']!);
  });

  it('an answer that ends while the faces are read is told again once they are in', async () => {
    const { store, faces, photos, told } = setup();
    await store.show('a');
    /** Takes the name off during a reading, which has it still; returns the reading after it. */
    async function remove() {
      const before = later<PhotoFaces>();
      const after = later<PhotoFaces>();
      faces.ofPhoto.mockReturnValueOnce(before.promise).mockReturnValueOnce(after.promise);
      void store.retry();
      await store.remove('named');
      before.resolve(photos['a']!);
      return after;
    }
    const after = await remove();
    expect(told.mock.calls).toEqual([['a', null]]);
    after.resolve({ status: 'ready', faces: [MAYBE] });
    await settle();
    expect(told.mock.calls).toEqual([
      ['a', null],
      ['a', []],
    ]);

    // Not when it could not be read, nor when another photo is shown by then.
    told.mockClear();
    (await remove()).reject({ status: 500 });
    await settle();
    const late = await remove();
    await store.show('b');
    late.resolve({ status: 'ready', faces: [MAYBE] });
    await settle();
    expect(told.mock.calls).toEqual([
      ['a', null],
      ['a', null],
    ]);
  });

  it('a failed answer is told nobody', async () => {
    const { store, faces, told } = setup();
    await store.show('a');
    faces.remove.mockRejectedValueOnce({ status: 500 });
    await expect(store.remove('named')).rejects.toBeDefined();
    expect(told).not.toHaveBeenCalled();
  });

  it('an answer does not land on the next photo, and is there when one comes back early', async () => {
    const { store, faces, photos, ids, one } = setup({
      b: { status: 'ready', faces: [face('nobody', 0.3, { assetId: 'b' })] },
    });
    await store.show('a');
    const slow = later<{ actionId: string; count: number; person: typeof VALYA }>();
    faces.name.mockReturnValue(slow.promise);
    const naming = store.name('nobody', { personId: 'valya' });
    await store.show('b');
    await store.show('a');
    expect(one('nobody')!.state).toBe('open');
    photos['a'] = { status: 'ready', faces: [{ ...NOBODY, state: 'named', person: VALYA }] };
    slow.resolve({ actionId: 'n1', count: 1, person: VALYA });
    await naming;
    await settle();
    expect(one('nobody')).toMatchObject({ state: 'named', person: VALYA });
    expect(ids()).toEqual(['nobody']);

    const other = later<{ actionId: string; count: number; person: null }>();
    faces.remove.mockReturnValue(other.promise);
    const removing = store.remove('nobody');
    await store.show('b');
    other.resolve({ actionId: 'd1', count: 1, person: null });
    await removing;
    expect(ids()).toEqual(['nobody']);
    expect(one('nobody')!.assetId).toBe('b');
  });

  it('a failed answer changes nothing; one about a face that changed reads the photo again', async () => {
    const { store, faces, photos, one } = setup();
    await store.show('a');
    faces.name.mockRejectedValueOnce({ status: 500 });
    await expect(store.name('nobody', { name: 'X' })).rejects.toEqual({ status: 500 });
    expect(one('nobody')!.state).toBe('open');
    expect(faces.ofPhoto).toHaveBeenCalledTimes(1);
    photos['a'] = { status: 'ready', faces: [{ ...NOBODY, state: 'named', person: KOLYA }] };
    faces.name.mockRejectedValueOnce({ error: { code: 'FACES_GONE', params: {} } });
    await expect(store.name('nobody', { name: 'X' })).rejects.toBeDefined();
    await settle();
    expect(one('nobody')).toMatchObject({ state: 'named', person: KOLYA });
    expect(store.busy()).toEqual([]);
  });

  it('a drawn frame stands among the faces until it is named', async () => {
    const { store, faces, ids } = setup();
    await store.show('a');
    store.draw(true);
    expect(store.engaged()).toBe(true);
    const box = { x: 0.5, y: 0.1, w: 0.1, h: 0.1 };
    store.drawn(box);
    expect(store.drawing()).toBe(false);
    expect(store.engaged()).toBe(true);
    expect(ids()).toEqual(['named', 'maybe', DRAFT, 'nobody']);
    expect(store.selected()).toBe(DRAFT);
    const said = await store.mark(box, { name: 'Grandma Valya' });
    expect(faces.mark).toHaveBeenCalledWith('a', box, { name: 'Grandma Valya' });
    expect(said).toMatchObject({ actionId: 'm1', faceId: 'drawn', person: VALYA });
    expect(ids()).toEqual(['named', 'maybe', 'drawn', 'nobody']);
    expect(store.selected()).toBe('drawn');
    expect(store.engaged()).toBe(false);
  });

  it('a frame that could not be saved stays to be tried again', async () => {
    const { store, faces, ids } = setup();
    await store.show('a');
    const box = { x: 0.5, y: 0.1, w: 0.1, h: 0.1 };
    store.drawn(box);
    faces.mark.mockRejectedValueOnce({ status: 500 });
    await expect(store.mark(box, { name: 'X' })).rejects.toBeDefined();
    expect(ids()).toContain(DRAFT);
    expect(store.busy()).toEqual([]);
  });

  it('cancel ends one thing at a time: drawing, a frame, a name field', async () => {
    const { store, ids } = setup({
      a: { status: 'ready', faces: [NAMED, NOBODY, face('locked', 0.8, { canName: false })] },
    });
    await store.show('a');
    store.draw(true);
    expect(store.cancel()).toBe(true);
    expect(store.drawing()).toBe(false);
    store.drawn({ x: 0.5, y: 0.1, w: 0.1, h: 0.1 });
    expect(store.cancel()).toBe(true);
    expect(ids()).not.toContain(DRAFT);
    store.select('nobody');
    expect(store.cancel()).toBe(true);
    expect(store.selected()).toBeNull();
    for (const id of ['named', 'locked']) {
      store.select(id);
      expect(store.cancel()).toBe(false);
    }
  });

  it('Undo reads the photo again, if it is still shown', async () => {
    const { store, faces, told, ids } = setup();
    await store.show('a');
    const said = (await store.remove('maybe'))!;
    expect(ids()).toEqual(['named', 'nobody']);
    told.mockClear();
    await store.undo(said);
    expect(faces.undo).toHaveBeenCalledExactlyOnceWith('d1');
    expect(ids()).toEqual(['named', 'maybe', 'nobody']);
    expect(store.selected()).toBe('maybe');
    expect(told.mock.calls).toEqual([['a', ['valya']]]);

    const again = (await store.remove('maybe'))!;
    await store.show('b');
    faces.ofPhoto.mockClear();
    await store.undo(again);
    expect(faces.undo).toHaveBeenCalledTimes(2);
    expect(faces.ofPhoto).not.toHaveBeenCalled();
  });

  it('Undo leaves alone a face that is being named meanwhile', async () => {
    const { store } = setup();
    await store.show('a');
    const said = (await store.remove('maybe'))!;
    store.select('nobody');
    await store.undo(said);
    expect(store.selected()).toBe('nobody');
  });

  it('a photo read before an answer does not take it back', async () => {
    const { store, faces, photos, ids } = setup();
    await store.show('a');
    const said = (await store.remove('maybe'))!;
    const slow = later<PhotoFaces>();
    faces.ofPhoto.mockReturnValueOnce(slow.promise);
    const undoing = store.undo(said);
    await settle();
    const before = photos['a']!;
    photos['a'] = { status: 'ready', faces: [NAMED, MAYBE] };
    await store.remove('nobody');
    slow.resolve(before);
    await undoing;
    await settle();
    expect(ids()).toEqual(['named', 'maybe']);
  });

  it('knows the family’s people, and asks again after every answer and at the next visit', async () => {
    const { store, people, faces } = setup();
    await store.show('a');
    expect(store.people().map((p) => p.name)).toEqual(['Grandma Valya', 'Uncle Kolya']);
    void store.show(null);
    await store.show('b');
    expect(people.list).toHaveBeenCalledTimes(1);
    await store.show('a');
    const said = (await store.name('nobody', { name: 'New' }))!;
    expect(people.list).toHaveBeenCalledTimes(2);
    await store.undo(said);
    expect(people.list).toHaveBeenCalledTimes(3);
    store.leave();
    expect(store.status()).toBe('idle');
    await store.show('a');
    expect(people.list).toHaveBeenCalledTimes(4);
    people.list.mockRejectedValueOnce({ status: 500 });
    await store.refuse('maybe');
    expect(store.people()).toHaveLength(2);
    expect(faces.refuse).toHaveBeenCalled();
  });

  it('an answer or an Undo that ends after the viewer was left reads nobody; the next visit does', async () => {
    const { store, people, faces } = setup();
    await store.show('a');
    const said = (await store.refuse('maybe'))!;
    for (const last of [() => store.remove('nobody'), () => store.undo(said)]) {
      const slow = later<{ actionId: string; count: number; person: null }>();
      faces.remove.mockReturnValueOnce(slow.promise);
      faces.undo.mockReturnValueOnce(slow.promise as Promise<never>);
      const ending = last();
      store.leave();
      people.list.mockClear();
      slow.resolve({ actionId: 'd1', count: 1, person: null });
      await ending;
      expect(people.list).not.toHaveBeenCalled();
      await store.show('a');
      expect(people.list).toHaveBeenCalledTimes(1);
      faces.remove.mockReset();
      faces.undo.mockReset();
    }
  });

  it('somebody just named is among the people, whatever goes on a card meanwhile', async () => {
    const { store, people } = setup();
    await store.show('a');
    const slow = later<{ people: Person[] }>();
    people.list.mockReturnValueOnce(slow.promise);
    await store.name('nobody', { name: 'New' });
    const all = [someone(VALYA, 'named'), someone(KOLYA), someone({ id: 'new', name: 'New' })];
    people.list.mockResolvedValue({ people: all });
    await store.useOnCard('named');
    slow.resolve({ people: [someone(VALYA), someone(KOLYA)] });
    await settle();
    expect(store.people()).toEqual(all);
  });

  it('a reading that takes over from the first one and fails says so', async () => {
    const { store, faces, ids } = setup();
    faces.ofPhoto.mockReturnValueOnce(later<PhotoFaces>().promise);
    void store.show('a');
    faces.ofPhoto.mockRejectedValueOnce({ status: 500 });
    await store.mark({ x: 0.5, y: 0.1, w: 0.1, h: 0.1 }, { name: 'X' });
    await settle();
    expect(store.status()).toBe('error');
    await store.retry();
    expect(store.status()).toBe('ready');
    expect(ids()).toHaveLength(3);
  });

  it('the card’s face is the chosen one at once', async () => {
    const { store, faces, people, photos } = setup();
    photos['a'] = { status: 'ready', faces: [{ ...NAMED, pictureVersion: 2 }] };
    await store.show('a');
    people.list.mockReturnValueOnce(later<{ people: Person[] }>().promise);
    await store.useOnCard('named');
    expect(faces.useOnCard).toHaveBeenCalledWith('valya', 'named');
    expect(store.people().find((p) => p.id === 'valya')).toMatchObject({
      ...{ faceId: 'named', faceVersion: 2 },
    });
  });
});
