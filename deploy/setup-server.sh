#!/bin/sh
# One-time server setup of Neoqlick on the OVH VPS. Run it as root, by the owner:
#
#   sudo sh setup-server.sh --deploy-pubkey-file ~/nq_deploy.pub     # the key made for GitHub Actions
#   sudo sh setup-server.sh --dry-run                                # reports what it would do; changes nothing
#
# It works from a copy of this file (scp it to the server; the repository is private, so there is no
# checkout yet) or from /srv/neoqlick/deploy/. It never touches /srv/codeqlick, /srv/domfeliu or
# /srv/circlesfera* and reads nothing from them: Neoqlick shares no file, secret or container with
# any other project.
#
#   1. The user `nqadmin` (member of the docker group, no sudo) and /srv/neoqlick.
#   2. A read-only access to the private repository: an SSH key for nqadmin. If GitHub doesn't accept
#      it yet, the script prints the PUBLIC key, asks you to add it as a deploy key (read-only) of
#      Neoqlick/Neoqlick, and stops; run it again afterwards.
#   3. The clone of `main` in /srv/neoqlick.
#   4. /srv/neoqlick/.env (mode 600, owned by nqadmin) with NEW random secrets (JWT, banned-email
#      key, database, TURN, Umami) and the defaults of deploy/.env.example. What only you can supply
#      (the mailbox password, a Turnstile pair, the Web Push keys, the legal operator) is listed at
#      the end for you to fill in by hand. It prints variable NAMES only, never a value.
#   5. The GitHub Actions deploy key in ~nqadmin/.ssh/authorized_keys, pinned to deploy/ci-deploy.sh.
#   6. The firewall for coturn (video chat's TURN): 3479/tcp+udp, 5349/tcp and 49500-50499/udp, when ufw is
#      active (and removes the old 49500-49740/udp rule); otherwise it prints the rules to open in
#      OVH's network firewall. The OUTPUT rule that limits what a relay reaches on the server's own
#      address needs a root-owned script and is NOT done here (deploy/README.md, "coturn firewall").
#   7. Nginx's logs for Neoqlick's own sites: /var/log/nginx/neoqlick (made before any reload) and
#      /etc/logrotate.d/neoqlick-nginx for that folder only, 14 daily rotations (no server-wide drop-in).
#
# Options: --server-ip IP (else the address of the default route's interface).
# Safe to run again: a variable already in .env is kept (only missing ones are added), the user,
# folders, keys, clone and firewall rules are checked first.
set -eu

NQ_USER=nqadmin
NQ_DIR=/srv/neoqlick
REPO="${NEOQLICK_REPO:-git@github.com:Neoqlick/Neoqlick.git}"
# GitHub's published SSH host key fingerprint (ed25519), checked before it is trusted.
GITHUB_FP='SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'
GITHUB_KEY='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'

DRY_RUN=0
DEPLOY_PUBKEY=""
SERVER_IP="${NEOQLICK_SERVER_IP:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --deploy-pubkey)
      shift
      DEPLOY_PUBKEY="${1:-}"
      ;;
    --server-ip)
      shift
      SERVER_IP="${1:-}"
      ;;
    --deploy-pubkey-file)
      shift
      [ -r "${1:-}" ] || { echo "Error: --deploy-pubkey-file needs a readable file" >&2; exit 1; }
      DEPLOY_PUBKEY="$(head -n 1 "$1")"
      ;;
    -h | --help)
      sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'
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
for tool in useradd runuser git ssh-keygen openssl docker; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is missing"
done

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
# put NAME VALUE: adds the variable when .env doesn't have it yet; an empty value is not written.
put() {
  name="$1"
  value="$2"
  if [ "$DRY_RUN" -eq 0 ] && grep -q "^$name=" "$ENV_FILE" 2>/dev/null; then return 0; fi
  [ -n "$value" ] || return 0
  [ "$DRY_RUN" -eq 1 ] || printf '%s=%s\n' "$name" "$value" >>"$ENV_FILE"
  ADDED="$ADDED $name"
}
if [ "$DRY_RUN" -eq 0 ] && [ ! -f "$ENV_FILE" ]; then
  (umask 077 && : >"$ENV_FILE")
fi

# The server's public IPv4: coturn announces it and the DNS checks compare against it.
if [ -z "$SERVER_IP" ]; then
  SERVER_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
fi
printf '%s' "$SERVER_IP" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' || fail "couldn't find the server's IPv4: pass --server-ip"

new_id="$(id -u "$NQ_USER"):$(id -g "$NQ_USER")"
secret() { openssl rand -hex 32; }

# Secrets: all new and Neoqlick's alone.
put POSTGRES_PASSWORD "$(openssl rand -hex 24)"
put JWT_ACCESS_SECRET "$(secret)"
put ADULT_BAN_HASH_KEY "$(secret)"
put TURN_SECRET "$(secret)"
# Keys the opaque, per-person daily TURN usernames; a secret of its own.
put TURN_USER_KEY "$(secret)"
# The SFU's key pair (Swipe Live): the API signs tokens with it and verifies the webhooks with it; the
# `livekit` service reads it as LIVEKIT_KEYS. The key is a name (letters and digits), the secret 64 hex.
put LIVEKIT_API_KEY "NQ$(openssl rand -hex 8)"
put LIVEKIT_API_SECRET "$(secret)"
put LIVEKIT_REDIS_PASSWORD "$(openssl rand -hex 24)"
put LIVE_MAX_VIEWERS_TOTAL 150
# Keys the stable, opaque identity of a person in an SFU room; a secret of its own, never derived from another.
put SFU_IDENTITY_KEY "$(secret)"
# Signs the satellite view's map tokens; a secret of its own. ESRI_API_KEY is the owner's, set by hand.
put PLACE_TOKEN_SECRET "$(secret)"
put UMAMI_DB_PASSWORD "$(openssl rand -hex 24)"
put UMAMI_APP_SECRET "$(secret)"
# Addresses and ports (deploy/.env.example documents each).
put SITE_URL https://neoqlick.com
put ACCOUNT_URL https://account.neoqlick.com
put PUBLIC_API_URL https://api.neoqlick.com/v1
put SITES_SERVER_IP "$SERVER_IP"
put WEB_PORT 3030
put API_PORT 4030
put UMAMI_PORT 3040
# Email: OVH's SMTP with the mailbox hello@neoqlick.com; its password is yours to set.
put SMTP_HOST ssl0.ovh.net
put SMTP_PORT 465
put SMTP_SECURE true
put SMTP_USER hello@neoqlick.com
put MAIL_FROM 'Neoqlick <hello@neoqlick.com>'
put TEAM_NOTIFY_TO hello@neoqlick.com
put WEBAUTHN_RP_ID neoqlick.com
put LEGAL_TRADE_NAME Neoqlick
put VAPID_SUBJECT mailto:hello@neoqlick.com
# Video chat: our own coturn (docker-compose.prod.yml), on its own ports.
put TURN_URLS "turn:turn.neoqlick.com:3479?transport=udp,turns:turn.neoqlick.com:5349?transport=tcp"
put LIVEKIT_URL http://livekit:7880
put LIVEKIT_PUBLIC_URL wss://rtc.neoqlick.com
put VIDEOCHAT_ORIGINS https://videochat.neoqlick.com
put VIDEOCHAT_AGE_VERIFICATION_REQUIRED false
put ADMIN_TWO_FACTOR_REQUIRED true
put PASSWORD_BREACH_CHECK true
put CSP_ENFORCE false
put DISK_LOW_GB 30
# Analytics: the site reaches its own Umami inside the Docker network. UMAMI_WEBSITE_ID comes after
# the first login to Umami (deploy/README.md, "Analytics").
put UMAMI_URL http://umami:3000
put BACKUP_USER "$new_id"

if [ "$DRY_RUN" -eq 0 ]; then
  chown "$NQ_USER:$NQ_USER" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  install -d -o "$NQ_USER" -g "$NQ_USER" -m 700 "$NQ_DIR/backups"
fi
printf 'Added to .env:%s\n' "${ADDED:- (nothing: it was complete)}"
echo "Every secret above is new and random: nothing was copied from another project."
echo "Still empty, for you to fill in by hand in $NQ_DIR/.env when you need them: SMTP_PASSWORD (the"
echo "mailbox hello@neoqlick.com; without it no email is sent), VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY"
echo "(push notifications: the command is in deploy/.env.example), TURNSTILE_SITE_KEY and"
echo "TURNSTILE_SECRET_KEY (or GitHub secrets of the same names), LEGAL_OWNER_NAME, LEGAL_OWNER_TAX_ID,"
echo "LEGAL_OWNER_ADDRESS, UMAMI_WEBSITE_ID (after Umami's first login)."

# --- 5. Deploy key of GitHub Actions ------------------------------------------------------------------
log "Deploy key of GitHub Actions"
AUTH="$SSH_DIR/authorized_keys"
if [ -z "$DEPLOY_PUBKEY" ]; then
  echo "No --deploy-pubkey given: skipped. Make a key on your machine"
  echo "  ssh-keygen -t ed25519 -N '' -C github-actions-deploy@neoqlick -f ~/nq_deploy"
  echo "and run this again with --deploy-pubkey-file ~/nq_deploy.pub (deploy/README.md)."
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

# --- 6. Firewall for coturn ---------------------------------------------------------------------------
log "Firewall for coturn (video chat's TURN)"
# Neoqlick's own coturn listens on 3479 (tcp+udp) and relays on 49500-50499/udp; they don't overlap
# with any other project's ports.
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  act ufw allow 3479/tcp
  act ufw allow 3479/udp
  act ufw allow 5349/tcp
  act ufw allow 49500:50499/udp
  # The relay range used to end at 49740: that exact rule goes.
  if ufw status 2>/dev/null | grep -q '^49500:49740/udp'; then
    act ufw --force delete allow 49500:49740/udp
  fi
  [ "$DRY_RUN" -eq 1 ] || echo "ufw: 3479/tcp+udp, 5349/tcp and 49500:50499/udp are open (the SFU's 7895 and 7896 are published by Docker, which ufw does not filter)."
else
  echo "ufw isn't active. If OVH's network firewall is on (OVH manager > Network > Edge Network Firewall),"
  echo "allow: TCP 3479, TCP 5349, TCP 7895, UDP 3479, UDP 7896 and UDP 49500-50499 from anywhere (7895 and 7896 are the SFU's, published by Docker: only this edge firewall can filter them) (and drop UDP 49500-49740)."
fi
echo "Also needed, as root: the OUTPUT rule (README, \"coturn firewall\", deploy/turn-firewall.sh) and the TURNS"
echo "certificate (README, \"TURNS certificate\", deploy/turn-cert.sh): deploy.sh refuses to release without it."
echo "And for Swipe Live's SFU, as root: the rtc.neoqlick.com site and its certificate (README, \"rtc.neoqlick.com\","
echo "deploy/rtc-site.sh)."

# --- 7. Nginx logs ------------------------------------------------------------------------------------
log "Nginx logs of Neoqlick's sites"
# Each Neoqlick site writes /var/log/nginx/neoqlick/<host>.access.log and .error.log (deploy/nginx/*.template),
# so the folder must exist before any reload. Rotation covers THAT folder only: no server-wide drop-in,
# which would change other projects' logs on this shared server.
LOG_DIR=/var/log/nginx/neoqlick
LOGROTATE=/etc/logrotate.d/neoqlick-nginx
# Nginx's workers reopen their logs by path as the user of nginx.conf's `user` directive (www-data on
# Debian and Ubuntu), so the folder belongs to root with that user's group, mode 750, and the new log
# files after each rotation belong to that user. The same rule is in deploy/nginx-lib.sh (ensure_log_dir).
LOG_USER="$(sed -n 's/^[[:space:]]*user[[:space:]][[:space:]]*\([A-Za-z0-9_.-]*\).*/\1/p' "${NGINX_CONF:-/etc/nginx/nginx.conf}" 2>/dev/null | head -n 1)"
if [ -z "$LOG_USER" ]; then
  for candidate in www-data nginx nobody; do
    if id "$candidate" >/dev/null 2>&1; then LOG_USER="$candidate" && break; fi
  done
fi
id "$LOG_USER" >/dev/null 2>&1 || fail "can't tell which user Nginx's workers run as (set 'user' in nginx.conf)"
LOG_GROUP="$(id -gn "$LOG_USER")"
act install -d -o root -g "$LOG_GROUP" -m 750 "$LOG_DIR"
if [ "$DRY_RUN" -eq 0 ]; then
  chown "root:$LOG_GROUP" "$LOG_DIR"
  chmod 750 "$LOG_DIR"
  for existing in "$LOG_DIR"/*.log; do
    if [ -e "$existing" ]; then chown -h "$LOG_USER" "$existing"; fi
  done
fi
# The master process is told to reopen the files with USR1 on its pid file: that doesn't re-read
# anybody's configuration, so another project's broken site can't make the rotation fail.
ROTATE_CONF="$(
  sed -e "s|@DIR@|$LOG_DIR|g" -e "s|@USER@|$LOG_USER|g" -e "s|@GROUP@|$LOG_GROUP|g" <<'EOF'
@DIR@/*.log {
    daily
    rotate 14
    missingok
    notifempty
    compress
    delaycompress
    sharedscripts
    create 0640 @USER@ @GROUP@
    postrotate
        for pidfile in /run/nginx.pid /var/run/nginx.pid; do
            if [ -f "$pidfile" ]; then kill -USR1 "$(cat "$pidfile")" 2>/dev/null || true; fi
        done
    endscript
}
EOF
)"
if [ "$DRY_RUN" -eq 1 ]; then
  echo "would write $LOGROTATE (14 daily rotations of $LOG_DIR/*.log only; owner $LOG_USER:$LOG_GROUP)"
elif [ -f "$LOGROTATE" ] && [ "$(cat "$LOGROTATE")" = "$ROTATE_CONF" ]; then
  echo "$LOGROTATE is already in place."
else
  printf '%s\n' "$ROTATE_CONF" >"$LOGROTATE.new"
  chmod 644 "$LOGROTATE.new"
  mv "$LOGROTATE.new" "$LOGROTATE"
  echo "Wrote $LOGROTATE."
fi
echo
if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry run: nothing was changed."
else
  echo "Done. Next: deploy/README.md, \"First deploy (not routed)\"."
fi
