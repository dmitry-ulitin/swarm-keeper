# People: cards with contacts (A13)

**Status:** awaiting the owner's approval, 2026-12-26.

Items marked *(call)* are Claude's own decisions, made in the conversation without an explicit answer or while writing this down.

## Why

The archive should also keep other information that is useful to the family: the contacts of its members and of other people, and later the family tree. So anyone in the archive can have full contact information: surname, first name and patronymic, birthday, phones, emails and so on.

It comes before marking faces on photos: a face mark will point at a person, so what a person is has to be settled first.

Today a `person` is only a name, listed on a page reached from Documents. A birthday lives in `user`, where people without an account have none.

## Goals

- One list of people per family: relatives, members and others (the family doctor), with or without an account.
- A card for each: names, dates of birth and death, contacts, a note. Only the shown name is required.
- The family keeps the cards together, and every member sees everything on them, the year of birth included (the owner's decision).
- Every member has a card, linked to their account.
- The birthday leaves `user`, the profile and the API.
- People is a section of its own in the header.

## Non-goals

- **The family tree** (A14) and **faces on photos** (A15): separate steps, added to the roadmap by this one.
- Limiting who sees or edits a card or a field. The owner: this can be added later.
- Personal contacts hidden from the family.
- Merging two people (refused by the owner on 2026-12-20).
- Importing and exporting `.vcf`, and cards in the archive export. Until then an export carries only the names in its sidecars. On the roadmap. *(call)*
- A picture on the card, birthday reminders, a screen with a card's history. *(call)*
- Sex: the tree will decide whether it needs it. *(call)*

## Anti-goals

- An account linked to someone else's card because the names matched.
- A phone number lost because two relatives edited one card at once.
- Someone unable to join the family because of their card.
- Contact values left in the audit log after the card is gone.

## Approaches

**Contacts**

1. **A table with a row per contact (picked by the owner).** Searchable, and limiting single contacts later is one more column. One more table and a little more code on save.
2. **One JSON field on `person`.** The least work, no migration for a new kind. The database checks nothing, search is harder, and rights on a part of it would mean picking the JSON apart.
3. **A stored vCard.** Fully compatible with address books, but bulky, uneven with partial dates, and search and the tree would need the same data in columns anyway.

**Who edits a card**

1. **The family together, everyone sees everything (picked by the owner).** As with documents.
2. **A member's card only by that member.** More control, but grandma's card stays empty until she fills it in.
3. **As 1, with fields the member can hide.** The tree, search and export would all have to respect it.

## What a card holds

| Field | Rules |
| --- | --- |
| Shown name | Required, 1–200 characters, unique in the family in any case, as today. What the family calls the person: "Бабушка Валя". Used on documents, in pickers and later on photos |
| Surname, first name, patronymic (middle name), surname at birth | Optional, up to 100 characters each. Not unique: full namesakes differ by the shown name |
| Born | Optional, may be partial: a year, a month of a year, a full date, or a day and month without a year |
| Died | Optional: a year, a month of a year or a full date |
| Contacts | Up to 30, in the order the family put them |
| Note | Optional, up to 5000 characters, plain text |

- Dates are real, from the year 1000 to today, and death is not before birth as far as the two can be compared.
- Existing people keep their name as the shown name; nothing is split into parts automatically. *(call)*

**A contact** has a kind, a value and an optional label.

| Kind | Value | On the card |
| --- | --- | --- |
| Phone | Up to 50 characters, at least 3 digits, kept as typed | Opens a call |
| Email | An email address | Opens a letter |
| Messenger | Up to 200 characters; the label names the service | Text |
| Address | Up to 500 characters, several lines, not split into street and city | Text |
| Link | `http` or `https` only | Opens in a new tab |

- Labels: mobile, home and work are ready-made and shown in the reader's language; one's own, up to 50 characters, is shown as typed.
- The kinds and fields follow vCard, so that `.vcf` can come later without rework.

## The account and the card

- **Every member has exactly one card in each family they belong to.** A card links to at most one account.
- **Inviting.** The dialog gets an optional field "Whose card is this?" with the people who have no account in the family. When the invited person joins, that card is linked to them. An invitation can also be started from such a card (owners and admins). *(the second is a call)*
- **No card chosen:** a new one is made with the account's name. If that name is taken, it gets a number, "Валентина (2)"; it is never linked by name. The same happens if the chosen card has been deleted or taken by the time they join. *(the number is a call)*
- **This holds for every way to join:** a password, a passkey, an existing account, and the first owner made by `db:seed` or `family:*`.
- **A card that could not be made or linked keeps nobody out.** The failure is logged and repaired by itself when the member next opens the app. *(call)*
- **Correcting a link.** On a card, owners and admins choose another member's account. If the card already belongs to a member, the two swap cards, so nobody is left without one. If it was free, the member's former card stays without an account and can be deleted. *(the swap is a call)*
- **Leaving.** The card stays with the family and counts as having no account. Whoever comes back with the same account gets their card back, whatever card the new invitation names, unless it was given to somebody else meanwhile. *(call)*
- **The account's own name stays in `user`.** The members list, emails and "uploaded by" keep using it, and changing one does not change the other. *(call)*

## Who may do what

| Action | Who |
| --- | --- |
| See people and their cards | Every member, viewers included |
| Add a person, edit any card | Member and above (`asset:create`) |
| Edit one's own card | Everyone, viewers included |
| Delete a card | Owner, admin (`asset:manage`) |
| Change a card's account | Owner, admin (`member:update`) |

- A current member's card cannot be deleted. *(call)*
- Deleting a card also deletes its contacts and its links to documents. The confirmation says so.

## What people see

The layout below shows what is where; it is not a finished drawing.

### People

```
 Photos  Albums  Documents  People
 ──────────────────────────────────────────────
 People                            [+ Add person]
 [ Search: name, phone, email…              ]

 (БВ)  Бабушка Валя
       Петрова Валентина Сергеевна · 1948
 (ИП)  Иван Петров (1921)
       1921 – 1944
 (СЮ)  Сергей Юрьевич, врач
```

- By shown name. The second line has the full name and the years, when known.
- Search looks in all the names, contacts and labels: every word somewhere, in any case, `ё` as `е`. A phone is found by its digits however it is written, and `+7` and `8` are the same.
- Add person opens an empty card's form. Pickers on documents keep adding a person by name only.
- `/people` moves here from Documents, whose heading loses its People link. Tags stay there. *(call)*

### A card (`/people/:id`)

```
 ← People
 (БВ)  Бабушка Валя                 [Edit] [⋮]
       Петрова Валентина Сергеевна
       born Смирнова

 Born        March 12, 1948
 Mobile      +7 916 123-45-67
 Home        +7 495 123-45-67
 Email       valya@example.com
 Address     Москва, …
 Note        …
 Documents   12 →
 Account     Валентина · Member        [Change]
```

- Only what is filled in is shown. An almost empty card invites those who may edit it to fill it in.
- Documents opens the list filtered by this person, counting only what the reader sees.
- Editing is one form with one Save. Leaving it with unsaved changes asks first. *(call)*
- If somebody saved the card meanwhile, Save changes nothing and says so; what was typed stays on the screen, and the latest version can be loaded. *(call)*

### Elsewhere

- **Settings → Profile:** the birthday field goes; a "My card" link takes its place.
- **Settings → Family:** a member's row links to their card and no longer shows the birthday.
- **A personal archive (A12):** People works the same. No text there speaks of the family seeing something; ask `AuthService.personal`.

## Server

- **`person`** gains the fields above and an optional `user_id`, unique per family. It is cleared if the account is deleted.
- **`person_contact`** is an archive table under RLS, removed with its person. Contacts belong to the person's synced state: changing them bumps `person.updated_at`, and they need no tombstones.
- **`invitation`** gains an optional card, cleared if the card is deleted. The server checks that it belongs to the inviting family and has no current member.
- **`user.birthday` is dropped.** The migration makes a card for every existing member and copies the birthday to it, in each of their families, by the naming rule above. The year becomes visible to the family; nothing is deployed, so nobody was promised otherwise.
- The tables force RLS on the schema owner too, so the migration's copy has to account for that.

**Routes**

| Route | Change |
| --- | --- |
| `GET /people` | Gains `q` and the fields the list shows |
| `GET /people/:id` | New: the whole card |
| `POST /people` | Takes any of the card's fields; the name alone still works |
| `PATCH /people/:id` | Takes any of the card's fields. Contacts replace the whole list and need the version the form read: `409 PERSON_CHANGED` if it is no longer current |
| `DELETE /people/:id` | `409 PERSON_IS_MEMBER` for a current member's card |
| `PUT /people/:id/account` | New: links a member's account |
| `GET /me` | Loses `user.birthday`, gains the id of the caller's card in the active family |
| `PATCH /me/profile` | Takes the name only |
| `GET /family/members` | Loses `birthday`, gains the id of the member's card |

- A partial date travels as `1921`, `1921-03`, `1921-03-12` or `--03-12`. *(call)*
- The removals break the contract on purpose: nothing is deployed and there are no other clients (the owner's decision). They are listed in `apps/api/oasdiff-ignore.txt` with that reason.
- **Audit:** `person.create`, `person.rename` and `person.delete` stay; `person.update` names the fields that changed, and `person.account` the accounts. Contact values are never written there. *(call)*
- Joining is identity's code and cards are the people module's. Modules reach each other only through `index.ts` and must not import in a circle.

## Web app

- The pages live in `@swarm-keeper/feature-people`, which exists and is empty; they leave `feature-documents`. The person picker on documents and the card field in the invitation dialog need the people list too, and features never import each other.
- `PersonChip`'s avatar rules apply: initials on a background picked from the id.
- The header has four sections now. They must fit at 375 px in Russian and in large mode, without horizontal scrolling.
- Tokens only, both size modes, both themes, English and Russian.

## How we will know it works

- **API:** every kind of date and its limits; contact rules, with a `javascript:` link refused; search by a word, a surname at birth and a phone written differently; a taken name; two saves at once, the second refused and nothing lost; every role on every action, a viewer on their own card and on another's; another family's card is `404`.
- **Joining:** each way to join, with a card chosen, without one, with the name taken, with the card deleted or taken meanwhile; a failure that keeps nobody out and is repaired; leaving and coming back; the swap; two families with separate cards.
- **Migration:** members with and without a birthday, in two families, with a taken name; and back down.
- **End to end, en and ru:** add a person with contacts and find them by phone; invite with a card chosen, join, and open My card; a viewer edits their own card only.
- **In the browser** at 1440 and 375, light and dark, compact and large: the list, empty and with nothing found; a full, an empty and a long card; the form with errors and with 30 contacts; the invitation dialog; Profile and Family; the header.

## Documents to update in the same change

- `docs/architecture/backend.md`, `authentication.md`, `frontend.md`: the tables, routes, rights, joining, and the birthday that moved.
- `docs/design/README.md`: "card" and "contact" in the glossary.
- `docs/superpowers/roadmaps/2026-12-14-archive-roadmap.md`: A13 settled when done.
- `openapi.json`, the API client and `schema.ts`, regenerated.

## Left to the builder

Column types and storage of partial dates and labels, the form of the card's version, indexes, how a missing card is noticed and repaired, file and component names, the exact wording, and the order of the work.
