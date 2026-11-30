#!/bin/sh
# Publishes Neoqlick's hosts on a server where they don't exist yet (architecture 4.19): the Nginx
# sites and Let's Encrypt certificates of neoqlick.com (+ www), account., api., admin., cruising.,
# swipe., videochat. and stats.neoqlick.com, pointing at THIS stack's ports. Run from /srv/neoqlick
# as a user with sudo:
#
#   sudo ./deploy/setup-nginx.sh             # does it
#   ./deploy/setup-nginx.sh --dry-run        # checks the DNS and lists what it would do; changes nothing
#   ./deploy/setup-nginx.sh --render DIR     # only writes the rendered sites into DIR (to inspect or `nginx -t`)
#   --wait                                   # wait (up to 10 minutes) for missing DNS records instead of stopping
#
#   1. DNS: every host must resolve to SITES_SERVER_IP (.env). Neoqlick has no DNS API keys: a missing
#      A record is added by hand in the OVH manager (Web Cloud > Domains > neoqlick.com > DNS zone);
#      this script stops and names the hosts (or, with --wait, waits for them to answer).
#   2. Writes each Nginx site that doesn't exist yet from deploy/nginx/*.template, checks `nginx -t`
#      and removes the new sites again if Nginx refuses them. An EXISTING site is never changed here:
#      replacing the sites the box already has is deploy/switch-to-neoqlick.sh's job.
#   3. Gets a certificate for each site that has none, with `certbot --nginx`.
#
# Nothing here touches another project's sites. Safe to run again: every step checks first.
set -eu

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
TEMPLATES="$ROOT/deploy/nginx"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
AVAILABLE_DIR="${NGINX_AVAILABLE_DIR:-/etc/nginx/sites-available}"
ENABLED_DIR="${NGINX_ENABLED_DIR:-/etc/nginx/sites-enabled}"
LE_DIR="${LETSENCRYPT_DIR:-/etc/letsencrypt}"
ZONE=neoqlick.com

DRY_RUN=0
WAIT=0
RENDER_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --wait) WAIT=1 ;;
    --render)
      shift
      RENDER_DIR="${1:-}"
      [ -n "$RENDER_DIR" ] || { echo "Error: --render needs a directory" >&2; exit 1; }
      ;;
    -h | --help)
      sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Error: unknown option $1 (see --help)" >&2
      exit 1
      ;;
  esac
  shift
done

log() { printf '\n==> %s\n' "$*"; }
fail() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}
# Values from a .env file, read as plain text (never sourced).
setting() { sed -n "s/^$1=//p" "$ENV_FILE" 2>/dev/null | tail -n 1; }

if [ -f "$ENV_FILE" ]; then
  WEB_PORT="$(setting WEB_PORT)"
  API_PORT="$(setting API_PORT)"
  UMAMI_PORT="$(setting UMAMI_PORT)"
else
  [ -n "$RENDER_DIR" ] || fail "run it from /srv/neoqlick (there is no .env here)"
  WEB_PORT="" API_PORT="" UMAMI_PORT=""
fi
WEB_PORT="${WEB_PORT:-3030}"
API_PORT="${API_PORT:-4030}"
UMAMI_PORT="${UMAMI_PORT:-3040}"
case "$WEB_PORT$API_PORT$UMAMI_PORT" in *[!0-9]*) fail "WEB_PORT, API_PORT and UMAMI_PORT in .env must be ports" ;; esac

# shellcheck source=deploy/nginx-lib.sh
. "$ROOT/deploy/nginx-lib.sh"

SITES_FILE="$(mktemp)"
trap 'rm -f "${SITES_FILE:?}"' EXIT
printf '%s\n' "$SITES" >"$SITES_FILE"

if [ -n "$RENDER_DIR" ]; then
  mkdir -p "$RENDER_DIR"
  while IFS='|' read -r name template app _; do
    render "$template" "$app" "$name" >"$RENDER_DIR/$name.conf"
    if grep -q '@[A-Z_]*@' "$RENDER_DIR/$name.conf"; then fail "$name.conf has a placeholder left"; fi
    echo "Wrote $RENDER_DIR/$name.conf"
  done <"$SITES_FILE"
  exit 0
fi

if [ "$DRY_RUN" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then exec sudo "$SELF" "$@"; fi

IP="$(setting SITES_SERVER_IP)"
printf '%s' "$IP" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' || fail "SITES_SERVER_IP in .env isn't an IPv4 address"

resolved() { getent ahostsv4 "$1" | awk 'NR==1 { print $1 }'; }

# --- 1. DNS ------------------------------------------------------------------------------------------
log "DNS: every host must resolve to $IP"
missing=""
for host in $(awk -F'|' '{ print $4 }' "$SITES_FILE"); do
  got="$(resolved "$host" || true)"
  if [ "$got" = "$IP" ]; then
    echo "ok       $host -> $got"
  else
    echo "MISSING  $host -> ${got:-no answer} (expected $IP)"
    missing="$missing $host"
  fi
  # Let's Encrypt prefers IPv6 when a host has an AAAA record, so a wrong one breaks the certificate.
  if [ -n "$(getent ahostsv6 "$host" 2>/dev/null | awk '$1 ~ /:/ { print $1; exit }')" ]; then
    echo "         note: $host has an AAAA record; make sure it points to this server too"
  fi
done

if [ -n "$missing" ]; then
  hint="Add the A record$(printf '%s' "$missing" | grep -q ' .* ' && echo s) in the OVH manager (Web Cloud > Domains > $ZONE > DNS zone):$missing -> $IP"
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "Dry run: these hosts need an A record first. $hint"
  elif [ "$WAIT" -eq 0 ]; then
    fail "these hosts don't resolve to $IP:$missing
$hint
Then run this again (with --wait it waits for them)."
  else
    echo "$hint"
    echo "Waiting for the DNS to answer (up to 10 minutes)..."
    for host in $missing; do
      tries=0
      while [ "$(resolved "$host" || true)" != "$IP" ]; do
        tries=$((tries + 1))
        [ "$tries" -le 60 ] || fail "$host doesn't resolve to $IP yet: run this again once the record is there"
        sleep 10
      done
      echo "ok       $host"
    done
  fi
fi

# --- 2. Nginx sites ----------------------------------------------------------------------------------
log "Nginx sites"
if [ "$DRY_RUN" -eq 0 ]; then ensure_log_dir; fi
added=""
while IFS='|' read -r name template app _; do
  available="$AVAILABLE_DIR/$name.conf"
  enabled="$ENABLED_DIR/$name.conf"
  if [ -e "$available" ]; then
    echo "$name: already there (kept as it is; deploy/switch-to-neoqlick.sh replaces existing sites)."
    [ "$DRY_RUN" -eq 1 ] || [ -e "$enabled" ] || ln -s "$available" "$enabled"
    continue
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "$name: would be written from $template."
    continue
  fi
  render "$template" "$app" "$name" >"$available"
  ln -sf "$available" "$enabled"
  added="$added $name"
  echo "$name: written."
done <"$SITES_FILE"

if [ "$DRY_RUN" -eq 0 ]; then
  if ! nginx -t 2>/dev/null; then
    for name in $added; do rm -f "${ENABLED_DIR:?}/${name:?}.conf" "${AVAILABLE_DIR:?}/${name:?}.conf"; done
    nginx -t || true
    fail "Nginx rejected the new sites; the ones written now were removed and nothing was reloaded"
  fi
  systemctl reload nginx
  echo "nginx -t passed; Nginx reloaded."
fi

# --- 3. Certificates ---------------------------------------------------------------------------------
log "Certificates"
# certbot's port 80 block of Swipe has no log lines: Flash paths must not reach the common log. Right
# after its certificate, so that a later host whose certbot fails does not leave it without them.
quiet_swipe() {
  swipe_site="$AVAILABLE_DIR/swipe.neoqlick.com.conf"
  cp -p "$swipe_site" "$swipe_site.pre-quiet"
  quiet_redirect_block "$swipe_site"
  if nginx -t 2>/dev/null; then
    rm -f "$swipe_site.pre-quiet"
    systemctl reload nginx
  else
    mv "$swipe_site.pre-quiet" "$swipe_site"
    echo "warning: couldn't add the log lines to swipe's port 80 block; left as certbot wrote it" >&2
  fi
}

while IFS='|' read -r name _ _ names; do
  first="${names%% *}"
  if [ -d "$LE_DIR/live/$first" ]; then
    echo "$name: certificate already there."
    continue
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "$name: would get a certificate for: $names"
    continue
  fi
  set --
  for host in $names; do set -- "$@" -d "$host"; done
  certbot --nginx "$@" --non-interactive --redirect </dev/null
  echo "$name: certificate obtained."
  case " $added " in
    *" swipe.neoqlick.com "*) if [ "$name" = swipe.neoqlick.com ]; then quiet_swipe; fi ;;
  esac
done <"$SITES_FILE"

if [ "$DRY_RUN" -eq 1 ]; then
  echo
  echo "Dry run: nothing was changed."
  exit 0
fi
nginx -t
echo
echo "Done. Sites written now:${added:- none}."
