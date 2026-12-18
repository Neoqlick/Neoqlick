#!/bin/sh
# Neoqlick's TURNS certificate for turn.neoqlick.com: the one root-owned script of the whole flow.
# Run as root, from a ROOT-OWNED copy, in exactly this form (the only one /etc/sudoers.d/neoqlick-ops
# allows, together with running anything under /usr/local/sbin/neoqlick-*):
#
#   sudo /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-turn-cert /usr/local/sbin/neoqlick-turn-cert
#   sudo /usr/local/sbin/neoqlick-turn-cert --install --dry-run
#   sudo /usr/local/sbin/neoqlick-turn-cert --install
#
# Never run it from /srv/neoqlick: nqadmin can edit that folder, and root must not run a file a
# project user can edit (deploy/README.md, "TURNS certificate"). /tmp/neoqlick-turn-cert is the
# reviewed blob of the pull request's head commit, its sha256 checked first.
#
# Modes:
#   --install [--dry-run]  1. writes a port-80-only Nginx site for turn.neoqlick.com (the ACME
#                             challenge from a root-owned webroot, everything else 404, no 443 server),
#                             nginx -t, reload (the file is rolled back when nginx -t fails);
#                          2. certbot certonly --webroot ... --deploy-hook "<this script> --hook" (the
#                             hook lives ONLY in this certificate's renewal file; with --dry-run it is
#                             certbot's own --dry-run against Let's Encrypt staging, nothing is kept);
#                          3. runs the hook once to place the first certificate for coturn.
#   --hook                 run by certbot as root after a renewal: does nothing unless
#                          $RENEWED_DOMAINS has turn.neoqlick.com; copies the certificate to
#                          /etc/neoqlick/turn-certs (root:62500; directory 0750, privkey.pem 0640,
#                          fullchain.pem 0644), tells coturn to reload (SIGUSR2, only once its
#                          container runs with /certs), and restarts it when the certificate it
#                          serves on 5349 is still not the new one.
#   --remove [--purge]     takes the site and the hook reference away; the certificate stays unless
#                          --purge (then the lineage and the copies for coturn go too).
#
# It touches only: /etc/nginx/sites-{available,enabled}/turn.neoqlick.com.conf, /var/www/neoqlick-acme,
# the certificate lineage "turn.neoqlick.com" of certbot, /etc/neoqlick/turn-certs (root-owned, outside
# every project's folder: nqadmin owns /srv/neoqlick and could swap a folder there for a symlink, so
# nothing root writes may live there) and coturn's own container. Never another project's site,
# certificate or container. Safe to run again.
set -eu

DOMAIN=turn.neoqlick.com
CONTACT=hello@neoqlick.com
SELF=/usr/local/sbin/neoqlick-turn-cert
WEBROOT=/var/www/neoqlick-acme
SITE_NAME="$DOMAIN.conf"
AVAILABLE="/etc/nginx/sites-available/$SITE_NAME"
ENABLED="/etc/nginx/sites-enabled/$SITE_NAME"
LOG_DIR=/var/log/nginx/neoqlick
LIVE="/etc/letsencrypt/live/$DOMAIN"
RENEWAL="/etc/letsencrypt/renewal/$DOMAIN.conf"
CERTS_PARENT=/etc/neoqlick
CERTS_DIR="$CERTS_PARENT/turn-certs"
COTURN_GID=62500
# coturn's container: its fixed name now, or the name Compose gave it before (project-service-index);
# the first one that exists is used, so the hook works before and after the release that renames it.
CONTAINER=Neoqlick-Coturn
LEGACY_CONTAINER=neoqlick-prod-coturn-1
TLS_PORT=5349
MARK='# managed by /usr/local/sbin/neoqlick-turn-cert, do not edit'

MODE=""
DRY_RUN=0
PURGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --install | --hook | --remove)
      [ -z "$MODE" ] || { echo "only one of --install, --hook, --remove" >&2; exit 2; }
      MODE="${1#--}"
      ;;
    --dry-run) DRY_RUN=1 ;;
    --purge) PURGE=1 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$MODE" ] || { echo "usage: $0 --install [--dry-run] | --hook | --remove [--purge]" >&2; exit 2; }
[ "$DRY_RUN" -eq 0 ] || [ "$MODE" = install ] || { echo "--dry-run goes with --install" >&2; exit 2; }
[ "$PURGE" -eq 0 ] || [ "$MODE" = remove ] || { echo "--purge goes with --remove" >&2; exit 2; }

log() {
  printf '%s\n' "$*"
  if command -v logger >/dev/null 2>&1; then logger -t neoqlick-turn-cert -- "$*" || true; fi
}
fail() { log "error: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "run as root"

# --- Nginx -------------------------------------------------------------------------------------------
reload_nginx() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx; then
    systemctl reload nginx
  else
    nginx -s reload
  fi
}

render_site() {
  # The sites' own log folder is made by deploy/setup-server.sh; `nginx -t` fails when a log path's
  # folder is missing, so the lines are written only when it is there.
  logs=""
  if [ -d "$LOG_DIR" ]; then
    logs="    access_log $LOG_DIR/$DOMAIN.access.log;
    error_log $LOG_DIR/$DOMAIN.error.log;
"
  fi
  cat <<EOF
$MARK
# Neoqlick's TURNS certificate (coturn on $DOMAIN:$TLS_PORT): port 80 only, the ACME HTTP-01
# challenge and nothing else. No 443 server on purpose: coturn speaks TURNS on $TLS_PORT.
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
$logs
    location /.well-known/acme-challenge/ {
        root $WEBROOT;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        return 404;
    }
}
EOF
}

# Our own marker must be in an existing file before we replace it: never overwrite what isn't ours.
site_is_ours() { [ ! -e "$AVAILABLE" ] || grep -qxF "$MARK" "$AVAILABLE"; }

# The enabled entry must be absent, or the link this script makes. A link that points elsewhere is
# somebody else's: never replaced, and never restored wrongly by a rollback.
enabled_is_ours() {
  [ ! -e "$ENABLED" ] && [ ! -L "$ENABLED" ] && return 0
  [ -L "$ENABLED" ] && [ "$(readlink "$ENABLED")" = "$AVAILABLE" ]
}

write_site() {
  site_is_ours || fail "$AVAILABLE exists and isn't written by this script; not touching it"
  enabled_is_ours || fail "$ENABLED exists and isn't a link to $AVAILABLE; not touching it"
  install -d -o root -g root -m 0755 "$WEBROOT"
  new="$(mktemp)"
  render_site >"$new"
  had_available=0
  old_available=""
  if [ -e "$AVAILABLE" ]; then
    had_available=1
    old_available="$(mktemp)"
    cp -p "$AVAILABLE" "$old_available"
  fi
  had_enabled=0
  [ ! -e "$ENABLED" ] || had_enabled=1
  if [ "$had_available" -eq 1 ] && cmp -s "$new" "$AVAILABLE" && [ "$had_enabled" -eq 1 ]; then
    rm -f "$new" "$old_available"
    echo "Nginx site $SITE_NAME: already in place."
    return 0
  fi
  cat "$new" >"$AVAILABLE"
  chmod 0644 "$AVAILABLE"
  ln -sf "$AVAILABLE" "$ENABLED"
  if ! nginx -t >/dev/null 2>&1; then
    # Roll back only what this run changed.
    if [ "$had_available" -eq 1 ]; then cat "$old_available" >"$AVAILABLE"; else rm -f "$AVAILABLE"; fi
    if [ "$had_enabled" -eq 0 ]; then rm -f "$ENABLED"; fi
    rm -f "$new" "$old_available"
    nginx -t || true
    fail "nginx -t rejected $SITE_NAME; it was rolled back and nothing was reloaded"
  fi
  rm -f "$new" "$old_available"
  reload_nginx
  # A reload is asynchronous: the new workers must be up before certbot's challenge arrives.
  sleep 2
  echo "Nginx site $SITE_NAME written; nginx -t passed; Nginx reloaded."
}

remove_site() {
  if [ ! -e "$AVAILABLE" ] && [ ! -e "$ENABLED" ] && [ ! -L "$ENABLED" ]; then
    echo "Nginx site $SITE_NAME: not there."
    return 0
  fi
  site_is_ours || fail "$AVAILABLE isn't written by this script; not touching it"
  enabled_is_ours || fail "$ENABLED exists and isn't a link to $AVAILABLE; not touching it"
  old="$(mktemp)"
  [ ! -e "$AVAILABLE" ] || cp -p "$AVAILABLE" "$old"
  had_available=0
  [ ! -e "$AVAILABLE" ] || had_available=1
  rm -f "$ENABLED" "$AVAILABLE"
  if ! nginx -t >/dev/null 2>&1; then
    if [ "$had_available" -eq 1 ]; then
      cat "$old" >"$AVAILABLE"
      ln -sf "$AVAILABLE" "$ENABLED"
    fi
    rm -f "$old"
    fail "nginx -t fails without $SITE_NAME (is the failure from another site?); the site was put back"
  fi
  rm -f "$old"
  reload_nginx
  echo "Nginx site $SITE_NAME removed; Nginx reloaded."
}

# --- Certificate -------------------------------------------------------------------------------------
HOOK_CMD="$SELF --hook"

certbot_issue() {
  if [ "$DRY_RUN" -eq 1 ]; then
    certbot certonly --webroot -w "$WEBROOT" -d "$DOMAIN" --non-interactive --agree-tos -m "$CONTACT" \
      --deploy-hook "$HOOK_CMD" --dry-run
  elif [ -f "$RENEWAL" ] && ! grep -qxF "renew_hook = $HOOK_CMD" "$RENEWAL"; then
    # A lineage that isn't due for renewal is kept by certbot as it is, and the new --deploy-hook may not
    # be stored in it: renew it once (one issuance) so the hook is written.
    log "a certificate for $DOMAIN exists without the hook: renewing it once to store the hook"
    certbot certonly --webroot -w "$WEBROOT" -d "$DOMAIN" --non-interactive --agree-tos -m "$CONTACT" \
      --deploy-hook "$HOOK_CMD" --force-renewal
  else
    certbot certonly --webroot -w "$WEBROOT" -d "$DOMAIN" --non-interactive --agree-tos -m "$CONTACT" \
      --deploy-hook "$HOOK_CMD"
  fi
}

# --- The copies for coturn ---------------------------------------------------------------------------
# They live in /etc/neoqlick/turn-certs, root-owned and outside /srv/neoqlick, because root writes
# there. Root never follows a link: both folders must be real directories owned by root, or nothing
# happens. (Only root can write /etc/neoqlick, so what is checked here can't be swapped afterwards.)
refuse_unsafe_dir() {
  d="$1"
  [ ! -L "$d" ] || fail "$d is a symlink; refusing to write through it"
  [ -d "$d" ] || fail "$d exists and isn't a directory"
  [ "$(stat -c %u "$d")" = 0 ] || fail "$d isn't owned by root; refusing to use it"
  case "$(stat -c %A "$d")" in
    d????w???? | d???????w?) fail "$d is writable by group or others; refusing to use it" ;;
  esac
}

# prepare_certs_dir [create]: checks (and with "create" makes) /etc/neoqlick and the folder.
prepare_certs_dir() {
  if [ -e "$CERTS_PARENT" ] || [ -L "$CERTS_PARENT" ]; then
    refuse_unsafe_dir "$CERTS_PARENT"
  elif [ "${1:-}" = create ]; then
    install -d -o root -g root -m 0755 "$CERTS_PARENT"
  else
    return 1
  fi
  if [ -e "$CERTS_DIR" ] || [ -L "$CERTS_DIR" ]; then
    refuse_unsafe_dir "$CERTS_DIR"
  elif [ "${1:-}" = create ]; then
    install -d -o root -g "$COTURN_GID" -m 0750 "$CERTS_DIR"
  else
    return 1
  fi
  if [ "${1:-}" = create ]; then
    chown "root:$COTURN_GID" "$CERTS_DIR"
    chmod 0750 "$CERTS_DIR"
  fi
}

# put_cert SOURCE NAME MODE: a temp file in the same folder, then rename: coturn never reads half a file.
put_cert() {
  tmp="$(mktemp "$CERTS_DIR/.$2.XXXXXX")"
  if ! (cat "$1" >"$tmp" && chown "root:$COTURN_GID" "$tmp" && chmod "$3" "$tmp" && mv -f "$tmp" "$CERTS_DIR/$2"); then
    rm -f "$tmp"
    fail "couldn't place $2 in $CERTS_DIR"
  fi
}

# serving_tls: something answers TLS on the coturn port (on the address it listens on).
tls_address() {
  addr="$(ss -ltnH "sport = :$TLS_PORT" 2>/dev/null | awk 'NR == 1 { print $4 }' | sed "s/:$TLS_PORT\$//")"
  case "$addr" in
    '' | '*' | 0.0.0.0 | '[::]') addr=127.0.0.1 ;;
  esac
  printf '%s\n' "$addr"
}

served_serial() {
  echo | timeout 10 openssl s_client -connect "$(tls_address):$TLS_PORT" -servername "$DOMAIN" 2>/dev/null |
    openssl x509 -noout -serial 2>/dev/null || true
}

run_hook() {
  case " ${RENEWED_DOMAINS:-} " in
    *" $DOMAIN "*) ;;
    *) exit 0 ;;
  esac
  for f in fullchain.pem privkey.pem; do
    [ -s "$LIVE/$f" ] || fail "$LIVE/$f is missing"
  done
  # The key must belong to the certificate before anything is replaced.
  cert_key="$(openssl x509 -in "$LIVE/fullchain.pem" -noout -pubkey | openssl sha256)"
  priv_key="$(openssl pkey -in "$LIVE/privkey.pem" -pubout | openssl sha256)"
  [ "$cert_key" = "$priv_key" ] || fail "$LIVE: privkey.pem doesn't belong to fullchain.pem"

  prepare_certs_dir create
  put_cert "$LIVE/privkey.pem" privkey.pem 0640
  put_cert "$LIVE/fullchain.pem" fullchain.pem 0644
  log "certificate for $DOMAIN copied to $CERTS_DIR"

  # Before the release that turns TLS on, coturn runs the old configuration: no /certs mount, no TLS
  # listener. It isn't signalled or restarted for nothing (certbot runs this hook on the very first
  # issuance too); the release recreates it and it reads the files when it starts.
  if ! docker inspect "$CONTAINER" >/dev/null 2>&1 && docker inspect "$LEGACY_CONTAINER" >/dev/null 2>&1; then
    CONTAINER=$LEGACY_CONTAINER
  fi
  mounts="$(docker inspect -f '{{range .Mounts}}{{.Destination}} {{end}}' "$CONTAINER" 2>/dev/null || true)"
  case " $mounts" in
    *" /certs "*) ;;
    *)
      log "$CONTAINER isn't running with /certs (TLS not released yet): not signalled; it reads the certificate when it starts"
      return 0
      ;;
  esac
  if ! docker kill --signal=SIGUSR2 "$CONTAINER" >/dev/null 2>&1; then
    log "$CONTAINER couldn't be signalled; it reads the certificate when it starts"
    return 0
  fi
  log "SIGUSR2 sent to $CONTAINER"
  sleep 5
  want="$(openssl x509 -in "$CERTS_DIR/fullchain.pem" -noout -serial)"
  got="$(served_serial)"
  if [ -n "$got" ] && [ "$got" = "$want" ]; then
    log "coturn serves the new certificate ($want)"
    return 0
  fi
  log "coturn serves '${got:-nothing}' instead of '$want': restarting $CONTAINER"
  docker restart "$CONTAINER" >/dev/null || fail "couldn't restart $CONTAINER"
  log "$CONTAINER restarted"
}

# --- Modes -------------------------------------------------------------------------------------------
case "$MODE" in
  hook)
    run_hook
    ;;

  install)
    command -v nginx >/dev/null 2>&1 || fail "nginx isn't installed"
    command -v certbot >/dev/null 2>&1 || fail "certbot isn't installed"
    command -v openssl >/dev/null 2>&1 || fail "openssl isn't installed"
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "Dry run: the Nginx site is written too (a certbot --dry-run needs it to answer the challenge);"
      echo "         certbot then runs with --dry-run (Let's Encrypt staging): no certificate is kept."
    fi
    write_site
    certbot_issue
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "Dry run: the certificate flow works."
      exit 0
    fi
    grep -qxF "renew_hook = $HOOK_CMD" "$RENEWAL" ||
      fail "$RENEWAL doesn't reference the hook ($HOOK_CMD): renewal wouldn't reach coturn"
    # Place the certificate (certbot already ran the hook when it issued one; this also covers a kept
    # certificate and a folder somebody emptied).
    RENEWED_DOMAINS="$DOMAIN" run_hook
    echo "Installed: $DOMAIN's certificate is in $CERTS_DIR; certbot renews it and runs $HOOK_CMD."
    ;;

  remove)
    # An unsafe folder stops a purge before anything is removed.
    if [ "$PURGE" -eq 1 ]; then prepare_certs_dir || true; fi
    remove_site
    if [ -f "$RENEWAL" ]; then
      tmp="$(mktemp)"
      grep -vxF "renew_hook = $HOOK_CMD" "$RENEWAL" >"$tmp" || true
      if ! cmp -s "$tmp" "$RENEWAL"; then
        cat "$tmp" >"$RENEWAL"
        echo "Hook reference removed from $RENEWAL."
      fi
      rm -f "$tmp"
    fi
    if [ "$PURGE" -eq 1 ]; then
      if [ -d "$LIVE" ]; then
        certbot delete --cert-name "$DOMAIN" --non-interactive
      fi
      if prepare_certs_dir; then
        rm -f "$CERTS_DIR/fullchain.pem" "$CERTS_DIR/privkey.pem"
        rmdir "$CERTS_DIR" 2>/dev/null || true
      fi
      echo "Purged: the certificate and the copies in $CERTS_DIR."
    else
      echo "The certificate is kept (--purge removes it)."
    fi
    echo "Removed."
    ;;
esac
