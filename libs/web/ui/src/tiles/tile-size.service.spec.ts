import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TileSizeService } from './tile-size.service';

const KEY = 'sk.tile-size';

describe('TileSizeService', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('starts at medium, 200px', () => {
    const tiles = TestBed.inject(TileSizeService);
    expect(tiles.size()).toBe('medium');
    expect(tiles.rowHeight()).toBe(200);
  });

  it('keeps the choice on this device', () => {
    const tiles = TestBed.inject(TileSizeService);
    tiles.set('large');
    expect(tiles.size()).toBe('large');
    expect(tiles.rowHeight()).toBe(300);
    TestBed.resetTestingModule();
    expect(TestBed.inject(TileSizeService).size()).toBe('large');
    TestBed.inject(TileSizeService).set('small');
    expect(TestBed.inject(TileSizeService).rowHeight()).toBe(120);
  });

  it('an unknown stored value means medium', () => {
    localStorage.setItem(KEY, 'huge');
    expect(TestBed.inject(TileSizeService).size()).toBe('medium');
  });

  it('works for the page when storage is off', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('off');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('off');
    });
    const tiles = TestBed.inject(TileSizeService);
    expect(tiles.size()).toBe('medium');
    tiles.set('small');
    expect(tiles.size()).toBe('small');
  });
});
