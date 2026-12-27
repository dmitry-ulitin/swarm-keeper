# PersonChip

A person's (`person`) avatar and chip: who is in a photo, who a document belongs to, filtering the timeline by people.

**Avatar.** A face photo if one is chosen; otherwise initials (one or two letters) at `font-weight: 600` on one of three backgrounds: `brand-container` / `on-brand-container`, `accent-container` / `on-accent-container`, `surface-300` / `ink`. The background is picked deterministically from `person.id`, not at random. Size follows the current mode's control height; a `radius-full` circle.

**Chip** (`mat-chip` in tags; the photos filter lists people as checkbox rows with the avatar and the full name): avatar + short name, `control-height` tall, `border-strong` border, `surface-000` background. Selected — `brand-container` / `on-brand-container` with no border. The last chip, "Tag", adds a person.

**Names** are what the family calls people: "Grandma Valya", not "Valentina S.". The full name is on the person's card.

**Where it is.** The avatar is `sk-person-avatar` in `@swarm-keeper/web-ui`: `control` size in the people list and in `sk-person-pick`, the field that picks or adds a person; `large` (twice a control, at most 80px, because a face picture has 256px) on the card. Until the picture has come, or when it does not, the initials stand there.

**Don't confuse:** a `person` is someone the family keeps a card for (may have no account); a member (`member`) is someone who signs in to the app, and has a card too. Person chips don't show roles; roles are in RoleBadge.
