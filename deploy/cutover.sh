#!/bin/sh
# The Neoqlick cut-over (architecture 4.19, "Order", step 3): moves neoqlick.com and its hosts from
# Codeqlick's stack to this one. Run it ONCE, from /srv/neoqlick, after deploy/setup-server.sh and
# the first deploy (deploy/README.md, "Cut-over"):
#
#   sudo ./deploy/cutover.sh --dry-run      # checks everything, rehearses the data copy (rolled back), shows the Nginx diff; changes nothing
#   sudo ./deploy/cutover.sh                # does it (asks you to type CUTOVER first; --yes skips the question)
#   sudo ./deploy/cutover.sh --rollback     # routes the hosts back to Codeqlick's stack
#
# What it does, in order (the hosts are neoqlick.com, www., account., api., cruising., swipe. and
# videochat.; stats.neoqlick.com stays Codeqlick's Umami; admin.neoqlick.com is already new):
#   0. Preconditions: this stack is healthy, Codeqlick's is running, every site and certificate is
#      there, and deploy/setup-nginx.sh has published admin.neoqlick.com (DNS record, site, certificate:
#      it runs it for you).
#   1. Backs up both databases to backups/cutover-<time>/ (custom-format dumps, checked readable).
#   2. Maintenance: every host answers 503 with a short page (Nginx), so Codeqlick's stack stops
#      receiving Neoqlick's writes. The original sites are kept as <site>.conf.bak-nqcutover-<time>.
#   3. Copies the data and the uploaded files (deploy/migrate-from-codeqlick.sh: a dry run, then
#      --apply). A failure up to here puts the original sites back at once: nothing changed for anyone.
#   4. Restarts api and web, so they start from the copied data.
#   5. Switches the sites to this stack: the saved originals (certbot's TLS settings and all) with
#      Codeqlick's loopback ports replaced by this stack's, checks `nginx -t` and reloads.
#   6. Checks every host (HTTP 200, no "codeqlick" in the page, API health) and prints what to do next.
#
# After step 5 the new stack takes writes: a rollback then loses what happened on it since. Nothing
# here touches another project's sites (/srv/domfeliu, /srv/circlesfera*) or Codeqlick's data (it
# is only read; the Codeqlick clean-up is a separate pull request).
set -eu

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
ENV_FILE="$ROOT/.env"
CQ_DIR="${CODEQLICK_DIR:-/srv/codeqlick}"
CQ_ENV="$CQ_DIR/.env"
CQ_DB="${SRC_DB_CONTAINER:-codeqlick-prod-db-1}"
CQ_API="${SRC_API_CONTAINER:-codeqlick-prod-api-1}"
NQ_DB="${DST_DB_CONTAINER:-neoqlick-prod-db-1}"
AVAILABLE_DIR="${NGINX_AVAILABLE_DIR:-/etc/nginx/sites-available}"
ENABLED_DIR="${NGINX_ENABLED_DIR:-/etc/nginx/sites-enabled}"
LE_DIR="${LETSENCRYPT_DIR:-/etc/letsencrypt}"
MAINTENANCE="$ROOT/deploy/nginx/maintenance.conf.template"
STAMP="$(date +%Y%m%d%H%M%S)"
COMPOSE="docker compose -f docker-compose.prod.yml"

# "<site file>|<names>": the first name is the certificate's.
SITES='neoqlick.com|neoqlick.com www.neoqlick.com
account.neoqlick.com|account.neoqlick.com
api.neoqlick.com|api.neoqlick.com
cruising.neoqlick.com|cruising.neoqlick.com
swipe.neoqlick.com|swipe.neoqlick.com
videochat.neoqlick.com|videochat.neoqlick.com'

DRY_RUN=0
ROLLBACK=0
YES=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --rollback) ROLLBACK=1 ;;
    --yes) YES=1 ;;
    -h | --help)
      sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Error: unknown option $arg (see --help)" >&2
      exit 1
      ;;
  esac
done

log() { printf '\n==> %s\n' "$*"; }
fail() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}
setting() { sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -n 1; }

if [ "$(id -u)" -ne 0 ]; then
  [ "$DRY_RUN" -eq 1 ] && fail "run it with sudo (even the dry run reads Codeqlick's .env and the Nginx sites)"
  exec sudo "$SELF" "$@"
fi

SITES_FILE="$(mktemp)"
trap 'rm -f "${SITES_FILE:?}"' EXIT
printf '%s\n' "$SITES" >"$SITES_FILE"

site_file() { printf '%s/%s.conf' "$AVAILABLE_DIR" "$1"; }
newest_backup() { { ls -1 "$(site_file "$1")".bak-nqcutover-* 2>/dev/null || true; } | sort | tail -n 1; }

reload_nginx() {
  nginx -t 2>/dev/null || return 1
  systemctl reload nginx
}

# Puts the newest saved original of every site back (the pre-cut-over state: Codeqlick's ports).
restore_originals() {
  restored=0
  while IFS='|' read -r name _; do
    backup="$(newest_backup "$name")"
    [ -n "$backup" ] || continue
    cp -p "$backup" "$(site_file "$name")"
    restored=1
  done <"$SITES_FILE"
  [ "$restored" -eq 0 ] || reload_nginx || {
    nginx -t || true
    echo "WARNING: nginx -t fails with the originals back; fix it by hand (the saved copies are *.bak-nqcutover-*)" >&2
    return 1
  }
}

# ----------------------------------------------------------------------------------------------------
# Rollback
# ----------------------------------------------------------------------------------------------------
if [ "$ROLLBACK" -eq 1 ]; then
  log "Rollback: routing the hosts back to Codeqlick's stack"
  found=0
  while IFS='|' read -r name _; do
    backup="$(newest_backup "$name")"
    if [ -z "$backup" ]; then
      echo "$name: no saved original (never switched, or already restored)."
      continue
    fi
    found=1
    echo "$name: restoring $backup"
  done <"$SITES_FILE"
  [ "$found" -eq 1 ] || fail "nothing to roll back"
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "Dry run: nothing was changed."
    exit 0
  fi
  while IFS='|' read -r name _; do
    backup="$(newest_backup "$name")"
    [ -z "$backup" ] || cp -p "$(site_file "$name")" "$(site_file "$name").after-cutover-$STAMP"
  done <"$SITES_FILE"
  restore_originals || fail "the rollback failed"
  echo
  echo "Rolled back: the hosts are served by Codeqlick's stack again, with the data it had at the freeze."
  echo "What happened on the new stack since the switch is NOT in Codeqlick's database. The sites as they"
  echo "were before the rollback are kept as <site>.conf.after-cutover-$STAMP."
  echo "To try again later, Neoqlick's database and volumes must be empty again (deploy/README.md, \"Rollback\")."
  exit 0
fi

# ----------------------------------------------------------------------------------------------------
# 0. Preconditions
# ----------------------------------------------------------------------------------------------------
log "Preconditions"
[ -f "$ENV_FILE" ] || fail "no $ENV_FILE: run it from /srv/neoqlick"
[ -r "$CQ_ENV" ] || fail "$CQ_ENV isn't readable"
OLD_WEB="$(setting WEB_PORT "$CQ_ENV")"
OLD_API="$(setting API_PORT "$CQ_ENV")"
OLD_WEB="${OLD_WEB:-3010}"
OLD_API="${OLD_API:-4010}"
NEW_WEB="$(setting WEB_PORT "$ENV_FILE")"
NEW_API="$(setting API_PORT "$ENV_FILE")"
NEW_WEB="${NEW_WEB:-3030}"
NEW_API="${NEW_API:-4030}"
[ "$OLD_WEB" != "$NEW_WEB" ] && [ "$OLD_API" != "$NEW_API" ] || fail "the new ports equal Codeqlick's"
echo "Codeqlick's ports: web $OLD_WEB, api $OLD_API. This stack's: web $NEW_WEB, api $NEW_API."

for service in db api web backup; do
  $COMPOSE ps --format '{{.Service}} {{.Health}}' "$service" 2>/dev/null | grep -q "^$service healthy$" ||
    fail "the $service service of this stack isn't healthy: run deploy/deploy.sh first"
done
curl -fsS -o /dev/null --max-time 10 -H 'Host: neoqlick.com' "http://127.0.0.1:$NEW_WEB/en" || fail "this stack's web doesn't answer on $NEW_WEB"
curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$NEW_API/v1/health" || fail "this stack's API doesn't answer on $NEW_API"
docker inspect -f '{{.State.Running}}' "$CQ_API" 2>/dev/null | grep -qx true || fail "$CQ_API isn't running"
docker inspect -f '{{.State.Running}}' "$CQ_DB" 2>/dev/null | grep -qx true || fail "$CQ_DB isn't running"
echo "This stack is healthy and Codeqlick's is running."

problems=""
while IFS='|' read -r name names; do
  site="$(site_file "$name")"
  cert="${names%% *}"
  [ -f "$site" ] || { problems="$problems
  - $site doesn't exist"; continue; }
  [ -d "$LE_DIR/live/$cert" ] || problems="$problems
  - no certificate for $cert"
  # api.neoqlick.com proxies only to the API port; the other sites to the web port (and the API's).
  if grep -q "127.0.0.1:\($NEW_WEB\|$NEW_API\)[;/]" "$site"; then
    problems="$problems
  - $name already points at this stack ($NEW_WEB/$NEW_API): was the cut-over done?"
  elif ! grep -q "127.0.0.1:\($OLD_WEB\|$OLD_API\)[;/]" "$site"; then
    problems="$problems
  - $name doesn't proxy to Codeqlick's ports $OLD_WEB/$OLD_API: not the site the cut-over expects"
  fi
  [ ! -L "$ENABLED_DIR/$name.conf" ] && [ ! -e "$ENABLED_DIR/$name.conf" ] && problems="$problems
  - $name isn't enabled"
done <"$SITES_FILE"
for f in "$LE_DIR/options-ssl-nginx.conf" "$LE_DIR/ssl-dhparams.pem" "$MAINTENANCE" "$ROOT/deploy/migrate-from-codeqlick.sh"; do
  [ -f "$f" ] || problems="$problems
  - missing $f"
done
[ -z "$problems" ] || fail "not ready; nothing was changed:$problems"
echo "Sites and certificates: ok."

log "admin.neoqlick.com (DNS, site, certificate)"
if [ "$DRY_RUN" -eq 1 ]; then
  "$ROOT/deploy/setup-nginx.sh" --dry-run
else
  "$ROOT/deploy/setup-nginx.sh"
fi

# ----------------------------------------------------------------------------------------------------
# Dry run: rehearse the copy and show the Nginx diff
# ----------------------------------------------------------------------------------------------------
switched_to() {
  sed -e "s|127.0.0.1:$OLD_WEB\([;/]\)|127.0.0.1:$NEW_WEB\1|g" -e "s|127.0.0.1:$OLD_API\([;/]\)|127.0.0.1:$NEW_API\1|g" "$1"
}
if [ "$DRY_RUN" -eq 1 ]; then
  log "Rehearsal of the data copy (rolled back)"
  "$ROOT/deploy/migrate-from-codeqlick.sh"
  log "What the switch would change in the Nginx sites"
  while IFS='|' read -r name _; do
    tmp="$(mktemp)"
    switched_to "$(site_file "$name")" >"$tmp"
    echo "--- $name"
    diff -u "$(site_file "$name")" "$tmp" | grep '^[-+]' | grep -v '^\(---\|+++\)' || true
    rm -f "$tmp"
  done <"$SITES_FILE"
  echo
  echo "Dry run: nothing was changed. The rehearsal ran against live data: the real copy happens after"
  echo "the maintenance page is up, so late writes are not an issue then."
  exit 0
fi

if [ "$YES" -ne 1 ]; then
  echo
  echo "This puts neoqlick.com and its apps in maintenance for a few minutes, copies the data and switches"
  echo "them to the new stack. Type CUTOVER to continue."
  read -r answer
  [ "$answer" = CUTOVER ] || fail "cancelled; nothing was changed"
fi

PHASE=before
on_error() {
  status=$?
  trap - EXIT
  if [ "$PHASE" = maintenance ]; then
    echo
    echo "FAILED during the maintenance: putting the original sites back (Codeqlick keeps serving as before)." >&2
    restore_originals || true
    echo "If the data copy had already been committed, Neoqlick's database and volumes must be emptied before" >&2
    echo "trying again (deploy/README.md, \"Rollback\")." >&2
  elif [ "$PHASE" = switched ]; then
    echo >&2
    echo "FAILED after the switch: the new stack is serving. To go back: sudo ./deploy/cutover.sh --rollback" >&2
  fi
  rm -f "${SITES_FILE:?}"
  exit "$status"
}
trap on_error EXIT

# ----------------------------------------------------------------------------------------------------
# 1. Backups
# ----------------------------------------------------------------------------------------------------
BACKUP_DIR="$ROOT/backups/cutover-$STAMP"
log "Backups of both databases in $BACKUP_DIR"
nq_owner="$(stat -c '%u:%g' "$ROOT/.env")"
install -d -m 700 -o "${nq_owner%%:*}" -g "${nq_owner##*:}" "$ROOT/backups" "$BACKUP_DIR"
dump() { # container user database file
  docker exec "$1" pg_dump -U "$2" -d "$3" --format=custom >"$4.tmp"
  [ -s "$4.tmp" ] || fail "the dump of $1 is empty"
  docker exec -i "$1" pg_restore --list <"$4.tmp" >/dev/null || fail "the dump of $1 can't be read back"
  mv "$4.tmp" "$4"
  chown "$nq_owner" "$4"
  chmod 600 "$4"
  echo "$4 ($(du -h "$4" | cut -f1))"
}
dump "$CQ_DB" "${SRC_DB_USER:-codeqlick}" "${SRC_DB_NAME:-codeqlick}" "$BACKUP_DIR/codeqlick.dump"
dump "$NQ_DB" "${DST_DB_USER:-neoqlick}" "${DST_DB_NAME:-neoqlick}" "$BACKUP_DIR/neoqlick.dump"

# ----------------------------------------------------------------------------------------------------
# 2. Maintenance
# ----------------------------------------------------------------------------------------------------
log "Maintenance: the hosts answer 503"
PHASE=maintenance
while IFS='|' read -r name names; do
  site="$(site_file "$name")"
  cp -p "$site" "$site.bak-nqcutover-$STAMP"
  sed -e "s|@HOSTS@|$names|g" -e "s|@CERT@|${names%% *}|g" "$MAINTENANCE" >"$site"
  echo "$name: maintenance page (original kept as $site.bak-nqcutover-$STAMP)"
done <"$SITES_FILE"
reload_nginx || fail "nginx -t refused the maintenance sites"
sleep 3
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://neoqlick.com/en || true)"
[ "$code" = 503 ] || fail "https://neoqlick.com/en answers $code, not the 503 maintenance page"
echo "Maintenance is up. Giving requests in flight a moment to finish..."
sleep 20

# ----------------------------------------------------------------------------------------------------
# 3. Data
# ----------------------------------------------------------------------------------------------------
log "Data: rehearsal"
"$ROOT/deploy/migrate-from-codeqlick.sh" --skip-files
log "Data: the copy"
"$ROOT/deploy/migrate-from-codeqlick.sh" --apply

# ----------------------------------------------------------------------------------------------------
# 4. Restart api and web on the copied data
# ----------------------------------------------------------------------------------------------------
log "Restarting api and web"
$COMPOSE restart api web
attempts=0
until $COMPOSE ps --format '{{.Service}} {{.Health}}' api | grep -q '^api healthy$' &&
  $COMPOSE ps --format '{{.Service}} {{.Health}}' web | grep -q '^web healthy$' &&
  curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$NEW_API/v1/health"; do
  attempts=$((attempts + 1))
  [ "$attempts" -lt 36 ] || fail "api and web aren't healthy after the restart"
  sleep 5
done
echo "api and web are healthy."

# ----------------------------------------------------------------------------------------------------
# 5. Switch the sites to this stack
# ----------------------------------------------------------------------------------------------------
log "Switching the sites to this stack"
while IFS='|' read -r name _; do
  site="$(site_file "$name")"
  switched_to "$site.bak-nqcutover-$STAMP" >"$site"
  echo "$name: -> web $NEW_WEB, api $NEW_API"
done <"$SITES_FILE"
reload_nginx || fail "nginx -t refused the switched sites"
PHASE=switched
echo "nginx -t passed; Nginx reloaded."

# ----------------------------------------------------------------------------------------------------
# 6. Checks
# ----------------------------------------------------------------------------------------------------
log "Checks"
bad=0
check() { # url
  body="$(mktemp)"
  code="$(curl -sSL -o "$body" -w '%{http_code}' --max-time 20 "$1" 2>/dev/null || true)"
  hits="$(grep -ic codeqlick "$body" || true)"
  rm -f "$body"
  status=ok
  [ "$code" = 200 ] || status=FAIL
  [ "$hits" -eq 0 ] || status=FAIL
  [ "$status" = ok ] || bad=1
  printf '%-4s %s -> HTTP %s, "codeqlick" found %s times\n' "$status" "$1" "$code" "$hits"
}
for url in https://neoqlick.com/en https://account.neoqlick.com/ https://admin.neoqlick.com/ \
  https://cruising.neoqlick.com/en https://swipe.neoqlick.com/en https://videochat.neoqlick.com/en; do
  check "$url"
done
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 https://api.neoqlick.com/v1/health || true)"
if [ "$code" = 200 ]; then echo "ok   https://api.neoqlick.com/v1/health -> HTTP 200"; else echo "FAIL https://api.neoqlick.com/v1/health -> HTTP $code"; bad=1; fi
loc="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 https://www.neoqlick.com/es || true)"
echo "     https://www.neoqlick.com/es -> $loc (expected 301 https://neoqlick.com/es)"
echo "     stats.neoqlick.com was not touched (Codeqlick's Umami)."

trap - EXIT
echo
if [ "$bad" -ne 0 ]; then
  echo "SOME CHECKS FAILED. The new stack is serving. Look at them; to go back: sudo ./deploy/cutover.sh --rollback"
  exit 1
fi
echo "Done: Neoqlick is served by its own stack. Backups of both databases: $BACKUP_DIR"
echo "Next (deploy/README.md, \"After the cut-over\"): create the administrator, check sign-in and a call,"
echo "then the Codeqlick clean-up pull request. To go back: sudo ./deploy/cutover.sh --rollback"
