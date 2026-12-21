import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideWebCore } from '@swarm-keeper/web-core';
import { describe, expect, it } from 'vitest';
import { SettingsLayout } from './settings-layout';

describe('SettingsLayout', () => {
  it('the settings tabs are Profile, Appearance, Security, Family, Downloads', async () => {
    TestBed.configureTestingModule({ providers: [provideWebCore(), provideRouter([])] });
    const fixture = TestBed.createComponent(SettingsLayout);
    await fixture.whenStable();
    const tabs = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-test^="tab-"]'),
    ];
    expect(tabs.map((tab) => tab.getAttribute('data-test'))).toEqual([
      'tab-profile',
      'tab-appearance',
      'tab-security',
      'tab-family',
      'tab-downloads',
    ]);
    expect(tabs.map((tab) => tab.getAttribute('href'))).toEqual([
      '/profile',
      '/appearance',
      '/security',
      '/family',
      '/downloads',
    ]);
  });
});
