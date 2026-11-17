#!/bin/sh
# Publishes Neoqlick's hosts on the VPS (architecture 4.19): the Nginx sites and Let's Encrypt
# certificates of neoqlick.com (+ www), account., api., admin., cruising., swipe. and videochat.
# neoqlick.com, pointing at THIS stack's ports. Run from /srv/neoqlick as a user with sudo:
#
#   sudo ./deploy/setup-nginx.sh             # does it
#   ./deploy/setup-nginx.sh --dry-run        # checks the DNS and lists what it would do; changes nothing
#   ./deploy/setup-nginx.sh --render DIR     # only writes the rendered sites into DIR (to inspect or `nginx -t`)
#   --no-dns                                 # don't create missing A records through OVH's API
#
#   1. DNS: every host must resolve to SITES_SERVER_IP (.env). A missing A record is created through
#      OVH's API with the keys Codeqlick's stack already holds (read from /srv/codeqlick/.env, or from
#      the running container codeqlick-prod-api-1); without them it stops and names the hosts.
#   2. Writes each Nginx site that doesn't exist yet from deploy/nginx/*.template, checks `nginx -t`
#      and removes the new sites again if Nginx refuses them. An EXISTING site is never changed: on
#      the VPS, the seven hosts that already serve Neoqlick from Codeqlick's stack are switched to
#      the new ports by deploy/cutover.sh, not here. Today that leaves admin.neoqlick.com.
#   3. Gets a certificate for each site that has none, with `certbot --nginx`.
#
# stats.neoqlick.com is not part of this repository: it is Codeqlick's Umami and keeps its site.
# Nothing here touches another project's sites. Safe to run again: every step checks first.
set -eu

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
TEMPLATES="$ROOT/deploy/nginx"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
CQ_ENV="${CODEQLICK_ENV:-/srv/codeqlick/.env}"
CQ_API="${CODEQLICK_API_CONTAINER:-codeqlick-prod-api-1}"
AVAILABLE_DIR="${NGINX_AVAILABLE_DIR:-/etc/nginx/sites-available}"
ENABLED_DIR="${NGINX_ENABLED_DIR:-/etc/nginx/sites-enabled}"
LE_DIR="${LETSENCRYPT_DIR:-/etc/letsencrypt}"
ZONE=neoqlick.com
OVH_API=https://eu.api.ovh.com/1.0

DRY_RUN=0
NO_DNS=0
RENDER_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --no-dns) NO_DNS=1 ;;
    --render)
      shift
      RENDER_DIR="${1:-}"
      [ -n "$RENDER_DIR" ] || { echo "Error: --render needs a directory" >&2; exit 1; }
      ;;
    -h | --help)
      sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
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

# The sites: "<conf name>|<template>|<app>|<names for the certificate>" (the first name is the
# certificate's). The apps' names are the keys of the API's apps.
SITES='neoqlick.com|neoqlick.com.conf.template||neoqlick.com www.neoqlick.com
account.neoqlick.com|account.neoqlick.com.conf.template||account.neoqlick.com
api.neoqlick.com|api.neoqlick.com.conf.template||api.neoqlick.com
admin.neoqlick.com|admin.neoqlick.com.conf.template||admin.neoqlick.com
cruising.neoqlick.com|app.conf.template|cruising|cruising.neoqlick.com
swipe.neoqlick.com|app.conf.template|swipe|swipe.neoqlick.com
videochat.neoqlick.com|app.conf.template|videochat|videochat.neoqlick.com'

if [ -f "$ENV_FILE" ]; then
  WEB_PORT="$(setting WEB_PORT)"
  API_PORT="$(setting API_PORT)"
else
  [ -n "$RENDER_DIR" ] || fail "run it from /srv/neoqlick (there is no .env here)"
  WEB_PORT="" API_PORT=""
fi
WEB_PORT="${WEB_PORT:-3030}"
API_PORT="${API_PORT:-4030}"
case "$WEB_PORT$API_PORT" in *[!0-9]*) fail "WEB_PORT and API_PORT in .env must be ports" ;; esac

# Writes the site to stdout, from its template.
render() {
  template="$1"
  app="$2"
  host="$3"
  file="$TEMPLATES/$template"
  [ -f "$file" ] || fail "missing $file"
  # The marker line `#@UPLOAD@` becomes Cruising's 100 MB route, and disappears elsewhere.
  awk -v upload="$TEMPLATES/cruising-upload.conf.inc" -v app="$app" '
    /^#@UPLOAD@$/ {
      if (app == "cruising") { while ((getline line < upload) > 0) print line }
      next
    }
    { print }' "$file" |
    sed -e "s|@HOST@|$host|g" -e "s|@APP@|$app|g" \
      -e "s|@WEB_PORT@|$WEB_PORT|g" -e "s|@API_PORT@|$API_PORT|g"
}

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

# --- OVH's API ---------------------------------------------------------------------------------------
# The keys are Codeqlick's (restricted to this server's IP): read from its .env as root, or asked to
# its running API container. Only the signature leaves this script, never a key.
ovh_key() {
  value="$(sed -n "s/^$1=//p" "$CQ_ENV" 2>/dev/null | tail -n 1)"
  if [ -z "$value" ]; then value="$(docker exec "$CQ_API" printenv "$1" 2>/dev/null || true)"; fi
  printf '%s' "$value"
}
# A signed OVH request: "$1$" + SHA-1 of "secret+consumer+METHOD+URL+body+timestamp".
ovh() {
  method="$1"
  path="$2"
  body="${3:-}"
  url="$OVH_API$path"
  ts="$(curl -fsS "$OVH_API/auth/time")"
  sig="\$1\$$(printf '%s' "$OVH_AS+$OVH_CK+$method+$url+$body+$ts" | sha1sum | cut -d' ' -f1)"
  if [ -n "$body" ]; then
    curl -fsS -X "$method" "$url" -H "X-Ovh-Application: $OVH_AK" -H "X-Ovh-Consumer: $OVH_CK" \
      -H "X-Ovh-Timestamp: $ts" -H "X-Ovh-Signature: $sig" -H 'Content-Type: application/json' --data "$body"
  else
    curl -fsS -X "$method" "$url" -H "X-Ovh-Application: $OVH_AK" -H "X-Ovh-Consumer: $OVH_CK" \
      -H "X-Ovh-Timestamp: $ts" -H "X-Ovh-Signature: $sig" -H 'Content-Type: application/json'
  fi
}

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
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "Dry run: would create the A records of:$missing"
  elif [ "$NO_DNS" -eq 1 ]; then
    fail "these hosts don't resolve to $IP:$missing
Create their A records in the $ZONE zone (OVH's manager, Web Cloud > Domains > $ZONE > DNS zone), wait for them to answer and run this again."
  else
    OVH_AK="$(ovh_key OVH_APPLICATION_KEY)"
    OVH_AS="$(ovh_key OVH_APPLICATION_SECRET)"
    OVH_CK="$(ovh_key OVH_CONSUMER_KEY)"
    [ -n "$OVH_AK" ] && [ -n "$OVH_AS" ] && [ -n "$OVH_CK" ] ||
      fail "no OVH keys found in $CQ_ENV or in $CQ_API: add the A records by hand ($missing -> $IP) and run this again"
    changed=0
    for host in $missing; do
      sub="${host%."$ZONE"}"
      [ "$sub" != "$host" ] || sub=""
      ids="$(ovh GET "/domain/zone/$ZONE/record?fieldType=A&subDomain=$sub")" ||
        fail "OVH refused the request for $host: add the A record by hand ($host -> $IP)"
      [ "$ids" = "[]" ] ||
        fail "$host already has an A record that doesn't point to $IP: fix it in OVH's manager"
      ovh POST "/domain/zone/$ZONE/record" \
        "{\"fieldType\":\"A\",\"subDomain\":\"$sub\",\"target\":\"$IP\",\"ttl\":300}" >/dev/null ||
        fail "OVH refused to create $host: add the A record by hand ($host -> $IP)"
      echo "A record $host -> $IP created."
      changed=1
    done
    [ "$changed" -eq 0 ] || ovh POST "/domain/zone/$ZONE/refresh" >/dev/null
    echo "Waiting for the DNS to answer (up to 10 minutes)..."
    for host in $missing; do
      tries=0
      while [ "$(resolved "$host" || true)" != "$IP" ]; do
        tries=$((tries + 1))
        [ "$tries" -le 60 ] || fail "$host doesn't resolve to $IP yet: run this again in a few minutes"
        sleep 10
      done
      echo "ok       $host"
    done
  fi
fi

# --- 2. Nginx sites ----------------------------------------------------------------------------------
log "Nginx sites"
added=""
while IFS='|' read -r name template app _; do
  available="$AVAILABLE_DIR/$name.conf"
  enabled="$ENABLED_DIR/$name.conf"
  if [ -e "$available" ]; then
    echo "$name: already there (kept as it is)."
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
done <"$SITES_FILE"

if [ "$DRY_RUN" -eq 1 ]; then
  echo
  echo "Dry run: nothing was changed."
  exit 0
fi
nginx -t
echo
echo "Done. Sites written now:${added:- none}."
