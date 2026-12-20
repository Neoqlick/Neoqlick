import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Icon } from './Icon';
import { ICONS, type IconName } from './icons';

const SRC = join(import.meta.dirname, '..', '..');
const NAMES = Object.keys(ICONS) as IconName[];

function sources(): { name: string; text: string }[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });
  return walk(SRC).map((path) => ({
    name: relative(SRC, path).split(sep).join('/'),
    text: readFileSync(path, 'utf8'),
  }));
}

describe('Icon', () => {
  it('is decoration by default: hidden from screen readers, no role', () => {
    const html = renderToStaticMarkup(<Icon name="bell" />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).not.toContain('role=');
    expect(html).not.toContain('aria-label');
  });

  it('says what it is when it is given a label, and is then not hidden', () => {
    const html = renderToStaticMarkup(<Icon name="bell" label="Notifications" />);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Notifications"');
    expect(html).not.toContain('aria-hidden');
  });

  it('draws every icon in the same 24 px box, stroke and colour', () => {
    for (const name of NAMES) {
      const html = renderToStaticMarkup(<Icon name={name} />);
      expect(html, name).toContain('viewBox="0 0 24 24"');
      expect(html, name).toContain('stroke="currentColor"');
      expect(html, name).toContain('stroke-width="2"');
      expect(html, name).toContain('fill="none"');
    }
  });

  it('has a size per class, never a width written on the element', () => {
    const html = renderToStaticMarkup(<Icon name="bell" size="lg" />);
    expect(html).not.toMatch(/\swidth=|\sheight=/);
    expect(html).toMatch(/class="[^"]*_icon_[^"]*_lg_/);
  });
});

describe('the icon set', () => {
  it('has paths only: no colour, no stroke width, no size of its own', () => {
    for (const name of NAMES) {
      const markup = ICONS[name];
      expect(markup, name).not.toMatch(/#[0-9a-f]{3,8}|rgb|hsl/i);
      expect(markup, name).not.toMatch(/stroke-width|viewBox|\swidth="\d+"\s*\/?>?$/);
      // A solid shape says so; everything else is drawn with the stroke.
      for (const fill of markup.matchAll(/fill="([^"]*)"/g))
        expect(fill[1], name).toBe('currentColor');
    }
  });

  it('has no icon that nothing uses', () => {
    const code = sources().filter(({ name }) => name !== 'components/ui/icons.ts');
    const unused = NAMES.filter(
      (name) => !code.some(({ text }) => new RegExp(`['"]${name}['"]`).test(text)),
    );
    expect(unused).toEqual([]);
  });

  it('is the only place that draws an icon: other SVGs are the logo, artwork and charts', () => {
    const DRAWINGS = [
      'app/[locale]/neoqlick/page.tsx', // the brand device (the logo's two circles)
      'components/app/BarChart.tsx',
      'components/brand/Logo.tsx',
      'components/landing/CruisingArt.tsx',
      'components/landing/LandingParts.tsx', // the brand mark as a feature bullet
      'components/landing/SwipeArt.tsx',
      'components/landing/VideochatArt.tsx',
      'components/ui/Icon.tsx',
      'lib/og-image.tsx', // the share image, drawn by its own renderer
    ];
    const adHoc = sources()
      .filter(({ name }) => !DRAWINGS.includes(name))
      .filter(({ text }) => /<svg[\s>]/.test(text))
      .map(({ name }) => name);
    expect(adHoc).toEqual([]);
  });

  it('never draws an icon as a text glyph in a button or a badge', () => {
    // The glyphs the site used as icons before the set: a different weight on every platform.
    const glyphs = /[✕↺☰⟲☼⚠]|[★☆♥❤](?!️)/;
    const found = sources()
      .filter(({ name }) => !/^(lib|app\/\[locale\]\/admin)/.test(name))
      .filter(({ name }) => !/spot-layer|WeekStats/.test(name))
      .flatMap(({ name, text }) =>
        text
          .split(/\r?\n/)
          .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
          .filter((line) => glyphs.test(line))
          .map((line) => `${name}: ${line.trim()}`),
      );
    expect(found).toEqual([]);
  });
});
