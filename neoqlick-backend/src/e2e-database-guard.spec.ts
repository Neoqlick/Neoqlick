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
      /"neoqlick" does not contain "test" as a whole word/,
    );
    expect(() => requireTestDatabaseUrl('postgresql://u:p@localhost:5432/')).toThrow(/test/);
    // "test" in the user or host does not count, only the database name.
    expect(() => requireTestDatabaseUrl('postgresql://test:test@test-host:5432/prod')).toThrow(
      /whole word/,
    );
  });

  it('refuses other protocols, even with test in the URL', () => {
    expect(() => requireTestDatabaseUrl('socket:/var/run/test?db=prod')).toThrow(/postgres/);
    expect(() => requireTestDatabaseUrl('mysql://u:p@h/neoqlick_test')).toThrow(/postgres/);
  });

  it('looks only at the path, not the query or the fragment', () => {
    expect(() => requireTestDatabaseUrl('postgresql://u:p@localhost/prod?schema=test')).toThrow(
      /"prod"/,
    );
    expect(() => requireTestDatabaseUrl('postgresql://u:p@localhost/prod#test')).toThrow(/"prod"/);
  });

  it('requires test as a whole word in the name', () => {
    for (const name of ['neoqlick_latest', 'contest', 'testing', 'attestation']) {
      expect(() => requireTestDatabaseUrl(`postgresql://u:p@h/${name}`)).toThrow(/whole word/);
    }
    for (const name of ['test', 'neoqlick_test', 'test_neoqlick', 'nq-test-1', 'NEOQLICK_TEST']) {
      expect(requireTestDatabaseUrl(`postgres://u:p@h/${name}`)).toContain(name);
    }
  });

  it('accepts a database whose name contains test and returns the URL unchanged', () => {
    const url = 'postgresql://neoqlick:neoqlick@localhost:5433/neoqlick_test';
    expect(requireTestDatabaseUrl(url)).toBe(url);
    expect(requireTestDatabaseUrl('postgresql://u:p@db/Test_1?schema=public')).toContain('Test_1');
  });
});
