import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  input,
  linkedSignal,
  output,
  viewChild,
  viewChildren,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckbox, MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslocoPipe } from '@jsverse/transloco';
import { PersonAvatar } from '@swarm-keeper/web-ui';
import { PickRows } from './pick-rows';

/** Somebody the photos can be filtered by; the API's `Person` fits it. */
export interface FilterPerson {
  id: string;
  name: string;
  faceId: string | null;
  faceVersion: number;
  /** Photos the caller sees them on. */
  photoCount: number;
}

type Face = Pick<FilterPerson, 'faceId' | 'faceVersion'>;
const NO_FACE: Face = { faceId: null, faceVersion: 0 };

/** Whom the filter offers. */
export interface PeopleChoice {
  /** The family's people; null: not known yet. */
  list: readonly FilterPerson[] | null;
  /** They could not be read. */
  failed: boolean;
  /** No more than this many can be picked. */
  max: number;
}

/** Picks people for the filter, whether or not the family still has those picked: see `PickRows`. */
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

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly boxes = viewChildren(MatCheckbox);

  protected readonly failed = computed(() => this.people().failed);
  private readonly list = computed(() => this.people().list);
  protected readonly pick = new PickRows(
    computed(
      () =>
        this.list()?.map(({ id, name, photoCount }) => ({ id, name, count: photoCount })) ?? null,
    ),
    this.chosen,
    computed(() => this.people().max),
  );
  private readonly faces = linkedSignal<PeopleChoice['list'], ReadonlyMap<string, Face>>({
    source: this.list,
    // Those the last list had not keep the face they are shown with.
    computation: (list, before) =>
      new Map([
        ...(before?.value ?? []),
        ...(list ?? []).map(
          ({ id, faceId, faceVersion }) => [id, { faceId, faceVersion }] as const,
        ),
      ]),
  });
  /** `name` null: nobody the family has, or not known yet. */
  protected readonly rows = computed(() =>
    this.pick.rows().map((row) => ({ ...row, ...(this.faces().get(row.id) ?? NO_FACE) })),
  );

  constructor() {
    this.pick.follow(this.boxes, this.failed, this.field);
  }
}
