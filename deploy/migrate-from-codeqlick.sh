#!/bin/sh
# Copies Neoqlick's data out of Codeqlick's database and uploads into Neoqlick's (architecture 4.19,
# "Data"). Run it from /srv/neoqlick as nqadmin, once, at the cut-over (deploy/cutover.sh does it).
#
#   ./deploy/migrate-from-codeqlick.sh             # DRY RUN: does everything inside a transaction that is rolled back
#   ./deploy/migrate-from-codeqlick.sh --apply     # the same, committed; then copies the uploaded files
#   ./deploy/migrate-from-codeqlick.sh --files-only [--apply]   # only the uploaded files (a re-run after a failed copy)
#   ./deploy/migrate-from-codeqlick.sh --skip-files             # only the database
#
# What it copies (Codeqlick's `codeqlick-prod-db-1` into `neoqlick-prod-db-1`):
#   users with realm NEOQLICK (the columns Neoqlick dropped are left behind: weekly_digest,
#     last_digest_at, monthly_report, registered_at, member_of_id, realm), and for those users their
#     sessions, sso_codes, passkeys, password_reset_tokens, email_change_tokens and activity_log
#     (rows they acted in); signup_tokens of realm NEOQLICK (without the realm);
#   EVERY row of the videochat_*, swipe_*, cruising_* and adult_* tables.
# Not copied: webauthn_challenges (transient), error_groups (Codeqlick's own errors), everything of
# Codeqlick's business (projects, Cloud, ...), and the CODEQLICK accounts.
# Uploaded files: Swipe's and Cruising's volumes whole, and the profile photos of the copied users.
#
# Safety:
#   - Dry run by default. The dry run really loads the data into Neoqlick's database and then rolls
#     back, so every constraint and count is exercised.
#   - One snapshot (REPEATABLE READ) of Codeqlick's database; one transaction in Neoqlick's.
#   - Refuses when any copied table of Neoqlick's database already has rows (a second run, or an admin
#     created before the copy: create the first admin AFTER this script).
#   - Row counts of every table are compared inside the transaction; every foreign key of Neoqlick's
#     schema is verified before COMMIT. A reference to an account outside Neoqlick (a Codeqlick
#     administrator who moderated something) is set to NULL when the column allows it (like
#     ON DELETE SET NULL does) and reported; any other missing reference aborts.
#   - Codeqlick's database is only read. The extract (it holds password hashes) lives in a private
#     temporary folder removed on exit.
# Stop the writers first (deploy/cutover.sh does): changes after the snapshot are not copied.
set -eu

SRC_DB_CONTAINER="${SRC_DB_CONTAINER:-codeqlick-prod-db-1}"
SRC_DB_USER="${SRC_DB_USER:-codeqlick}"
SRC_DB_NAME="${SRC_DB_NAME:-codeqlick}"
SRC_API_CONTAINER="${SRC_API_CONTAINER:-codeqlick-prod-api-1}"
DST_DB_CONTAINER="${DST_DB_CONTAINER:-neoqlick-prod-db-1}"
DST_DB_USER="${DST_DB_USER:-neoqlick}"
DST_DB_NAME="${DST_DB_NAME:-neoqlick}"
DST_API_CONTAINER="${DST_API_CONTAINER:-neoqlick-prod-api-1}"

APPLY=0
FILES_ONLY=0
SKIP_FILES=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --files-only) FILES_ONLY=1 ;;
    --skip-files) SKIP_FILES=1 ;;
    -h | --help)
      sed -n '2,36p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Error: unknown option $arg (see --help)" >&2
      exit 1
      ;;
  esac
done
[ "$FILES_ONLY" -eq 0 ] || [ "$SKIP_FILES" -eq 0 ] || {
  echo "Error: --files-only and --skip-files exclude each other" >&2
  exit 1
}

log() { printf '\n==> %s\n' "$*"; }
fail() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}

# `-c` queries never read the script's own standard input (loops read files through it); the *_stdin
# variants run the script they are given on theirs.
src_psql() { docker exec "$SRC_DB_CONTAINER" psql -X -q -At -v ON_ERROR_STOP=1 -U "$SRC_DB_USER" -d "$SRC_DB_NAME" "$@"; }
dst_psql() { docker exec "$DST_DB_CONTAINER" psql -X -q -At -v ON_ERROR_STOP=1 -U "$DST_DB_USER" -d "$DST_DB_NAME" "$@"; }
src_psql_stdin() { docker exec -i "$SRC_DB_CONTAINER" psql -X -q -At -v ON_ERROR_STOP=1 -U "$SRC_DB_USER" -d "$SRC_DB_NAME"; }
dst_psql_stdin() { docker exec -i "$DST_DB_CONTAINER" psql -X -q -At -v ON_ERROR_STOP=1 -U "$DST_DB_USER" -d "$DST_DB_NAME"; }

# The accounts of Neoqlick in Codeqlick's database.
NEO="(SELECT id FROM users WHERE realm = 'NEOQLICK')"
# Tables of the first group, and the column that ties each to its user.
USER_TABLES="users sessions sso_codes passkeys password_reset_tokens email_change_tokens signup_tokens activity_log"
# The columns Neoqlick's schema dropped (table:column): the only ones allowed to be left behind.
DROPPED_OK="users:weekly_digest users:last_digest_at users:monthly_report users:registered_at users:member_of_id users:realm sso_codes:realm signup_tokens:realm"

docker inspect "$SRC_DB_CONTAINER" >/dev/null 2>&1 || fail "$SRC_DB_CONTAINER isn't running"
docker inspect "$DST_DB_CONTAINER" >/dev/null 2>&1 || fail "$DST_DB_CONTAINER isn't running: do the first deploy first"

WORK="$(umask 077 && mktemp -d "${TMPDIR:-/tmp}/neoqlick-migrate.XXXXXX")"
trap 'rm -rf "${WORK:?}"' EXIT INT TERM

# ----------------------------------------------------------------------------------------------------
# Files
# ----------------------------------------------------------------------------------------------------
# The Docker volume mounted at $2 in container $1.
volume_of() {
  docker inspect -f '{{range .Mounts}}{{if eq .Destination "'"$2"'"}}{{.Name}}{{end}}{{end}}' "$1"
}

copy_files() {
  log "Uploaded files"
  docker inspect "$SRC_API_CONTAINER" >/dev/null 2>&1 || fail "$SRC_API_CONTAINER isn't running (its volumes tell where the files are)"
  docker inspect "$DST_API_CONTAINER" >/dev/null 2>&1 || fail "$DST_API_CONTAINER doesn't exist: do the first deploy first"
  image="$(docker inspect -f '{{.Config.Image}}' "$DST_DB_CONTAINER")"
  for dir in swipe-uploads cruising-uploads uploads; do
    from="$(volume_of "$SRC_API_CONTAINER" "/app/$dir")"
    to="$(volume_of "$DST_API_CONTAINER" "/app/$dir")"
    [ -n "$from" ] || fail "$SRC_API_CONTAINER has no volume at /app/$dir"
    [ -n "$to" ] || fail "$DST_API_CONTAINER has no volume at /app/$dir"
    # One-off containers of the database image (already on the server) read and write the volumes.
    run="docker run --rm --entrypoint sh -v $from:/from:ro -v $to:/to $image -c"
    run_stdin="docker run --rm -i --entrypoint sh -v $from:/from:ro -v $to:/to $image -c"
    before="$($run 'find /to -type f | wc -l')"
    [ "$before" -eq 0 ] || fail "the volume $to already has $before files: refusing to mix them with Codeqlick's"
    if [ "$dir" = uploads ]; then
      # Only the profile photos of the copied users (the rest of the volume is Codeqlick's).
      src_psql -c "SELECT avatar_key FROM users WHERE realm = 'NEOQLICK' AND avatar_key IS NOT NULL" >"$WORK/avatar_keys.txt"
      grep -E '^[A-Za-z0-9._-]+$' "$WORK/avatar_keys.txt" >"$WORK/avatars.txt" || true
      wanted="$(wc -l <"$WORK/avatars.txt" | tr -d ' ')"
      echo "uploads: $wanted profile photos referenced by the copied users"
      if [ "$APPLY" -eq 1 ]; then
        copied="$($run_stdin 'mkdir -p /to/avatars; while read -r key; do if [ -f "/from/avatars/$key" ]; then cp -a "/from/avatars/$key" /to/avatars/; fi; done; find /to -type f | wc -l' \
          <"$WORK/avatars.txt")"
        echo "uploads: $copied of those photos copied (the others have no file)"
      fi
    else
      count="$($run 'find /from -type f | wc -l')"
      size="$($run 'du -sh /from | cut -f1')"
      echo "$dir: $count files, $size"
      if [ "$APPLY" -eq 1 ]; then
        $run 'cp -a /from/. /to/'
        after="$($run 'find /to -type f | wc -l')"
        [ "$after" -eq "$count" ] || fail "$dir: $count files in Codeqlick's volume, $after copied"
        echo "$dir: copied, counts match ($after)"
      fi
    fi
  done
  [ "$APPLY" -eq 1 ] || echo "Dry run: no file was copied."
}

if [ "$FILES_ONLY" -eq 1 ]; then
  copy_files
  exit 0
fi

# ----------------------------------------------------------------------------------------------------
# 1. The tables and columns
# ----------------------------------------------------------------------------------------------------
log "Comparing the two schemas"
user_in_list="$(for t in $USER_TABLES; do printf "'%s'," "$t"; done)"
table_filter="table_name IN (${user_in_list%,}) OR table_name ~ '^(videochat|swipe|cruising|adult)_'"
tables_sql="SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND ($table_filter) ORDER BY 1"

src_psql -c "$tables_sql" >"$WORK/src_tables.txt"
dst_psql -c "$tables_sql" >"$WORK/dst_tables.txt"
for t in $USER_TABLES; do
  grep -qx "$t" "$WORK/dst_tables.txt" || fail "Neoqlick's database has no table $t: is it migrated?"
  grep -qx "$t" "$WORK/src_tables.txt" || fail "Codeqlick's database has no table $t"
done
extra="$(comm -23 "$WORK/src_tables.txt" "$WORK/dst_tables.txt" | tr '\n' ' ')"
[ -z "$extra" ] || fail "Codeqlick has tables Neoqlick's schema doesn't: $extra(their rows would be lost)"
missing="$(comm -13 "$WORK/src_tables.txt" "$WORK/dst_tables.txt" | tr '\n' ' ')"
[ -z "$missing" ] || fail "Neoqlick's schema has tables Codeqlick's doesn't: $missing(is Codeqlick's database up to date?)"
echo "$(wc -l <"$WORK/dst_tables.txt" | tr -d ' ') tables to copy."

in_list="$(sed "s/.*/'&',/" "$WORK/dst_tables.txt" | tr -d '\n')"
cols_sql() {
  # table|column|needs a value (a column that has no default and isn't nullable)
  printf "SELECT table_name || '|' || column_name || '|' || CASE WHEN is_nullable = 'YES' OR column_default IS NOT NULL OR is_identity = 'YES' THEN 'optional' ELSE 'required' END FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN (%s) ORDER BY table_name, ordinal_position" "${in_list%,}"
}
dst_psql -c "$(cols_sql)" >"$WORK/dst_cols.txt"
src_psql -c "$(cols_sql)" >"$WORK/src_cols.txt"
cut -d'|' -f1,2 "$WORK/dst_cols.txt" | sort >"$WORK/dst_keys.txt"
cut -d'|' -f1,2 "$WORK/src_cols.txt" | sort >"$WORK/src_keys.txt"

# Columns only in Codeqlick: allowed only when they are the dropped ones.
comm -23 "$WORK/src_keys.txt" "$WORK/dst_keys.txt" | tr '|' ':' >"$WORK/dropped.txt"
unexpected=""
while IFS= read -r key; do
  case " $DROPPED_OK " in *" $key "*) ;; *) unexpected="$unexpected $key" ;; esac
done <"$WORK/dropped.txt"
[ -z "$unexpected" ] || fail "columns of Codeqlick's schema that Neoqlick's lacks and aren't on the list of dropped ones:$unexpected"
echo "Columns left behind: $(tr '\n' ' ' <"$WORK/dropped.txt")"
# Columns only in Neoqlick: allowed only when they can take a default.
comm -13 "$WORK/src_keys.txt" "$WORK/dst_keys.txt" | tr '|' ':' >"$WORK/added.txt"
needed=""
while IFS= read -r key; do
  tbl="${key%%:*}"
  col="${key#*:}"
  grep -qx "$tbl|$col|required" "$WORK/dst_cols.txt" && needed="$needed $key"
done <"$WORK/added.txt"
[ -z "$needed" ] || fail "Neoqlick's schema has required columns Codeqlick's lacks (no value to copy):$needed"

# Nullable single-column foreign keys to users: values that aren't a Neoqlick account become NULL.
dst_psql -c "SELECT c.conrelid::regclass::text || '|' || a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass AND array_length(c.conkey, 1) = 1 AND NOT a.attnotnull ORDER BY 1" >"$WORK/nullable_user_fks.txt"

# ----------------------------------------------------------------------------------------------------
# 2. Neoqlick's database must be empty
# ----------------------------------------------------------------------------------------------------
log "Checking that Neoqlick's database is empty"
dst_psql -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL" >"$WORK/migrations.txt"
[ "$(cat "$WORK/migrations.txt")" -gt 0 ] || fail "Neoqlick's database has no applied migration: start the API once (the first deploy)"
nonempty=""
while IFS= read -r t; do
  n="$(dst_psql -c "SELECT count(*) FROM \"$t\"")"
  [ "$n" -eq 0 ] || nonempty="$nonempty $t($n)"
done <"$WORK/dst_tables.txt"
[ -z "$nonempty" ] || fail "Neoqlick's database already has rows in:$nonempty
Refusing to copy over them. After a copy that was committed, only the files may still be missing: --files-only --apply. To start over, restore Neoqlick's empty database from a backup taken before."
echo "Empty: ok."

# ----------------------------------------------------------------------------------------------------
# 3. Extract (one snapshot of Codeqlick's database) as a script for Neoqlick's
# ----------------------------------------------------------------------------------------------------
log "Extracting from Codeqlick's database"
EXTRACT="$WORK/extract.sql"
{
  printf '%s\n' '\set ON_ERROR_STOP on' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'
  while IFS= read -r t; do
    # The table's columns: Neoqlick's, in its order, that Codeqlick's table also has.
    ordered="$(grep "^$t|" "$WORK/dst_cols.txt" | cut -d'|' -f2 | while IFS= read -r c; do
      if grep -qx "$t|$c" "$WORK/src_keys.txt"; then printf '%s\n' "$c"; fi
    done)"
    case "$t" in
      users | signup_tokens) where="realm = 'NEOQLICK'" ;;
      sessions | sso_codes | passkeys | password_reset_tokens | email_change_tokens) where="user_id IN $NEO" ;;
      activity_log) where="actor_id IN $NEO" ;;
      *) where="true" ;;
    esac
    names=""
    exprs=""
    for c in $ordered; do
      names="$names, \"$c\""
      if grep -qx "$t|$c" "$WORK/nullable_user_fks.txt"; then
        exprs="$exprs, CASE WHEN \"$c\" IN $NEO THEN \"$c\" END AS \"$c\""
      else
        exprs="$exprs, \"$c\""
      fi
    done
    names="${names#, }"
    exprs="${exprs#, }"
    printf '%s\n' "\\echo 'COPY \"$t\" ($names) FROM STDIN;'"
    printf '%s\n' "COPY (SELECT $exprs FROM \"$t\" WHERE $where) TO STDOUT;"
    printf '%s\n' "\\echo '\\\\.'"
    echo "SELECT format('SELECT pg_temp.expect(%L, %s);', '$t', count(*)) FROM \"$t\" WHERE $where;"
    for c in $ordered; do
      if grep -qx "$t|$c" "$WORK/nullable_user_fks.txt"; then
        printf '%s\n' "SELECT format('--@report %s.%s: %s references outside Neoqlick set to NULL', '$t', '$c', count(*)) FROM \"$t\" WHERE $where AND \"$c\" IS NOT NULL AND \"$c\" NOT IN $NEO;"
      fi
    done
  done <"$WORK/dst_tables.txt"
  printf '%s\n' 'COMMIT;'
} >"$EXTRACT"
src_psql_stdin <"$EXTRACT" >"$WORK/body.sql"
echo "Extracted $(grep -c '^COPY ' "$WORK/body.sql") tables ($(du -h "$WORK/body.sql" | cut -f1))."

# ----------------------------------------------------------------------------------------------------
# 4. Load into Neoqlick's database, in one transaction
# ----------------------------------------------------------------------------------------------------
LOAD="$WORK/load.sql"
{
  printf '%s\n' '\set ON_ERROR_STOP on' 'BEGIN;'
  # The tables are loaded in any order: foreign keys are verified below instead (needs the
  # database's own superuser, which the container's user is).
  printf '%s\n' 'SET LOCAL session_replication_role = replica;'
  cat <<'SQL'
CREATE FUNCTION pg_temp.expect(tbl text, expected bigint) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE got bigint;
BEGIN
  EXECUTE format('SELECT count(*) FROM public.%I', tbl) INTO got;
  IF got <> expected THEN
    RAISE EXCEPTION 'row count of %: % in Codeqlick, % copied', tbl, expected, got;
  END IF;
  RAISE NOTICE '% rows: % (matches Codeqlick)', tbl, got;
END
$f$;
SQL
  cat "$WORK/body.sql"
  cat <<'SQL'
DO $check$
DECLARE r record; bad bigint; problems text := '';
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS child, c.confrelid::regclass AS parent,
      (SELECT string_agg(format('c.%I = p.%I', ca.attname, pa.attname), ' AND ' ORDER BY k.ord)
         FROM unnest(c.conkey, c.confkey) WITH ORDINALITY k(ck, pk, ord)
         JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = k.ck
         JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = k.pk) AS on_clause,
      (SELECT string_agg(format('c.%I IS NOT NULL', ca.attname), ' AND ')
         FROM unnest(c.conkey) ck JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = ck) AS not_null
    FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
  LOOP
    EXECUTE format('SELECT count(*) FROM %s c WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s)',
      r.child, r.not_null, r.parent, r.on_clause) INTO bad;
    IF bad > 0 THEN
      problems := problems || format(E'\n  %s: %s rows of %s point to a row of %s that wasn''t copied', r.conname, bad, r.child, r.parent);
    END IF;
  END LOOP;
  IF problems <> '' THEN
    RAISE EXCEPTION 'broken foreign keys (data that references something outside Neoqlick):%', problems;
  END IF;
  RAISE NOTICE 'every foreign key checks out';
END
$check$;
SQL
  if [ "$APPLY" -eq 1 ]; then printf '%s\n' 'COMMIT;'; else printf '%s\n' 'ROLLBACK;'; fi
} >"$LOAD"

log "Loading into Neoqlick's database ($([ "$APPLY" -eq 1 ] && echo 'COMMITTED' || echo 'dry run, rolled back'))"
grep '^--@report ' "$WORK/body.sql" | sed 's/^--@report /note: /' || true
if dst_psql_stdin <"$LOAD" >"$WORK/load.out" 2>&1; then
  sed 's/^psql:[^ ]* //; s/^NOTICE:  //' "$WORK/load.out" | grep -v '^$'
else
  sed 's/^psql:[^ ]* //; s/^NOTICE:  //' "$WORK/load.out" >&2
  fail "the load failed; nothing was written (the transaction was rolled back)"
fi

if [ "$APPLY" -eq 1 ]; then
  echo
  echo "Committed. Row counts matched and every foreign key checked out."
else
  echo
  echo "Dry run: the transaction was rolled back; nothing was written."
fi

if [ "$SKIP_FILES" -eq 0 ]; then copy_files; fi
if [ "$APPLY" -eq 0 ]; then
  echo
  echo "To do it for real: ./deploy/migrate-from-codeqlick.sh --apply"
fi
