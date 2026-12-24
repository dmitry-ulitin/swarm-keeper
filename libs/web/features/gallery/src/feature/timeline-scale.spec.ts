import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineScale } from '../ui';
import { UI, fileLoader, literalText } from './testing';

const MONTHS = [
  { month: '2026-08', photos: 10, videos: 0 },
  { month: '2026-07', photos: 10, videos: 0 },
  { month: '2009-08', photos: 10, videos: 0 },
  { month: '2009-07', photos: 214, videos: 3 },
  { month: '1978-06', photos: 12, videos: 0 },
];

async function render(input: Record<string, unknown> = {}, lang: 'en' | 'ru' = 'en') {
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
  });
  TestBed.inject(AppearanceService).setLang(lang);
  const fixture = TestBed.createComponent(TimelineScale);
  const inputs = {
    months: MONTHS,
    current: { index: 0, part: 0 },
    height: 400,
    minYear: 14,
    lang,
    ...input,
  };
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  const jumps: { index: number; part: number }[] = [];
  const drags: boolean[] = [];
  fixture.componentInstance.jump.subscribe((place) => jumps.push(place));
  fixture.componentInstance.dragging.subscribe((on) => drags.push(on));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const slider = () => el.querySelector<HTMLElement>('[role="slider"]')!;
  const pointer = async (type: string, y: number) => {
    slider().dispatchEvent(
      new MouseEvent(type, { clientY: y, button: 0, bubbles: true, cancelable: true }),
    );
    await fixture.whenStable();
  };
  const bubble = () =>
    el.querySelector('[data-test="scale-bubble"]')?.textContent?.replace(/\s+/g, ' ').trim();
  return { fixture, el, slider, pointer, bubble, jumps, drags };
}

describe('TimelineScale', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => vi.useRealTimers());

  it('is a vertical slider that names the current month', async () => {
    const { slider, fixture } = await render({ current: { index: 3, part: 0.5 } });
    const attr = (name: string) => slider().getAttribute(name);
    expect(attr('aria-orientation')).toBe('vertical');
    expect(attr('aria-label')).toBe('Years and months');
    expect(attr('aria-valuemin')).toBe('0');
    expect(attr('aria-valuemax')).toBe('4');
    expect(attr('aria-valuenow')).toBe('3');
    expect(attr('aria-valuetext')).toBe('July 2009');
    expect(slider().tabIndex).toBe(0);
    fixture.componentRef.setInput('lang', 'ru');
    await fixture.whenStable();
    expect(attr('aria-valuetext')).toBe('Июль 2009');
  });

  it('labels the years and marks the current one', async () => {
    const { el } = await render({ current: { index: 3, part: 0 } });
    const years = Array.from(el.querySelectorAll('[data-test="scale-year"]'));
    expect(years.map((y) => y.textContent?.trim())).toEqual(['2026', '2009', '1978']);
    expect(years.map((y) => y.classList.contains('current'))).toEqual([false, true, false]);
  });

  it.each([
    ['ArrowDown', 4],
    ['ArrowUp', 2],
    ['PageDown', 4],
    ['PageUp', 0],
    ['Home', 0],
    ['End', 4],
  ])('%s jumps', async (key, index) => {
    const { slider, jumps } = await render({ current: { index: 3, part: 0.5 } });
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    slider().dispatchEvent(event);
    expect(jumps).toEqual([{ index, part: 0 }]);
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not step out of the archive, and leaves other keys alone', async () => {
    const { slider, jumps, fixture } = await render({ current: { index: 4, part: 0 } });
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      slider().dispatchEvent(event);
      return event.defaultPrevented;
    };
    press('ArrowDown');
    press('PageDown');
    expect(press('Tab')).toBe(false);
    expect(press('Escape')).toBe(false);
    fixture.componentRef.setInput('current', { index: 0, part: 0 });
    await fixture.whenStable();
    press('ArrowUp');
    press('PageUp');
    expect(jumps).toEqual([]);
  });

  it('counts every key press, also those before the page has followed', async () => {
    const { slider, jumps, fixture } = await render({ current: { index: 4, part: 0 } });
    const press = (key: string) => slider().dispatchEvent(new KeyboardEvent('keydown', { key }));
    press('ArrowUp');
    press('ArrowUp');
    press('PageUp');
    expect(jumps.map((place) => place.index)).toEqual([3, 2, 0]);
    // The page went elsewhere meanwhile: the next key goes on from there.
    fixture.componentRef.setInput('current', { index: 3, part: 0 });
    await fixture.whenStable();
    press('ArrowDown');
    expect(jumps.at(-1)!.index).toBe(4);
  });

  it('jumps where it is pressed and follows the drag', async () => {
    const { pointer, jumps, drags } = await render();
    await pointer('pointermove', 300);
    expect(jumps).toEqual([]);
    await pointer('pointerdown', 0);
    expect(jumps).toEqual([{ index: 0, part: 0 }]);
    await pointer('pointermove', 400);
    expect(jumps.at(-1)).toEqual({ index: 4, part: 1 });
    expect(drags).toEqual([true]);
    await pointer('pointerup', 400);
    await pointer('pointermove', 100);
    expect(jumps).toHaveLength(2);
    expect(drags).toEqual([true, false]);
    await pointer('pointerdown', 0);
    await pointer('pointercancel', 0);
    expect(drags).toEqual([true, false, true, false]);
  });

  it('names the month and its counts on hover and while dragging', async () => {
    const { pointer, bubble } = await render();
    expect(bubble()).toBeUndefined();
    await pointer('pointermove', 200);
    expect(bubble()).toContain('July 2009');
    expect(bubble()).toContain('214 photos');
    expect(bubble()).toContain('3 videos');
    await pointer('pointerleave', 200);
    expect(bubble()).toBeUndefined();
    await pointer('pointerdown', 200);
    await pointer('pointerleave', 200);
    expect(bubble()).toContain('July 2009');
    await pointer('pointerup', 200);
    await pointer('pointerleave', 200);
    expect(bubble()).toBeUndefined();
  });

  describe('on a phone', () => {
    it('is a handle without years; taking it does not jump, dragging does', async () => {
      const { el, pointer, jumps } = await render({
        handle: true,
        current: { index: 3, part: 0.5 },
      });
      expect(el.querySelector('[data-test="scale-handle"]')).not.toBeNull();
      expect(el.querySelector('[data-test="scale-year"]')).toBeNull();
      await pointer('pointerdown', 210);
      expect(jumps).toEqual([]);
      await pointer('pointermove', 210);
      expect(jumps.at(-1)?.index).toBe(3);
      expect(jumps.at(-1)?.part).toBeCloseTo(0.5);
      await pointer('pointermove', 900);
      expect(jumps.at(-1)).toEqual({ index: 4, part: 1 });
    });

    it('shows on movement, fades after 2 s, and stays while dragged or focused', async () => {
      const { el, fixture, slider } = await render({ handle: true });
      const awake = () =>
        el.querySelector('[data-test="scale-handle"]')!.classList.contains('awake');
      expect(awake()).toBe(true);
      // Only now: rendering waits on real timers.
      vi.useFakeTimers();
      const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
      const move = async (index: number, part: number) => {
        fixture.componentRef.setInput('current', { index, part });
        await wait(20);
      };
      const send = async (event: Event) => {
        slider().dispatchEvent(event);
        await wait(20);
      };
      await move(1, 0);
      await wait(2000);
      expect(awake()).toBe(false);
      await move(1, 0.5);
      expect(awake()).toBe(true);
      await wait(1500);
      await move(2, 0);
      await wait(1500);
      expect(awake()).toBe(true);
      await send(new MouseEvent('pointerdown', { button: 0 }));
      await wait(5000);
      expect(awake()).toBe(true);
      await send(new MouseEvent('pointerup'));
      expect(awake()).toBe(true);
      await wait(2000);
      expect(awake()).toBe(false);
      await send(new FocusEvent('focus'));
      await wait(5000);
      expect(awake()).toBe(true);
      await send(new FocusEvent('blur'));
      await wait(2000);
      expect(awake()).toBe(false);
    });
  });

  it('has no literal text in its template', () => {
    expect(literalText(`${UI}/timeline-scale.html`)).toBe('');
  });
});
