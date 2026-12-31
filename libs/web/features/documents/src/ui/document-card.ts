import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { pictureUrl } from '@swarm-keeper/web-ui';
import { snippetParts } from './snippet';

/** What a card shows of a document (the API's `DocumentSummary` fits). */
export interface DocumentCardData {
  id: string;
  title: string;
  date: string | null;
  tags: string[];
  people: { id: string; name: string }[];
  visibility: 'private' | 'family';
  status: 'processing' | 'ready' | 'failed';
  mime: string;
  /** How its PDF is doing, when it is made of pages; null for a document of one file. */
  pdf: 'making' | 'ready' | 'failed' | null;
  /** Changes with its picture. */
  pictureVersion: number;
  /** Where a search's words were found in the text. */
  match?: { page: number; morePages: number; text: string; highlights: number[][] };
}

/**
 * One document in the documents grid (docs/design/components/DocumentCard): its first page or a
 * format icon, the title, a caption of tags then people (as typed), the date on the paper, a
 * lock when private, and after a search a fragment of its text with the words marked. A PDF's
 * fragment is a link of its own to the original at that page (a new tab); an image's, or that of a
 * PDF not made yet, is part of the card's link: there is nothing to open in the browser.
 */
@Component({
  selector: 'sk-document-card',
  imports: [MatIconModule, NgTemplateOutlet, RouterLink, TranslocoPipe],
  templateUrl: './document-card.html',
  styleUrl: './document-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentCard {
  readonly doc = input.required<DocumentCardData>();
  /** The interface language, for the date. */
  readonly lang = input('en');
  /** A private document carries a lock: off where nobody else is in the family. */
  readonly locks = input(true);
  protected readonly locked = computed(() => this.locks() && this.doc().visibility === 'private');

  protected readonly thumb = computed(() =>
    this.doc().status === 'ready'
      ? pictureUrl(this.doc().id, 'thumb', this.doc().pictureVersion, 256)
      : null,
  );
  protected readonly icon = computed(() =>
    this.doc().mime === 'application/pdf' ? 'picture_as_pdf' : 'image',
  );
  protected readonly caption = computed(() =>
    [
      this.doc().tags.join(', '),
      this.doc()
        .people.map((p) => p.name)
        .join(', '),
    ]
      .filter(Boolean)
      .join(' · '),
  );
  /** A PDF the browser can open now: one being made of pages is not there yet. */
  protected readonly opens = computed(() => {
    const { mime, pdf } = this.doc();
    return mime === 'application/pdf' && (pdf === null || pdf === 'ready');
  });
  protected readonly parts = computed(() => {
    const match = this.doc().match;
    return match ? snippetParts(match.text, match.highlights) : null;
  });
  protected readonly pageUrl = computed(
    () => `/api/v1/assets/${this.doc().id}/original?inline=1#page=${this.doc().match?.page ?? 1}`,
  );
  /** `p. 3`, or `p. 3 and 2 more` when other pages hold a word too. */
  protected readonly pageKey = computed(() =>
    (this.doc().match?.morePages ?? 0) > 0 ? 'documents.card.pageMore' : 'documents.card.page',
  );
  protected readonly date = computed(() => {
    const date = this.doc().date;
    return date
      ? new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium', timeZone: 'UTC' }).format(
          new Date(`${date}T00:00:00Z`),
        )
      : null;
  });
}
