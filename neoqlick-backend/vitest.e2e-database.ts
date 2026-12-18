// The e2e suite creates and deletes users and content, so it must never reach a database nobody
// chose for it. There is no default: the URL has to be set and its database name has to say "test"
// (neoqlick_test in CI and in the local steps). A developer machine often has another project's
// database on localhost:5432, so a fallback there would be wiped silently.
export function requireTestDatabaseUrl(value: string | undefined): string {
  const fix =
    'Set DATABASE_URL to a throwaway database whose name contains "test" (for example ' +
    'postgresql://neoqlick:neoqlick@localhost:5433/neoqlick_test) with the migrations applied.';
  if (value === undefined || value.trim() === '') {
    throw new Error(`e2e tests refuse to start: DATABASE_URL is not set. ${fix}`);
  }
  let name: string;
  try {
    name = decodeURIComponent(new URL(value).pathname.replace(/^\//, ''));
  } catch {
    throw new Error(`e2e tests refuse to start: DATABASE_URL is not a valid URL. ${fix}`);
  }
  if (!/test/i.test(name)) {
    throw new Error(
      `e2e tests refuse to start: the database name "${name}" does not contain "test". ${fix}`,
    );
  }
  return value;
}
