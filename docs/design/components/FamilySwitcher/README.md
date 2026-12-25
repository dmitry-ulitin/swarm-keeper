# FamilySwitcher

A button with the active family's name at the right of the header, next to the user menu; it opens the family menu. The logo keeps the left corner.

**Button:** the family sign (first letter, `brand` / `on-brand`, `radius-xs`) + the name in `body` 600 + a chevron. Hover and the open menu use a `surface-200` background. With only one family there is no chevron, and the button leads to the family page. Someone who is in one family, alone (a personal archive), has no button; in one of several families it stays, the only way between them.

**Menu** (`mat-menu`): `surface-000`, `border`, `radius-md`, `shadow-md`. Each item has the sign, the name, a `caption` line (role and member count) and a `brand` check mark on the active family. Below a divider — "Members and invitations" (owners and admins only).

**Switching families** calls `organization.setActive`, refetches `GET /me` and resets feature stores; the timeline reopens from the top, in the browser's other tabs too. While the switch is under way no page is shown. It stops the uploads that are not finished, so with any it asks first (Stay / Switch). Families differ by the sign's background (`brand` or `accent-container`, by turns in the order of joining), not by name alone.

**Narrow screens:** the button takes the room the header's actions leave and cuts the name short with an ellipsis, or shows the sign alone when hardly anything of the name would fit; the menu shows it in full.

**Header** (`fa-bar`): `surface-000`, a bottom `border`, height `control-height` + 16px. The logo and the sections are on the left; on the right — upload queue progress (`caption`), the "Upload" button, the family switcher and the user's avatar.
