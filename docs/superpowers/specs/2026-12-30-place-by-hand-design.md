# A place by hand (A11i)

**Status:** built (approved by the owner on 2026-12-30). Plan: `docs/superpowers/plans/2026-12-30-place-by-hand.md`. Items marked *(call)* are Claude's own decisions, made while writing this down.

## Why

Photos without coordinates are not on the map and are not found by the name of a place. In the owner's development archive that is 284 of 607, all with a date: 140 iPhone photos of 2018 that an old Lightroom saved without coordinates, 92 from a Nikon of the same summer, 52 from a Canon in May 2022. One at a time would take too long, so this is first of all about marking a trip quickly.

## Goals

- Give a place to one photo or to a whole selection; correct a wrong one.
- From then on such a photo is like any other: on the map, in the search, under the filters, in the export.

**Not goals:** names of one's own for places ("Dacha"); saying that a photo has no place when its file has one; writing coordinates into the original or into downloaded files; places of documents; giving places without anybody asking.

**Anti-goals:** a place given to photos nobody meant; a suggestion that shows somebody else's private photo; a request to an outside server.

## Approaches

How a place is said:

1. **A town by name, and a point on the map (picked by the owner).** A town is quicker to type; a dacha or a beach may have no name.
2. **A town only.** No map in the dialog; everything in Naples is one point.
3. **A point only.** Precise, but every trip means finding it on the map, which is coarse in development.

What a phone's photo of the same day says:

1. **A suggestion, taken by a press (picked by the owner).** On 25 May 2022 the phone took photos both in Kohila, Estonia, and in Naples.
2. **Filled in by itself.** Fewer presses, and wrong on just such days.

## What people see

**Where it begins.** In Information the row Place has **Change**; a photo without a place has the row too, with **Set place**. For a selection, **Place** is in the More menu beside Tags, on the photos page and in an album. Only those who may describe the photos get these.

```
+--------------------------------------------+
| Place, 52 photos                           |
| Taken near in time:                        |
|  [Naples, Italy · 20 min]  [Kohila … · 5 h]|
| [ Town…                                  ] |
| +----------------------------------------+ |
| |                 map       (o)          | |
| +----------------------------------------+ |
| Naples, Campania, Italy                    |
| 12 already have a place:                   |
|  (•) leave it   ( ) replace it             |
|  Remove the given place      Cancel  Save  |
+--------------------------------------------+
```

- **Town:** suggestions while one types, in English, Russian or the local name, from its beginning. Each says its region and country. The exact name comes first, then the larger town: there are five towns called Неаполь. Choosing one puts the point there and moves the map to it.
- **The map:** a press puts the point there, or moves it. Under the map is the name the photos will get, or the coordinates when nothing is near. *(call)* It opens at the photo's place, else at the first suggestion, else shows the world. *(call)*
- **Suggestions:** the places of photos of the same day, the nearest in time first, up to three different ones, each with how far in time it is. *(call: three rather than one, because of days like 25 May)* A place given by hand counts too, so marking the iPhone photos of a day helps with the Nikon's. Without any there is no such line. Pressing one only sets the point; Save does the rest.
- **A selection where some already have a place:** the dialog says how many, and leaves them as they are unless told to replace. When all have one, it only says that they will be replaced. *(call)*
- **Taking it back:** "Remove the given place" is there when any of the photos has one given by hand. Then the place from the file counts again, if there is one. *(call: for a selection too)*
- **After Save** a message says how many photos changed, with Undo, which gives every photo what it had. *(call, as with tags)*
- **In Information** a place given by hand says so under its name. *(call)*
- **On a phone** the dialog fills the screen.
- **Without the map file** the town still works, and the map's box says that the map is not installed. **Without names**, the map still works and no town is found. *(call)*
- The keyboard can do everything through the town and the suggestions; the map's point takes a pointer. *(call)*

## Rules

- **Who may:** as with the description. One's own photos, and the family's for anybody who uploads. A selection is changed whole or not at all.
- **A place belongs to a photo's record, not to its file:** the same file uploaded by somebody else keeps its own. *(call)*
- **What a place given by hand overrides:** everything the file says about the place. Coordinates of exactly 0, 0 or out of range are refused.
- **Names** come from the point, by the same rule as for photos with coordinates (nearest town within 25 km), at once. A new list of names renames these too.
- **Private:** suggestions and counts come only from photos the caller sees. Coordinates go into no log and no audit event; the event says only that the place changed.
- **Export:** the file beside each photo has the given place, marked as given by hand. The original's own coordinates stay in the original.
- The map, its circles, its panel and the timeline under `place` stay the same set of photos.

## Server

Additive to `/api/v1`:

- towns by the beginning of a name; the name of a point;
- what a selection has: how many with a place, how many by hand, and the suggestions;
- giving, replacing and taking back places for up to 500 photos in one transaction, answering with what they had, which is what Undo sends back;
- `byHand` in an asset's place.

Ranking towns needs their population, which GeoNames has and we do not keep: **after the update `pnpm places:load` has to be run once more.** Until then towns are found, only in a poorer order. Nothing is downloaded again.

## Limits

On the 50,000-item demo archive, with places given by hand to 5,000 of them: the map and the timeline within the 300 ms of A11h, towns within 100 ms. *(call)*

## How we will know it works

- **API:** rights (viewer, somebody else's private photo, another family); all or nothing; a place given by hand in the map's numbers, circles, panel, `place`, "no place", search, details and export, and gone from where the file said; taking back; Undo; suggestions never from a private photo of somebody else; the five towns in their order.
- **End to end, en and ru:** a photo without a place gets a town in the viewer, is found by it and is on the map; a selection by a point on the map; Undo.
- **In the browser** at 1440 and 375, both sizes, light and dark: one photo, a selection, with and without suggestions, long names, nothing found, no map file.

## Documents to update in the same change

`backend.md`, `frontend.md`, the glossary in `docs/design/README.md`, the roadmap, `CLAUDE.md` if a command changes, the A11h design's status of A11i, `openapi.json` and the client.
