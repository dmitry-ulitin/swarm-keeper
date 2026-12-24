import type { TimelineItem } from '@swarm-keeper/api-client';

/** One month of the timeline: its size from the summary, and what of it is loaded. */
export interface MonthView {
  /** `YYYY-MM` of the items' `sortAt`. */
  month: string;
  photos: number;
  videos: number;
  /** The sum of the items' proportions, for the month's height before it is loaded. */
  ratio: number;
  /** Loaded items in timeline order; the same array until something in the month changes. */
  items: readonly TimelineItem[];
  /** `idle`: not loaded, or only its first pages; `ready`: complete. */
  status: 'idle' | 'ready' | 'failed';
  /** Where the next page starts while only the first pages are loaded. */
  cursor: string | null;
  /** Complete, but to be read again when next near the screen. */
  stale: boolean;
}
