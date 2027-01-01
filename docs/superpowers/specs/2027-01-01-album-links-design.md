# Albums for friends by a link (A16)

**Status:** built (approved by the owner on January 1, 2027). Plan: `docs/superpowers/plans/2027-01-01-album-links.md`. Items marked *(call)* are Claude's own decisions, made while designing; the rest the owner decided or agreed to on January 1, 2027.

## Why

The owner wants to show albums to friends who have no account. Today the nearest thing is the viewer role, which needs an account and shows everything the family shares. The likely use *(our reading, not contradicted)*: trips and celebrations, shown straight from the archive instead of being uploaded to somebody else's service.

## Goals

- A friend opens a link in a browser and sees one album: no sign-in, no account, nothing else of the archive.
- The friend downloads the whole album or a single photo or video, in original quality.
- Whoever may open an album can replace its link or close it at any time.
- The family always sees which of its albums are open to outsiders.

**Not goals:** several links per album or a link per friend; an expiry date; a password; settings of the cover (the owner may want them later); uploads, comments or favorites by friends; documents; links to a single photo or to a selection; counting visits; access to the archive from the internet, which is step A5b (the second half of roadmap step A5, split in `2026-12-15-nas-deployment-design.md`).

**Anti-goals:** a relative's photo that leaves the family without the mark telling so; a guest request that reaches anything outside its album; a closed link that still opens the album; a friend's repeated clicks that keep a small home server busy.

## Approaches

1. **A page of its own for guests (picked by the owner).** A separate page and a separate, narrow set of read routes that find one album by the secret in the link. The existing pages and access checks stay as they are, and a mistake there can expose one album at most. Costs a new page and new routes.
2. **A temporary guest inside the archive.** The link signs the friend in as a guest, who sees the ordinary album page without its buttons. Few new screens, but the whole API rests on "only members are inside": every route, present and future, would have to remember guests. Dropped.
3. **A static copy of the album.** New photos would not appear at once and removed ones would stay. Dropped.

## Who may open an album

- **A family album:** its author, the family's owner and admins. **A private album:** its author only. This is the right that renaming has today (`mayEdit`), so an author who became a viewer can no longer open or replace *(call)*.
- The same people replace and close the link, whoever of them opened it, and only they can read the link itself.
- **The author can always close the link, whatever their role** *(call)*. Nobody else sees a private album, so otherwise an author who became a viewer would have a link that no one can close.
- **One link per album**, without an expiry date. Replacing makes a new one, and the old stops working at once.
- Everybody who sees the album sees the mark "Open by link". Someone alone in their archive (A12) sees the mark too, but no words about the family *(call)*.
- Opening, replacing and closing each write an audit event, without the secret in it *(call)*.

## What friends see

Whether something is shown is worked out on every request, from the album as it is now:

- **From a family album:** what the whole family sees in it. Photos someone kept private are left out, the caller's own included.
- **From a private album:** only the author's own photos, private and family ones. A private album can hold relatives' family photos, and the family would not see the mark on it, so those are left out.
- Something added to the album appears at once. Something taken out, moved to the trash or made private disappears at once; a relative who does not want a photo shown makes it private.
- **Shown:** the album's title, cover, number of items and range of dates; each photo and video with the date it was taken. **Never shown, on the page or in an answer to it:** the family's name, people's names, who uploaded what, tags, descriptions, places, faces, file names (a downloaded file does carry its name), anything that tells how many items were left out.
- The cover is the album's chosen one if friends may see it, else the first item added that they may see.

### What happens to the link

| Event | The link |
| --- | --- |
| Closed, replaced, or the album is deleted | Stops working at once |
| The author leaves the family, a family album | Keeps working until an admin or the owner closes it |
| The author leaves the family, a private album | Is closed; coming back does not open it again *(call)* |
| The author becomes a viewer | Keeps working; the author can still close it *(call)* |
| A private album becomes a family one | Keeps working; what is shown follows the rules above *(call)* |
| A family album becomes private, by itself or with everything else while its author is alone in the archive | Is closed, and the author is told *(changed on January 1, 2027 after the final review: it used to keep working, and by the rule of a private album friends would at once have seen the author's private photos, which the dialog had just said they do not see)* |
| The album becomes empty | Opens a page saying that there are no photos yet *(call)* |

**The limit the owner knows about:** the archive hands out files through direct addresses that live up to an hour for a picture, a download or a ZIP, and up to six hours for a video. An address already given keeps working that long after the link is closed. What a friend saved cannot be taken back.

## The screens

### The friends' page

```
┌───────────────────────────────────────────────┐
│                (album cover)                  │
│  Baikal, summer 2026                          │
│  48 photos and videos · July 3–9, 2026        │
│                            [⤓ Download album] │
├──────────┬─────┬─────────┬────────────────────┤
│  photo   │     │  ▶ 0:24 │                    │
```

- The cover runs across the top with the title, the number of items, the dates and **Download album** on it; the justified rows of photos follow, oldest first as in the album. No header, menu, sign-in button or family name.
- On a phone the same, with the button under the title. A long title wraps; the text stays readable on a light cover.
- A photo opens in a dark full-screen viewer: close, the date taken, **Download** (an icon on a phone), the previous and next one by arrows, keys and swipes. Photos can be enlarged as in the archive, up to the original's own pixels *(added on January 1, 2027, at the owner's word)*. Videos play in 720p. Back closes the viewer.
- No date taken: the viewer shows none, and the range of dates leaves the item out *(call)*.
- The interface speaks the browser's language, en or ru, and follows the light or dark theme *(call)*.
- A link that never existed, was closed or was replaced gives one and the same page: "This album is not available. The link no longer works. Ask whoever sent it for a new one."
- Search engines are told not to index the page. In a chat the link's preview names the archive, never the album or its cover *(call)*.

### Opening and managing

The album's menu has **Show to friends** («Показать друзьям») for those who may.

- **Before:** a dialog says that anybody with the link can view and download the originals of this album without signing in, also of what is added later; that the originals keep the coordinates of where they were taken; and, for a family album, that the family will see the mark. Buttons: Cancel, Open by link.
- **After:** the link with **Copy**; how many items friends do not see and why (private ones in a family album, relatives' ones in a private album, with the advice to make the album a family one); who opened it and when; **Replace link** and **Close access**. Replace asks first, because friends lose the old link. The number of hidden items covers only what the person looking may know of: an admin is never told that somebody else has private photos in the album *(call)*.
- **The mark:** "Open by link" beside the count on the album's page, and an icon with that name for screen readers on its card in the list.

## Downloads

- **The owner decided that friends get originals as they are**, with coordinates and camera data. The dialog says so before opening.
- The file is the one the archive shows, at full size: a photo somebody turned comes turned, everything else as it was uploaded (`asset.blob_id`, as `GET /assets/:id/file`). The same in the ZIP, where members' own "originals" export takes the uploaded file instead. HEIC stays HEIC unless it was turned: a turned copy is a PNG if the source was one, else a high-quality JPEG, with the coordinates kept.
- **Download album** gives one ZIP named after the album. It is made on the first request and shared: the first friend waits and sees "30 of 48", the others get the same file at once.
- The ZIP belongs to the set of files it was made from. When the set changes (added, removed, hidden, turned), the old ZIP is not handed out to anyone who asks after that; their request makes a new one.
- **A change while the ZIP is being made** *(call)*. Only additions: it is finished and given to those already waiting, without the new items, so an album still being filled does not make them wait forever. Anything removed, hidden or turned: the work stops and starts again, and that ZIP is never handed out.
- However many friends press the button, one album has at most one ZIP being made *(call)*. Cancel closes the friend's dialog and does not stop the work, as others may be waiting *(call)*.
- It is kept 7 days like other ZIPs, and deleted when the link is closed or replaced *(call)*.
- The limits are those of members' downloads: 5000 files and 50 GiB. A larger album says so and offers photos one by one. A ZIP that failed offers to try again.
- These ZIPs are in nobody's Downloads and do not count toward anybody's limit of three *(call)*.

## Constraints

- **Separate guest routes.** They are the only new ones marked `@AllowAnonymous()`, take nothing but the secret and the id of an item, only read (asking for the ZIP aside), and check both on every request: the link is open, and the item is one friends see. An unknown secret and an item outside the album get the same 404. Being signed in changes nothing on them.
- **The secret** is random, at least 128 bits, in the address of the page. It never goes into logs or audit events, and pages and redirects carry `Referrer-Policy: no-referrer`, so it does not leak to the storage host. It is stored so that it can be shown again for copying *(call)*.
- **Finding the family.** A guest request has no family until the secret is looked up, and outside `FamilyDb.run` an archive table shows no rows. The lookup by exact secret needs a way of its own that cannot list links. A `security definer` function owned by the schema owner is not enough by itself: RLS is forced, so it filters an owner that is not a superuser. After the lookup all work runs in `FamilyDb.run` for the album's family, as usual.
- **No person behind the request.** Existing reads decide by `ctx.userId`. What friends see needs a rule of its own, in one place, used by the page, the pictures, the cover, the counts and the ZIP. Running guest requests as the album's author is not allowed: it would show the author's private photos in a family album.
- **The ZIP job** runs for a link, not a member, and checks again when it builds that the link is open and the items are still shown.
- Pictures go through stable addresses answering a 302 to a presigned URL, as everywhere. There are no public links to the bucket.
- A cached answer must not outlive a closed link by more than the limit above, and the list of the album is not cached.
- Changes of the API are additive; `openapi.json` and the client are regenerated. Tokens, Transloco, en and ru, and large mode as everywhere.
- **The internet.** On the NAS the archive is at first reachable from the home network only, so links work for friends only after A5b. All of this can be built and tested before that. A5b's rate limit in the proxy must cover the guest routes as well; its log must not keep the secret.

## Documents to change along with the code

- `CLAUDE.md`: "Private assets are visible only to their owner" gains its one exception, a private album its author opened; the rule about guest routes joins the invariants.
- `authentication.md`: guest access and the row in the matrix of rights. `backend.md`: the table, routes, ZIP and rules. `frontend.md`: the route and the page. `docs/design/README.md`: the glossary ("Show to friends", "Open by link"). The roadmap: step A16, and a line in step A5, for its second half (A5b), about the rate limit and the log.

## Tests that must exist

- What friends see of a family and of a private album holding every mix of own and relatives', private and family, trashed and live items; the same for the cover, the count, the pictures, single downloads and the ZIP.
- An item of another album, another family, or a document is a 404 with a valid secret; so is everything after closing, replacing, deleting the album, or the author of a private album leaving.
- Who may open, replace, close and read the link, by role; another family's album. An author who became a viewer closes the link and cannot open it again.
- Hidden items of others are not disclosed to an admin; guest answers hold none of the fields listed as never shown.
- A changed album never gives the old ZIP to a new request; two requests at once make one ZIP; an addition during the work lets it finish, a removal starts it again.
- End to end, en and ru: the owner opens an album, a browser without a session views, pages and downloads it, the owner closes it, and the page says it is not available. Screenshots at 1440 and 375 px.

## Left to the builder

The tables and the shape of the lookup; the names and number of routes; whether the ZIP reuses `export` or has a table of its own; how waiting for it is shown (polling as for downloads is fine); which parts of the tiles and the viewer move from the gallery to `web-ui`, since features cannot import each other; the height and cropping of the cover; the address of the page.

## Size

A project: the guest routes and page, the shared ZIP, the dialog and the mark.
