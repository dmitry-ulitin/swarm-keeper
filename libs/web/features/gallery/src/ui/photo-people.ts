import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { PersonAvatar, PersonPick, type PickPerson, type PickedPerson } from '@swarm-keeper/web-ui';
import type { FrameFace } from './face-frames';

/** A face as its row shows it; the API's `PhotoFace` fits it. */
export interface RowFace extends FrameFace {
  person: { id: string; name: string } | null;
  canName: boolean;
  canDelete: boolean;
}

/**
 * "On this photo" in the viewer's Information: a row per face, and under the selected one what can
 * be done with it. Everything but drawing a frame is done from here, also from the keyboard.
 */
@Component({
  selector: 'sk-photo-people',
  imports: [MatButtonModule, MatIconModule, PersonAvatar, PersonPick, RouterLink, TranslocoPipe],
  templateUrl: './photo-people.html',
  styleUrl: './photo-people.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotoPeople {
  /** Left to right. */
  readonly faces = input.required<readonly RowFace[]>();
  readonly selected = input<string | null>(null);
  /** The frame just drawn: it has no picture, and goes when nobody is named. */
  readonly draft = input<string | null>(null);
  /** Somebody to pick from. */
  readonly people = input<readonly PickPerson[]>([]);
  /** Faces whose answers are being saved. */
  readonly busy = input<readonly string[]>([]);
  /** The photo is still to be looked at for faces. */
  readonly waiting = input(false);
  readonly failed = input(false);
  readonly canMark = input(false);
  /** The selected face can be shown on the card of its person, and is not yet. */
  readonly canUse = input(false);
  readonly drawing = input(false);

  readonly picked = output<string>();
  readonly confirmed = output<string>();
  readonly refused = output<string>();
  readonly named = output<{ id: string; who: PickedPerson }>();
  readonly used = output<string>();
  readonly removed = output<string>();
  /** Draw a frame, or leave off drawing. */
  readonly marking = output<void>();
  readonly retried = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly pick = viewChild(PersonPick);
  /** Nobody to show, nothing to do and nothing to wait for. */
  protected readonly blank = computed(
    () => this.faces().length === 0 && !this.canMark() && !this.waiting() && !this.failed(),
  );

  /** Leads to the field that asks for a name. */
  focusField(): void {
    this.show(this.host.nativeElement.querySelector('.on'));
    this.pick()?.focus();
  }

  /** Leads to a face's row, or without one to where a person is marked. */
  focusRow(id: string | null): void {
    const { nativeElement: host } = this.host;
    const rows = [...host.querySelectorAll<HTMLElement>('[data-face]')];
    const row = rows.find((one) => one.dataset['face'] === id);
    const place =
      row?.querySelector('.who') ?? host.querySelector('.mark') ?? host.querySelector('.title');
    (place as HTMLElement | null)?.focus({ preventScroll: true });
    this.show(row ?? null);
  }

  /** Whether the focus is here, or nowhere: what it was on is gone. */
  hasFocus(): boolean {
    const { activeElement } = document;
    return activeElement === document.body || this.host.nativeElement.contains(activeElement);
  }

  /** A frame nobody was named for goes when its field is left. */
  protected left(id: string, event: FocusEvent): void {
    if (id !== this.draft()) return;
    const field = event.currentTarget as HTMLElement;
    setTimeout(() => {
      const typed = field.querySelector('input')?.value.trim();
      // Another window takes the focus and gives it back.
      const back = field.contains(document.activeElement);
      if (field.isConnected && !typed && !back) this.removed.emit(id);
    });
  }

  private show(row: Element | null): void {
    row?.scrollIntoView?.({ block: 'nearest' });
  }
}
