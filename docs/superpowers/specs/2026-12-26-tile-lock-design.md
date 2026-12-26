# Photo tiles: the lock works like the star

**Status:** approved 2026-12-26. A small change; items marked *(call)* are Claude's own decisions.

## Why

On a tile the lock and the star look alike but behave differently: the star can be pressed, and an outlined one shows under the mouse; the lock is only a mark. The owner finds that illogical.

## What people see

One rule for both: a filled mark shows the state and is always there, an outlined one shows under the mouse, and a press switches it.

```
 family        under the mouse   private       private, under the mouse
┌─────────┐   ┌─────────┐       ┌─────────┐   ┌─────────┐
│         │   │ ○   🔓 ☆ │       │       🔒 │   │ ○   🔒 ☆ │
└─────────┘   └─────────┘       └─────────┘   └─────────┘
```

- Pressing the lock changes who sees the photo, without opening it. The message and Undo are those of the selection's Show to family and Make private: a miss next to the star can be taken back.
- Only on photos whose visibility the person may change (their own). Someone else's family photo has no lock.
- On a touch screen and while selecting both are only marks. In the trash the lock is only a mark. A personal archive has no lock.
- The same on the timeline and in an album.
- No key for the lock, unlike F for the star: a private photo would be too easy to show by accident. The keyboard goes through a selection.
- The lock changes when the server has answered, not before: it must not claim that a photo is private while it is not. A second press meanwhile does nothing. *(call)*
- Both buttons carry a native `title` with what they do. *(call)*

## Approaches

1. **The lock can be pressed (picked by the owner).** One rule; a miss may show a photo to the family, hence Undo.
2. **The lock stays a mark and stops looking like a button.** Nothing by accident, but no quick switch either.

## Not changed

The server, album and document cards, the viewer, the selection's actions.
