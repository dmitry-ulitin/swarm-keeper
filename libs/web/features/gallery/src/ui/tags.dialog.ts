import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';
import { MAX_TAG, MAX_TAGS, TagField, sameTag } from '@swarm-keeper/web-ui';

export interface TagsDialogData {
  /** How many photos are selected. */
  count: number;
  /** The tags on them, and on how many of them each is; most used first. */
  tags: readonly { name: string; count: number }[];
  /** Tags to suggest, most used first. */
  suggestions: readonly string[];
}

/** What to do with all the photos; `undefined`: nothing. */
export type TagsDialogResult = { add: string[]; remove: string[] } | undefined;

type Choice = 'add' | 'remove';

/**
 * The tags of the selected photos: each can be put on all of them or taken off all, and new ones
 * added. Nothing changes until Save, and a tag that was not touched stays as it is on each photo.
 */
@Component({
  selector: 'sk-tags-dialog',
  imports: [MatButtonModule, MatDialogModule, MatIconModule, TagField, TranslocoPipe],
  templateUrl: './tags.dialog.html',
  styleUrl: './tags.dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TagsDialog {
  protected readonly data = inject<TagsDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<TagsDialog, TagsDialogResult>>(MatDialogRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly field = viewChild(TagField);

  /** What was touched, by the tag's name as listed. */
  private readonly choices = signal<ReadonlyMap<string, Choice>>(new Map());
  /** Tags none of the photos has, in the order they were typed. */
  private readonly fresh = signal<readonly string[]>([]);

  protected readonly rows = computed(() => [
    ...this.data.tags.map(({ name, count }) => ({
      name,
      count,
      fresh: false,
      choice: this.choices().get(name) ?? null,
    })),
    ...this.fresh().map((name) => ({ name, count: 0, fresh: true, choice: 'add' as const })),
  ]);
  protected readonly names = computed(() =>
    this.rows()
      .filter(({ count, choice }) => choice === 'add' || (!choice && count === this.data.count))
      .map(({ name }) => name),
  );
  private readonly result = computed(() => ({
    add: this.chosen('add'),
    remove: this.chosen('remove'),
  }));
  protected readonly addFull = computed(() => this.result().add.length >= MAX_TAGS);
  protected readonly removeFull = computed(() => this.result().remove.length >= MAX_TAGS);
  protected readonly touched = computed(
    () =>
      this.result().add.length + this.result().remove.length > 0 ||
      (this.field()?.pending() ?? '') !== '',
  );

  /** Puts a tag on all, listed or typed. */
  protected add(typed: string): void {
    const listed = this.data.tags.find(({ name }) => sameTag(name, typed));
    if (listed?.count === this.data.count) {
      this.choose(listed.name, null);
    } else if (this.addFull()) {
      return;
    } else if (listed) {
      this.choose(listed.name, 'add');
    } else if (typed.length <= MAX_TAG && !this.fresh().some((name) => sameTag(name, typed))) {
      this.fresh.update((names) => [...names, typed]);
    }
  }

  /** From the field: what became of the tag may be out of sight in a long list. */
  protected typed(tag: string): void {
    this.add(tag);
    afterNextRender(() => this.rowOf(tag)?.scrollIntoView?.({ block: 'nearest' }), {
      injector: this.injector,
    });
  }

  /** From a row's buttons: they give way to another one, which gets the focus. */
  protected press(name: string, choice: Choice | null): void {
    if (choice === 'add') this.add(name);
    else this.choose(name, choice);
    this.lead(() => this.rowOf(name)?.querySelector('button'));
  }

  protected forget(name: string): void {
    this.fresh.update((names) => names.filter((other) => other !== name));
    this.lead(() => this.field());
  }

  protected save(): void {
    const typed = this.field()?.take();
    if (typed) this.add(typed);
    const { add, remove } = this.result();
    this.ref.close(add.length + remove.length > 0 ? { add, remove } : undefined);
  }

  protected cancel(): void {
    this.ref.close(undefined);
  }

  private rowOf(tag: string): HTMLElement | undefined {
    const rows = [...this.host.querySelectorAll<HTMLElement>('[data-tag]')];
    return rows.find((row) => sameTag(row.dataset['tag']!, tag));
  }

  private chosen(choice: Choice): string[] {
    return this.rows()
      .filter((row) => row.choice === choice)
      .map(({ name }) => name);
  }

  private choose(name: string, choice: Choice | null): void {
    this.choices.update((choices) => {
      const next = new Map(choices);
      if (choice) next.set(name, choice);
      else next.delete(name);
      return next;
    });
  }

  private lead(to: () => { focus(): void } | null | undefined): void {
    afterNextRender(() => to()?.focus(), { injector: this.injector });
  }
}
