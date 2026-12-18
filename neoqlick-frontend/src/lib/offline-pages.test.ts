import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SIX = ['en', 'es', 'fr', 'de', 'it', 'pt'];

describe.each([
  ['Cruising', 'cruising-offline.html', '/map'],
  ['Swipe', 'swipe-offline.html', '/deck'],
  ['Videochat', 'videochat-offline.html', '/room'],
])('the %s offline page', (name, file, home) => {
  const html = readFileSync(join(process.cwd(), 'public', file), 'utf8');
  const sections = [...html.matchAll(/<section lang="([^"]+)">([\s\S]*?)<\/section>/g)];

  it('has six language sections in the order en, es, fr, de, it, pt', () => {
    expect(sections.map((match) => match[1])).toEqual(SIX);
  });

  it('gives each section a heading, a sentence that names the app and a link to the same home', () => {
    for (const [, lang, body] of sections) {
      expect(body, lang).toMatch(/<h[12][^>]*>[^<]+<\/h[12]>/);
      expect(body, lang).toMatch(/<p>[^<]{30,}<\/p>/);
      expect(body, lang).toContain(name);
      expect(body.match(/<a href="([^"]+)">[^<]+<\/a>/g), lang).toHaveLength(1);
      expect(body, lang).toContain(`<a href="${home}">`);
    }
    // Four translated sections are not the English one copied.
    const sentences = sections.map((match) => match[2]!.match(/<p>([^<]+)<\/p>/)![1]);
    expect(new Set(sentences).size).toBe(6);
  });

  it('has one h1 and runs no script', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it('does not name the old product', () => {
    expect(html.toLowerCase()).not.toContain('codeqlick');
  });
});
