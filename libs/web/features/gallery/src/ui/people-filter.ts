import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { PersonAvatar, matchPeople } from '@swarm-keeper/web-ui';

/** Somebody the photos can be filtered by; the API's `Person` fits it. */
export interface FilterPerson {
  id: string;
  name: string;
  faceId: string | null;
  /** Photos the caller sees them on. */
  photoCount: number;
}

/** Whom the filter offers. */
export interface PeopleChoice {
  /** The family's people; null: not known yet. */
  list: readonly FilterPerson[] | null;
  /** They could not be read. */
  failed: boolean;
  /** No more than this many can be picked. */
  max: number;
}

/** As many show until somebody is searched for. */
const SHOWN = 8;

/**
 * Picks people for the filter: those with photos, those with most first. The ones picked always
 * show, whatever is searched for and whether or not the family still has them.
 */
@Component({
  selector: 'sk-people-filter',
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    PersonAvatar,
    TranslocoPipe,
  ],
  templateUrl: './people-filter.html',
  styleUrl: './people-filter.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PeopleFilter {
  readonly people = input.required<PeopleChoice>();
  /** Those picked, by id. */
  readonly chosen = input.required<readonly string[]>();
  /** The id of somebody picked, or let go. */
  readonly toggled = output<string>();
  readonly retried = output<void>();

  protected readonly text = signal('');
  private readonly pictured = computed(() =>
    (this.people().list ?? [])
      .filter((person) => person.photoCount > 0)
      .toSorted((a, b) => b.photoCount - a.photoCount),
  );
  /** How many show before anybody is searched for. */
  protected readonly opened = computed(() => Math.min(this.pictured().length, SHOWN));
  protected readonly found = computed(() =>
    this.text().trim()
      ? matchPeople(this.pictured(), this.text())
      : this.pictured().slice(0, SHOWN),
  );
  /** Those picked since the last search: one let go by mistake is still there, and the focus too. */
  private readonly kept = linkedSignal<
    { text: string; chosen: readonly string[] },
    readonly string[]
  >({
    source: () => ({ text: this.text(), chosen: this.chosen() }),
    computation: ({ text, chosen }, previous) =>
      previous?.source.text === text ? [...new Set([...previous.value, ...chosen])] : chosen,
  });
  /** `name` null: nobody the family has, or not known yet. */
  protected readonly rows = computed(() => {
    const found = this.found();
    const others = this.kept().filter((id) => !found.some((person) => person.id === id));
    const nobody = { name: null, faceId: null };
    return [
      ...found,
      ...others.map((id) => this.people().list?.find((one) => one.id === id) ?? { id, ...nobody }),
    ].map(({ id, name, faceId }) => ({ id, name, faceId, on: this.chosen().includes(id) }));
  });
  protected readonly full = computed(() => this.chosen().length >= this.people().max);
}
