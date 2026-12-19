import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { envSchema } from './env.schema.js';

const root = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

/**
 * The version a person must accept lives in the code (the schema's default) and is repeated in the
 * production compose file and the two `.env.example` files. A pin that is left behind would keep
 * production on the old rules, so the copies must equal the code.
 */
describe('the rules versions are the same in the code, the compose file and the examples', () => {
  const defaults = envSchema.parse({
    DATABASE_URL: 'postgresql://x',
    JWT_ACCESS_SECRET: 'x'.repeat(64),
  }) as unknown as Record<string, string>;

  it.each(['CRUISING_TERMS_VERSION', 'TERMS_VERSION'])('%s', (key) => {
    const expected = defaults[key];
    expect(expected).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(root('docker-compose.prod.yml')).toContain(`${key}: \${${key}:-${expected}}`);
    // The production .env sets no pin for Cruising (the compose default is the code's): the example
    // keeps it commented, so a copy of the example cannot freeze it on an old version.
    const line = key === 'TERMS_VERSION' ? `\n${key}=${expected}\n` : `\n# ${key}=${expected}\n`;
    expect(root('deploy/.env.example')).toContain(line);
    expect(root('neoqlick-backend/.env.example')).toContain(`# ${key}=${expected}\n`);
  });
});
