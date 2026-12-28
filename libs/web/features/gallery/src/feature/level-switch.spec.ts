import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it } from 'vitest';
import { type Level, LevelSwitch } from '../ui';
import { fileLoader } from './testing';

@Component({
  imports: [LevelSwitch],
  template: `<button>x</button
    ><sk-level-switch [level]="level()" [at]="at()" [focused]="focused()" />`,
})
class Host {
  readonly level = signal<Level>('all');
  readonly at = signal<string | null>('2021-08');
  readonly focused = signal(false);
}

async function render(o: { url?: string; focused?: boolean; lang?: 'en' | 'ru' } = {}) {
  TestBed.configureTestingModule({
    providers: [
      provideWebCore(),
      provideRouter([{ path: '**', children: [] }]),
      fileLoader,
      provideTranslocoScope('gallery'),
    ],
  });
  TestBed.inject(AppearanceService).setLang(o.lang ?? 'en');
  await TestBed.inject(Router).navigateByUrl(o.url ?? '/');
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.focused.set(o.focused ?? false);
  document.body.append(fixture.nativeElement);
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
  const el = fixture.nativeElement as HTMLElement;
  const link = (level: Level) =>
    el.querySelector<HTMLAnchorElement>(`[data-test="level-${level}"]`)!;
  const href = (level: Level) => link(level).getAttribute('href');
  return { fixture, el, link, href };
}

describe('LevelSwitch', () => {
  it('names the levels and marks the current one', async () => {
    const { fixture, el, link } = await render();
    const texts = () => Array.from(el.querySelectorAll('a')).map((a) => a.textContent?.trim());
    const marked = () =>
      Array.from(el.querySelectorAll('[aria-current="page"]')).map((a) =>
        a.getAttribute('data-test'),
      );
    expect(el.querySelector('nav')?.getAttribute('aria-label')).toBe(
      'Years, months, all photos or the map',
    );
    expect(texts()).toEqual(['Years', 'Months', 'All photos', 'Map']);
    expect(marked()).toEqual(['level-all']);
    fixture.componentInstance.level.set('years');
    await fixture.whenStable();
    expect(marked()).toEqual(['level-years']);
    expect(link('all').getAttribute('aria-current')).toBeNull();
  });

  it('speaks Russian', async () => {
    const { el } = await render({ lang: 'ru' });
    expect(Array.from(el.querySelectorAll('a')).map((a) => a.textContent?.trim())).toEqual([
      'Годы',
      'Месяцы',
      'Все фото',
      'Карта',
    ]);
  });

  it('carries the filter and the place', async () => {
    const { fixture, href } = await render({ url: '/?favorite=yes&at=1978' });
    expect(href('years')).toBe('/years?favorite=yes&at=2021');
    expect(href('months')).toBe('/months?favorite=yes&at=2021-08');
    expect(href('all')).toBe('/?favorite=yes&at=2021-08');
    fixture.componentInstance.at.set(null);
    await fixture.whenStable();
    expect(href('months')).toBe('/months?favorite=yes');
  });

  it('takes the place to the map, and leaves the map without what belongs to it', async () => {
    const { fixture, href } = await render({ url: '/?q=sea&place=3.1.2' });
    expect(href('map')).toBe('/map?q=sea&place=3.1.2&at=2021-08');
    expect(href('months')).toBe('/months?q=sea&place=3.1.2&at=2021-08');
    await TestBed.inject(Router).navigateByUrl('/map?q=sea&place=3.1.2&near=24.1.1&view=3/1/1');
    fixture.componentInstance.level.set('map');
    await fixture.whenStable();
    expect(href('all')).toBe('/?q=sea&at=2021-08');
    expect(href('years')).toBe('/years?q=sea&at=2021');
  });

  it('a press is a new step in the history that says where it came from', async () => {
    const { link } = await render();
    const router = TestBed.inject(Router);
    link('months').click();
    const { extras } = router.currentNavigation()!;
    expect(extras.state).toEqual({ switched: true });
    expect(extras.replaceUrl).toBeFalsy();
  });

  it('takes the focus when it was reached from the switch, unless something else has it', async () => {
    const { link } = await render({ focused: true });
    expect(document.activeElement).toBe(link('all'));
    TestBed.resetTestingModule();
    const other = document.createElement('button');
    document.body.append(other);
    other.focus();
    await render({ focused: true });
    expect(document.activeElement).toBe(other);
    other.remove();
    TestBed.resetTestingModule();
    await render();
    expect(document.activeElement).toBe(document.body);
  });
});
