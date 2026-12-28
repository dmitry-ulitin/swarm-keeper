import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { MAX_TAGS, TagField, sameTag } from '@swarm-keeper/web-ui';

/**
 * The photo's tags in the viewer's Information, each a link to the photos that have it. Whoever
 * may change them takes one off or adds one; the page saves it at once.
 */
@Component({
  selector: 'sk-photo-tags',
  imports: [MatButtonModule, MatIconModule, RouterLink, TagField, TranslocoPipe],
  templateUrl: './photo-tags.html',
  styleUrl: './photo-tags.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotoTags {
  readonly tags = input.required<readonly string[]>();
  readonly canEdit = input(false);
  /** Tags to suggest, most used first. */
  readonly suggestions = input<readonly string[]>([]);

  readonly added = output<string>();
  readonly removed = output<string>();
  /** The field opens: the time to read the suggestions. */
  readonly opening = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly field = viewChild(TagField);
  protected readonly open = signal(false);
  protected readonly full = computed(() => this.tags().length >= MAX_TAGS);
  /** The tag being taken off, and the one after it, where the focus goes then. */
  private leaving: { tag: string; next: string | null } | null = null;

  constructor() {
    effect(() => {
      const tags = this.tags();
      untracked(() => {
        if (this.leaving && !tags.includes(this.leaving.tag)) {
          const { next } = this.leaving;
          this.leaving = null;
          this.lead(() => this.crossOf(next) ?? this.adding());
        }
        if (this.open() && this.full()) {
          this.open.set(false);
          this.lead(() => this.host.querySelector<HTMLElement>('.full'));
        }
      });
    });
  }

  /** The tag could not be added: it is in the field again, if the field is still open. */
  giveBack(tag: string): void {
    // One with a comma was picked from the list, not typed, and the field would split it.
    if (!tag.includes(',')) this.field()?.giveBack(tag);
  }

  protected show(): void {
    this.open.set(true);
    this.opening.emit();
    this.lead(() => this.field());
  }

  protected hide(): void {
    this.open.set(false);
    this.lead(() => this.adding());
  }

  protected add(tag: string): void {
    if (!this.tags().some((one) => sameTag(one, tag))) this.added.emit(tag);
  }

  protected remove(tag: string): void {
    const tags = this.tags();
    this.leaving = { tag, next: tags[tags.indexOf(tag) + 1] ?? null };
    this.removed.emit(tag);
  }

  private crossOf(tag: string | null): HTMLElement | undefined {
    const crosses = [...this.host.querySelectorAll<HTMLElement>('[data-tag]')];
    return crosses.find((cross) => cross.dataset['tag'] === tag);
  }

  /** The field, or the button that opens it. */
  private adding(): { focus(): void } | null | undefined {
    return this.field() ?? this.host.querySelector<HTMLElement>('.add');
  }

  /** Leads the focus on, once what is to have it is there, unless it went elsewhere meanwhile. */
  private lead(to: () => { focus(): void } | null | undefined): void {
    afterNextRender(
      () => {
        const { activeElement } = document;
        // Safari leaves the focus of a pressed button with what is around it.
        if (!activeElement?.contains(this.host) && !this.host.contains(activeElement)) return;
        to()?.focus();
      },
      { injector: this.injector },
    );
  }
}
