import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// Class names as they are written in the stylesheet (a stand-in for the CSS module's hashed names).
vi.mock('./Button.module.css', () => ({
  default: new Proxy({}, { get: (_, name) => (typeof name === 'string' ? name : undefined) }),
}));

const { buttonClassName } = await import('./buttonStyles');

const classes = (...args: Parameters<typeof buttonClassName>) =>
  buttonClassName(...args).split(' ');

describe('buttonClassName', () => {
  it('defaults to a primary md button (44 px), with no size class', () => {
    expect(classes({})).toEqual(['button', 'primary']);
    expect(classes({ size: 'md' })).toEqual(['button', 'primary']);
  });

  it('adds the size class for sm (36 px) and lg (52 px)', () => {
    expect(classes({ size: 'sm' })).toEqual(['button', 'primary', 'sm']);
    expect(classes({ size: 'lg' })).toEqual(['button', 'primary', 'lg']);
  });

  it('keeps the variant, size and the caller class, in that order', () => {
    expect(classes({ variant: 'secondary', size: 'lg', className: 'mine' })).toEqual([
      'button',
      'secondary',
      'lg',
      'mine',
    ]);
  });

  it('has a link, a danger, a ghost and a publish variant, and no ink or outline', () => {
    expect(classes({ variant: 'link' })).toEqual(['button', 'link']);
    expect(classes({ variant: 'danger', size: 'sm' })).toEqual(['button', 'danger', 'sm']);
    expect(classes({ variant: 'ghost' })).toEqual(['button', 'ghost']);
    expect(classes({ variant: 'publish' })).toEqual(['button', 'publish']);
  });

  it('is at its own width unless it is a menu row', () => {
    expect(classes({})).not.toContain('menuRow');
    expect(classes({ menuRow: true, size: 'sm' })).toEqual(['button', 'primary', 'sm', 'menuRow']);
  });

  it('adds onDark for the dark surfaces, after the width classes', () => {
    expect(classes({ variant: 'secondary', onDark: true })).toEqual([
      'button',
      'secondary',
      'onDark',
    ]);
  });

  it('adds iconOnly for a round button with only an icon, and not otherwise', () => {
    expect(classes({ variant: 'ghost', iconOnly: true, onDark: true })).toEqual([
      'button',
      'ghost',
      'onDark',
      'iconOnly',
    ]);
    expect(classes({})).not.toContain('iconOnly');
  });

  it('makes an icon button a 44 px circle whatever its variant, and a pressed toggle visible', () => {
    const css = readFileSync(join(import.meta.dirname, 'Button.module.css'), 'utf8');
    expect(css).toMatch(
      /\.button\.iconOnly,[^{]*\{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*border-radius:\s*50%/,
    );
    expect(css).toMatch(/\.secondary\[aria-pressed='true'\]/);
    expect(css).toMatch(/\.onDark\.iconOnly/);
  });

  it('gives a focused button on a dark surface a white ring with a night halo (--ring-on-dark)', () => {
    for (const file of ['Button.module.css', 'Chip.module.css']) {
      const css = readFileSync(join(import.meta.dirname, file), 'utf8');
      expect(css, file).toMatch(
        /\.onDark:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--color-white\);[^}]*box-shadow:\s*var\(--ring-on-dark\)/,
      );
    }
  });

  it('keeps the ink text of publish, and the white of primary and danger, on hover too', () => {
    // A link styled as a button gets the page's `a:hover` colour unless the hover rule sets it.
    const css = readFileSync(join(import.meta.dirname, 'Button.module.css'), 'utf8');
    expect(css).toMatch(/\.publish,\s*\.publish:hover\s*\{[^}]*color:\s*var\(--color-ink\)/);
    expect(css).toMatch(/\.primary,\s*\.primary:hover\s*\{[^}]*color:\s*var\(--color-white\)/);
    expect(css).toMatch(/\.danger,\s*\.danger:hover\s*\{[^}]*color:\s*var\(--color-white\)/);
  });
});
