# DocumentCard

A document card in the documents grid: the first page, the title, its tags and people, the date on the paper, and after a search the place in its text where the words were found.

**Structure:** the first-page thumbnail (`/assets/:id/thumb?size=256`, A4 proportions, top of the page) once the preview is ready, else a format icon (`picture_as_pdf` for PDFs, `image` for images) on `brand-container` / `on-brand-container`, `radius-xs` · title in `body-strong`, two lines at most · a `caption` line: the tags, then `·` and the people, each as typed, two lines at most · a `caption` line with a lock (labelled "Only you see it") for a private document, except in a personal archive, and the document's date (`Intl`, medium style). The card is `surface-000`, `border`, `radius-md`, `space-3` padding (`space-4` in large mode), no shadow.

**Search fragment (A8b).** When a search found its words in the document's text, a `caption` block below a `border` hairline: the fragment in locale quotes (`<q>`), at most three lines, `ink-muted`, the matched words marked on `accent-container` / `on-accent-container` (`radius-xs`), then the page in `brand`: "p. 3", or "p. 3 and 2 more" when other pages hold a word too. For a PDF the fragment is a link of its own (labelled "Open the PDF at page 3") to the original at that page in a new tab (`#page=N`, the browser's own viewer); the rest of the card still opens the document page. For an image document there is no page, and the fragment is part of the card's link, since only PDFs open in the browser.

**Several pages (A8d).** A document made of pages looks like a PDF: its first page is the cover. While its PDF is being made or could not be, the fragment is part of the card's link, so that no old file is opened.

**Grid:** `auto-fill` columns at least `document-card-min` (`document-card-min-large` in large mode) wide, and never fewer than two a row.

**Behavior.** A click opens the document (`/documents/:id`) with its preview and metadata; a click on a PDF's search fragment opens the PDF at its page. Tags and names are user text: never translated. There is no expiry status: the family keeps documents for history and quick access, not for reminders (A8a).
