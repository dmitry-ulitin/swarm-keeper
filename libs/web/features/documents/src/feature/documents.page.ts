import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  type OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import {
  PeopleApi,
  AppearanceService,
  AuthService,
  CanDirective,
  UploadHub,
} from '@swarm-keeper/web-core';
import { DocumentsStore, type Person } from '../data-access';
import { DocumentCard } from '../ui';

/** Typing settles this long before the list is asked again. */
const SEARCH_MS = 300;

/**
 * `/documents`: the documents the caller sees, newest first, filtered by tag, person or a word
 * of a title, tag or name; Upload for those who may.
 */
@Component({
  selector: 'sk-documents-page',
  imports: [
    CanDirective,
    DocumentCard,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './documents.page.html',
  styleUrl: './documents.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentsPage implements OnInit {
  /** `?tag=`: open filtered by this tag (a tag's link on a document page). */
  readonly tag = input<string>();
  /** `?person=`: open filtered by them (Documents on a person's card). */
  readonly person = input<string>();

  protected readonly store = inject(DocumentsStore);
  private readonly hub = inject(UploadHub);
  private readonly peopleApi = inject(PeopleApi);
  protected readonly lang = inject(AppearanceService).lang;
  private readonly router = inject(Router);
  /** Nobody else is in the family: nothing here speaks of private and family. */
  protected readonly personal = inject(AuthService).personal;

  protected readonly people = signal<Person[]>([]);
  /** The search box; the store keeps the search while a document is open, so it starts there. */
  protected readonly query = signal(this.store.q());
  protected readonly empty = computed(
    () => this.store.status() === 'ready' && this.store.items().length === 0,
  );

  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('sentinel');
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  ngOnInit(): void {
    // The list keeps its filters while a document is open; a link with a tag or a person sets its own.
    const tag = this.tag()?.trim();
    const person = this.person();
    if (tag) void this.store.setTag(tag);
    else if (person) this.showPerson(person);
    else void this.store.load();
  }

  /** The store outlives the page: a link starts afresh, Back finds what was looked for here. */
  private showPerson(person: string): void {
    if (this.router.currentNavigation()?.trigger === 'popstate') {
      void this.store.setPerson(person);
      return;
    }
    this.query.set('');
    void this.store.showPerson(person);
  }

  constructor() {
    // The header's Upload makes documents while this page is shown.
    this.hub.uploadDocumentsHere(inject(DestroyRef));
    this.peopleApi
      .list()
      .then((list) => this.people.set(list.people))
      .catch(() => this.people.set([]));
    effect((onCleanup) => {
      const el = this.sentinel()?.nativeElement;
      if (!el || typeof IntersectionObserver === 'undefined') return;
      const near = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) void this.store.loadMore();
        },
        { rootMargin: '800px' },
      );
      near.observe(el);
      onCleanup(() => near.disconnect());
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  protected pick(input: HTMLInputElement): void {
    void this.hub.enqueue(Array.from(input.files ?? []), { kind: 'document' });
    input.value = '';
  }

  /** The server matches tags in any case, so a `?tag=` link in another case presses its chip. */
  protected isActiveTag(name: string): boolean {
    return this.store.tag()?.toLowerCase() === name.toLowerCase();
  }

  protected toggleTag(name: string): void {
    void this.store.setTag(this.isActiveTag(name) ? null : name);
  }

  protected setPerson(id: string | null): void {
    void this.store.setPerson(id);
  }

  protected search(value: string): void {
    this.query.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.store.setQuery(value), SEARCH_MS);
  }

  protected clearSearch(): void {
    clearTimeout(this.searchTimer);
    this.query.set('');
    void this.store.setQuery('');
  }

  protected clearFilters(): void {
    clearTimeout(this.searchTimer);
    this.query.set('');
    void this.store.setTag(null);
    void this.store.setPerson(null);
    void this.store.setQuery('');
  }
}
