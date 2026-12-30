# Viewer: zoom

**Status:** approach and behavior approved 2026-12-30. Items marked *(call)* are Claude's own decisions, made while writing this down.

## Why

A photo in the viewer is only shown whole. To make out a face, a sign or the writing on an old scan, one has to download it. The roadmap deferred zoom in A4.

The viewer shows `preview_1440`, while a typical original is about 4000 px on its longest side: enlarging the preview alone would only show a blur.

## Goals

- Look at any part of a photo closely, with a mouse, a trackpad, a keyboard or fingers.
- See the detail the original has, where the browser can show it.

**Not goals:** zoom for videos and documents; a sharper picture of HEIC outside Safari and of RAW; a slideshow; turning or cropping; remembering the zoom.

## Approaches

1. **The original, once zooming begins (picked by the owner).** Takes no room on the server and changes nothing there. HEIC outside Safari and RAW are enlarged from the preview only.
2. **The same, and a large derivative for HEIC and RAW.** Sharp everywhere, for a migration, another pass over the archive and room on the NAS.
3. **A large derivative for every photo.** One way for all, and the most room and work for the NAS's small CPU.

## What people see

| | Zoom | Move | Back to the whole photo |
| --- | --- | --- | --- |
| Mouse, trackpad | wheel or pinch, towards the pointer; double click | drag | double click |
| Keyboard | `+` / `-` | – | `0`, `Esc` |
| Bar (wide screens) | Zoom in, Zoom out | | Zoom out to the end |
| Fingers | pinch; double tap | drag | double tap, pinch |

- **Whole and 100%.** A double click or tap goes to 100% at that point: one pixel of the original on one pixel of the screen. Zoomed in at all, it goes back to the whole photo.
- **Limits.** From the whole photo to 200%. A small photo already fills the screen at more than that, so a double click enlarges at least 1.5 times and the limit is at least 3 times the whole photo. *(call)*
- **Edges.** The photo cannot be dragged off the screen: a side larger than the stage always covers it, a smaller one stays centered.
- **Paging.** A swipe pages only while the photo is whole; zoomed in, it drags. The arrows, on the screen and on the keyboard, always page. The next photo opens whole.
- **Esc** first leaves what is being named or marked, as now, then goes back to the whole photo, then closes the viewer.
- **Opening Information or resizing the window** keeps the zoom and what is in the middle. *(call)*
- **No animation:** the frames of faces must stay on the faces. *(call)*
- **On a phone** (under 37.5em) the bar has no zoom buttons: it has no room, and a menu would close after every step. *(call)*
- **Videos** have no zoom, no buttons for it, and keep their own gestures.

## The sharp picture

- The first zoom of a photo loads `GET /api/v1/assets/:id/original` in an `<img>`; looking at whole photos loads nothing new. The preview is enlarged at once, and the original takes its place when it is decoded, in the same position.
- It is asked for when the type is JPEG, PNG, WebP, GIF or AVIF. HEIC and HEIF are tried too; after the first failure they are not asked for again until the page is reloaded. *(call)* RAW and everything else stays with the preview.
- If it does not load, the preview stays, without a message. Nothing says that it is loading. *(call)*
- 100% and the limit are counted in the original's pixels when it can be shown, else in the preview's.

## Faces

- Frames and names move and grow with the photo; a frame wholly outside the stage is not shown.
- A person can be marked on a zoomed photo. While marking, a drag draws and the wheel still zooms; fingers zoom before marking begins.
- Choosing somebody in Information whose face is out of sight moves the photo to them, with the same zoom. *(call)*

## How it is built

- The state is a scale relative to the whole photo and the point of the photo that is in the middle, in fractions. Everything else follows from it, the stage's size and the picture's, in pure functions beside `face-geometry.ts`.
- One place on the stage is worked out for the picture, and both the media view and the face frames use it.
- The server, the API and the database do not change.

## Tests

- Unit: the geometry (towards a point, edges, limits, small photos, resizing); which types ask for the original, and falling back; the keys and the order of `Esc`; paging against dragging; frames on a zoomed photo.
- Playwright, en and ru: wheel, double click, buttons, drag, the original replacing the preview, paging back to whole. A pinch in Chromium's touch emulation.
- By eye at 1440 and 375 px, with Information open and closed. Safari and a real phone are for the owner to try: Playwright here runs Chromium only.

## Documents to update in the same change

`docs/architecture/frontend.md` ("no zoom" in the viewer), `docs/design/README.md` (glossary: Zoom in / Приблизить, Zoom out / Отдалить), the roadmap (A4's deferred list).
