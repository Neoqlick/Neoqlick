// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { formSnapshot, isDirty, leavesPage } from './form-dirty';

function form(html: string): HTMLFormElement {
  document.body.innerHTML = `<form>${html}</form>`;
  return document.querySelector('form') as HTMLFormElement;
}

describe('does a form hold changes nobody saved?', () => {
  it('is clean as it was opened and dirty once a field differs', () => {
    const f = form('<input name="a" value="x"><input type="checkbox" name="b" checked>');
    const clean = formSnapshot(f);
    expect(isDirty(f, clean)).toBe(false);
    (f.elements.namedItem('a') as HTMLInputElement).value = 'y';
    expect(isDirty(f, clean)).toBe(true);
    (f.elements.namedItem('a') as HTMLInputElement).value = 'x';
    expect(isDirty(f, clean)).toBe(false);
    (f.elements.namedItem('b') as HTMLInputElement).checked = false;
    expect(isDirty(f, clean)).toBe(true);
  });

  it('sees a chip chosen and unchosen again as no change', () => {
    const f = form(
      '<input type="checkbox" name="i" value="a"><input type="checkbox" name="i" value="b">',
    );
    const clean = formSnapshot(f);
    const [a] = f.querySelectorAll<HTMLInputElement>('input');
    a!.checked = true;
    expect(isDirty(f, clean)).toBe(true);
    a!.checked = false;
    expect(isDirty(f, clean)).toBe(false);
  });
});

describe('does a click leave the page?', () => {
  const here = { href: 'https://swipe.neoqlick.com/es/me/profile' };
  const link = (href: string, extra: Record<string, string> = {}) => {
    const a = document.createElement('a');
    a.setAttribute('href', href);
    for (const [key, value] of Object.entries(extra)) a.setAttribute(key, value);
    return a;
  };

  it('does for a link to another page, of this site or another', () => {
    expect(leavesPage(link('https://swipe.neoqlick.com/es/me'), here)).toBe(true);
    expect(leavesPage(link('https://account.neoqlick.com/es'), here)).toBe(true);
  });

  it('does not for the same page, an anchor on it, a new tab, a download or a mail link', () => {
    expect(leavesPage(link('https://swipe.neoqlick.com/es/me/profile#x'), here)).toBe(false);
    expect(leavesPage(link('https://swipe.neoqlick.com/es/me', { target: '_blank' }), here)).toBe(
      false,
    );
    expect(leavesPage(link('https://swipe.neoqlick.com/f.pdf', { download: '' }), here)).toBe(
      false,
    );
    expect(leavesPage(link('mailto:hello@neoqlick.com'), here)).toBe(false);
  });
});
