import { TestBed } from '@angular/core/testing';
import { provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupCodes } from './backup-codes';

describe('BackupCodes', () => {
  afterEach(() => vi.useRealTimers());

  it('revokes the download URL only after the click has been handled', () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideWebCore(), provideIcons()] });
    const fixture = TestBed.createComponent(BackupCodes);
    fixture.componentRef.setInput('codes', ['a1', 'b2']);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:codes');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    (fixture.componentInstance as unknown as { download(): void }).download();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:codes');
  });
});
