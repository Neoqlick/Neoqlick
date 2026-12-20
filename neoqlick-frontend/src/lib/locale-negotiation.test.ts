import { describe, expect, it } from 'vitest';
import { routing, SITE_LOCALES } from '@/i18n/routing';
import { negotiateLocale } from './locale-negotiation';

const ALL = routing.locales;

describe('negotiateLocale', () => {
  it.each([
    ['pt-BR', 'pt-br'],
    ['pt-br', 'pt-br'],
    ['PT-BR', 'pt-br'],
    ['pt-BR,pt;q=0.9,en;q=0.8', 'pt-br'],
    ['pt', 'pt'],
    ['pt-PT', 'pt'],
    ['pt-PT,pt;q=0.9,en;q=0.8', 'pt'],
    ['pt-AO', 'pt'],
    ['pt-MZ,en;q=0.5', 'pt'],
    ['en-GB,en;q=0.9,pt-BR;q=0.8', 'en'],
    ['en;q=0.5,pt-BR;q=0.9', 'pt-br'],
    ['fr-CA', 'fr'],
    ['es-MX,es;q=0.9', 'es'],
    ['zh-CN,pt-BR;q=0.5', 'pt-br'],
    ['pt-BR;q=0', null],
    ['ja', null],
    ['*', null],
    ['', null],
    ['not a language', null],
  ])('answers %j with %j', (header, expected) => {
    expect(negotiateLocale(header, ALL)).toBe(expected);
  });

  it('answers nothing for a missing header', () => {
    expect(negotiateLocale(null, ALL)).toBeNull();
    expect(negotiateLocale(undefined, ALL)).toBeNull();
  });

  it('never sends a Portuguese visitor to the other Portuguese', () => {
    // A host with only one of them (a test double) never answers the other one's visitors.
    expect(negotiateLocale('pt-BR', ['en', 'pt'])).toBeNull();
    expect(negotiateLocale('pt-BR,en;q=0.5', ['en', 'pt'])).toBe('en');
    expect(negotiateLocale('pt-PT', ['en', 'pt-br'])).toBeNull();
    expect(negotiateLocale('pt-PT,en;q=0.5', ['en', 'pt-br'])).toBe('en');
    expect(negotiateLocale('pt-BR,en;q=0.5', ['en', 'es'])).toBe('en');
  });

  it('gives the admin host (English and Spanish) no Portuguese at all', () => {
    expect(negotiateLocale('pt-BR,es;q=0.5', SITE_LOCALES)).toBe('es');
    expect(negotiateLocale('pt-BR', SITE_LOCALES)).toBeNull();
    expect(negotiateLocale('pt-PT', SITE_LOCALES)).toBeNull();
  });
});
