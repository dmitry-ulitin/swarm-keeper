import { Injectable, computed, signal } from '@angular/core';
import { tokenPx } from './token-px';

export type TileSize = 'small' | 'medium' | 'large';

const KEY = 'sk.tile-size';
/** The `--tile-size-*` tokens, for when styles are not available (tests). */
const ROW_HEIGHT: Record<TileSize, number> = { small: 120, medium: 200, large: 300 };

function stored(): TileSize {
  try {
    const value = localStorage.getItem(KEY);
    return value !== null && Object.hasOwn(ROW_HEIGHT, value) ? (value as TileSize) : 'medium';
  } catch {
    return 'medium';
  }
}

/**
 * How big photo tiles are, wherever they are shown. Kept in this browser, not in the profile: a
 * monitor and a laptop each keep their own size.
 */
@Injectable({ providedIn: 'root' })
export class TileSizeService {
  private readonly state = signal<TileSize>(stored());

  readonly size = this.state.asReadonly();
  /** The tallest a justified row may be, in px. */
  readonly rowHeight = computed(() =>
    tokenPx(`--tile-size-${this.size()}`, ROW_HEIGHT[this.size()]),
  );

  set(size: TileSize): void {
    this.state.set(size);
    try {
      localStorage.setItem(KEY, size);
    } catch {
      // Storage may be off (private mode): the size still holds until the page is reloaded.
    }
  }
}
