import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';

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
}

/**
 * One document in the documents grid (docs/design/components/DocumentCard): its first page or a
 * format icon, the title, a caption of tags then people (as typed), the date on the paper, and a
 * lock when private.
 */
@Component({
  selector: 'sk-document-card',
  imports: [MatIconModule, RouterLink, TranslocoPipe],
  templateUrl: './document-card.html',
  styleUrl: './document-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentCard {
  readonly doc = input.required<DocumentCardData>();
  /** The interface language, for the date. */
  readonly lang = input('en');

  protected readonly thumb = computed(() =>
    this.doc().status === 'ready' ? `/api/v1/assets/${this.doc().id}/thumb?size=256` : null,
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
  protected readonly date = computed(() => {
    const date = this.doc().date;
    return date
      ? new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium', timeZone: 'UTC' }).format(
          new Date(`${date}T00:00:00Z`),
        )
      : null;
  });
}
