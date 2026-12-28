import { TestBed } from '@angular/core/testing';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AppearanceService, provideWebCore } from '@swarm-keeper/web-core';
import { provideIcons } from '@swarm-keeper/web-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { PhotoDescription } from '../ui';
import { UI, fileLoader, literalText } from './testing';

async function render(
  text: string | null,
  look: { canEdit?: boolean; draft?: string | null } = {},
) {
  TestBed.configureTestingModule({
    providers: [provideWebCore(), provideIcons(), fileLoader, provideTranslocoScope('gallery')],
  });
  TestBed.inject(AppearanceService).setLang('en');
  const fixture = TestBed.createComponent(PhotoDescription);
  const { componentRef, componentInstance: part } = fixture;
  componentRef.setInput('text', text);
  for (const [name, value] of Object.entries(look)) componentRef.setInput(name, value);
  const saved: (string | null)[] = [];
  let escaped = 0;
  part.saved.subscribe((value) => saved.push(value));
  part.escaped.subscribe(() => escaped++);
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  await settle();
  const q = <T extends HTMLElement>(name: string) =>
    el.querySelector<T>(`[data-test="description-${name}"]`);
  const press = async (name: string) => {
    q(name)!.click();
    await settle();
  };
  const type = async (value: string) => {
    const field = q<HTMLTextAreaElement>('field')!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  return { el, q, press, type, part, saved, escaped: () => escaped, settle, componentRef };
}

describe('PhotoDescription', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows line breaks and plain text: "<b>x</b>" is read as typed', async () => {
    const { q } = await render('Лодка\n\n<b>x</b>');
    expect(q('text')!.textContent).toBe('Лодка\n\n<b>x</b>');
    expect(q('text')!.children).toHaveLength(0);
    expect(q('edit')).toBeNull();
  });

  it('nothing there and no right to write: nothing in the DOM; with the right: Add a description', async () => {
    const { el } = await render(null);
    expect(el.children).toHaveLength(0);
    TestBed.resetTestingModule();
    const own = await render(null, { canEdit: true });
    expect(own.q('add')!.textContent.trim()).toBe('Add a description');
    await own.press('add');
    expect(own.part.draft()).toBe('');
    expect(document.activeElement).toBe(own.q('field'));
  });

  it('the pencil opens the text there is; Cancel closes it with nothing saved', async () => {
    const { q, press, type, part, saved } = await render('Лодка', { canEdit: true });
    expect(q('edit')!.getAttribute('aria-label')).toBe('Edit the description');
    await press('edit');
    expect(q<HTMLTextAreaElement>('field')!.value).toBe('Лодка');
    await type('Другое');
    expect(part.draft()).toBe('Другое');
    await press('cancel');
    expect(q('text')!.textContent).toBe('Лодка');
    expect(saved).toEqual([]);
    expect(document.activeElement).toBe(q('edit'));
  });

  it('Save gives the trimmed text, an emptied field null; over 2000 characters Save is off and says why', async () => {
    const { q, press, type, saved } = await render('Лодка', { canEdit: true, draft: 'Лодка' });
    await type('  Лодка\nна Волге \n');
    await press('save');
    await type(' \n ');
    await press('save');
    expect(saved).toEqual(['Лодка\nна Волге', null]);
    expect(q('long')).toBeNull();
    // Spaces around do not count: they are not saved.
    await type(` ${'x'.repeat(2000)} `);
    expect(q<HTMLButtonElement>('save')!.disabled).toBe(false);
    await type('x'.repeat(2001));
    expect(q<HTMLButtonElement>('save')!.disabled).toBe(true);
    expect(q('long')!.textContent.trim()).toBe('At most 2000 characters');
    expect(q('field')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('while it is being saved nothing can be pressed or typed', async () => {
    const { q, componentRef, settle } = await render(null, { canEdit: true, draft: 'Лодка' });
    componentRef.setInput('busy', true);
    await settle();
    expect(q<HTMLButtonElement>('save')!.disabled).toBe(true);
    expect(q<HTMLButtonElement>('cancel')!.disabled).toBe(true);
    expect(q<HTMLTextAreaElement>('field')!.readOnly).toBe(true);
  });

  it('Escape in the field is told; what becomes of the text is for the page', async () => {
    const { q, part, escaped } = await render(null, { canEdit: true, draft: 'Лодка' });
    let reached = 0;
    const page = () => reached++;
    document.body.addEventListener('keydown', page);
    q('field')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.removeEventListener('keydown', page);
    expect(escaped()).toBe(1);
    // The question opens at once: the same press must not close it.
    expect(reached).toBe(0);
    expect(part.draft()).toBe('Лодка');
  });

  it('no literal text in templates', () => {
    expect(literalText(`${UI}/photo-description.html`)).toBe('');
    expect(literalText(`${UI}/leave-description.dialog.html`)).toBe('');
  });
});
