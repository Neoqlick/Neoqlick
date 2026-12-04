#!/bin/sh
# Routes Neoqlick's hosts to THIS stack. Run it ONCE, from /srv/neoqlick, after
# deploy/setup-server.sh, deploy/rotate-secrets.sh (on a server that had an older .env) and the first
# deploy (deploy/README.md, "Switch the hosts"):
#
#   sudo ./deploy/switch-to-neoqlick.sh --dry-run     # checks everything and shows what would change; changes nothing
#   sudo ./deploy/switch-to-neoqlick.sh               # does it (asks you to type SWITCH first; --yes skips the question)
#   sudo ./deploy/switch-to-neoqlick.sh --rollback    # puts the sites that were there before back
#   --wait                                            # wait (up to 10 minutes) for admin.neoqlick.com's DNS record
#
# The hosts: neoqlick.com (+ www), account., api., admin., cruising., swipe., videochat. and stats.
# For each one it writes Neoqlick's own Nginx site from deploy/nginx/*.template (the site that was
# there is saved first in backups/switch-<time>/), keeps the Let's Encrypt certificate the host
# already has (`certbot install`: nothing is issued again) and gets a new one only for a host that has
# none (admin.neoqlick.com today, which needs its A record first). Then it runs `nginx -t`, reloads
# and checks every host: HTTP 200, no "codeqlick" in the page, the API's health, Umami, coturn's port.
# api.neoqlick.com proxies only to the API port; the other sites to the web port (and the API's /ws).
#
# There is no data to move and so no maintenance window: each host changes over in a second or two.
# A failure while switching puts the saved sites back by itself. The script only reads and writes
# Neoqlick's own sites and /srv/neoqlick; it never touches another project's files. Safe to run
# again: a host already routed to this stack is left alone.
set -eu

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
TEMPLATES="$ROOT/deploy/nginx"
ENV_FILE="$ROOT/.env"
STATE_DIR="$ROOT/backups"
AVAILABLE_DIR="${NGINX_AVAILABLE_DIR:-/etc/nginx/sites-available}"
ENABLED_DIR="${NGINX_ENABLED_DIR:-/etc/nginx/sites-enabled}"
LE_DIR="${LETSENCRYPT_DIR:-/etc/letsencrypt}"
STAMP="$(date +%Y%m%d%H%M%S)"
COMPOSE="docker compose -f docker-compose.prod.yml"
# Compose needs LiveKit's rendered configuration even to list services (deploy.sh exports it the same way).
LIVEKIT_CONFIG="$(sh "$ROOT/deploy/livekit/render.sh" 2>/dev/null || echo unrendered)"
export LIVEKIT_CONFIG

DRY_RUN=0
ROLLBACK=0
YES=0
WAIT=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --rollback) ROLLBACK=1 ;;
    --yes) YES=1 ;;
    --wait) WAIT=1 ;;
    -h | --help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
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
setting() { sed -n "s/^$1=//p" "$ENV_FILE" 2>/dev/null | tail -n 1; }

[ "$(id -u)" -eq 0 ] || exec sudo "$SELF" "$@"
[ -f "$ENV_FILE" ] || fail "no $ENV_FILE: run it from /srv/neoqlick"

WEB_PORT="$(setting WEB_PORT)"
API_PORT="$(setting API_PORT)"
UMAMI_PORT="$(setting UMAMI_PORT)"
WEB_PORT="${WEB_PORT:-3030}"
API_PORT="${API_PORT:-4030}"
UMAMI_PORT="${UMAMI_PORT:-3040}"
case "$WEB_PORT$API_PORT$UMAMI_PORT" in *[!0-9]*) fail "WEB_PORT, API_PORT and UMAMI_PORT in .env must be ports" ;; esac
IP="$(setting SITES_SERVER_IP)"

# shellcheck source=deploy/nginx-lib.sh
. "$ROOT/deploy/nginx-lib.sh"
SITES_FILE="$(mktemp)"
trap 'rm -f "${SITES_FILE:?}"' EXIT
printf '%s\n' "$SITES" >"$SITES_FILE"

site_file() { printf '%s/%s.conf' "$AVAILABLE_DIR" "$1"; }
enabled_file() { printf '%s/%s.conf' "$ENABLED_DIR" "$1"; }
# A site that already proxies to one of this stack's ports.
is_ours() { grep -q "127.0.0.1:\($WEB_PORT\|$API_PORT\|$UMAMI_PORT\)[;/]" "$1"; }
resolved() { getent ahostsv4 "$1" | awk 'NR==1 { print $1 }'; }
reload_nginx() {
  nginx -t 2>/dev/null || return 1
  systemctl reload nginx
}
# The oldest saved state of a host: its original (what was there before this script's first run).
saved_dir() { # name
  for dir in $(ls -d "$STATE_DIR"/switch-* 2>/dev/null | sort); do
    if [ -e "$dir/$1.conf" ] || [ -e "$dir/created-$1" ]; then
      printf '%s' "$dir"
      return 0
    fi
  done
}

# Puts every host back as it was: the saved site, or no site when the script created it.
restore_all() {
  restored=0
  while IFS='|' read -r name _; do
    dir="$(saved_dir "$name")"
    [ -n "$dir" ] || continue
    if [ -e "$dir/$name.conf" ]; then
      cp -p "$dir/$name.conf" "$(site_file "$name")"
      [ -e "$(enabled_file "$name")" ] || ln -s "$(site_file "$name")" "$(enabled_file "$name")"
      echo "$name: restored from $dir"
    else
      rm -f "${ENABLED_DIR:?}/$name.conf" "${AVAILABLE_DIR:?}/$name.conf"
      echo "$name: removed (the script had created it)"
    fi
    restored=1
  done <"$SITES_FILE"
  [ "$restored" -eq 1 ] || return 0
  reload_nginx || {
    nginx -t || true
    echo "WARNING: nginx -t fails after the restore; fix it by hand (the saved sites are in $STATE_DIR/switch-*)" >&2
    return 1
  }
  for dir in "$STATE_DIR"/switch-*; do
    [ -d "$dir" ] && mv "$dir" "$STATE_DIR/rolledback-${dir##*/switch-}"
  done
  return 0
}

# ----------------------------------------------------------------------------------------------------
# Rollback
# ----------------------------------------------------------------------------------------------------
if [ "$ROLLBACK" -eq 1 ]; then
  log "Rollback: putting the sites that were there before back"
  ls -d "$STATE_DIR"/switch-* >/dev/null 2>&1 || fail "nothing to roll back (no $STATE_DIR/switch-*)"
  if [ "$DRY_RUN" -eq 1 ]; then
    while IFS='|' read -r name _; do
      dir="$(saved_dir "$name")"
      [ -z "$dir" ] || echo "$name: would be restored from $dir"
    done <"$SITES_FILE"
    echo "Dry run: nothing was changed."
    exit 0
  fi
  restore_all || fail "the rollback failed"
  echo
  echo "Rolled back. The new sites' certificates stay in $LE_DIR (they are not deleted)."
  exit 0
fi

# ----------------------------------------------------------------------------------------------------
# 0. Preconditions
# ----------------------------------------------------------------------------------------------------
log "Preconditions"
problems=""
printf '%s' "$IP" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' || problems="$problems
  - SITES_SERVER_IP in .env isn't an IPv4 address"
for tool in nginx certbot docker curl systemctl; do
  command -v "$tool" >/dev/null 2>&1 || problems="$problems
  - $tool is missing"
done
for service in db api web backup umami-db umami; do
  $COMPOSE ps --format '{{.Service}} {{.Health}}' "$service" 2>/dev/null | grep -q "^$service healthy$" ||
    problems="$problems
  - the $service service isn't healthy: run deploy/deploy.sh first"
done
$COMPOSE ps --format '{{.Service}} {{.State}}' coturn 2>/dev/null | grep -q '^coturn running$' ||
  problems="$problems
  - the coturn service isn't running: run deploy/deploy.sh first"
curl -fsS -o /dev/null --max-time 10 -H 'Host: neoqlick.com' "http://127.0.0.1:$WEB_PORT/en" ||
  problems="$problems
  - web doesn't answer on 127.0.0.1:$WEB_PORT"
curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$API_PORT/v1/health" ||
  problems="$problems
  - the API doesn't answer on 127.0.0.1:$API_PORT"
curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$UMAMI_PORT/api/heartbeat" ||
  problems="$problems
  - Umami doesn't answer on 127.0.0.1:$UMAMI_PORT"
[ -f "$LE_DIR/options-ssl-nginx.conf" ] || problems="$problems
  - missing $LE_DIR/options-ssl-nginx.conf (certbot's nginx settings)"
while IFS='|' read -r name template app names; do
  [ -f "$TEMPLATES/$template" ] || problems="$problems
  - missing template $template"
  # An enabled site that isn't a link to the available one would be left stale.
  if [ -e "$(enabled_file "$name")" ] && [ ! -L "$(enabled_file "$name")" ]; then
    problems="$problems
  - $(enabled_file "$name") is a file, not a link to sites-available"
  fi
  # A host with no certificate needs its DNS record first (Let's Encrypt checks it).
  first="${names%% *}"
  if [ ! -d "$LE_DIR/live/$first" ]; then
    for host in $names; do
      got="$(resolved "$host" || true)"
      if [ "$got" = "$IP" ]; then
        echo "ok       $host -> $got (will get a certificate)"
      elif [ "$WAIT" -eq 1 ] && [ "$DRY_RUN" -eq 0 ]; then
        echo "WAITING  $host -> ${got:-no answer}: add its A record in the OVH manager ($host -> $IP)"
        tries=0
        while [ "$(resolved "$host" || true)" != "$IP" ]; do
          tries=$((tries + 1))
          [ "$tries" -le 60 ] || break
          sleep 10
        done
        [ "$(resolved "$host" || true)" = "$IP" ] || problems="$problems
  - $host doesn't resolve to $IP yet"
      else
        problems="$problems
  - $host doesn't resolve to $IP (it has no certificate yet): add its A record in the OVH manager (Web Cloud > Domains > neoqlick.com > DNS zone), wait for it and run this again (or use --wait)"
      fi
    done
  fi
done <"$SITES_FILE"
[ -z "$problems" ] || fail "not ready; nothing was changed:$problems"
echo "This stack is healthy; certificates and DNS: ok."

# ----------------------------------------------------------------------------------------------------
# Dry run: what would change
# ----------------------------------------------------------------------------------------------------
if [ "$DRY_RUN" -eq 1 ]; then
  log "What the switch would do"
  while IFS='|' read -r name template app names; do
    site="$(site_file "$name")"
    first="${names%% *}"
    if [ -e "$site" ] && is_ours "$site"; then
      echo "$name: already routed to this stack (left alone)"
      continue
    fi
    if [ -e "$site" ]; then
      echo "$name: replace the site; it proxies to: $(grep -o 'proxy_pass[^;]*' "$site" | sort -u | tr '\n' ' ')"
    else
      echo "$name: new site"
    fi
    echo "      -> $(render "$template" "$app" "$name" | grep -o 'proxy_pass[^;]*' | sort -u | tr '\n' ' ')"
    if [ -d "$LE_DIR/live/$first" ]; then echo "      certificate: keeps the existing one"; else echo "      certificate: new (Let's Encrypt)"; fi
  done <"$SITES_FILE"
  echo
  echo "Dry run: nothing was changed."
  exit 0
fi

if [ "$YES" -ne 1 ]; then
  echo
  echo "This replaces the Nginx sites of Neoqlick's hosts with this stack's (the old ones are saved). Type SWITCH to continue."
  read -r answer
  [ "$answer" = SWITCH ] || fail "cancelled; nothing was changed"
fi

PHASE=before
on_error() {
  status=$?
  trap - EXIT
  rm -f "${SITES_FILE:?}" "${ORDERED:-}"
  if [ "$PHASE" = switching ]; then
    echo >&2
    echo "FAILED while switching: putting the saved sites back." >&2
    restore_all || true
  fi
  exit "$status"
}
trap on_error EXIT

# ----------------------------------------------------------------------------------------------------
# 1. Switch the sites, one by one
# ----------------------------------------------------------------------------------------------------
BACKUP_DIR="$STATE_DIR/switch-$STAMP"
log "Switching the sites (originals saved in $BACKUP_DIR)"
install -d -m 700 "$STATE_DIR" "$BACKUP_DIR"
ensure_log_dir
PHASE=switching
# admin first: it is new, so nothing that serves traffic changes yet.
ORDERED="$(mktemp)"
{ grep '^admin\.' "$SITES_FILE" || true; grep -v '^admin\.' "$SITES_FILE" || true; } >"$ORDERED"
while IFS='|' read -r name template app names; do
  site="$(site_file "$name")"
  first="${names%% *}"
  if [ -e "$site" ] && is_ours "$site"; then
    echo "$name: already routed to this stack."
    continue
  fi
  if [ -e "$site" ]; then
    cp -p "$site" "$BACKUP_DIR/$name.conf"
  else
    : >"$BACKUP_DIR/created-$name"
  fi
  render "$template" "$app" "$name" >"$site.new"
  if grep -q '@[A-Z_]*@' "$site.new"; then
    rm -f "$site.new"
    fail "$name's site has a placeholder left"
  fi
  mv "$site.new" "$site"
  [ -e "$(enabled_file "$name")" ] || ln -s "$site" "$(enabled_file "$name")"
  if [ -d "$LE_DIR/live/$first" ]; then
    # The certificate the host already has goes into the new site; nothing is issued.
    certbot install --nginx --cert-name "$first" --redirect --non-interactive </dev/null >/dev/null 2>&1 ||
      fail "certbot couldn't install the certificate of $first (run: certbot install --nginx --cert-name $first --redirect)"
    echo "$name: new site, existing certificate kept"
  else
    reload_nginx || fail "nginx -t refused the new site of $name"
    set --
    for host in $names; do set -- "$@" -d "$host"; done
    certbot --nginx "$@" --non-interactive --redirect </dev/null
    echo "$name: new site, certificate issued"
  fi
  grep -q 'listen .*443' "$site" || fail "$name's site has no TLS listener after certbot"
  # certbot's port 80 block has no log lines: Swipe's Flash paths must not reach the common log.
  if [ "$app" = swipe ]; then quiet_redirect_block "$site"; fi
done <"$ORDERED"
rm -f "$ORDERED"
reload_nginx || fail "nginx -t refused the sites"
PHASE=switched
echo "nginx -t passed; Nginx reloaded."

# ----------------------------------------------------------------------------------------------------
# 2. Checks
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
  https://cruising.neoqlick.com/en https://swipe.neoqlick.com/en https://videochat.neoqlick.com/en \
  https://stats.neoqlick.com/; do
  check "$url"
done
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 https://api.neoqlick.com/v1/health || true)"
if [ "$code" = 200 ]; then echo "ok   https://api.neoqlick.com/v1/health -> HTTP 200"; else echo "FAIL https://api.neoqlick.com/v1/health -> HTTP $code"; bad=1; fi
# api. proxies only to the API: the website's pages must not come out of it.
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 https://api.neoqlick.com/en || true)"
if [ "$code" = 404 ]; then echo "ok   https://api.neoqlick.com/en -> HTTP 404 (the API only)"; else echo "FAIL https://api.neoqlick.com/en -> HTTP $code (expected the API's 404)"; bad=1; fi
loc="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 https://www.neoqlick.com/es || true)"
if [ "$loc" = "301 https://neoqlick.com/es" ]; then echo "ok   https://www.neoqlick.com/es -> $loc"; else echo "FAIL https://www.neoqlick.com/es -> $loc (expected 301 https://neoqlick.com/es)"; bad=1; fi
if ss -lun 2>/dev/null | grep -q ':3479 '; then echo "ok   coturn listens on 3479/udp"; else echo "FAIL coturn doesn't listen on 3479/udp"; bad=1; fi

trap - EXIT
echo
if [ "$bad" -ne 0 ]; then
  echo "SOME CHECKS FAILED. The new sites are live. Look at them; to go back: sudo ./deploy/switch-to-neoqlick.sh --rollback"
  exit 1
fi
echo "Done: Neoqlick's hosts are served by its own stack. The old sites are saved in $BACKUP_DIR."
echo "Next (deploy/README.md): create the administrator, set up Umami and try a call."
echo "To go back: sudo ./deploy/switch-to-neoqlick.sh --rollback"
