import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AppearanceService, CanDirective, FacesApi, peopleResource } from '@swarm-keeper/web-core';
import { PersonAvatar } from '@swarm-keeper/web-ui';
import { type Person, newFacesResource } from '../data-access';
import { fullName, lifeYears } from '../ui';
import { keepFresh } from './keep-fresh';

/** Typing settles this long before the list is asked again. */
const SEARCH_MS = 300;

/** `/people`: everyone the family keeps a card for, found by a name, a contact or a phone. */
@Component({
  selector: 'sk-people-page',
  imports: [
    CanDirective,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    PersonAvatar,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './people.page.html',
  styleUrl: './people.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PeoplePage {
  /** `?q=`: the search lives in the address, so Back from a card returns to it. */
  readonly q = input<string>();

  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly lang = inject(AppearanceService).lang;
  private readonly facesApi = inject(FacesApi);
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** What the list is searched by. */
  protected readonly asked = linkedSignal(() => this.q()?.trim() ?? '');
  /** The search box: follows the address, but never overwrites what is being typed. */
  protected readonly box = linkedSignal<string, string>({
    source: () => this.q()?.trim() ?? '',
    computation: (q, typed) =>
      typed && (this.timer !== undefined || typed.value.trim() === q) ? typed.value : q,
  });

  protected readonly people = peopleResource(this.asked);
  /** The last list that came, kept while the next one is on its way. */
  protected readonly shown = linkedSignal<
    { people: Person[]; q: string } | null,
    { people: Person[]; q: string } | null
  >({
    source: () =>
      this.people.status() === 'resolved'
        ? { people: this.people.value().people, q: this.asked() }
        : null,
    computation: (now, before) => now ?? before?.value ?? null,
  });
  protected readonly rows = computed(() =>
    (this.shown()?.people ?? []).map((person) => {
      const full = fullName(person, this.lang());
      return {
        id: person.id,
        name: person.name,
        faceId: person.faceId,
        faceVersion: person.faceVersion,
        about: [full === person.name ? '' : full, lifeYears(person.birthDate, person.deathDate)]
          .filter(Boolean)
          .join(' · '),
      };
    }),
  );

  private readonly faces = newFacesResource();
  /** Groups of faces nobody has said a word about, the rare ones apart; null while not known. */
  protected readonly newFaces = computed(() => (this.faces.hasValue() ? this.faces.value() : null));

  /** Photos are being looked at: their faces are to show without a reload. */
  private readonly fresh = keepFresh({
    waiting: () => (this.newFaces()?.waiting ?? 0) > 0,
    quiet: () => this.timer === undefined,
    ask: (calm) => this.lookAgain(calm),
  });

  constructor() {
    const first = effect(() => {
      const faces = this.newFaces();
      const failed = this.faces.error() !== undefined;
      if (!faces && !failed) return;
      first.destroy();
      if (failed || (faces?.waiting ?? 0) > 0) this.fresh.soon();
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** False: somebody is busy with the page, and the line must not move the list under them. */
  private async lookAgain(calm: () => boolean): Promise<boolean> {
    try {
      const faces = await this.facesApi.groups({ limit: 1 });
      if (!calm()) return false;
      this.faces.set(faces);
    } catch {
      // The next time, perhaps.
    }
    return true;
  }

  protected search(value: string): void {
    this.box.set(value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.ask(value.trim()), SEARCH_MS);
  }

  protected clear(): void {
    clearTimeout(this.timer);
    this.box.set('');
    this.ask('');
  }

  private ask(q: string): void {
    this.timer = undefined;
    this.asked.set(q);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { q: q || null },
      replaceUrl: true,
    });
  }
}
