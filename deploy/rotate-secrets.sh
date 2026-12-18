#!/bin/sh
# One-off, for the server that was set up before Neoqlick split from every other project:
# it replaces the secrets of /srv/neoqlick/.env that were copies or derivations of another project's,
# and adds the settings of Neoqlick's own coturn and Umami. Run it as root, by the owner, BEFORE the
# first deploy of the release that brought it (deploy/README.md, "Existing server: rotate the secrets"):
#
#   sudo sh rotate-secrets.sh --dry-run     # says what it would change; changes nothing
#   sudo sh rotate-secrets.sh               # does it
#
# It reads and writes only /srv/neoqlick/.env (a copy is kept as .env.bak-rotate-<time>, mode 600):
# no other project's file, no container. It prints variable NAMES, never a value.
#
#   Regenerated (new random values):  JWT_ACCESS_SECRET, ADULT_BAN_HASH_KEY, TURN_SECRET, LIVEKIT_API_KEY
#                                      and LIVEKIT_API_SECRET (the SFU's pair)
#   Added when missing: SFU_IDENTITY_KEY (on a server already rotated use deploy/README.md instead), UMAMI_DB_PASSWORD, UMAMI_APP_SECRET, UMAMI_PORT (port 3040), UMAMI_URL
#   Set:                               LIVEKIT_URL, LIVEKIT_PUBLIC_URL, TURN_URLS (own coturn: 3479 and TURNS 5349), SITES_SERVER_IP when it is missing
#   Removed:                           UMAMI_WEBSITE_ID (it belonged to another Umami: make Neoqlick's own
#                                      after Umami's first login)
#   Kept as they are:                  the mailbox (SMTP_*, MAIL_FROM), VAPID_*, TURNSTILE_*,
#                                      WEBAUTHN_*, POSTGRES_PASSWORD and the rest
#
# There is no data to re-encrypt: Neoqlick starts from scratch, so the old secrets protect nothing.
# Safe to run again: once rotated (a marker line in .env) it only reports, unless --force.
set -eu

NQ_DIR="${NEOQLICK_DIR:-/srv/neoqlick}"
ENV_FILE="$NQ_DIR/.env"
MARKER='# secrets rotated by deploy/rotate-secrets.sh'
DRY_RUN=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    -h | --help)
      sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Error: unknown option $arg (see --help)" >&2
      exit 1
      ;;
  esac
done

fail() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}
[ "$(id -u)" -eq 0 ] || fail "run it with sudo"
[ -f "$ENV_FILE" ] || fail "$ENV_FILE doesn't exist: this is for a server that already has one (otherwise run deploy/setup-server.sh)"
command -v openssl >/dev/null 2>&1 || fail "openssl is missing"

has() { grep -q "^$1=." "$ENV_FILE"; }
get() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

if grep -qxF "$MARKER" "$ENV_FILE" && [ "$FORCE" -eq 0 ]; then
  echo "Already rotated (marker in $ENV_FILE): nothing to do. --force rotates again (everybody is signed out)."
  exit 0
fi

WORK="$(mktemp)"
trap 'rm -f "${WORK:?}"' EXIT
cp "$ENV_FILE" "$WORK"
CHANGED=""

# set NAME VALUE: replaces every line of NAME (or appends it).
set_var() {
  VAR_NAME="$1" VAR_VALUE="$2" awk '
    BEGIN { n = ENVIRON["VAR_NAME"]; v = ENVIRON["VAR_VALUE"]; found = 0 }
    index($0, n "=") == 1 { if (!found) print n "=" v; found = 1; next }
    { print }
    END { if (!found) print n "=" v }' "$WORK" >"$WORK.new"
  cat "$WORK.new" >"$WORK"
  rm -f "$WORK.new"
  CHANGED="$CHANGED $1"
}
unset_var() {
  grep -q "^$1=" "$WORK" || return 0
  grep -v "^$1=" "$WORK" >"$WORK.new" || true
  cat "$WORK.new" >"$WORK"
  rm -f "$WORK.new"
  CHANGED="$CHANGED -$1"
}

set_var JWT_ACCESS_SECRET "$(openssl rand -hex 32)"
set_var ADULT_BAN_HASH_KEY "$(openssl rand -hex 32)"
set_var TURN_SECRET "$(openssl rand -hex 32)"
set_var TURN_URLS "turn:turn.neoqlick.com:3479?transport=udp,turns:turn.neoqlick.com:5349?transport=tcp"
has TURN_USER_KEY || set_var TURN_USER_KEY "$(openssl rand -hex 32)"
# The SFU's key pair (Swipe Live), regenerated together: a name of letters and digits and a 64-hex secret.
set_var LIVEKIT_API_KEY "NQ$(openssl rand -hex 8)"
set_var LIVEKIT_API_SECRET "$(openssl rand -hex 32)"
set_var LIVEKIT_REDIS_PASSWORD "$(openssl rand -hex 24)"
# Only for a .env that is not rotated yet (this script exits once its marker is there): on an existing server
# add the key with the command in deploy/README.md ("SFU_IDENTITY_KEY"). Never regenerated: a new key would
# give a person in a running room a new identity on rejoin.
has SFU_IDENTITY_KEY || set_var SFU_IDENTITY_KEY "$(openssl rand -hex 32)"
set_var LIVEKIT_URL http://livekit:7880
set_var LIVEKIT_PUBLIC_URL wss://rtc.neoqlick.com
has UMAMI_DB_PASSWORD || set_var UMAMI_DB_PASSWORD "$(openssl rand -hex 24)"
has UMAMI_APP_SECRET || set_var UMAMI_APP_SECRET "$(openssl rand -hex 32)"
has UMAMI_PORT || set_var UMAMI_PORT 3040
set_var UMAMI_URL http://umami:3000
unset_var UMAMI_WEBSITE_ID

if ! has SITES_SERVER_IP; then
  ip="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
  printf '%s' "$ip" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' || fail "SITES_SERVER_IP isn't in .env and the server's address couldn't be found: add SITES_SERVER_IP=<public IPv4> and run this again"
  set_var SITES_SERVER_IP "$ip"
fi
grep -qxF "$MARKER" "$WORK" || printf '%s\n' "$MARKER" >>"$WORK"

echo "Variables regenerated, added or set (a leading - means removed):$CHANGED"
for name in SMTP_USER SMTP_PASSWORD MAIL_FROM VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY TURNSTILE_SITE_KEY TURNSTILE_SECRET_KEY; do
  if has "$name"; then printf 'kept     %s\n' "$name"; else printf 'EMPTY    %s (fill it in by hand if you use it)\n' "$name"; fi
done
! has WEBAUTHN_RP_ID || [ "$(get WEBAUTHN_RP_ID)" = neoqlick.com ] || echo "note: WEBAUTHN_RP_ID is not neoqlick.com"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry run: nothing was changed."
  exit 0
fi

stamp="$(date +%Y%m%d%H%M%S)"
(umask 077 && cp -p "$ENV_FILE" "$ENV_FILE.bak-rotate-$stamp")
# Same owner and mode as before: write through the existing file.
cat "$WORK" >"$ENV_FILE"
echo "Done. The previous .env is kept as $ENV_FILE.bak-rotate-$stamp (it holds the OLD secrets: delete it"
echo "once everything works). Next: deploy/README.md (rotate, then first deploy of this release)."
