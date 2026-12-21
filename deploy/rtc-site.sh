#!/bin/sh
# Neoqlick's rtc.neoqlick.com (the Nginx site of Swipe Live's SFU) and, with `--site app`,
# app.neoqlick.com (the signed-in screens of the three apps), each with its Let's Encrypt certificate,
# done by one root-owned script. One file for both because this name is the one sudo lets the team
# install. Without `--site`, everything below is about rtc.neoqlick.com, as before.
#
# Run as root, from a ROOT-OWNED copy, in exactly these forms (the only ones /etc/sudoers.d/neoqlick-ops
# allows, together with `ufw` and the other /usr/local/sbin/neoqlick-* files):
#
#   sudo /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-rtc-site /usr/local/sbin/neoqlick-rtc-site
#   sudo /usr/local/sbin/neoqlick-rtc-site --install --dry-run
#   sudo /usr/local/sbin/neoqlick-rtc-site --install
#   sudo /usr/local/sbin/neoqlick-rtc-site --site app --install --dry-run
#   sudo /usr/local/sbin/neoqlick-rtc-site --site app --install
#
# Never run it from /srv/neoqlick: nqadmin can edit that folder, and root must not run a file a
# project user can edit (deploy/README.md, "rtc.neoqlick.com"). /tmp/neoqlick-rtc-site is the reviewed
# blob of the pull request's head commit, its sha256 checked first. It reads nothing a project user can
# write: the site is written out by this very file (deploy/nginx/rtc.neoqlick.com.conf.template is the
# reviewed copy of it, and CI fails when the two differ), and it needs no .env.
#
# Modes:
#   --install [--dry-run]  1. writes the Nginx site: until a certificate exists, a port-80-only site that
#                             serves the ACME challenge from the root-owned webroot and 404 for everything
#                             else; nginx -t, reload (rolled back when nginx -t fails);
#                          2. certbot certonly --webroot ... --deploy-hook "<this script> --hook" (the
#                             hook lives ONLY in this certificate's renewal file; with --dry-run it is
#                             certbot's own --dry-run against Let's Encrypt staging, nothing is kept);
#                          3. writes the full site: 443 with the certificate, proxying only the SFU's
#                             signalling paths to 127.0.0.1:7885, no access log (the token is in the query
#                             string), nginx -t, reload.
#   --hook                 run by certbot as root after a renewal: does nothing unless $RENEWED_DOMAINS has
#                          rtc.neoqlick.com; runs nginx -t and reloads Nginx, nothing else (Nginx reads
#                          the certificate from /etc/letsencrypt/live itself; nothing is copied).
#   --remove [--purge]     takes the site and the hook reference away; the certificate stays unless --purge.
#   --render               prints the full site to stdout and touches nothing (works without root; CI
#                          compares it with the template and runs nginx -t on it).
#
# `--site app` writes app.neoqlick.com the same way: port 80 redirects to HTTPS once there is a
# certificate, 443 proxies the website (127.0.0.1:3030), the upload routes with their own limits and the
# two apps' WebSockets (127.0.0.1:4030). Its reviewed copy is deploy/nginx/app.neoqlick.com.conf.template,
# and its hook is "<this script> --site app --hook".
#
# It touches only: /etc/nginx/sites-{available,enabled}/{rtc,app}.neoqlick.com.conf (the chosen one), /var/www/neoqlick-acme
# (shared with neoqlick-turn-cert, root-owned), and that site's own certificate lineage of
# certbot. Never another project's site, certificate or container. Safe to run again.
set -eu

MODE=""
SITE=""
DRY_RUN=0
PURGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --install | --hook | --remove | --render)
      [ -z "$MODE" ] || { echo "only one of --install, --hook, --remove, --render" >&2; exit 2; }
      MODE="${1#--}"
      ;;
    --site)
      [ -z "$SITE" ] || { echo "only one --site" >&2; exit 2; }
      shift
      case "${1:-}" in
        rtc | app) SITE="$1" ;;
        *) echo "--site takes rtc or app" >&2; exit 2 ;;
      esac
      ;;
    --dry-run) DRY_RUN=1 ;;
    --purge) PURGE=1 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
SITE="${SITE:-rtc}"
[ -n "$MODE" ] || { echo "usage: $0 [--site rtc|app] --install [--dry-run] | --hook | --remove [--purge] | --render" >&2; exit 2; }
[ "$DRY_RUN" -eq 0 ] || [ "$MODE" = install ] || { echo "--dry-run goes with --install" >&2; exit 2; }
[ "$PURGE" -eq 0 ] || [ "$MODE" = remove ] || { echo "--purge goes with --remove" >&2; exit 2; }

DOMAIN="$SITE.neoqlick.com"
CONTACT=hello@neoqlick.com
SELF=/usr/local/sbin/neoqlick-rtc-site
WEBROOT=/var/www/neoqlick-acme
SITE_NAME="$DOMAIN.conf"
AVAILABLE="/etc/nginx/sites-available/$SITE_NAME"
ENABLED="/etc/nginx/sites-enabled/$SITE_NAME"
LOG_DIR=/var/log/nginx/neoqlick
LIVE="/etc/letsencrypt/live/$DOMAIN"
TLS_OPTIONS=/etc/letsencrypt/options-ssl-nginx.conf
TLS_DHPARAMS=/etc/letsencrypt/ssl-dhparams.pem
RENEWAL="/etc/letsencrypt/renewal/$DOMAIN.conf"
UPSTREAM=127.0.0.1:7885
# This stack's loopback ports (deploy/README.md); fixed here, because root reads no .env.
WEB=127.0.0.1:3030
API=127.0.0.1:4030
MARK='# managed by /usr/local/sbin/neoqlick-rtc-site, do not edit'
if [ "$SITE" = rtc ]; then HOOK_CMD="$SELF --hook"; else HOOK_CMD="$SELF --site $SITE --hook"; fi


log() {
  printf '%s\n' "$*"
  if command -v logger >/dev/null 2>&1; then logger -t neoqlick-rtc-site -- "$*" || true; fi
}
fail() { log "error: $*" >&2; exit 1; }

# --- The site ----------------------------------------------------------------------------------------
# The port-80 server, in both forms. Port 80 only ever answers the ACME challenge: the signalling
# token must never travel in clear text, so there is no redirect either.
render_http_server() {
  cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    access_log off;
    error_log $LOG_DIR/$DOMAIN.error.log crit;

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

# The headers every proxied request of the app site carries, as the other sites send them.
render_web_proxy() {
  cat <<EOF
        proxy_pass http://$WEB;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    }
EOF
}

render_app_site() {
  cat <<EOF
# $DOMAIN: the signed-in screens of the three apps. The website serves the pages; /swipe/ws and
# /videochat/ws are the apps' WebSockets in the API. Reviewed copy of what deploy/rtc-site.sh writes
# with \`--site app\`: CI fails when the two differ.

# Named for this site: map variables and zones are global to Nginx, and the other sites define their own.
map \$http_upgrade \$neoqlick_shell_connection_upgrade {
    default upgrade;
    ''      close;
}
limit_req_zone \$binary_remote_addr zone=neoqlick_shell_flash_upload:1m rate=10r/m;

server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    access_log $LOG_DIR/$DOMAIN.access.log;
    error_log $LOG_DIR/$DOMAIN.error.log;

    location /.well-known/acme-challenge/ {
        root $WEBROOT;
        default_type text/plain;
        try_files \$uri =404;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name $DOMAIN;
    access_log $LOG_DIR/$DOMAIN.access.log;
    error_log $LOG_DIR/$DOMAIN.error.log;

    ssl_certificate $LIVE/fullchain.pem;
    ssl_certificate_key $LIVE/privkey.pem;
    include $TLS_OPTIONS;
    ssl_dhparam $TLS_DHPARAMS;

    client_max_body_size 1m;
    # Nothing on this host is ever indexed, Nginx's own answers (413, 429, 502) included.
    add_header X-Robots-Tag "noindex" always;

    # Compression of what the website sends, as in deploy/nginx/gzip.conf.inc.
    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_comp_level 5;
    gzip_min_length 512;
    gzip_types text/plain text/css text/xml text/x-component text/javascript application/javascript application/json application/manifest+json application/xml application/rss+xml image/svg+xml;

    # Cruising's photo and video uploads (deploy/nginx/cruising-upload.conf.inc): up to 100 MB, streamed.
    location ~ "^/(en|es|fr|de|it|pt|pt-br)/cruising/api/media\$" {
        client_max_body_size 101m;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
EOF
  render_web_proxy
  cat <<EOF

    # Swipe's Flash upload (deploy/nginx/swipe-upload.conf.inc): up to 16 MB, streamed and throttled.
    location ~ "^/(en|es|fr|de|it|pt|pt-br)/swipe/api/flash\$" {
        limit_req zone=neoqlick_shell_flash_upload burst=8 nodelay;
        limit_req_status 429;
        client_max_body_size 16m;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
EOF
  render_web_proxy
  cat <<EOF

    # The apps' WebSockets: exact paths, to each app's own gateway. The API pings every 30 s.
    location ~ ^/(swipe|videochat)/ws\$ {
        proxy_pass http://$API/v1/\$1/ws\$is_args\$args;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$neoqlick_shell_connection_upgrade;
        proxy_set_header Host \$host;
        proxy_set_header Origin \$http_origin;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }

    location / {
EOF
  render_web_proxy
  echo "}"
}

# render_site acme|full
render_site() {
  echo "$MARK"
  if [ "$1" = acme ]; then
    cat <<EOF
# $DOMAIN, before its certificate exists: port 80 only, the ACME HTTP-01 challenge and nothing else.
EOF
    render_http_server
    return 0
  fi
  if [ "$SITE" = app ]; then
    render_app_site
    return 0
  fi
  cat <<EOF
# $DOMAIN: the signalling endpoints of Neoqlick's own LiveKit SFU (Swipe Live, architecture 6.2.1.17).
# Only the paths livekit-client uses to join are proxied (to the loopback port the \`livekit\` service
# publishes, 127.0.0.1:7885); LiveKit's Twirp API (/twirp) and everything else answer 404 here and stay
# private inside the Docker network. The media itself (7896/udp, 7895/tcp) never goes through Nginx.
# The access token is in the query string, so there is no access log, and the error log is set to
# \`crit\`, because Nginx writes the request line (token included) into its \`error\` entries.
# Reviewed copy of what deploy/rtc-site.sh writes: CI fails when the two differ.

# Named for this site: map variables are global to Nginx, and the other sites define their own.
map \$http_upgrade \$neoqlick_rtc_connection_upgrade {
    default upgrade;
    ''      close;
}

EOF
  render_http_server
  cat <<EOF

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name $DOMAIN;
    access_log off;
    error_log $LOG_DIR/$DOMAIN.error.log crit;

    ssl_certificate $LIVE/fullchain.pem;
    ssl_certificate_key $LIVE/privkey.pem;
    # The same TLS settings and DH parameters as the sites certbot configured on this server (certbot's
    # own root-owned files in /etc/letsencrypt; write_site refuses to write this site without them).
    include $TLS_OPTIONS;
    ssl_dhparam $TLS_DHPARAMS;

    # The join is a WebSocket upgrade or a short GET: nothing is ever uploaded here.
    client_max_body_size 16k;

    # /rtc (the signalling WebSocket), /rtc/validate (the join check) and /rtc/v1 (the single-peer-connection
    # form of livekit-client, with its validate): exact paths, no prefix match.
    location ~ ^/rtc(/validate|/v1(/validate)?)?\$ {
        proxy_pass http://$UPSTREAM;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$neoqlick_rtc_connection_upgrade;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering off;
        # A Live lasts up to 4 hours; LiveKit pings the socket itself.
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        return 404;
    }
}
EOF
}

if [ "$MODE" = render ]; then
  render_site full
  exit 0
fi

[ "$(id -u)" -eq 0 ] || fail "run as root"

# --- Nginx -------------------------------------------------------------------------------------------
reload_nginx() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet nginx; then
    systemctl reload nginx
  else
    nginx -s reload
  fi
}

# Our own marker must be in an existing file before we replace it: never overwrite what isn't ours, and
# never write through a link.
site_is_ours() {
  [ ! -e "$AVAILABLE" ] && [ ! -L "$AVAILABLE" ] && return 0
  [ ! -L "$AVAILABLE" ] && grep -qxF "$MARK" "$AVAILABLE"
}

# The enabled entry must be absent, or the link this script makes. A link that points elsewhere is
# somebody else's: never replaced, and never restored wrongly by a rollback.
enabled_is_ours() {
  [ ! -e "$ENABLED" ] && [ ! -L "$ENABLED" ] && return 0
  [ -L "$ENABLED" ] && [ "$(readlink "$ENABLED")" = "$AVAILABLE" ]
}

# The webroot is shared with neoqlick-turn-cert and root writes into it: it must be a real directory
# owned by root and not writable by anyone else.
prepare_webroot() {
  if [ -e "$WEBROOT" ] || [ -L "$WEBROOT" ]; then
    [ ! -L "$WEBROOT" ] || fail "$WEBROOT is a symlink; refusing to use it"
    [ -d "$WEBROOT" ] || fail "$WEBROOT exists and isn't a directory"
    [ "$(stat -c %u "$WEBROOT")" = 0 ] || fail "$WEBROOT isn't owned by root; refusing to use it"
    case "$(stat -c %A "$WEBROOT")" in
      d????w???? | d???????w?) fail "$WEBROOT is writable by group or others; refusing to use it" ;;
    esac
  else
    install -d -o root -g root -m 0755 "$WEBROOT"
  fi
}

# ensure_log_dir: the folder the site logs its errors to. A server set up before deploy/setup-server.sh
# made it has none, so it is made here the same way (root with the workers' group, mode 750, as
# deploy/nginx-lib.sh does); /var/log/nginx is root's, so no project user can plant anything there.
# An existing folder is used as it is, unless it is a link or not a directory.
ensure_log_dir() {
  if [ -L "$LOG_DIR" ] || { [ -e "$LOG_DIR" ] && [ ! -d "$LOG_DIR" ]; }; then
    fail "$LOG_DIR is a link or not a directory; not touching it"
  fi
  [ -d "$LOG_DIR" ] && return 0
  worker="$(sed -n 's/^[[:space:]]*user[[:space:]][[:space:]]*\([A-Za-z0-9_.-]*\).*/\1/p' /etc/nginx/nginx.conf 2>/dev/null | head -n 1)"
  [ -n "$worker" ] || worker=www-data
  group="$(id -gn "$worker" 2>/dev/null)" || fail "can't tell the group of Nginx's workers ($worker)"
  install -d -o root -g "$group" -m 0750 "$LOG_DIR"
  log "made $LOG_DIR (root:$group 0750)"
}

# write_site: the form that fits what exists (the full site once there is a certificate).
write_site() {
  site_is_ours || fail "$AVAILABLE exists and isn't written by this script; not touching it"
  enabled_is_ours || fail "$ENABLED exists and isn't a link to $AVAILABLE; not touching it"
  ensure_log_dir
  prepare_webroot
  form=acme
  if [ -s "$LIVE/fullchain.pem" ] && [ -s "$LIVE/privkey.pem" ]; then
    form=full
    # certbot's files of the other sites; real files, not links, owned by root.
    for f in "$TLS_OPTIONS" "$TLS_DHPARAMS"; do
      [ -f "$f" ] && [ ! -L "$f" ] && [ "$(stat -c %u "$f")" = 0 ] ||
        fail "$f is missing, a link or not root's: the other sites include it (certbot's nginx plugin makes it); not writing the TLS site"
    done
  fi
  new="$(mktemp)"
  render_site "$form" >"$new"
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
    echo "Nginx site $SITE_NAME ($form form): already in place."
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
  echo "Nginx site $SITE_NAME written ($form form); nginx -t passed; Nginx reloaded."
}

remove_site() {
  if [ ! -e "$AVAILABLE" ] && [ ! -L "$AVAILABLE" ] && [ ! -e "$ENABLED" ] && [ ! -L "$ENABLED" ]; then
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

# The hook: certbot has renewed the certificate in /etc/letsencrypt/live, which Nginx reads; a test
# first, so a broken configuration of another site never turns a renewal into an outage.
run_hook() {
  case " ${RENEWED_DOMAINS:-} " in
    *" $DOMAIN "*) ;;
    *) exit 0 ;;
  esac
  nginx -t >/dev/null 2>&1 || fail "nginx -t fails: not reloading Nginx for the renewed certificate of $DOMAIN"
  reload_nginx
  log "Nginx reloaded for the renewed certificate of $DOMAIN"
}

# --- Modes -------------------------------------------------------------------------------------------
case "$MODE" in
  hook)
    run_hook
    ;;

  install)
    command -v nginx >/dev/null 2>&1 || fail "nginx isn't installed"
    command -v certbot >/dev/null 2>&1 || fail "certbot isn't installed"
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
      fail "$RENEWAL doesn't reference the hook ($HOOK_CMD): renewal wouldn't reload Nginx"
    # The certificate exists now: the full site.
    write_site
    echo "Installed: $DOMAIN is served by Nginx with its certificate; certbot renews it and runs $HOOK_CMD."
    ;;

  remove)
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
      echo "Purged: the certificate of $DOMAIN."
    else
      echo "The certificate is kept (--purge removes it)."
    fi
    echo "Removed."
    ;;
esac
