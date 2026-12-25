import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { provideIcons } from '../icons';
import { GroupRing, type GroupState, groupState } from './group-ring';

describe('GroupRing', () => {
  it('groupState: none, some or all of a group', () => {
    expect([groupState(0, 3), groupState(0, 0)]).toEqual(['none', 'none']);
    expect(groupState(1, 3)).toBe('some');
    expect(groupState(3, 3)).toBe('all');
  });

  it.each([
    ['none', 'false', 0],
    ['some', 'mixed', 1],
    ['all', 'true', 1],
  ] as [GroupState, string, number][])(
    '%s is aria-pressed %s and named',
    async (state, pressed, icons) => {
      TestBed.configureTestingModule({ providers: [provideIcons()] });
      const fixture = TestBed.createComponent(GroupRing);
      fixture.componentRef.setInput('state', state);
      fixture.componentRef.setInput('label', 'Select July 2024');
      fixture.componentRef.setInput('tab', -1);
      const toggled = vi.fn();
      fixture.componentInstance.toggled.subscribe(toggled);
      await fixture.whenStable();
      const button = (fixture.nativeElement as HTMLElement).querySelector('button')!;
      expect(button.getAttribute('aria-pressed')).toBe(pressed);
      expect(button.getAttribute('aria-label')).toBe('Select July 2024');
      expect(button.tabIndex).toBe(-1);
      expect(button.querySelectorAll('mat-icon')).toHaveLength(icons);
      button.click();
      expect(toggled).toHaveBeenCalledTimes(1);
    },
  );
});
