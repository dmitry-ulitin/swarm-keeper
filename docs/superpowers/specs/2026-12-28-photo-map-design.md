# A map of photos, and the names of places (A11h)

**Status:** built (approved by the owner on 2026-12-28). Plan: `docs/superpowers/plans/2026-12-28-photo-map.md`.

The owner picked where the map comes from and how a place opens, and confirmed the behavior described to them. Items marked *(call)* are Claude's own decisions made while writing this down.

## Why

Phones write down where a photo was taken, and the archive already keeps it, but shows it nowhere: it only goes into the archive export. The owner's new photos nearly all come from a phone, so nearly all have a place. In the owner's words: a map is needed; names, and a search by them, would be good; giving a place by hand is rare.

In the owner's development archive 323 of 607 photos and videos have coordinates: every one from a phone, except 140 iPhone photos of 2018 that an old Lightroom saved without them; none of the 144 from cameras.

## Goals

- See on a map where the photos were taken, and open the photos of a place from there.
- Read the name of a photo's place, and find photos by it.
- It works for the photos already in the archive, without uploading them again.
- The search and the filter of the photos page hold on the map too.

## Non-goals

- Giving a photo a place by hand, or correcting one: the next step (A11i), built since: `docs/superpowers/specs/2026-12-30-place-by-hand-design.md`.
- A map inside an album, the trash or Documents.
- Names of one's own for places ("Dacha"): tags and albums do that.
- Streets, sights and city districts as names; routes and tracks; satellite pictures.
- Guessing the place of a camera's photo from a phone's photo of the same day. It would suit A11i.
- Selecting photos in the map's panel; the timeline does that, one press away. *(call)*
- Place names in the archive export. The coordinates are in it already. *(call)*

## Anti-goals

- **A request to somebody else's server.** Neither a coordinate, nor which part of the map one looks at, leaves the family's server: map, fonts, icons and names are all served from it.
- Somebody else's private photo showing through a circle, a count, a name, a search, or how far the map is zoomed out.
- A number on a circle that does not agree with the photos it opens.
- A slower photos page for those who do not open the map.

## Approaches

**Where the map comes from**

1. **The map of the world on our own server (picked by the owner).** One file, fetched once and served by us. Nobody outside learns which places are looked at, and it works without the internet. It takes disk space, and is renewed by hand, about once a year.
2. **A public map service** (OpenFreeMap). Simpler, no disk, detail down to houses; but it sees the address of the person and the places they zoom into, which are where the photos are. No guarantees either.
3. **Our own map, with details from the internet if switched on.** Two maps instead of one, and with details on, the drawback of the second.

**How the photos of a place open** (mockups were shown)

1. **A panel beside the map (picked by the owner).** The map stays, and the next circle is one press away.
2. **Going to the timeline.** The simplest, but the map is gone each time. The panel's "Show in timeline" does it when wanted.
3. **A list of all that is on the visible part of the map.** Good for wandering, but it always takes part of the screen.

## What people see

```
[Years|Months|All photos|Map]              [🔍 …  ]  [Filter]
+--------------------------------------+--------------------+
| +                                    | Varenna          × |
| −            (48)                    | Lombardy, Italy    |
|        ~lake~                        | 48 photos          |
|   (112)            (31)              | Zoom in  Show in…  |
|                                      | June 2025          |
| No place: 284 photos  © OpenStreetMap| [▇▇][▇▇▇][▇▇]      |
+--------------------------------------+--------------------+
```

**The map** is the fourth view of the photos page, after Years, Months and All photos, at an address of its own. It fills the window under the heading. Everybody has it, viewers too.

- The switch is hidden today while the archive has a single month. It now also shows when anything has a place. *(call)*
- **On first opening** all the places of what is shown fit the window. The address holds the position and the open circle, so a reload, a link and Back return there. *(call)*
- **A changed search** moves the map to what was found; **a changed filter** keeps the position, as in the timeline. *(call)*
- It is moved and zoomed by mouse, touch, buttons and keyboard, and follows the light and dark themes. It cannot be turned or tilted. *(call)*

**Circles.** Photos and videos near each other are one circle: the preview of one of them and their number. The closer the map, the smaller the groups. The preview is the newest one's. *(call)* Photos taken at the very same point stay one circle at any zoom.

**Pressing a circle** always opens the panel, also when it stands for a whole country.

- The panel is on the right, and a sheet from below on a phone, with the map still in sight above it. The pressed circle is marked. Pressing another one changes the panel; ×, Esc or pressing the empty map closes it.
- **The title** is the narrowest name the photos share: the town ("Varenna", with "Lombardy, Italy" under it), else the region, else the country, with the towns that have the most photos under it ("Como, Varenna, Lecco and 1 more place"). Without a shared name it is "Several places", and "No name" when none has a name. *(call)*
- **Zoom in** brings the map to where the circle's photos fill it; it is not there when they are all at one point.
- **Show in timeline** opens All photos with only these photos, and "Place: Varenna ×" among the conditions under the heading. The search and the filter that were on stay on. It is an ordinary condition: it is in the address, goes with Years, Months, the viewer's arrows, selecting and downloading, and is taken off like the others. Back returns to the map.
- **The photos** are listed by month, newest first, and load as one scrolls. One opens in the viewer over the map; its arrows go through the panel's photos, and closing it returns to the panel as it was.

**When the map changes under an open panel** *(call)*

- Zooming and moving leave the panel as it is, with the same photos. When its circle splits or merges with others, every circle that holds any of its photos is marked. So "Zoom in" keeps the panel open over the smaller circles.
- A changed search or filter narrows the panel to what still fits; the panel closes when nothing does.
- So the open place in the address does not depend on how far the map is zoomed.

**The place as a condition and the map** *(call)*

- There is one place at a time: "Show in timeline" from another circle replaces it.
- On the map, the place is the open panel and not a condition. Going to Map from a timeline narrowed to Varenna shows everything else too, with the map at Varenna and its panel open. Going on to another view with the switch, and not with "Show in timeline", leaves the place behind.
- "No place" is dropped on the way to the map, which would be empty under it. Choosing a place drops it too.

**No place.** A note on the map says how many of the photos and videos shown have none: "No place: 284 photos". Pressing it opens them in the timeline, under the condition "No place". The note is not there when all have one.

**In Information** of a photo or video, a row Place: "Varenna, Lombardy, Italy" and **Show on map**, which opens the map there with its circle open. That link leaves the search and the filter behind, so that the photo is surely on the map. *(call)* Coordinates without a name are shown as numbers, with the same link. *(call)* Without coordinates there is no row.

**Nothing to show.** With no places at all: "The map is empty so far", and that phones record the place when the camera is allowed to use the location. When the search or the filter leaves nothing: the same message as in the timeline, with the same button that clears them. When the server has no map file, or the browser cannot draw the map, circles cannot be placed on anything: a message says so, and the other views work. A failed read offers Retry. *(call)*

**Personal archive (A12):** nothing here speaks of private and family.

## Names of places

- From GeoNames (CC BY 4.0), kept on our server: the nearest town or village of 500 people or more, its region and its country. **City districts are left out,** or a photo of Rome would say "Trastevere" and not Rome. *(call)*
- Farther than 25 km from any there is no town. The region and the country are still named when all the towns within 100 km agree on them, each on its own; otherwise, and far out at sea, there is no name. Better no name than a wrong one. *(call)* Borders of countries as a second set of data were weighed and left out: of the owner's 323 photos with a place one is farther than 25 km from a town, and 290 are within 5 km.
- In the language of the interface. Russian names exist for every country, two thirds of the regions and a third of the towns (half of those over 5,000 people). Where there is none, the local name is shown; the owner knows that small places may stay in Latin letters.
- **Search:** the names of the town, region and country, in English and Russian whatever the interface language, and the local name, join what a word is looked for in. A word is found in its other forms ("Италии") and by its beginning, as in descriptions. *(call)* It works together with the rest: "grandma Varenna". On all four views. The hint in the field names places too.
- The nearest town is sometimes not the one the photo was taken in, on the edge of a large city for instance. Accepted.
- A photo gets its name in the background after its metadata is read, and never waits for it to be shown. The photos already there get theirs without anybody asking; so does everything after the names are renewed.
- Coordinates of exactly 0, 0 or out of range are no place: broken files have them. *(call)*

## The map file

- Vector tiles of the whole world from Protomaps' build of OpenStreetMap, in one PMTiles file. Measured on the build of 2026-12-28:

| Zoom levels | Size | |
| --- | --- | --- |
| 0–6 | 45 MB | development (the owner) |
| 0–10 | 3.8 GB | |
| **0–12** | **18 GB** | **the real archive (the owner): districts and main streets** |
| 0–13 | 36 GB | |
| 0–15 | 141 GB | all of it, down to houses |

- One can zoom in further than the file goes: lines get larger, no new detail comes. Circles go on splitting. With the rough file of development the map is coarse close up; that is expected.
- **One command fetches it,** given the detail; the development one by default. It is fetched while setting up, never at run time, like the face models. The names have a command too, or share this one.
- The file is not committed, not in an image, and not in backups: it can be fetched again. A newer one replaces it without the archive's data being touched.
- It is served by our server from the same origin, in parts (byte ranges), to signed-in people only. *(call)*
- Neither tests nor CI download the world: they use a tiny file. *(call)*
- Names on the map are in the language of the interface where OpenStreetMap has them, with fonts that have Cyrillic.
- **Credits are required** and always in sight on the map: © OpenStreetMap; Protomaps and GeoNames are named there or one press away.

## What stays private

- Circles, numbers, previews, names, the starting position and the count without a place come from what the caller sees on the photos page, through the same `visibleAssets` and the same filter. The search by place finds nothing in somebody else's private photo.
- Whoever sees a photo sees its place. That is no more than they have today: the original they may download has the coordinates in it.
- Coordinates never go into a log or an audit event. The map's own address has a position in it, so it must not be logged by us either.

## Server

Additive to `/api/v1`, all with `asset:read`, reading what the caller sees through the filter the timeline's requests share:

- a request for the circles of a part of the map at a zoom, with the count of what has no place, and what is needed to fit everything on first opening;
- two more conditions of the shared filter, a place on the map and "no place", taken by the timeline, summary, covers and neighbours as the others are; a bad value is `400 INVALID_REQUEST { field }`;
- the place in an asset's details: coordinates and names;
- the map file and what is needed to draw it.

**A circle, its panel and "Show in timeline" must be the same set of photos.** So a circle has to be something the server can be asked for again exactly, which the condition carries in the address. New photos may join it later.

The two sets of data have no `family_id` and are the same for all families, so they follow the rule for non-archive tables if they are kept in PostgreSQL. Which place a photo has is the family's data.

## Limits

On the 50,000-item demo archive, locally, with most items given places around the world *(call)*: circles for any part of the map at any zoom within 300 ms, also with a search and a filter on; the timeline's requests no slower than now without the new conditions, and within 300 ms with them. The map's code loads only when the map is opened, and is not in the app shell the service worker caches.

## How we will know it works

- **API:** somebody else's private photo in none of: circles, numbers, previews, names, the starting position, the count without a place, the search; another family; a document that was once a photo; the trash; circles that add up to the summary's counts at several zooms; a circle's number equal to the photos under its condition; the 180° meridian; many photos at one point; 0, 0; every other condition together with the new ones; the map file only for signed-in people, and its byte ranges.
- **Names:** a town, a district giving its city, far from towns, at sea, near a border; both languages; a missing Russian name; photos from before this step.
- **Unit:** the address and Back, the title of a panel, the sheet, a search that moves the map and a filter that does not, answers out of order.
- **End to end, en and ru:** upload a photo with coordinates, see its circle, open it, page through, show it in the timeline and take the condition off, find it by the name of its place, go from Information to the map. **And that the page asks no other server for anything.**
- **In the browser** at 1440 and 375, light and dark, compact and large: the world, a town, the panel and the sheet, long names, empty, nothing found, no map file, with a filter on.

## Documents to update in the same change

- `docs/architecture/backend.md`: the requests, conditions, names, the map file. `frontend.md`: the view and the condition. `i18n.md`: names of places come from data, not from translation files.
- `docs/design/README.md`: Map (Карта), Place (Место), No place (Без места) in the glossary; how circles look.
- The roadmap: A11h, and A11i for a place by hand.
- `docs/superpowers/specs/2026-12-15-nas-deployment-design.md`: the map's folder on the NAS, its 18 GB, and that backups leave it out.
- `CLAUDE.md`: the commands, and the invariant that the map asks no outside server.
- `openapi.json` and the API client, regenerated.

## Left to the builder

The libraries (MapLibre GL with PMTiles is the obvious pair); how photos are grouped into circles, as long as a circle can be asked for again exactly; the parameters' names and shapes; where the names are kept, how the nearest is found and how old photos are caught up with; how and from where the map file is served; the look of the map within the design tokens; breakpoints; names of files, components and commands; how the demo archive gets its places.
