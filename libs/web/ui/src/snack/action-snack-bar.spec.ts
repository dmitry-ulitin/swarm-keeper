import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { afterEach, describe, expect, it } from 'vitest';
import { ActionSnackBar } from './action-snack-bar';

describe('ActionSnackBar', () => {
  afterEach(() => TestBed.inject(MatSnackBar).dismiss());

  async function show(actions: string[]) {
    const bar = TestBed.inject(ActionSnackBar);
    const chosen: number[] = [];
    bar
      .open('1 photo moved to documents', actions, { duration: 8000 })
      .subscribe((index) => chosen.push(index));
    await TestBed.inject(ApplicationRef).whenStable();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-test="snack-action"]')];
    return { chosen, buttons };
  }

  it('shows the message and one button per action, and says which was taken', async () => {
    const { chosen, buttons } = await show(['Undo', 'Open']);
    expect(document.querySelector('[data-test="snack-message"]')?.textContent?.trim()).toBe(
      '1 photo moved to documents',
    );
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Undo', 'Open']);
    buttons[1]!.click();
    await TestBed.inject(ApplicationRef).whenStable();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(chosen).toEqual([1]);
  });

  it('emits nothing when dismissed without an action', async () => {
    const { chosen } = await show(['Undo', 'Open']);
    TestBed.inject(MatSnackBar).dismiss();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(chosen).toEqual([]);
  });
});
