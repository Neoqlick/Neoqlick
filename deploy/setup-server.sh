#!/bin/sh
# One-time server setup of Neoqlick on the OVH VPS (architecture 4.19). Run it as root, by the owner:
#
#   sudo sh setup-server.sh --deploy-pubkey-file ~/nq_deploy.pub     # the key made for GitHub Actions
#   sudo sh setup-server.sh --dry-run                                # reports what it would do; changes nothing
#
# It works from a copy of this file (scp it to the server; the repository is private, so there is no
# checkout yet) or from /srv/neoqlick/deploy/. It never touches /srv/codeqlick, /srv/domfeliu or
# /srv/circlesfera*: Codeqlick's .env is only READ, as root.
#
#   1. The user `nqadmin` (member of the docker group, no sudo) and /srv/neoqlick.
#   2. A read-only access to the private repository: an SSH key for nqadmin. If GitHub doesn't accept
#      it yet, the script prints the PUBLIC key, asks you to add it as a deploy key (read-only) of
#      Neoqlick/Neoqlick, and stops; run it again afterwards.
#   3. The clone of `main` in /srv/neoqlick.
#   4. /srv/neoqlick/.env (mode 600, owned by nqadmin) built from the NEOQLICK values of Codeqlick's
#      .env, mapped to Neoqlick's single-brand names (deploy/README.md lists the mapping), with the
#      JWT secret copied, ADULT_BAN_HASH_KEY derived the way Codeqlick's API derives it, and new
#      random values for the rest. It prints variable NAMES only, never a value.
#   5. The GitHub Actions deploy key in ~nqadmin/.ssh/authorized_keys, pinned to deploy/ci-deploy.sh.
#
# Safe to run again: a variable already in .env is kept (only missing ones are added), the user,
# folders, keys and clone are checked first.
set -eu

NQ_USER=nqadmin
NQ_DIR=/srv/neoqlick
CQ_ENV="${CODEQLICK_ENV:-/srv/codeqlick/.env}"
CQ_API="${CODEQLICK_API_CONTAINER:-codeqlick-prod-api-1}"
REPO="${NEOQLICK_REPO:-git@github.com:Neoqlick/Neoqlick.git}"
# GitHub's published SSH host key fingerprint (ed25519), checked before it is trusted.
GITHUB_FP='SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'
GITHUB_KEY='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'

DRY_RUN=0
DEPLOY_PUBKEY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --deploy-pubkey)
      shift
      DEPLOY_PUBKEY="${1:-}"
      ;;
    --deploy-pubkey-file)
      shift
      [ -r "${1:-}" ] || { echo "Error: --deploy-pubkey-file needs a readable file" >&2; exit 1; }
      DEPLOY_PUBKEY="$(head -n 1 "$1")"
      ;;
    -h | --help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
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
# Runs a change, or only says what it would run.
act() {
  if [ "$DRY_RUN" -eq 1 ]; then printf 'would run: %s\n' "$*"; else "$@"; fi
}
as_nq() { runuser -u "$NQ_USER" -- "$@"; }

[ "$(id -u)" -eq 0 ] || fail "run it with sudo"
[ -r "$CQ_ENV" ] || fail "$CQ_ENV isn't readable: this script maps Codeqlick's NEOQLICK settings"
for tool in useradd runuser git ssh-keygen openssl docker; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is missing"
done

# A value of Codeqlick's .env, read as plain text (never sourced).
cq() { sed -n "s/^$1=//p" "$CQ_ENV" | tail -n 1; }
# The first non-empty value among Codeqlick's variables, or nothing.
cq_first() {
  for name in "$@"; do
    value="$(cq "$name")"
    if [ -n "$value" ]; then
      printf '%s' "$value"
      return 0
    fi
  done
}

# --- 1. User and folder ---------------------------------------------------------------------------
log "User and folder"
if id "$NQ_USER" >/dev/null 2>&1; then
  echo "$NQ_USER exists."
else
  act useradd --create-home --shell /bin/bash --comment Neoqlick "$NQ_USER"
fi
if getent group docker >/dev/null 2>&1; then
  if id -nG "$NQ_USER" 2>/dev/null | tr ' ' '\n' | grep -qx docker; then
    echo "$NQ_USER is in the docker group."
  else
    act usermod -aG docker "$NQ_USER"
  fi
else
  fail "there is no docker group: is Docker installed?"
fi
act install -d -o "$NQ_USER" -g "$NQ_USER" -m 755 "$NQ_DIR"
if [ "$DRY_RUN" -eq 1 ] && ! id "$NQ_USER" >/dev/null 2>&1; then
  echo
  echo "Dry run: the user doesn't exist yet, so the next steps can't be checked. Nothing was changed."
  exit 0
fi

# --- 2. Read access to the private repository ------------------------------------------------------
log "Access to the repository"
HOME_DIR="$(getent passwd "$NQ_USER" | cut -d: -f6)"
SSH_DIR="$HOME_DIR/.ssh"
KEY="$SSH_DIR/neoqlick_repo"
act install -d -o "$NQ_USER" -g "$NQ_USER" -m 700 "$SSH_DIR"
if [ ! -f "$KEY" ]; then
  act as_nq ssh-keygen -q -t ed25519 -N '' -C "neoqlick-server-read@$(hostname)" -f "$KEY"
fi
if [ "$DRY_RUN" -eq 0 ]; then
  fp="$(printf '%s\n' "$GITHUB_KEY" | ssh-keygen -lf - | awk '{ print $2 }')"
  [ "$fp" = "$GITHUB_FP" ] || fail "the built-in GitHub host key doesn't match its published fingerprint"
  touch "$SSH_DIR/known_hosts"
  grep -qxF "$GITHUB_KEY" "$SSH_DIR/known_hosts" || printf '%s\n' "$GITHUB_KEY" >>"$SSH_DIR/known_hosts"
  chown "$NQ_USER:$NQ_USER" "$SSH_DIR/known_hosts"
  chmod 644 "$SSH_DIR/known_hosts"
  if ! grep -qs 'IdentityFile .*neoqlick_repo' "$SSH_DIR/config"; then
    {
      printf 'Host github.com\n  IdentityFile %s\n  IdentitiesOnly yes\n' "$KEY"
    } >>"$SSH_DIR/config"
    chown "$NQ_USER:$NQ_USER" "$SSH_DIR/config"
    chmod 600 "$SSH_DIR/config"
  fi
  if ! as_nq git ls-remote --heads "$REPO" main >/dev/null 2>&1; then
    echo "GitHub doesn't accept the server's key yet. Add this PUBLIC key as a deploy key (read-only,"
    echo "no write access) at https://github.com/Neoqlick/Neoqlick/settings/keys , then run this again:"
    echo
    cat "$KEY.pub"
    exit 3
  fi
  echo "The repository is readable."
fi

# --- 3. Clone ---------------------------------------------------------------------------------------
log "Clone"
if [ -d "$NQ_DIR/.git" ]; then
  echo "$NQ_DIR is already a clone ($(as_nq git -C "$NQ_DIR" log --oneline -1))."
elif [ "$DRY_RUN" -eq 1 ]; then
  echo "would clone $REPO into $NQ_DIR"
else
  [ -z "$(ls -A "$NQ_DIR")" ] || fail "$NQ_DIR isn't empty and isn't a clone"
  as_nq git clone --branch main "$REPO" "$NQ_DIR"
fi

# --- 4. .env ----------------------------------------------------------------------------------------
log ".env"
ENV_FILE="$NQ_DIR/.env"
[ "$DRY_RUN" -eq 1 ] && ENV_FILE=/dev/null
ADDED=""
SKIPPED=""
# put NAME VALUE: adds the variable when .env doesn't have it yet; an empty value is not written.
put() {
  name="$1"
  value="$2"
  if [ "$DRY_RUN" -eq 0 ] && grep -q "^$name=" "$ENV_FILE" 2>/dev/null; then return 0; fi
  if [ -z "$value" ]; then
    SKIPPED="$SKIPPED $name"
    return 0
  fi
  [ "$DRY_RUN" -eq 1 ] || printf '%s=%s\n' "$name" "$value" >>"$ENV_FILE"
  ADDED="$ADDED $name"
}
if [ "$DRY_RUN" -eq 0 ] && [ ! -f "$ENV_FILE" ]; then
  (umask 077 && : >"$ENV_FILE")
fi

jwt="$(cq JWT_ACCESS_SECRET)"
[ -n "$jwt" ] || fail "JWT_ACCESS_SECRET isn't in $CQ_ENV"

# The key of the banned-email hashes, as the Codeqlick API computes it (src/config/app-config.service.ts):
# its ADULT_BAN_HASH_KEY when set, else the hex HMAC-SHA256 of "adult-ban-hash-v1" keyed with its
# CREDENTIALS_SECRET (JWT_ACCESS_SECRET when that is unset). The running container is asked, so the
# secrets never appear on a command line.
adult_key() {
  key="$(docker exec "$CQ_API" node --input-type=module -e \
    "import { createHmac } from 'node:crypto'; const e = process.env; \
const k = (e.ADULT_BAN_HASH_KEY || '').trim(); \
console.log(k || createHmac('sha256', e.CREDENTIALS_SECRET || e.JWT_ACCESS_SECRET).update('adult-ban-hash-v1').digest('hex'))" \
    2>/dev/null | tail -n 1)" || key=""
  if [ -z "$key" ]; then
    # The container isn't running: the same computation from the .env values, with the key passed as
    # hex (OpenSSL's -macopt), read from the file by this process only.
    key="$(cq ADULT_BAN_HASH_KEY)"
    if [ -z "$key" ]; then
      secret="$(cq_first CREDENTIALS_SECRET JWT_ACCESS_SECRET)"
      hex="$(printf '%s' "$secret" | od -An -v -tx1 | tr -d ' \n')"
      key="$(printf 'adult-ban-hash-v1' | openssl dgst -sha256 -mac HMAC -macopt "hexkey:$hex" | sed 's/^.*= *//')"
    fi
  fi
  printf '%s' "$key"
}
ban_key="$(adult_key)"
printf '%s' "$ban_key" | grep -Eq '^[^[:space:]]{32,}$' || fail "couldn't derive ADULT_BAN_HASH_KEY"

new_id="$(id -u "$NQ_USER"):$(id -g "$NQ_USER")"

put POSTGRES_PASSWORD "$(openssl rand -hex 24)"
put JWT_ACCESS_SECRET "$jwt"
put ADULT_BAN_HASH_KEY "$ban_key"
site_url="$(cq_first NEOQLICK_URL)"
account_url="$(cq_first NEOQLICK_ACCOUNT_URL)"
public_api_url="$(cq_first NEOQLICK_PUBLIC_API_URL)"
put SITE_URL "${site_url:-https://neoqlick.com}"
put ACCOUNT_URL "${account_url:-https://account.neoqlick.com}"
put PUBLIC_API_URL "${public_api_url:-https://api.neoqlick.com/v1}"
put SITES_SERVER_IP "$(cq SITES_SERVER_IP)"
put WEB_PORT 3030
put API_PORT 4030
put SMTP_HOST "$(cq SMTP_HOST)"
put SMTP_PORT "$(cq SMTP_PORT)"
put SMTP_SECURE "$(cq SMTP_SECURE)"
put SMTP_USER "$(cq_first SMTP_USER_NEOQLICK SMTP_USER)"
put SMTP_PASSWORD "$(cq_first SMTP_PASSWORD_NEOQLICK SMTP_PASSWORD)"
put MAIL_FROM "$(cq MAIL_FROM_NEOQLICK)"
put WEBAUTHN_RP_ID "$(cq WEBAUTHN_RP_ID_NEOQLICK)"
put WEBAUTHN_ORIGINS "$(cq WEBAUTHN_ORIGINS_NEOQLICK)"
put TERMS_VERSION "$(cq NEOQLICK_TERMS_VERSION)"
put CRUISING_TERMS_VERSION "$(cq CRUISING_TERMS_VERSION)"
put LEGAL_TRADE_NAME "$(cq_first NEOQLICK_TRADE_NAME)"
put LEGAL_OWNER_NAME "$(cq_first NEOQLICK_LEGAL_OWNER_NAME LEGAL_OWNER_NAME)"
put LEGAL_OWNER_TAX_ID "$(cq_first NEOQLICK_LEGAL_OWNER_TAX_ID LEGAL_OWNER_TAX_ID)"
put LEGAL_OWNER_ADDRESS "$(cq_first NEOQLICK_LEGAL_OWNER_ADDRESS LEGAL_OWNER_ADDRESS)"
# Web Push: the pair browsers subscribed with, Neoqlick's own when it has one (the two halves always
# come from the same pair).
if [ -n "$(cq NEOQLICK_VAPID_PUBLIC_KEY)" ] && [ -n "$(cq NEOQLICK_VAPID_PRIVATE_KEY)" ]; then
  put VAPID_PUBLIC_KEY "$(cq NEOQLICK_VAPID_PUBLIC_KEY)"
  put VAPID_PRIVATE_KEY "$(cq NEOQLICK_VAPID_PRIVATE_KEY)"
else
  put VAPID_PUBLIC_KEY "$(cq VAPID_PUBLIC_KEY)"
  put VAPID_PRIVATE_KEY "$(cq VAPID_PRIVATE_KEY)"
fi
put VAPID_SUBJECT "$(cq NEOQLICK_VAPID_SUBJECT)"
# Neoqlick's own Turnstile widget: Codeqlick's keys are never used.
put TURNSTILE_SITE_KEY "$(cq TURNSTILE_SITE_KEY_NEOQLICK)"
put TURNSTILE_SECRET_KEY "$(cq TURNSTILE_SECRET_KEY_NEOQLICK)"
put TURN_SECRET "$(cq TURN_SECRET)"
put TURN_URLS "$(cq TURN_URLS)"
put VIDEOCHAT_AGE_VERIFICATION_REQUIRED "$(cq VIDEOCHAT_AGE_VERIFICATION_REQUIRED)"
put ADMIN_TWO_FACTOR_REQUIRED "$(cq ADMIN_TWO_FACTOR_REQUIRED)"
put PASSWORD_BREACH_CHECK "$(cq PASSWORD_BREACH_CHECK)"
put DISK_LOW_GB "$(cq CLOUD_DISK_LOW_GB)"
put CSP_ENFORCE "$(cq CSP_ENFORCE)"
put UMAMI_WEBSITE_ID "$(cq NEOQLICK_UMAMI_WEBSITE_ID)"
[ -z "$(cq NEOQLICK_UMAMI_WEBSITE_ID)" ] || put UMAMI_URL http://umami:3000
put BACKUP_USER "$new_id"

if [ "$DRY_RUN" -eq 0 ]; then
  chown "$NQ_USER:$NQ_USER" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  install -d -o "$NQ_USER" -g "$NQ_USER" -m 700 "$NQ_DIR/backups"
fi
printf 'Added to .env:%s\n' "${ADDED:- (nothing: it was complete)}"
printf 'Left to the defaults of docker-compose.prod.yml (not set in Codeqlick):%s\n' "${SKIPPED:- (none)}"
echo "JWT_ACCESS_SECRET was copied from Codeqlick; ADULT_BAN_HASH_KEY was derived as its API does; POSTGRES_PASSWORD is new."

# --- 5. Deploy key of GitHub Actions ------------------------------------------------------------------
log "Deploy key of GitHub Actions"
AUTH="$SSH_DIR/authorized_keys"
if [ -z "$DEPLOY_PUBKEY" ]; then
  echo "No --deploy-pubkey given: skipped. Make a key on your machine"
  echo "  ssh-keygen -t ed25519 -N '' -C github-actions-deploy@neoqlick -f ~/nq_deploy"
  echo "and run this again with --deploy-pubkey-file ~/nq_deploy.pub (deploy/README.md, step 3)."
else
  printf '%s\n' "$DEPLOY_PUBKEY" | grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+( .*)?$' ||
    fail "the deploy key must be a single ssh-ed25519 public key"
  printf '%s\n' "$DEPLOY_PUBKEY" | ssh-keygen -lf - >/dev/null || fail "that isn't a valid public key"
  blob="$(printf '%s' "$DEPLOY_PUBKEY" | awk '{ print $2 }')"
  line="command=\"$NQ_DIR/deploy/ci-deploy.sh\",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 $blob github-actions-deploy@neoqlick"
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "would pin the key to $NQ_DIR/deploy/ci-deploy.sh in $AUTH"
  elif grep -qxF "$line" "$AUTH" 2>/dev/null; then
    echo "The deploy key is already in place."
  else
    touch "$AUTH"
    # Replaces an older line of the same key (comment github-actions-deploy@neoqlick).
    grep -v ' github-actions-deploy@neoqlick$' "$AUTH" >"$AUTH.new" || true
    printf '%s\n' "$line" >>"$AUTH.new"
    mv "$AUTH.new" "$AUTH"
    chown "$NQ_USER:$NQ_USER" "$AUTH"
    chmod 600 "$AUTH"
    echo "The deploy key is pinned to deploy/ci-deploy.sh (it can only run a release)."
  fi
fi

echo
if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry run: nothing was changed."
else
  echo "Done. Next: deploy/README.md, step 4 (first deploy, not routed)."
fi
