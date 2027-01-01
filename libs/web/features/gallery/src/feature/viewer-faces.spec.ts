import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  AppearanceService,
  AuthService,
  type Box,
  type FaceTarget,
  FacesApi,
  PeopleApi,
  PictureChanges,
  PictureTurns,
  type Who,
  provideWebCore,
} from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AssetDetails,
  type FilterQuery,
  PANEL_KEY,
  PRELOAD,
  type Person,
  type PhotoFace,
  type PhotoFaces,
  PhotoFacesStore,
  TimelineApi,
  TimelineStore,
  ViewerApi,
  ViewerStore,
} from '../data-access';
import { HidePhotos } from './hide-photos';
import { FEATURE, FakeHider, FakeTurns, UI, fileLoader, literalText } from './testing';
import { ViewerPage } from './viewer.page';

@Component({ template: '' })
class Elsewhere {}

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

const details = (id: string, change: Partial<AssetDetails> = {}): AssetDetails => ({
  id,
  kind: 'photo',
  originalName: `${id}.jpg`,
  canDelete: true,
  visibility: 'family',
  canChangeVisibility: true,
  favorite: false,
  description: null,
  tags: [],
  canDescribe: true,
  edits: { turn: 0, wanted: null, failed: false, pictureVersion: 0, width: 300, height: 200 },
  takenAt: null,
  fileModifiedAt: null,
  uploadedAt: '2026-12-01T10:00:00.000Z',
  uploadedBy: { name: 'Marina' },
  mime: 'image/jpeg',
  size: 1000,
  width: 300,
  height: 200,
  durationMs: null,
  place: null,
  camera: null,
  video: null,
  ...change,
});

/** Faces as the server keeps them; Undo puts back what an answer changed. */
class FakeFaces {
  photos: Record<string, PhotoFaces> = {
    a: { status: 'ready', faces: [NAMED, MAYBE, NOBODY] },
    b: { status: 'ready', faces: [face('other', 0.3, { assetId: 'b' })] },
    c: { status: 'ready', faces: [] },
  };
  people: Person[] = [VALYA, KOLYA].map((who) => ({
    ...who,
    ...{ surname: null, firstName: null, middleName: null, birthDate: null, deathDate: null },
    ...{ documentCount: 0, photoCount: 0, faceId: null, faceVersion: 0, userId: null },
  }));
  private actions = 0;
  private readonly before = new Map<string, Record<string, PhotoFaces>>();

  private take(change: (faces: PhotoFace[]) => PhotoFace[]): string {
    const actionId = `action-${++this.actions}`;
    this.before.set(actionId, this.photos);
    this.photos = Object.fromEntries(
      Object.entries(this.photos).map(([id, photo]) => [
        id,
        { ...photo, faces: change(photo.faces) },
      ]),
    );
    return actionId;
  }
  private who(who: Who) {
    if ('name' in who) return { id: `new-${who.name}`, name: who.name };
    const { id, name } = this.people.find((p) => p.id === who.personId)!;
    return { id, name };
  }
  private edit(target: FaceTarget, change: Partial<PhotoFace>): string {
    const ids = (target as { faceIds: string[] }).faceIds;
    return this.take((faces) => faces.map((f) => (ids.includes(f.id) ? { ...f, ...change } : f)));
  }

  ofPhoto = vi.fn(async (id: string) => this.photos[id]!);
  name = vi.fn(async (target: FaceTarget, who: Who) => {
    const person = this.who(who);
    return { actionId: this.edit(target, { state: 'named', person }), count: 1, person };
  });
  refuse = vi.fn(async (target: FaceTarget, personId: string) => ({
    actionId: this.edit(target, { state: 'open', person: null }),
    count: 1,
    person: this.who({ personId }),
    ...{ key: null, asOf: null },
  }));
  remove = vi.fn(async (target: FaceTarget) => {
    const ids = (target as { faceIds: string[] }).faceIds;
    const actionId = this.take((faces) => faces.filter((f) => !ids.includes(f.id)));
    return { actionId, count: 1, person: null };
  });
  mark = vi.fn(async (assetId: string, box: Box, who: Who) => {
    const drawn = face('drawn', 0, { ...box, assetId, state: 'named', person: this.who(who) });
    const before = this.photos;
    const actionId = this.take((faces) => faces);
    const photo = before[assetId]!;
    this.photos = { ...before, [assetId]: { ...photo, faces: [...photo.faces, drawn] } };
    return { ...drawn, actionId };
  });
  undo = vi.fn(async (actionId: string) => {
    this.photos = this.before.get(actionId)!;
  });
  useOnCard = vi.fn(async (personId: string, faceId: string) => {
    this.people = this.people.map((one) => (one.id === personId ? { ...one, faceId } : one));
    return {};
  });
}

interface Options {
  faces?: FakeFaces;
  details?: Record<string, Partial<AssetDetails>>;
  permissions?: string[];
  personal?: boolean;
  lang?: 'en' | 'ru';
  closed?: boolean;
  /** The size of the previews; null: none has come yet. */
  picture?: { width: number; height: number } | null;
  /** The filter of the timeline beneath. */
  query?: FilterQuery;
}

const MEMBER = ['asset:read', 'asset:create', 'asset:delete', 'face:name', 'face:delete'];
const STAGE = { width: 600, height: 400 };

async function open(o: Options = {}, url = '/photos/a') {
  sessionStorage.setItem(PANEL_KEY, o.closed ? 'closed' : 'open');
  const server = o.faces ?? new FakeFaces();
  const order = ['a', 'b', 'c'];
  const turns = new FakeTurns();
  const api = {
    details: vi.fn(async (id: string) => details(id, o.details?.[id])),
    neighbors: vi.fn(async (id: string, _album: string | null, query: FilterQuery = {}) => {
      const matches = (other: string) =>
        (query.person ?? []).every((who) =>
          server.photos[other]!.faces.some((f) => f.state === 'named' && f.person?.id === who),
        );
      return {
        previous: order.slice(0, order.indexOf(id)).findLast(matches) ?? null,
        next: order.slice(order.indexOf(id) + 1).find(matches) ?? null,
      };
    }),
    deleteAssets: vi.fn(async (ids: string[]) => ({ deleted: ids })),
    setFavorite: vi.fn(async (ids: string[]) => ({ changed: ids })),
    setVisibility: vi.fn(async (ids: string[]) => ({ changed: ids })),
  };
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideIcons(),
      fileLoader,
      provideTranslocoScope('gallery'),
      provideRouter([
        { path: '', component: Elsewhere },
        { path: 'photos/:id', component: ViewerPage, providers: [ViewerStore, PhotoFacesStore] },
        { path: '**', component: Elsewhere },
      ]),
      { provide: ViewerApi, useValue: api },
      { provide: PictureTurns, useValue: turns },
      { provide: TimelineApi, useValue: api },
      { provide: HidePhotos, useValue: new FakeHider() },
      { provide: PRELOAD, useValue: () => undefined },
      { provide: FacesApi, useValue: server },
      { provide: PeopleApi, useValue: { list: vi.fn(async () => ({ people: server.people })) } },
      {
        provide: TimelineStore,
        useValue: {
          ...{ patchVisibility: vi.fn(), patchFavorite: vi.fn(), removeLocally: vi.fn() },
          ...{ refreshSummary: vi.fn(async () => undefined) },
          ...{ load: vi.fn(async () => undefined), reveal: vi.fn(async () => undefined) },
          query: signal<FilterQuery>(o.query ?? {}),
        },
      },
      {
        provide: AuthService,
        useValue: {
          permissions: () => o.permissions ?? MEMBER,
          personal: () => o.personal ?? false,
          user: () => ({ id: 'me' }),
        },
      },
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  const router = TestBed.inject(Router);
  let picture = o.picture === undefined ? { width: 300, height: 200 } : o.picture;
  let loaded: string | null = null;
  /** The preview comes, as it does by itself in a browser. */
  const load = () => {
    const img = document.querySelector<HTMLImageElement>('[data-test="viewer-photo"]');
    if (!img || !picture || img.src === loaded) return;
    loaded = img.src;
    for (const [name, value] of [
      ['naturalWidth', picture.width],
      ['naturalHeight', picture.height],
    ] as const) {
      Object.defineProperty(img, name, { value, configurable: true });
    }
    img.dispatchEvent(new Event('load'));
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      load();
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  };
  await settle();
  const q = (test: string, within: ParentNode = document) =>
    within.querySelector<HTMLElement>(`[data-test="${test}"]`);
  const all = (test: string) => [
    ...document.querySelectorAll<HTMLElement>(`[data-test="${test}"]`),
  ];
  const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const press = async (node: Element | null) => {
    if (!node) throw new Error('nothing to press');
    (node as HTMLElement).focus();
    (node as HTMLElement).click();
    await settle();
  };
  const key = async (k: string, init: KeyboardEventInit = {}) => {
    const codes: Record<string, number> = { Escape: 27, Enter: 13, ArrowDown: 40 };
    const event = { key: k, keyCode: codes[k] ?? 0, bubbles: true, cancelable: true, ...init };
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', event));
    await settle();
  };
  const field = () => q('pick-input') as HTMLInputElement | null;
  const type = async (value: string) => {
    field()!.focus();
    field()!.value = value;
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  /** Without the avatars' initials, which nobody hears. */
  const nameOf = (row: Element | null) => text(row?.querySelector('.name') ?? null);
  const names = () => all('photo-person').map(nameOf);
  const selected = () =>
    nameOf(document.querySelector('[data-test="photo-person"][aria-expanded="true"]'));
  /** What the selected face offers. */
  const offers = () =>
    [
      ...['photo-person-card', 'photo-person-other', 'photo-person-use', 'photo-person-yes'],
      ...['photo-person-no', 'pick-input', 'photo-person-name', 'photo-person-delete'],
    ].filter((test) => q(test));
  const select = (name: string) => press(all('photo-person').find((n) => text(n)!.includes(name))!);
  const pointer = async (on: Element, type: string, x: number, y: number) => {
    const event = new MouseEvent(type, {
      ...{ clientX: x, clientY: y, bubbles: true, cancelable: true },
    });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    on.dispatchEvent(event);
    await settle();
  };
  /** A drag over the picture, which fills the stage. */
  const draw = async () => {
    await press(q('mark-person'));
    const layer = q('face-draw')!;
    await pointer(layer, 'pointerdown', 330, 40);
    await pointer(layer, 'pointermove', 360, 100);
    await pointer(layer, 'pointerup', 390, 120);
  };
  const swipe = async () => {
    const stage = q('viewer-stage')!;
    await pointer(stage, 'pointerdown', 900, 300);
    await pointer(stage, 'pointerup', 100, 300);
  };
  /** The last message: the one before it takes a moment to go. */
  const message = () => [...document.querySelectorAll('mat-snack-bar-container')].at(-1) ?? null;
  const snack = () => text(message()?.querySelector('.mdc-snackbar__label') ?? null);
  const says = (what: string) => vi.waitFor(() => expect(snack()).toBe(what));
  const undo = async () => {
    message()!.querySelector('button')!.click();
    await settle();
  };
  const comes = async (size: { width: number; height: number } | null) => {
    picture = size;
    await settle();
  };
  /** The next naming waits until it is let go. */
  const hold = () => {
    let answer!: () => void;
    server.name.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () => resolve({ actionId: 'late', count: 1, person: KOLYA });
      }),
    );
    return async () => {
      answer();
      await settle();
    };
  };
  const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.['test'] ?? null;
  return {
    ...{ api, server, router, settle, q, all, text, press, key, field, type, names, selected },
    turns,
    ...{ offers, select, draw, swipe, message, snack, says, undo, focused, pointer, comes, hold },
  };
}

describe('who is on the photo', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: (entries: unknown[]) => void) {}
        observe(): void {
          this.callback([{ contentRect: STAGE }]);
        }
        disconnect(): void {}
      },
    );
  });
  afterEach(() => {
    TestBed.inject(MatSnackBar).dismiss();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    document.documentElement.style.overflow = '';
  });

  it('is asked for and framed only while Information is open', async () => {
    const v = await open({ closed: true });
    expect(v.server.ofPhoto).not.toHaveBeenCalled();
    expect(v.all('face-frame')).toEqual([]);
    await v.key('i');
    expect(v.server.ofPhoto).toHaveBeenCalledExactlyOnceWith('a');
    expect(v.all('face-frame')).toHaveLength(3);
    expect(v.names()).toEqual(['Grandma Valya', 'Is this Uncle Kolya?', 'Who is this?']);
    // A star does not ask again.
    await v.key('f', { code: 'KeyF' });
    expect(v.server.ofPhoto).toHaveBeenCalledTimes(1);
    await v.key('i');
    expect(v.all('face-frame')).toEqual([]);
  });

  it.each([
    ['a video', { kind: 'video', video: { status: 'ready' } }],
    ['a photo still being processed', { width: null, height: null }],
  ] as const)('is not asked for on %s', async (_, change) => {
    const v = await open({ details: { a: change as Partial<AssetDetails> } });
    expect(v.q('info-panel')).not.toBeNull();
    expect(v.server.ofPhoto).not.toHaveBeenCalled();
    expect(v.all('face-frame')).toEqual([]);
    expect(v.q('photo-people')).toBeNull();
  });

  it('a frame and its row select each other', async () => {
    const v = await open();
    const frame = (i: number) => v.all('face-frame')[i]!;
    await v.press(frame(1));
    expect(v.selected()).toContain('Uncle Kolya');
    // What can be done is there, so the keyboard goes on from there.
    expect(document.activeElement).toBe(v.all('photo-person')[1]);
    await v.select('Grandma Valya');
    expect(frame(0).getAttribute('aria-pressed')).toBe('true');
    expect(frame(1).getAttribute('aria-pressed')).toBe('false');
    await v.press(frame(0));
    expect(v.selected()).toBeNull();
    expect(document.activeElement).toBe(frame(0));
  });

  describe('on an enlarged photo', () => {
    /** Three times the whole one: only Kolya's face is on the stage. */
    async function enlarged() {
      const v = await open();
      for (let i = 0; i < 3; i++) await v.key('+');
      const framed = () => v.all('face-frame').map((f) => f.getAttribute('aria-label'));
      const left = () => v.q('viewer-photo')!.style.left;
      expect(framed()).toEqual(['Is this Uncle Kolya?']);
      return { ...v, framed, left };
    }

    it('choosing somebody out of sight moves it to them; somebody in sight moves nothing', async () => {
      const v = await enlarged();
      const before = v.left();
      await v.select('Uncle Kolya');
      expect(v.left()).toBe(before);
      await v.select('Grandma Valya');
      expect(v.framed()).toContain('Grandma Valya');
      expect(v.q('viewer-photo')!.style.width).toBe('1800px');
    });

    it('Esc leaves the name first, then the zoom, then the photo', async () => {
      const v = await enlarged();
      await v.select('Who is this?');
      expect(v.focused()).toBe('pick-input');
      await v.key('Escape');
      expect(v.selected()).toBeNull();
      expect(v.q('viewer-photo')!.style.width).toBe('1800px');
      await v.key('Escape');
      expect(v.q('viewer-photo')!.style.width).toBe('');
      expect(v.router.url).toBe('/photos/a');
      await v.key('Escape');
      expect(v.router.url).toBe('/');
    });
  });

  it('each state offers its own', async () => {
    const v = await open();
    expect(v.offers()).toEqual([]);
    await v.select('Grandma Valya');
    expect(v.offers()).toEqual([
      ...['photo-person-card', 'photo-person-other', 'photo-person-use', 'photo-person-delete'],
    ]);
    expect(v.q('photo-person-card')!.getAttribute('href')).toBe('/people/valya');
    await v.select('Uncle Kolya');
    expect(v.offers()).toEqual(['photo-person-yes', 'photo-person-no', 'photo-person-delete']);
    await v.select('Who is this?');
    expect(v.offers()).toEqual(['pick-input', 'photo-person-name', 'photo-person-delete']);
    expect(v.focused()).toBe('pick-input');
  });

  it('without the rights there are names and the card only', async () => {
    const faces = new FakeFaces();
    const readOnly = { canName: false, canDelete: false };
    faces.photos['a']!.faces = [NAMED, MAYBE, NOBODY].map((f) => ({ ...f, ...readOnly }));
    const v = await open({ faces, permissions: ['asset:read'] });
    await v.select('Grandma Valya');
    expect(v.offers()).toEqual(['photo-person-card']);
    for (const name of ['Uncle Kolya', 'Who is this?']) {
      await v.select(name);
      expect(v.offers()).toEqual([]);
    }
    expect(v.q('mark-person')).toBeNull();
    // A photo with nobody on it says nothing at all then.
    await v.key('ArrowRight');
    await v.key('ArrowRight');
    expect(v.q('photo-people')).toBeNull();
  });

  it('a viewer names, and deletes only the frames they drew', async () => {
    const faces = new FakeFaces();
    faces.photos['a']!.faces = [{ ...NAMED, canDelete: false }, MAYBE, NOBODY];
    const v = await open({ faces, permissions: ['asset:read', 'face:name'] });
    await v.select('Grandma Valya');
    // Their own card is the only one they may edit.
    expect(v.offers()).toEqual(['photo-person-card', 'photo-person-other']);
    await v.select('Uncle Kolya');
    expect(v.offers()).toContain('photo-person-delete');
    expect(v.q('mark-person')).not.toBeNull();
  });

  it('Use on the card is for whoever may edit the card, and not for the face already there', async () => {
    const faces = new FakeFaces();
    faces.people[0]!.userId = 'me';
    const v = await open({ faces, permissions: ['asset:read', 'face:name'] });
    await v.select('Grandma Valya');
    await v.press(v.q('photo-person-use'));
    expect(faces.useOnCard).toHaveBeenCalledWith('valya', 'named');
    await v.says('This face is on the card now');
    expect(v.q('photo-person-use')).toBeNull();
    expect(v.focused()).toBe('photo-person');
  });

  it('Yes names the face; Undo asks again, also after leaving the viewer', async () => {
    const v = await open();
    await v.select('Uncle Kolya');
    await v.press(v.q('photo-person-yes'));
    expect(v.server.name).toHaveBeenCalledWith({ faceIds: ['maybe'] }, { personId: 'kolya' });
    expect(v.names()[1]).toBe('Uncle Kolya');
    expect(v.focused()).toBe('photo-person');
    await v.says('This is Uncle Kolya');
    await v.undo();
    expect(v.names()[1]).toBe('Is this Uncle Kolya?');
    await v.press(v.q('photo-person-yes'));
    await v.router.navigateByUrl('/people');
    await v.settle();
    await v.undo();
    expect(v.server.undo).toHaveBeenLastCalledWith('action-2');
    expect(v.router.url).toBe('/people');
  });

  it('Another person refuses first, then asks for the right one', async () => {
    const v = await open();
    await v.select('Grandma Valya');
    await v.press(v.q('photo-person-other'));
    expect(v.server.refuse).toHaveBeenCalledWith({ faceIds: ['named'] }, 'valya');
    expect(v.names()[0]).toBe('Who is this?');
    expect(v.focused()).toBe('pick-input');
    await v.says('This is not Grandma Valya');
    await v.type('Aunt Lena');
    await v.key('Enter');
    expect(v.server.name).toHaveBeenCalledWith({ faceIds: ['named'] }, { name: 'Aunt Lena' });
    expect(v.names()[0]).toBe('Aunt Lena');
    expect(v.focused()).toBe('photo-person');
  });

  it('No does the same, and leaving the field leaves the face without a name', async () => {
    const v = await open();
    await v.select('Uncle Kolya');
    await v.press(v.q('photo-person-no'));
    expect(v.focused()).toBe('pick-input');
    await v.key('Escape');
    expect(v.field()).toBeNull();
    expect(v.names()[1]).toBe('Who is this?');
    expect(v.focused()).toBe('photo-person');
    expect(v.server.name).not.toHaveBeenCalled();
  });

  it('a deleted face goes, the focus with it to the next one, and Undo brings it back', async () => {
    const v = await open();
    await v.select('Uncle Kolya');
    await v.press(v.q('photo-person-delete'));
    expect(v.names()).toEqual(['Grandma Valya', 'Who is this?']);
    expect(v.all('face-frame')).toHaveLength(2);
    expect(document.activeElement).toBe(v.all('photo-person')[1]);
    await v.says('Face deleted');
    await v.undo();
    expect(v.names()).toHaveLength(3);
  });

  it('a failure says so and leaves everything as it was', async () => {
    const v = await open();
    v.server.name.mockRejectedValueOnce({ status: 500 });
    await v.select('Who is this?');
    await v.type('Aunt Lena');
    await v.press(v.q('photo-person-name'));
    await v.says("Couldn't save this. Try again");
    expect(v.field()!.value).toBe('Aunt Lena');
    v.server.name.mockRejectedValueOnce({ error: { code: 'FACES_GONE', params: {} } });
    await v.press(v.q('photo-person-name'));
    await v.says('This face has changed meanwhile');
    expect(v.server.ofPhoto).toHaveBeenCalledTimes(2);
  });

  it('an Undo that did not get through can be tried again, one that is too late cannot', async () => {
    const v = await open();
    await v.select('Uncle Kolya');
    await v.press(v.q('photo-person-yes'));
    v.server.undo.mockRejectedValueOnce({ status: 500 });
    await v.undo();
    await v.says("Couldn't undo this");
    v.server.undo.mockRejectedValueOnce({ error: { code: 'NOT_FOUND', params: {} } });
    await v.undo();
    expect(v.server.undo).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(v.message()!.querySelector('button')).toBeNull());
  });

  describe('marking a person', () => {
    it('a drawn frame asks for the name, and is saved with it', async () => {
      const v = await open();
      await v.draw();
      expect(v.q('face-draw')).toBeNull();
      expect(v.names()).toHaveLength(4);
      expect(v.focused()).toBe('pick-input');
      await v.type('Aunt Lena');
      await v.key('Enter');
      const [asset, box, who] = v.server.mark.mock.calls[0]!;
      expect([asset, who]).toEqual(['a', { name: 'Aunt Lena' }]);
      expect([box.x, box.y, box.w, box.h].map((n) => +n.toFixed(3))).toEqual([0.55, 0.1, 0.1, 0.2]);
      expect(v.names()[2]).toBe('Aunt Lena');
      expect(v.selected()).toBe('Aunt Lena');
      expect(v.focused()).toBe('photo-person');
      await v.says('This is Aunt Lena');
      await v.undo();
      expect(v.names()).toHaveLength(3);
    });

    it('leaving the name empty drops the frame, a name begun keeps it', async () => {
      const v = await open();
      await v.draw();
      v.q('viewer-info')!.focus();
      await v.settle();
      expect(v.names()).toHaveLength(3);
      await v.draw();
      await v.type('Aunt');
      v.q('viewer-info')!.focus();
      await v.settle();
      expect(v.names()).toHaveLength(4);
      await v.press(v.q('photo-person-delete'));
      expect(v.names()).toHaveLength(3);
      expect(v.server.remove).not.toHaveBeenCalled();
      expect(v.server.mark).not.toHaveBeenCalled();
      expect(v.focused()).toBe('mark-person');
    });

    it('an empty frame stays under a press elsewhere until it is over', async () => {
      const v = await open();
      await v.draw();
      const row = v.all('photo-person').at(-1)!;
      await v.pointer(row, 'pointerdown', 0, 0);
      row.focus();
      await v.settle();
      // The row would move from under the pointer, and the click be lost.
      expect(v.names()).toHaveLength(4);
      await v.pointer(row, 'pointerup', 0, 0);
      expect(v.names()).toHaveLength(3);
      await v.draw();
      await v.pointer(row, 'pointerdown', 0, 0);
      row.focus();
      await v.pointer(row, 'pointercancel', 0, 0);
      expect(v.names()).toHaveLength(3);
    });

    it('the button says what to do, and pressed again ends it', async () => {
      const v = await open();
      expect(v.text(v.q('mark-person'))).toBe('Mark a person');
      await v.press(v.q('mark-person'));
      expect(v.text(v.q('mark-person'))).toBe('Draw a frame around the face');
      expect(v.q('mark-person')!.getAttribute('aria-pressed')).toBe('true');
      // The arrows would be in the way.
      expect(v.q('viewer-next')).toBeNull();
      await v.press(v.q('mark-person'));
      expect(v.q('face-draw')).toBeNull();
      expect(v.q('viewer-next')).not.toBeNull();
    });
  });

  describe('keys and swipes', () => {
    const KEYS: [string, KeyboardEventInit?][] = [
      ...[['ArrowLeft'], ['ArrowRight'], ['i'], ['Delete']].map((k) => k as [string]),
      ['f', { code: 'KeyF' }],
    ];
    async function nothingHappens(v: Awaited<ReturnType<typeof open>>) {
      for (const [k, init] of KEYS) await v.key(k, init);
      await v.swipe();
      expect(v.router.url).toBe('/photos/b');
      expect(v.q('info-panel')).not.toBeNull();
      expect(v.api.deleteAssets).not.toHaveBeenCalled();
      expect(v.api.setFavorite).not.toHaveBeenCalled();
    }

    it('while drawing do nothing to the viewer', async () => {
      const v = await open({}, '/photos/b');
      await v.press(v.q('mark-person'));
      await nothingHappens(v);
      expect(v.q('face-draw')).not.toBeNull();
    });

    it('nor while a name is asked for', async () => {
      const v = await open({}, '/photos/b');
      await v.select('Who is this?');
      expect(v.focused()).toBe('pick-input');
      await nothingHappens(v);
      await v.draw();
      await v.type('Aunt');
      v.q('viewer-info')!.focus();
      await nothingHappens(v);
    });

    it('a release right after Escape, before the layer is gone, draws nothing', async () => {
      const v = await open();
      await v.press(v.q('mark-person'));
      const layer = v.q('face-draw')!;
      await v.pointer(layer, 'pointerdown', 330, 40);
      const escaped = v.key('Escape');
      await Promise.all([escaped, v.pointer(layer, 'pointerup', 390, 120)]);
      expect(v.names()).toHaveLength(3);
      expect(v.q('face-draw')).toBeNull();
    });

    it('Delete among the faces is not for the photo', async () => {
      const v = await open();
      await v.select('Grandma Valya');
      const places = ['photo-person', 'photo-person-delete', 'face-frame', 'mark-person'];
      for (const place of places) {
        v.q(place)!.focus();
        expect(v.focused()).toBe(place);
        await v.key('Delete');
      }
      expect(v.api.deleteAssets).not.toHaveBeenCalled();
      expect(v.server.remove).not.toHaveBeenCalled();
      v.q('viewer-info')!.focus();
      await v.key('Delete');
      expect(v.api.deleteAssets).toHaveBeenCalledTimes(1);
    });

    it('otherwise they page as ever', async () => {
      const v = await open({}, '/photos/b');
      await v.select('Who is this?');
      await v.key('Escape');
      await v.swipe();
      expect(v.router.url).toBe('/photos/c');
    });

    it('Escape closes the list, then the field, then the viewer', async () => {
      const v = await open();
      await v.select('Who is this?');
      await v.key('ArrowDown');
      expect(document.querySelector('.mat-mdc-autocomplete-panel')).not.toBeNull();
      await v.key('Escape');
      expect(document.querySelector('.mat-mdc-autocomplete-panel')).toBeNull();
      expect(v.focused()).toBe('pick-input');
      await v.key('Escape');
      expect(v.field()).toBeNull();
      expect(v.router.url).toBe('/photos/a');
      await v.key('Escape');
      expect(v.router.url).toBe('/');
    });

    it('Escape ends drawing, and drops a frame without a name', async () => {
      const v = await open();
      await v.press(v.q('mark-person'));
      await v.key('Escape');
      expect(v.q('face-draw')).toBeNull();
      expect(v.focused()).toBe('mark-person');
      await v.draw();
      await v.key('Escape');
      expect(v.names()).toHaveLength(3);
      expect(v.focused()).toBe('mark-person');
      expect(v.router.url).toBe('/photos/a');
      expect(v.server.mark).not.toHaveBeenCalled();
    });
  });

  describe('under the filter by a person', () => {
    /** She is on a and c, not on b. */
    async function hers() {
      const faces = new FakeFaces();
      faces.photos['c'] = {
        status: 'ready',
        faces: [face('hers', 0.3, { assetId: 'c', state: 'named', person: VALYA })],
      };
      const v = await open({ faces, query: { person: ['valya'] } }, '/photos/a?person=valya');
      return { ...v, reveal: vi.mocked(TestBed.inject(TimelineStore).reveal) };
    }

    it('a photo without the name stays for the right one; the arrows go on to the next of hers', async () => {
      const v = await hers();
      await v.select('Grandma Valya');
      await v.press(v.q('photo-person-other'));
      expect(v.router.url).toBe('/photos/a?person=valya');
      expect(v.focused()).toBe('pick-input');
      await v.type('Aunt Lena');
      await v.key('Enter');
      expect(v.names()[0]).toBe('Aunt Lena');
      expect(v.router.url).toBe('/photos/a?person=valya');
      await v.key('ArrowRight');
      expect(v.router.url).toBe('/photos/c?person=valya');
      expect(v.q('viewer-previous')).toBeNull();
    });

    it.each([
      ['the next of hers', false, 'c'],
      ['the photo itself after an Undo', true, 'a'],
    ])('closing lands on %s', async (_, undone, landing) => {
      const v = await hers();
      await v.select('Grandma Valya');
      await v.press(v.q('photo-person-delete'));
      if (undone) await v.undo();
      await v.key('Escape');
      expect(v.reveal).toHaveBeenCalledExactlyOnceWith(landing);
    });
  });

  it('paging away during a request, the answer does not land on the next photo', async () => {
    const v = await open();
    const answer = v.hold();
    await v.select('Uncle Kolya');
    await v.press(v.q('photo-person-yes'));
    await v.key('ArrowRight');
    expect(v.names()).toEqual(['Who is this?']);
    const { activeElement } = document;
    await answer();
    expect(v.names()).toEqual(['Who is this?']);
    expect(document.activeElement).toBe(activeElement);
    // It was given all the same, and can be taken back.
    await v.says('This is Uncle Kolya');
  });

  describe('a late answer leaves the focus where it has gone', () => {
    it('to the name of another face', async () => {
      const v = await open();
      const answer = v.hold();
      await v.select('Uncle Kolya');
      await v.press(v.q('photo-person-yes'));
      await v.select('Who is this?');
      await v.type('Aun');
      const field = v.field();
      await answer();
      expect(v.names()[1]).toBe('Uncle Kolya');
      expect(document.activeElement).toBe(field);
      expect(field!.value).toBe('Aun');
    });

    it('to the name of a frame just drawn, which stays', async () => {
      const v = await open();
      const answer = v.hold();
      await v.select('Uncle Kolya');
      await v.press(v.q('photo-person-yes'));
      await v.draw();
      await answer();
      expect(v.names()).toHaveLength(4);
      expect(v.focused()).toBe('pick-input');
    });

    it('to another row', async () => {
      const v = await open();
      const answer = v.hold();
      await v.select('Uncle Kolya');
      await v.press(v.q('photo-person-yes'));
      await v.select('Grandma Valya');
      await answer();
      expect(document.activeElement).toBe(v.all('photo-person')[0]);
    });

    it('to the next photo, after Use on the card', async () => {
      const v = await open();
      let answer!: () => void;
      v.server.useOnCard.mockReturnValueOnce(
        new Promise((resolve) => (answer = () => resolve({}))),
      );
      await v.select('Grandma Valya');
      await v.press(v.q('photo-person-use'));
      await v.key('ArrowRight');
      const { activeElement } = document;
      answer();
      await v.says('This face is on the card now');
      await v.settle();
      expect(document.activeElement).toBe(activeElement);
    });
  });

  it('while the photo is turned there are no frames on it; then they are read again', async () => {
    const v = await open();
    expect(v.all('face-frame')).toHaveLength(3);
    v.turns.turn('a', 90);
    await v.settle();
    expect(v.all('face-frame')).toEqual([]);
    const { faces } = v.server.photos['a']!;
    v.server.photos['a'] = {
      status: 'ready',
      faces: faces.slice(0, 2).map((face) => ({ ...face, pictureVersion: 1 })),
    };
    v.turns.turn('a', 0);
    const edits = { ...details('a').edits, turn: 90, pictureVersion: 1 } as const;
    TestBed.inject(PictureChanges).tell({ id: 'a', edits });
    await v.settle();
    expect(v.server.ofPhoto).toHaveBeenCalledTimes(2);
    expect(v.all('face-frame')).toHaveLength(2);
    // Those beside the photo are upright too, not what the browser keeps of them.
    const pictures = v.all('photo-person').map((who) => who.querySelector('img')?.src ?? '');
    expect(pictures).toHaveLength(2);
    for (const src of pictures) expect(src).toMatch(/\/picture\?v=1$/);
  });

  it('turning drops a frame being drawn', async () => {
    const v = await open();
    await v.press(v.q('mark-person'));
    expect(v.q('face-draw')).not.toBeNull();
    await v.press(v.q('viewer-turn'));
    expect(v.turns.press).toHaveBeenCalledOnce();
    expect(v.text(v.q('mark-person'))).toBe('Mark a person');
  });

  describe('a preview of other proportions than the original, as a RAW may have', () => {
    const SQUARE = { width: 200, height: 200 };

    it('has the frames where the faces are seen', async () => {
      const v = await open({ picture: SQUARE });
      // 400 by 400 in the middle of the stage.
      const { left, top, width, height } = v.all('face-frame')[0]!.style;
      expect([left, top, width, height].map((px) => Math.round(parseFloat(px)))).toEqual([
        140, 80, 40, 80,
      ]);
      await v.draw();
      await v.type('Aunt Lena');
      await v.key('Enter');
      const box = v.server.mark.mock.calls[0]![1];
      expect([box.x, box.y, box.w, box.h].map((n) => +n.toFixed(3))).toEqual([
        0.575, 0.1, 0.15, 0.2,
      ]);
    });

    it('has none, and none is drawn, until it is seen', async () => {
      const v = await open({ picture: null });
      expect(v.names()).toHaveLength(3);
      expect(v.all('face-frame')).toEqual([]);
      await v.press(v.q('mark-person'));
      expect(v.q('face-draw')).toBeNull();
      expect(v.text(v.q('mark-person'))).toBe('Mark a person');
      expect(v.q('mark-person')!.getAttribute('aria-disabled')).toBe('true');
      await v.comes(SQUARE);
      expect(v.all('face-frame')).toHaveLength(3);
      await v.press(v.q('mark-person'));
      expect(v.q('face-draw')).not.toBeNull();
    });
  });

  describe('a change to the photo shown leaves everything in its place', () => {
    type Viewer = Awaited<ReturnType<typeof open>>;
    /** Its date is said in the language of the page. */
    const DATED = { a: { takenAt: { local: '2005-08-03T12:00:00.000', offset: null } } };
    const CHANGES: [string, (v: Viewer) => Promise<void>][] = [
      ['a star by F', (v) => v.key('f', { code: 'KeyF' })],
      ['a star by its button', (v) => v.press(v.q('viewer-favorite'))],
      ['Hide', (v) => v.press(v.q('viewer-hide'))],
      [
        'Share',
        async (v) => {
          await v.press(v.q('viewer-hide'));
          await v.press(v.q('viewer-share'));
        },
      ],
      [
        'another language',
        async (v) => {
          TestBed.inject(AppearanceService).setLang('ru');
          await v.settle();
        },
      ],
    ];
    /** Those that can be made while a name is asked for or a frame is drawn. */
    const BUTTONS = CHANGES.slice(1);

    it.each(CHANGES)('the frames, after %s', async (_, change) => {
      const v = await open({ details: DATED });
      await v.select('Grandma Valya');
      await change(v);
      expect(v.all('face-frame')).toHaveLength(3);
      expect(v.selected()).toBe('Grandma Valya');
      expect(v.q('mark-person')!.getAttribute('aria-disabled')).not.toBe('true');
      await v.press(v.q('mark-person'));
      expect(v.q('face-draw')).not.toBeNull();
    });

    it.each(BUTTONS)('a name begun, after %s', async (_, change) => {
      const v = await open({ details: DATED });
      await v.select('Who is this?');
      await v.type('Aun');
      await change(v);
      expect(v.field()!.value).toBe('Aun');
      v.field()!.focus();
      await v.key('Enter');
      expect(v.server.name).toHaveBeenCalledWith({ faceIds: ['nobody'] }, { name: 'Aun' });
    });

    it.each(BUTTONS)('a drag under way, after %s', async (_, change) => {
      const v = await open({ details: DATED });
      await v.press(v.q('mark-person'));
      await v.pointer(v.q('face-draw')!, 'pointerdown', 330, 40);
      await v.pointer(v.q('face-draw')!, 'pointermove', 360, 100);
      await change(v);
      expect(v.q('face-rubber')).not.toBeNull();
      await v.pointer(v.q('face-draw')!, 'pointerup', 390, 120);
      expect(v.names()).toHaveLength(4);
    });

    it.each(CHANGES)(
      'a preview that failed is not asked for again, after %s',
      async (_, change) => {
        const v = await open({ details: DATED, picture: null });
        v.q('viewer-photo')!.dispatchEvent(new Event('error'));
        await v.settle();
        expect(v.q('viewer-photo')).toBeNull();
        await change(v);
        expect(v.q('viewer-photo')).toBeNull();
        // The next photo is another matter.
        await v.key('ArrowRight');
        expect(v.q('viewer-photo')).not.toBeNull();
      },
    );
  });

  it('the next photo has no frames before its own picture has come, of the same size or not', async () => {
    const v = await open();
    await v.comes(null);
    await v.key('ArrowRight');
    expect(v.names()).toEqual(['Who is this?']);
    expect(v.all('face-frame')).toEqual([]);
    expect(v.q('mark-person')!.getAttribute('aria-disabled')).toBe('true');
    await v.comes({ width: 300, height: 200 });
    expect(v.all('face-frame')).toHaveLength(1);
    // Nor when paging back to one that was seen.
    await v.comes(null);
    await v.key('ArrowLeft');
    expect(v.all('face-frame')).toEqual([]);
  });

  it('says that faces are still looked for, and nothing when that failed', async () => {
    const faces = new FakeFaces();
    faces.photos['a'] = { status: 'waiting', faces: [] };
    faces.photos['b'] = { status: 'failed', faces: [] };
    const v = await open({ faces, lang: 'ru' });
    expect(v.text(v.q('photo-people'))).toContain('Лица ещё ищутся.');
    await v.key('ArrowRight');
    expect(v.text(v.q('photo-people'))).toBe('На фото Отметить человека');
  });

  it('a list that did not come can be asked for again', async () => {
    const faces = new FakeFaces();
    faces.ofPhoto.mockRejectedValueOnce({ status: 500 });
    const v = await open({ faces });
    expect(v.text(v.q('photo-people'))).toContain("Couldn't load the faces.");
    await v.press(v.q('photo-people-retry'));
    expect(v.names()).toHaveLength(3);
  });

  it.each(['en', 'ru'] as const)(
    'in a personal archive nothing speaks of family (%s)',
    async (lang) => {
      const v = await open({ personal: true, lang });
      const seen: string[] = [];
      const look = () => seen.push(v.text(v.q('info-panel'))!, v.snack() ?? '');
      for (const i of [0, 1, 2]) {
        await v.press(v.all('photo-person')[i]!);
        look();
      }
      await v.press(v.all('photo-person')[1]!);
      await v.press(v.q('photo-person-yes'));
      look();
      await v.press(v.q('photo-person-other'));
      look();
      expect(seen.join(' ')).not.toMatch(/family|private|семь|личн/i);
    },
  );

  it('templates hold no text', () => {
    for (const file of ['face-frames', 'photo-people']) {
      expect(literalText(`${UI}/${file}.html`)).toBe('');
    }
    expect(literalText(`${FEATURE}/viewer.page.html`)).toBe('');
  });
});
