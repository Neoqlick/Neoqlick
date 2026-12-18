// The e2e suite creates and deletes users and content, so it must never reach a database nobody
// chose for it. There is no default: the URL has to be set, use the postgres protocol, and its
// database name has to contain "test" as a whole word (neoqlick_test in CI and in the local steps;
// "contest" or "neoqlick_latest" do not count). A developer machine often has another project's
// database on localhost:5432, so a fallback there would be wiped silently.
export function requireTestDatabaseUrl(value: string | undefined): string {
  const fix =
    'Set DATABASE_URL to a throwaway database whose name has "test" as a whole word (for example ' +
    'postgresql://neoqlick:neoqlick@127.0.0.1:55433/neoqlick_test) with the migrations applied.';
  if (value === undefined || value.trim() === '') {
    throw new Error(`e2e tests refuse to start: DATABASE_URL is not set. ${fix}`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`e2e tests refuse to start: DATABASE_URL is not a valid URL. ${fix}`);
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(
      `e2e tests refuse to start: DATABASE_URL must use postgres: or postgresql:, not "${url.protocol}". ${fix}`,
    );
  }
  // Only the path is the database name: the query and the fragment can say anything.
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/(^|[_-])test([_-]|$)/i.test(name)) {
    throw new Error(
      `e2e tests refuse to start: the database name "${name}" does not contain "test" as a whole word. ${fix}`,
    );
  }
  return value;
}
