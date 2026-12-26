import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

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
 * A person's avatar (docs/design/components/PersonChip): initials on one of three backgrounds.
 * Hidden from screen readers: the name always stands beside it.
 */
@Component({
  selector: 'sk-person-avatar',
  template: '{{ initials() }}',
  styles: `
    :host {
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
  host: { 'aria-hidden': 'true', '[class]': 'tone()' },
})
export class PersonAvatar {
  readonly personId = input.required<string>();
  readonly name = input.required<string>();
  protected readonly initials = computed(() => initialsOf(this.name()));
  protected readonly tone = computed(() => `tone-${backgroundOf(this.personId())}`);
}
