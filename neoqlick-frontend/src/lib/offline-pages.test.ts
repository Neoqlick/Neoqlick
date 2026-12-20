import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SEVEN = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-BR'];

describe.each([
  ['Cruising', 'cruising-offline.html', '/map'],
  ['Swipe', 'swipe-offline.html', '/deck'],
  ['Videochat', 'videochat-offline.html', '/room'],
])('the %s offline page', (name, file, home) => {
  const html = readFileSync(join(process.cwd(), 'public', file), 'utf8');
  const sections = [...html.matchAll(/<section lang="([^"]+)">([\s\S]*?)<\/section>/g)];

  it('has seven language sections in the order en, es, fr, de, it, pt, pt-BR', () => {
    expect(sections.map((match) => match[1])).toEqual(SEVEN);
  });

  it('gives each section a heading, a sentence that names the app and a link to the same home', () => {
    for (const [, lang, body] of sections) {
      expect(body, lang).toMatch(/<h[12][^>]*>[^<]+<\/h[12]>/);
      expect(body, lang).toMatch(/<p>[^<]{30,}<\/p>/);
      expect(body, lang).toContain(name);
      expect(body.match(/<a href="([^"]+)">[^<]+<\/a>/g), lang).toHaveLength(1);
      expect(body, lang).toContain(`<a href="${home}">`);
    }
    // The translated sections are not the English one copied, and the two Portuguese differ.
    const sentences = sections.map((match) => match[2]!.match(/<p>([^<]+)<\/p>/)![1]);
    expect(new Set(sentences).size).toBe(7);
  });

  it('speaks French with “tu” and European Portuguese with “tu”, like the app’s own texts', () => {
    const text = (lang: string) => sections.find((match) => match[1] === lang)![2]!;
    expect(text('fr')).toContain('Tu es hors ligne');
    expect(text('fr')).toContain('Vérifie ta connexion et réessaie.');
    expect(text('fr')).not.toMatch(/\b[Vv](ous|otre|érifiez)\b/);
    expect(text('pt')).toContain('Estás offline');
    expect(text('pt')).toContain('Verifica a tua ligação e tenta novamente.');
    expect(text('pt')).not.toMatch(/Você|você|conexão|sua\b/);
    // Brazilian Portuguese says você and conexão, never tu or ligação.
    expect(text('pt-BR')).toContain('Você está offline');
    expect(text('pt-BR')).toContain('Verifique sua conexão e tente novamente.');
    expect(text('pt-BR')).not.toMatch(/\b[Ee]stás\b|\bverifica\b|\btua\b|ligação/);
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

describe('the Videochat offline page', () => {
  const html = readFileSync(join(process.cwd(), 'public', 'videochat-offline.html'), 'utf8');

  it('says people are connected, not calls, in French and Portuguese', () => {
    expect(html).toContain('pour mettre les personnes en relation');
    expect(html).toContain('para emparelhar chamadas');
  });
});
