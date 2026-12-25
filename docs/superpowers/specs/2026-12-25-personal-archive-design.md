# A personal archive (A12)

**Status:** approved 2026-12-25.

The owner asked for this and picked what happens when a second person joins. The rest was played back to them in the conversation and they raised nothing against it. Items marked *(call)* are Claude's own decisions; those marked *(new call)* were made while writing this down and approved with it.

## Why

Someone who starts an archive alone meets locks, "Show to family", "Whose" and a family name before there is a family. None of it changes anything for them yet. While they are alone, the app should look like their own archive. (This purpose is our reading; the owner did not object to it.)

## Goals

- While a family has one member, nothing about private and family is on the screen.
- When a second person joins, everything comes back by itself, and the person who was alone learns what the newcomer can and cannot see.
- Nothing is shown to a newcomer by accident because a choice was hidden.

## Non-goals

- Showing a large archive to the family quickly. After the second person joins, photos are shown by month, by album or by selection, as today. The owner knows that this is slow for thousands of photos and prefers it to showing them to nobody knows whom.
- Preparing what to show before the person has joined.
- Archives without a family behind them, a setting that turns this look on or off, creating families.
- Any change of rights on the server.

## Anti-goals

- A photo, document or album that becomes visible to someone without its owner having decided so.
- A person who is alone and cannot find where to invite somebody.
- Someone in several families who cannot get from one to another.

## Approaches

**When the second person joins**

1. **Tell, and let the person choose (picked by the owner).** A message, once: what was uploaded before is visible only to you. Slow for a big archive, but nothing opens by accident.
2. **Ask "Show everything" or "I will choose".** Fast, but one press also opens what one has forgotten about.

**How the look is chosen** *(call)*

1. **By the number of members (picked).** The web app already gets it with the session (`memberCount` in `GET /me`), so the look can never disagree with the family.
2. **A mode kept for each family.** It would have to be switched on every join and leave, and could be wrong.
3. **A setting.** One more thing to understand, for the very people this is meant to spare.

## When the look is personal

- The active family has exactly one member. A pending invitation does not end it; somebody joining does. When everyone else has left, it is personal again.
- It goes by the active family. Someone who is alone in one family and with others in another sees each as it is.
- The app reads the number again when it is opened, when its tab comes back to the front (at most once a minute) and when the Family tab opens. *(new call)* Until then an open page may keep the old look. That is harmless: whatever is made under the personal look is private.

## What people see

```
alone:     ● Swarm Keeper  Photos  Albums  Documents            [Upload] (D)
together:  ● Swarm Keeper  Photos  Albums  Documents  [Upload] S Smiths  (D)
```

### What goes while alone

| Where | Goes | Instead |
| --- | --- | --- |
| Header | The family's name | Nothing. With several families the switcher stays |
| Tiles, album cards, the list in "Add to album", an album's heading, document cards | The lock | The star keeps its corner |
| Selection, viewer, album menu, document page | Show to family, Make private | — |
| Filter | "Whose" (Mine, Private) | An address with `show=` is read as if it had none |
| New album, also from "Add to album" | Who sees it | The album is private |
| Adding photos to an album | The question about private photos | They are added and stay as they are |
| Information about a photo | "Visible to" | — |
| Information about a photo | The uploader's name, when it is you | "Uploaded" with the date. For somebody else's photo the name stays, or "Former member" |
| Document page | "Who sees it" | — |
| End of an upload, upload page | Show to family | Show, as for a run with nothing to share |
| Downloads | Two archives, mine and the family's | One, **Download archive / Скачать архив**, with everything the person sees |
| Settings, profile | "The family sees the day and month" under the birthday | No hint |
| Texts that mention the family or private items (an empty Documents page, a photo or album that is not available, the archive dialog) | The mention | The same text without it |

- **An album made while alone is private.** Today the choice stands on Family by default; hidden and left so, it would open the album to the first person to join.
- Photos that former members showed to the family stay and look like all others. *(call)*
- The sign-in page and the emails do not change: they do not know who is alone, or speak to someone who is being invited. *(new call)*

### Inviting

- The menu under the avatar gets **Invite relatives / Пригласить близких**, only while alone. It opens Settings, Family.
- That tab stays, under its name, and is the one place that speaks of a family. While alone it has the family's name with its pencil (the invitation carries it), Invite, and the invitations sent. The role, the list with only you in it and "Leave the family" are not shown. *(call)*

**If something is already shown to the family** *(new call)*. This happens to someone who used the app before this change, or whose relatives have left. Alone, they cannot see which photos these are, and a newcomer would see them at once. So while alone the invitation dialog says it before the invitation goes out:

```
 Invite to the family
 ┌───────────────────────────────────────────────┐
 │ The new person will see at once what you have  │
 │ shown before: 12 photos, 1 album.              │
 │                              [ Make private ]  │
 └───────────────────────────────────────────────┘
 Email …
```

- It counts photos and videos, documents and albums that are visible to the family. The person's own things in the trash that the family had seen get a sentence of their own: a new owner or admin would find them there, and everyone once they are restored. Nothing shown: no note.
- **Make private** changes the person's own ones, those in the trash too *(added by the owner after the final review)*, after which the note tells what is left, if anything: photos of former members, and albums that hold them, cannot be made private.
- It does not hold the invitation back.

### When a second person joins

Everything in the table comes back, and the person who was alone gets a dialog, once:

```
 Anna is now in your archive

 Photos, documents and albums with a lock 🔒 are visible only to you.
 To show some, select them and press "Show to family".

                                                      [ OK ]
```

- Once for the person, not for each device: the server remembers it until OK is pressed.
- It names everyone who has joined since, if there are several.
- It does not say "everything is visible only to you", which would be wrong for what was shown before.
- It waits while another dialog or an open photo is on the screen. *(new call)*
- If the newcomer has left before it was read, it is not shown. The next person to join brings a new one.
- Later joins bring no dialog: the family look is no news by then.
- The newcomer sees the usual family look and no dialog.

## Server

All additive to `/api/v1`. Rights, visibility rules and defaults do not change: the server keeps treating a family of one like any other. The native app can follow the same rule from the same number.

- **On joining**, by whichever way (sign-up with a password or a passkey, an existing account accepting): if the family had exactly one member, that member is marked with the moment. Two people joining at once mark them once, and both are named. A failure to mark never stops anyone from joining; Better Auth accepts an invitation in its own transaction, so there the mark may come right after.
- **`GET /me`** gives for the active family the names of those who have joined since that moment, empty when there is nothing to tell.
- **A route to say it was read** clears the caller's own mark. Repeating it changes nothing.
- **A route that counts** what the family sees (photos and videos, documents, albums), for whoever may invite.
- **A route that makes the caller's own shown items private**, all in one transaction, with the same audit events and the same rules as doing it one by one: an album with other people's photos stays as it is. It works only while the caller is alone in the family, so that it can never take photos away from relatives; otherwise it is refused.

## Web app

- One answer to "is this a personal archive" in `web-core`, next to the session; every place in the table asks it. Components in `ui` layers get it as an input or simply get no lock to draw, as they do now.
- What is hidden is not in the page at all, so the keyboard and screen readers do not meet it.
- The look changes without a reload, and nothing on the screen is lost: the place in the timeline, a selection, an open photo.
- If "Whose" was on when the look became personal, that condition goes and the others stay.
- Both size modes, both themes, English and Russian.

## How we will know it works

- **API:** each way of joining marks the one who was alone, and nobody when there were two; two at once; the names; reading it twice; somebody who joined and left; the counts; making private skips others' photos and albums with them, writes the audit events, and is refused once there are two members; another family's data stays out.
- **Unit:** every row of the table, alone and together; a new album is private while alone; `show=` in the address; the header with one and with two families; the change of look in place.
- **End to end, en and ru:** a new owner alone uploads, makes an album and finds nothing about private or family on any page; invites from the avatar's menu; a relative joins and sees no photo and no album of theirs; the owner gets the dialog once, also after a reload, sees the locks and shows one photo, and the relative sees it. A second scenario with something shown before.
- **In the browser** at 1440 and 375, light and dark, compact and large, en and ru: the header, tiles, the panel, the viewer, the information, an album, a document, Downloads, the Family tab, the invitation dialog with and without the note, the dialog about the newcomer.

## Documents to update in the same change

- `docs/architecture/backend.md` (the mark, the routes), `docs/architecture/frontend.md` (the personal look and where it is decided).
- `docs/design/README.md` (glossary), `docs/design/components/FamilySwitcher/README.md`, `PhotoTile`, and the README of any other component in the table that has one.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A12 settled.
- `openapi.json` and the API client, regenerated.

## Left to the builder

Names of routes, columns and components, the exact wording, where the mark is kept, and the order of the work.
