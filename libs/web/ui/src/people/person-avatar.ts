import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { faceUrl } from '../tiles/picture-url';

/** The first letters of the first two words that start with a letter, or the first character. */
export function initialsOf(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .map((word) => /^\p{L}/u.exec(word)?.[0])
    .filter((letter) => letter !== undefined)
    .slice(0, 2);
  return (letters.length > 0 ? letters.join('') : ([...name.trim()][0] ?? '')).toUpperCase();
}

/** Which of the three backgrounds a person has: always the same one. */
export function backgroundOf(id: string): 0 | 1 | 2 {
  let sum = 0;
  for (const char of id) sum += char.charCodeAt(0);
  return (sum % 3) as 0 | 1 | 2;
}

/**
 * A person's avatar (docs/design/components/PersonChip): their face, or initials on one of three
 * backgrounds, which also stand there until the picture has come.
 * Hidden from screen readers: the name always stands beside it.
 */
@Component({
  selector: 'sk-person-avatar',
  template: `
    {{ initials() }}
    <!-- One element per person: another face of theirs replaces the picture once it is there. -->
    @for (id of [personId()]; track id) {
      @if (picture(); as src) {
        <img alt="" loading="lazy" decoding="async" [src]="src" (error)="broken.set(true)" />
      }
    }
  `,
  styles: `
    :host {
      position: relative;
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      inline-size: var(--fa-control-h);
      block-size: var(--fa-control-h);
      border-radius: var(--radius-full);
      font-size: var(--fa-fs-caption);
      font-weight: var(--type-body-strong-weight);
      line-height: 1;
      overflow: hidden;
    }

    // Twice a control, and no more than its picture's 256px have for the sharpest screens.
    :host(.large) {
      --avatar: min(calc(var(--fa-control-h) * 2), calc(var(--space-12) + var(--space-8)));
      inline-size: var(--avatar);
      block-size: var(--avatar);
      font-size: var(--type-large-title-lg-size);
    }

    img {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }

    :host(.tone-0) {
      background: var(--brand-container);
      color: var(--on-brand-container);
    }

    :host(.tone-1) {
      background: var(--accent-container);
      color: var(--on-accent-container);
    }

    :host(.tone-2) {
      background: var(--surface-300);
      color: var(--ink);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', '[class]': 'tone()', '[class.large]': "size() === 'large'" },
})
export class PersonAvatar {
  readonly personId = input.required<string>();
  readonly name = input.required<string>();
  /** The face to show for them (`Person.faceId`). */
  readonly faceId = input<string | null>(null);
  /** The version of the photo it is on (`Person.faceVersion`). */
  readonly faceVersion = input(0);
  /** As tall as a control, or large for a page about them. */
  readonly size = input<'control' | 'large'>('control');
  private readonly url = computed(() => {
    const id = this.faceId();
    return id ? faceUrl(id, this.faceVersion()) : null;
  });
  /** This picture did not load. */
  protected readonly broken = linkedSignal({ source: this.url, computation: () => false });
  protected readonly picture = computed(() => (this.broken() ? null : this.url()));
  protected readonly initials = computed(() => initialsOf(this.name()));
  protected readonly tone = computed(() => `tone-${backgroundOf(this.personId())}`);
}
