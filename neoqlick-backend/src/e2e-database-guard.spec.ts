import { describe, expect, it } from 'vitest';
import { requireTestDatabaseUrl } from '../vitest.e2e-database.js';

describe('requireTestDatabaseUrl', () => {
  it('refuses an unset or empty URL, so there is no default database', () => {
    expect(() => requireTestDatabaseUrl(undefined)).toThrow(/DATABASE_URL is not set/);
    expect(() => requireTestDatabaseUrl('  ')).toThrow(/DATABASE_URL is not set/);
  });

  it('refuses a URL that does not parse', () => {
    expect(() => requireTestDatabaseUrl('not a url')).toThrow(/not a valid URL/);
  });

  it('refuses a database whose name does not say test, even on the usual port', () => {
    expect(() => requireTestDatabaseUrl('postgresql://u:p@localhost:5432/neoqlick')).toThrow(
      /"neoqlick" does not contain "test"/,
    );
    expect(() => requireTestDatabaseUrl('postgresql://u:p@localhost:5432/')).toThrow(/test/);
    // "test" in the user or host does not count, only the database name.
    expect(() => requireTestDatabaseUrl('postgresql://test:test@test-host:5432/prod')).toThrow(
      /does not contain "test"/,
    );
  });

  it('accepts a database whose name contains test and returns the URL unchanged', () => {
    const url = 'postgresql://neoqlick:neoqlick@localhost:5433/neoqlick_test';
    expect(requireTestDatabaseUrl(url)).toBe(url);
    expect(requireTestDatabaseUrl('postgresql://u:p@db/Test_1?schema=public')).toContain('Test_1');
  });
});
