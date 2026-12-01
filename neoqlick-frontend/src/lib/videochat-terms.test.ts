import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { VIDEOCHAT_TERMS_VERSION } from './videochat-terms';

describe('Videochat terms version', () => {
  it("is the API's own: otherwise nobody could accept the rules", () => {
    const api = readFileSync(
      '../neoqlick-backend/src/modules/videochat/videochat.schemas.ts',
      'utf8',
    );
    expect(api).toContain(`VIDEOCHAT_TERMS_VERSION = '${VIDEOCHAT_TERMS_VERSION}'`);
  });

  it('is dated the same day the rules show', () => {
    expect(en.Videochat.rules.updated).toBe('Version of 1 December 2026');
    expect(es.Videochat.rules.updated).toBe('Versión del 1 de diciembre de 2026');
  });
});
