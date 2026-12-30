# Viewer Zoom Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A photo in the viewer can be enlarged and moved with a mouse, a trackpad, the keyboard or fingers, and shows the original's detail when enlarged.

**Architecture:** The state is a `Zoom` (scale over the whole photo, and the point of the photo in the middle of the stage). Pure functions turn it into a place on the stage, which `MediaView` and `FaceFrames` both use. A directive on the stage turns raw input into intents (zoom, move, toggle, swipe); a service provided by the page, `PhotoZoom`, holds the state and applies them.

**Tech Stack:** Angular 22 signals, Material, Transloco; Vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-viewer-zoom-design.md`

## Global Constraints

- The server, the API and the database do not change. The original is `GET /api/v1/assets/:id/original` in an `<img>`.
- Double click or tap: 100% (one original pixel per screen pixel), at least 1.5 times the whole photo. Limit: 200%, at least 3 times the whole photo.
- The original is asked for on the first zoom, never before. Types: `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`; `image/heic` and `image/heif` until one fails, then not again until a reload. Nothing else.
- A failed original leaves the preview, with no message. No animation.
- A swipe pages only while the photo is whole. Arrows always page. The next photo opens whole.
- Videos: no zoom, no buttons, their gestures as before.
- Zoom buttons only from 37.5em up. Texts: Zoom in / Приблизить, Zoom out / Отдалить.
- Tokens only; both size modes; no `::ng-deep`, `!important`, `.mat-mdc-*`. Geometry in px comes from bindings, not from SCSS.
- Layers (Sheriff): a feature's `ui` imports neither `web-core`, `data-access` nor the API client.
- Run e2e with `env -u PORT -u HOST`. Commits: Conventional Commits with the session's attribution lines.

`gallery/` is `libs/web/features/gallery/src/`. One web spec, from `apps/web`: `pnpm exec ng test --watch=false --include=../../../libs/web/<path>.spec.ts`; a component spec needs a second `--include` of any other component spec.

## Review Focus

- Safari on a Mac sends a trackpad pinch as `gesturechange`, not as a wheel: it must zoom the photo, not the page. → Task 2.
- A drag that begins on a face's frame, or ends over one, must not select the face. → Task 2.
- Paging while the original is still loading: the late original must not appear on the next photo. → Task 3.
- `Ctrl`/`Cmd` with `+`, `-`, `0` stays the browser's own zoom. → Task 4.
- A fast double click on the on-screen arrow pages twice and zooms nothing. → Task 2.

---

### Task 1: The geometry

**Files:**
- Create: `gallery/ui/zoom-geometry.ts`
- Test: `gallery/ui/zoom-geometry.spec.ts`

**Interfaces:**
- Consumes: `Point`, `Size`, `Place`, `Fractions`, `fitPicture`, `placeOf` from `./face-geometry`.
- Produces:

```ts
/** `scale` over the whole photo; `x`, `y`: the point of the photo in the middle of the stage, in fractions. */
export interface Zoom { scale: number; x: number; y: number }
export interface ZoomRange { full: number; max: number }
export const WHOLE: Zoom; // { scale: 1, x: 0.5, y: 0.5 }
export function rangeOf(stage: Size, picture: Size, source: Size, density: number): ZoomRange;
export function placeAt(stage: Size, picture: Size, zoom: Zoom): Place;
export function zoomAt(stage: Size, picture: Size, zoom: Zoom, scale: number, at: Point, range: ZoomRange): Zoom;
export function moveBy(stage: Size, picture: Size, zoom: Zoom, by: Point): Zoom;
export function bringIn(stage: Size, picture: Size, zoom: Zoom, face: Fractions): Zoom;
export function outside(place: Place, stage: Size): boolean; // no part of it is on the stage
```

- [ ] **Step 1: Write the failing tests.** `stage = { width: 1000, height: 600 }`, `picture = { width: 3000, height: 2000 }`; compare rounded.

```ts
// rangeOf: by the longer side of the source over the longer side of the fitted picture, over density
it('100% is a pixel of the original on a pixel of the screen', () => {
  expect(rangeOf(stage, picture, picture, 1)).toEqual({ full: 3000 / 900, max: 6000 / 900 });
  expect(rangeOf(stage, picture, picture, 2).max).toBeCloseTo(6000 / 900 / 2);
});
it('a small photo is still enlarged', () => {
  expect(rangeOf(stage, picture, { width: 300, height: 200 }, 1)).toEqual({ full: 1.5, max: 3 });
});
it('whole, as object-fit puts it', () => {
  expect(placeAt(stage, picture, WHOLE)).toEqual({ left: 50, top: 0, width: 900, height: 600 });
});
it('twice, around the middle; a side larger than the stage covers it, a smaller one is centered', () => {
  expect(placeAt(stage, picture, { scale: 2, x: 0.5, y: 0.5 })).toEqual({ left: -400, top: -300, width: 1800, height: 1200 });
  expect(placeAt(stage, picture, { scale: 2, x: 0, y: 0 })).toMatchObject({ left: 0, top: 0 });
  expect(placeAt(stage, picture, { scale: 2, x: 1, y: 1 })).toMatchObject({ left: -800, top: -600 });
  expect(placeAt(stage, picture, { scale: 1.1, x: 0, y: 0.5 })).toMatchObject({ left: 5, top: -30 });
});
it('the point under the pointer stays there', () => {
  const zoom = zoomAt(stage, picture, WHOLE, 2, { x: 275, y: 150 }, range);
  expect(zoom).toEqual({ scale: 2, x: 0.375, y: 0.375 });
});
it('stays between whole and the limit', () => {
  // scale 0.2 → toEqual(WHOLE); scale 99 → scale === range.max
});
it('a drag past the edge is not owed on the way back', () => {
  const edge = moveBy(stage, picture, { scale: 2, x: 0.5, y: 0.5 }, { x: 9999, y: 0 });
  expect(placeAt(stage, picture, edge).left).toBe(0);
  expect(placeAt(stage, picture, moveBy(stage, picture, edge, { x: -10, y: 0 })).left).toBe(-10);
});
it('brings a face in only when no part of it is seen', () => {
  // zoom { scale: 4, x: .5, y: .5 }: face .9,.9,.05,.05 → its placeOf is not outside(); face .45,.45,.1,.1 → toBe(zoom), the same object
});
it('a stage without a size gives finite numbers', () => {
  // stage 0×0: every number of placeAt, zoomAt and rangeOf passes Number.isFinite
});
```

- [ ] **Step 2: Run** `zoom-geometry.spec.ts`. Expected: FAIL, no such module.
- [ ] **Step 3: Implement.** `zoomAt` and `moveBy` clamp the place first and read `x`, `y` back from it, so the state never points past an edge.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): geometry of zoom in the viewer`.

### Task 2: Gestures on the stage

**Files:**
- Create: `gallery/ui/stage-gestures.ts`; export it from `gallery/ui/index.ts`
- Test: `gallery/feature/stage-gestures.spec.ts` (component specs live in `feature`)

**Interfaces:**
- Consumes: `Point`, `Size` from `./face-geometry`.
- Produces: directive `StageGestures`, selector `[skStageGestures]`:

```ts
readonly zoomable = input(false);   // a photo that is shown; false: only swipes
readonly whole = input(true);       // a drag swipes instead of moving
readonly held = input(false);       // a face is being marked or named, or a field has focus: no swipe
readonly resized = output<Size>();                        // the content box, from ResizeObserver
readonly swiped = output<'previous' | 'next'>();
readonly moved = output<Point>();                         // px since the last one
readonly scaled = output<{ by: number; at: Point }>();    // a factor
readonly toggled = output<Point>();                       // double click or tap
```

Points are relative to the stage's content box (inside its padding), as `FaceFrames` lies.

- [ ] **Step 1: Write the failing tests** on a host with a stage, an `<a>`/`<button>` inside it and a `<video>`:
  - `a wheel zooms towards the pointer and the page stays`: `deltaY: -100` → `by === Math.exp(0.15)`, `defaultPrevented`; `deltaY: 100` → `Math.exp(-0.15)`; with `ctrlKey` (a trackpad pinch) `deltaY: -10` → `Math.exp(0.1)`; `deltaMode: 1` counts a line as 16 px.
  - `not zoomable: a wheel is left alone` (no output, not prevented).
  - `a pinch in Safari`: `gesturestart`, then `gesturechange` with `scale` 1.2 and 1.5 → factors 1.2 and 1.25, both prevented; ignored while a finger is down (iOS sends both).
  - `two fingers`: distance 100 → 150 gives `by` 1.5 at their middle, and the middle's move gives `moved`; no swipe follows, and the finger that stays drags on.
  - `a drag moves when not whole`, after 4 px, and never swipes; `whole: a swipe over a quarter of the stage's width pages` (left: next), `never while held`, and never for a mostly vertical one.
  - `a drag from a frame takes the pointer`: `setPointerCapture` is called after 4 px and not on the press, so a plain click still reaches the button and a drag's click does not.
  - `double click toggles`; `two taps within 300 ms and 30 px toggle once`, although a `dblclick` follows them; two far or slow taps do not.
  - `a double click on a button, a link or a video toggles nothing`, and a press on them begins no swipe on a video.
  - `a cancelled pointer ends its gesture`: nothing on the next move.
- [ ] **Step 2: Run.** Expected: FAIL, `StageGestures` is not exported.
- [ ] **Step 3: Implement.** Pointers in a `Map` by `pointerId`; `pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `wheel`, `dblclick`, `gesturestart`, `gesturechange` in `host`. Wheel factor `exp(-deltaY * 0.0015)`, with `ctrlKey` `exp(-deltaY * 0.01)`. While `held`, a drag that is not whole still moves (the marking layer takes its own pointers before the stage sees a drag: ignore a press whose target is in `[data-test="face-draw"]`'s layer, marked with the attribute `data-own-drag`). `touch-action` is `none` when zoomable, else `pan-y pinch-zoom`, as a host style.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): gestures on the viewer's stage`.

### Task 3: The picture and the frames at a place

**Files:**
- Modify: `gallery/ui/media-view.{ts,html,scss}`, `gallery/ui/face-frames.{ts,html}`
- Test: `gallery/feature/media-view.spec.ts` (new), `gallery/feature/face-frames.spec.ts`

**Interfaces:**
- Consumes: `Place`, `outside` (Task 1).
- Produces:
  - `MediaView`: `place = input<Place | null>(null)` (null: fitted, as now); `original = input<string | null>(null)`; `originalFailed = output<string>()` with that URL. `shown` stays the preview's size.
  - `FaceFrames`: `place = input<Place | null>(null)`; null: fitted, as now. The drawing layer carries `data-own-drag`.

- [ ] **Step 1: Write the failing tests.**
  - `without a place the photo is fitted`: no inline geometry, one image.
  - `with one, both images lie there`: `left/top/width/height` in px on `viewer-photo` and `viewer-original`.
  - `the original replaces the preview once decoded, and stays when the photo is whole again`: before `load` and `decode()` it has `visibility: hidden`; afterwards the preview has. It has `alt=""` and `aria-hidden="true"`; the preview keeps its name.
  - `an original that fails leaves the preview` and tells its URL, for an `error` and for a rejected `decode()`.
  - `a late original of the photo before is not shown`: the item changes between `load` and `decode()`.
  - `a new label or star does not load anything again`.
  - `images are not dragged by the browser`: `draggable="false"`.
  - Frames: `on a zoomed photo they lie on the faces` (place `{ left: -400, top: -300, width: 1800, height: 1200 }`, face `n` → `[-220, 0, 360, 600]`); `one wholly outside is not there`; `a frame drawn on a zoomed photo gives fractions of the photo`.
- [ ] **Step 2: Run.** Expected: the new tests FAIL, the old ones PASS.
- [ ] **Step 3: Implement.** `decode` is called as `image.decode?.()` (jsdom has none). `FaceFrames.picture` is `place() ?? fitPicture(…)`; `frames` leaves out those `outside` the stage.
- [ ] **Step 4: Run** both specs and `viewer-faces.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the viewer's photo and frames at any place`.

### Task 4: Zoom in the viewer

**Files:**
- Create: `gallery/feature/photo-zoom.ts`
- Modify: `gallery/feature/viewer.page.{ts,html,scss}`, `libs/web/ui/icons.json` (`zoom_in`, `zoom_out`; then `pnpm icons:build`), `apps/web/src/i18n/gallery/{en,ru}.json` (`viewer.zoomIn`, `viewer.zoomOut`)
- Test: `gallery/feature/photo-zoom.spec.ts`, `gallery/feature/viewer.page.spec.ts`, `gallery/feature/viewer-faces.spec.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `@Injectable() PhotoZoom`, provided by `ViewerPage`:

```ts
export interface Zoomed { id: string; mime: string; width: number | null; height: number | null }
readonly photo: WritableSignal<Zoomed | null>;   // null: a video, or nothing shown
readonly picture: WritableSignal<Size | null>;   // the preview shown
readonly stage: WritableSignal<Size>;
readonly zoomable: Signal<boolean>;
readonly whole: Signal<boolean>;
readonly atLimit: Signal<boolean>;
readonly place: Signal<Place | null>;            // null while whole
readonly original: Signal<string | null>;        // from the first zoom of this photo until the next photo
scaleBy(by: number, at?: Point): void;           // default: the middle of the stage
move(by: Point): void;
toggle(at: Point): void;
reset(): boolean;                                // false: it was whole
bringIn(face: Fractions): void;                  // nothing while whole
failed(url: string): void;
```

- [ ] **Step 1: Write the failing tests** of `PhotoZoom`:
  - `asks for the original on the first zoom only`, and `keeps it when whole again`; null again for another photo, which is whole.
  - `a star or a new description keeps the zoom` (a new `Zoomed` with the same id).
  - `which types ask`: each of the five; not `image/x-adobe-dng`, not `image/tiff`.
  - `HEIC is tried until one fails`: after `failed`, `original()` is null for this HEIC and for the next one, in a new `PhotoZoom` too; a JPEG that failed says nothing about other JPEGs.
  - `without an original the range is the preview's, and a zoom over it comes down to the limit`.
  - `a resize keeps the scale and the middle`.
  - `100% follows the screen's density` (stub `devicePixelRatio` = 2).
- [ ] **Step 2: Write the failing tests** of the page (stub `ResizeObserver` as `face-frames.spec.ts` does, and fire `load` on the preview with a `naturalWidth`):
  - `+ and = zoom in, - out, 0 shows the whole photo`, by a step of 1.5; `not with Ctrl or Cmd`, not in a field.
  - `Esc shows the whole photo first and closes second`; with a face being named it leaves the name first, then the zoom, then closes.
  - `zoomed in, a swipe moves and the arrows page; the next photo is whole`. The existing swipe test stays unchanged.
  - `the buttons`: both there for a photo, none for a video or a missing photo; Zoom out disabled when whole, Zoom in at the limit, both still focusable; names in en and ru.
  - `choosing somebody out of sight in Information moves the photo to them`, and a face in sight moves nothing.
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** Whether HEIC failed is a module-level flag in `photo-zoom.ts`, with an exported reset for the tests. `pointerDown`, `pointerUp` and `swipeStart` leave the page: `StageGestures` has them, with `held` from `faces.engaged()` or a focused field. The stage gets `overflow: hidden`. Buttons stand first in `.wide`, with `disabledInteractive`, hooks `viewer-zoom-in` and `viewer-zoom-out`.
- [ ] **Step 5: Run** the three specs, then `pnpm test`, `pnpm typecheck`, `pnpm lint`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): zoom in the viewer`.

### Task 5: In a real browser, and the documents

**Files:**
- Create: `apps/web-e2e/tests/viewer-zoom.spec.ts`
- Modify: `docs/architecture/frontend.md` (the viewer: "no zoom" becomes how it works), `docs/design/README.md` (glossary: Zoom in / Приблизить, Zoom out / Отдалить), `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md` (A4: zoom leaves Deferred, with a link to the design)

- [ ] **Step 1: Write the scenarios**, en and ru. The photo is a 3000 × 2000 JPEG drawn on a canvas in the page, unique by its text.
  - Mouse: no request to `/original` before zooming; a wheel over a corner enlarges it; `viewer-original` becomes visible with `naturalWidth` 3000 (the attachment header does not stop an `<img>`); a drag moves it; a double click shows it whole; a double click again gives a width of 3000 px; → opens the next photo whole; `Esc` twice closes.
  - Touch (375 × 740, `hasTouch`, `isMobile`; `Input.dispatchTouchEvent` as in `map.spec.ts`): a pinch enlarges and does not page; a drag moves; a double tap shows it whole; a swipe pages.
- [ ] **Step 2: Run** `env -u PORT -u HOST pnpm e2e viewer-zoom viewer faces`. Expected: PASS in both languages.
- [ ] **Step 3: Look at it** (CLAUDE.md, UI verification) at 1440 and 375 px, and at 700 px, where the bar is fullest: whole, zoomed, at the limit, with Information, with frames, a small photo, a video; both size modes. Fix and repeat until clean.
- [ ] **Step 4: Update the documents**, run `pnpm lint`, `pnpm build` and the whole `pnpm e2e`. Expected: PASS.
- [ ] **Step 5: Commit** `test(e2e): zoom in the viewer` and `docs: zoom in the viewer`.

Left for the owner to try: Safari on the Mac and a real phone.
