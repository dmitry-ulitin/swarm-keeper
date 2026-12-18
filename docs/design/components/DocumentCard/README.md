# DocumentCard

A document card in the documents grid: the first page, the title, its tags and people, the date on the paper.

**Structure:** the first-page thumbnail (`/assets/:id/thumb?size=256`, A4 proportions, top of the page) once the preview is ready, else a format icon (`picture_as_pdf` for PDFs, `image` for images) on `brand-container` / `on-brand-container`, `radius-xs` · title in `body-strong`, two lines at most · a `caption` line: the tags, then ` · ` and the people, each as typed, two lines at most · a `caption` line with a lock (labelled "Only you see it") for a private document and the document's date (`Intl`, medium style). The card is `surface-000`, `border`, `radius-md`, `space-3` padding (`space-4` in large mode), no shadow.

**Grid:** `auto-fill` columns at least `document-card-min` (`document-card-min-large` in large mode) wide, and never fewer than two a row.

**Behavior.** A click opens the document (`/documents/:id`) with its preview and metadata. Tags and names are user text: never translated. There is no expiry status: the family keeps documents for history and quick access, not for reminders (A8a).
