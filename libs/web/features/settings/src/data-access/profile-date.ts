import { Injectable } from '@angular/core';
import { NativeDateAdapter } from '@angular/material/core';

const pad = (n: number) => String(n).padStart(2, '0');

/** A local date as `YYYY-MM-DD`, from its calendar fields: no UTC shift. */
export function toIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `YYYY-MM-DD` as local midnight of that day. */
export function fromIsoDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year!, month! - 1, day);
}

const RU = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const EN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/**
 * The native adapter, but a typed date is read the way the interface language writes it
 * (`31.12.1980` in Russian, `12/31/1980` in English): `Date.parse` would guess, or shift it.
 */
@Injectable()
export class ProfileDateAdapter extends NativeDateAdapter {
  override parse(value: unknown, parseFormat: unknown): Date | null {
    if (typeof value !== 'string') return super.parse(value, parseFormat);
    const text = value.trim();
    if (!text) return null;
    const ru = this.locale?.toString().startsWith('ru');
    const match = (ru ? RU : EN).exec(text);
    // Text that is not a date stays an invalid Date, not "no date": Material then reports a
    // parse error, and the page never takes a typo for a cleared birthday.
    if (!match) return this.invalid();
    const [a, b, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const [day, month] = ru ? [a, b] : [b, a];
    const date = new Date(year, month - 1, day);
    const real =
      date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    return real ? date : this.invalid();
  }
}
