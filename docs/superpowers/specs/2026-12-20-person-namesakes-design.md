# Namesakes — design

December 20, 2026. Status: approved by the owner in conversation (December 20, 2026); this document writes it down. It is the "namesakes" step the roadmap set before A8b.

## Intent

The family must be able to tell two people with similar names apart on documents, and must never end up with two people it cannot tell apart. The owner's decision: namesakes differ by how their name is written (the patronymic, or a year for a father and son with the same full name, e.g. "Иван Иванович Петров (1921)"). Real distinguishing attributes come later with the link to `user`, contacts and the family tree; inventing a field now would be redone then.

What exists: adding a person from a document already refuses an exact existing name (case-insensitive) and offers that person instead. The server does not: `POST /people` and `PATCH /people/:id` accept any name, so a rename on the People page can create two identical people.

## Goals

1. **One name, one person per family.** No two people of a family have the same name in any case. A case-only rename of the same person is allowed.
2. **The server refuses**, not just the UI: `POST /people` and `PATCH /people/:id` with a name another person of the family has answer `409 PERSON_NAME_TAKEN { id }`, `id` being that person (every member sees the family's people, so it reveals nothing). Nothing changes and no audit event is written.
3. **The People page** disables Save while the typed name belongs to someone else in the loaded list, and shows "That name is taken" (en + ru) under the field when the server refuses (someone got there first).
4. **Adding from a document**: when "Add “…”" meets `PERSON_NAME_TAKEN`, the chip takes the existing person instead of showing an error.

## Non-goals

- Merging two people (refused by the owner: irreversible, and true namesakes' documents would mix).
- A note, years or any other field beside the name.
- Adding people on the People page.

## Rules

- Uniqueness is enforced by the database: the plain index `person_family_name_idx` becomes unique on `(family_id, lower(name))` in a new migration, like `tag_family_name_key`. Comparison uses Postgres's `lower`, never JS's (as `links.ts` does for tags). A unique violation (a concurrent create or rename) maps to the same `409`.
- Names are trimmed before the check, as today.

## Approaches

- **Unique index plus a 409 (chosen).** Race-free, and the native client gets the same rule.
- Check in the service only: two concurrent requests still make a duplicate.
- UI only (as today): the server stays open to other clients and to rename.

## Docs to update

`backend.md` (the error on `/people`, the namesakes rule on `person`), the roadmap (namesakes done this way).

## Testing

- API: create with an existing name in another case; rename into another person's name; case-only rename of oneself; two concurrent creates, one wins; another family may use the same name; no audit event on refusal.
- Web unit: People page Save disabled for a taken name and the server error shown; the person field picks the existing person on `PERSON_NAME_TAKEN`.
- UI check per CLAUDE.md: `/people` rename with the taken-name error, at 1440 and 375 px.
