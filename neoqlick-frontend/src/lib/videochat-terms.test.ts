import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { VIDEOCHAT_TERMS_VERSION } from './videochat-terms';

describe('Videochat terms version', () => {
  it("is the API's new version, the one of the username shown by default", () => {
    expect(VIDEOCHAT_TERMS_VERSION).toBe('2026-12-01.1');
  });

  it('is dated the same day the rules show', () => {
    expect(en.Videochat.rules.updated).toBe('Version of 1 December 2026');
    expect(es.Videochat.rules.updated).toBe('Versión del 1 de diciembre de 2026');
  });
});
