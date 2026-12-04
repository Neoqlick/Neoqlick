#!/bin/sh
# Proves deploy/rtc-site.sh inside a throwaway Ubuntu container (it never touches the machine that runs
# it):
#
#   docker run --rm -v "$PWD/deploy:/deploy:ro" ubuntu:24.04 sh /deploy/tests/rtc-site-in-container.sh
#
# Real Nginx, openssl and curl, real file modes; certbot is a small fake that records its arguments
# (the real ACME flow against a local Pebble server is run by hand: deploy/README.md, "rtc.neoqlick.com").
# What it shows: a foreign site, a symlinked site and a foreign sites-enabled link are never touched; a
# failing `nginx -t` rolls the site back; before the certificate the site is port 80 only (challenge
# served, 404 elsewhere); certbot is called with the exact arguments and the hook ends up only in this
# certificate's renewal file; afterwards the site serves 443 and proxies ONLY /rtc, /rtc/validate and
# /rtc/v1 (WebSocket upgrade headers reach the upstream), everything else (Twirp, prefixes, /) is 404 and
# port 80 has no redirect; no access log is written and the access token never reaches a log, not even
# when the upstream is down; the hook ignores other domains, reloads Nginx for this one and refuses to
# reload a broken configuration; a symlinked or foreign webroot is refused; --remove undoes it.
set -eu

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq nginx openssl curl psmisc python3 >/dev/null 2>&1

ok() { echo "PASS: $*"; }
die() { echo "FAIL: $*"; exit 1; }
SELF=/usr/local/sbin/neoqlick-rtc-site
SITE=/etc/nginx/sites-available/rtc.neoqlick.com.conf
LINK=/etc/nginx/sites-enabled/rtc.neoqlick.com.conf
RENEWAL=/etc/letsencrypt/renewal/rtc.neoqlick.com.conf
LIVE=/etc/letsencrypt/live/rtc.neoqlick.com
WEBROOT=/var/www/neoqlick-acme
LOGS=/var/log/nginx/neoqlick

mkdir -p /etc/letsencrypt/renewal
# No log folder: a server set up before setup-server.sh made it has none, and the script makes it.
install -m 0755 /deploy/rtc-site.sh "$SELF"
# certbot's own files, which every site it configured includes (stand-ins; nginx needs valid directives).
openssl dhparam -dsaparam -out /etc/letsencrypt/ssl-dhparams.pem 2048 2>/dev/null
printf 'ssl_session_cache shared:le_nginx_SSL:10m;\nssl_session_timeout 1440m;\nssl_session_tickets off;\nssl_protocols TLSv1.2 TLSv1.3;\nssl_prefer_server_ciphers off;\n' >/etc/letsencrypt/options-ssl-nginx.conf
rm -f /etc/nginx/sites-enabled/default

# Fake certbot: records the arguments; `certonly` makes a self-signed certificate (kept when it exists,
# like the real one) and stores the deploy hook in the renewal file; `renew` renews and runs the stored
# hook with RENEWED_DOMAINS; `delete` removes the lineage.
cat >/usr/local/bin/certbot <<'EOF'
#!/bin/sh
echo "certbot $*" >>/tmp/certbot.log
case "$1" in
  certonly)
    for a in "$@"; do [ "$a" != --dry-run ] || exit 0; done
    hook=""; prev=""
    for a in "$@"; do [ "$prev" != --deploy-hook ] || hook="$a"; prev="$a"; done
    if [ ! -d /etc/letsencrypt/live/rtc.neoqlick.com ]; then
      mkdir -p /etc/letsencrypt/live/rtc.neoqlick.com
      openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=rtc.neoqlick.com" \
        -keyout /etc/letsencrypt/live/rtc.neoqlick.com/privkey.pem -out /etc/letsencrypt/live/rtc.neoqlick.com/fullchain.pem 2>/dev/null
      printf '[renewalparams]\nauthenticator = webroot\nrenew_hook = %s\n' "$hook" >/etc/letsencrypt/renewal/rtc.neoqlick.com.conf
      RENEWED_DOMAINS=rtc.neoqlick.com sh -c "$hook"
    else
      for a in "$@"; do
        [ "$a" != --force-renewal ] ||
          printf '[renewalparams]\nauthenticator = webroot\nrenew_hook = %s\n' "$hook" >/etc/letsencrypt/renewal/rtc.neoqlick.com.conf
      done
    fi ;;
  renew)
    hook="$(sed -n 's/^renew_hook = //p' /etc/letsencrypt/renewal/rtc.neoqlick.com.conf)"
    [ -z "$hook" ] || RENEWED_DOMAINS=rtc.neoqlick.com sh -c "$hook" ;;
  delete)
    rm -rf /etc/letsencrypt/live/rtc.neoqlick.com /etc/letsencrypt/renewal/rtc.neoqlick.com.conf ;;
esac
EOF
chmod +x /usr/local/bin/certbot
: >/tmp/certbot.log

# A stand-in for the SFU on 127.0.0.1:7885: records the request line and the upgrade headers.
cat >/usr/local/bin/fake-livekit <<'EOF'
#!/usr/bin/env python3
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        with open("/tmp/upstream.log", "a") as f:
            f.write("%s | upgrade=%s | connection=%s\n" % (self.path, self.headers.get("Upgrade"), self.headers.get("Connection")))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"UPSTREAM")
    def log_message(self, *a):
        pass
HTTPServer(("127.0.0.1", 7885), H).serve_forever()
EOF
chmod +x /usr/local/bin/fake-livekit

nginx
sleep 1
workers() { pgrep -f 'nginx: worker' | sort | tr '\n' ' '; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
https() { curl -sk --resolve rtc.neoqlick.com:443:127.0.0.1 "$@"; }

echo "=== --render works without root and prints the full site"
su -s /bin/sh nobody -c "sh $SELF --render" >/tmp/render.out
grep -q 'location ~ \^/rtc' /tmp/render.out || die "render"
ok "--render needs no root"

echo "=== a site this script did not write is refused"
printf 'server { listen 8081; }\n' >"$SITE"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "overwrote a foreign site"; fi
grep -q "isn't written by this script" /tmp/o
grep -q 'listen 8081' "$SITE"
rm -f "$SITE"
printf 'server { listen 8082; }\n' >/tmp/real-site
ln -s /tmp/real-site "$SITE"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "wrote through a symlinked site"; fi
[ "$(cat /tmp/real-site)" = 'server { listen 8082; }' ] || die "symlink target was changed"
rm -f "$SITE" /tmp/real-site
ok "foreign site and symlinked site refused and untouched"

echo "=== a failing nginx -t rolls the site back"
printf 'bogus_directive;\n' >/etc/nginx/conf.d/zz-broken.conf
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "install passed with a broken nginx"; fi
[ ! -e "$SITE" ] && [ ! -e "$LINK" ] || die "site left behind"
rm -f /etc/nginx/conf.d/zz-broken.conf
ok "rolled back"

echo "=== the webroot is root's: a symlink or a foreign owner is refused"
rm -rf "$WEBROOT"
mkdir -p /victim
ln -s /victim "$WEBROOT"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "used a symlinked webroot"; fi
grep -q 'is a symlink' /tmp/o
[ -z "$(ls -A /victim)" ] || die "something was written through the symlink"
rm -f "$WEBROOT"
mkdir "$WEBROOT"
chown 1000:1000 "$WEBROOT"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "used a foreign webroot"; fi
grep -q "isn't owned by root" /tmp/o
chown 0:0 "$WEBROOT"
chmod 0777 "$WEBROOT"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "used a world-writable webroot"; fi
grep -q 'writable by group or others' /tmp/o
rm -rf "$WEBROOT"
[ ! -e "$SITE" ] && [ ! -e "$LINK" ] || die "site written before the webroot check passed"
ok "symlinked, foreign and world-writable webroots refused"

echo "=== --install --dry-run (no certificate yet: port 80 only)"
"$SELF" --install --dry-run
grep -q -- 'certbot certonly --webroot -w /var/www/neoqlick-acme -d rtc.neoqlick.com --non-interactive --agree-tos -m hello@neoqlick.com --deploy-hook /usr/local/sbin/neoqlick-rtc-site --hook --dry-run' /tmp/certbot.log ||
  { cat /tmp/certbot.log; die "certbot arguments"; }
[ ! -d "$LIVE" ] || die "dry run kept a certificate"
mkdir -p "$WEBROOT/.well-known/acme-challenge"
echo hi >"$WEBROOT/.well-known/acme-challenge/probe"
echo hi >"$WEBROOT/secret"
[ "$(curl -s -H 'Host: rtc.neoqlick.com' http://127.0.0.1/.well-known/acme-challenge/probe)" = hi ] || die "challenge not served"
[ "$(code -H 'Host: rtc.neoqlick.com' http://127.0.0.1/)" = 404 ] || die "/ not 404"
[ "$(code -H 'Host: rtc.neoqlick.com' http://127.0.0.1/secret)" = 404 ] || die "webroot file served"
[ "$(stat -c '%U %a' "$WEBROOT")" = "root 755" ] || die "webroot mode"
! grep -q 'listen.*443' "$SITE" || die "443 before the certificate"
ok "exact certbot arguments; the site serves the challenge only, no 443"

echo "=== without certbot's TLS files the TLS site is refused, and written once they are there"
mv /etc/letsencrypt/options-ssl-nginx.conf /tmp/options.keep
if "$SELF" --install >/tmp/o 2>&1; then die "wrote the TLS site without options-ssl-nginx.conf"; fi
grep -q 'options-ssl-nginx.conf is missing' /tmp/o || { cat /tmp/o; die "wrong message"; }
! grep -q 'listen 443' "$SITE" || die "443 written without the files"
mv /tmp/options.keep /etc/letsencrypt/options-ssl-nginx.conf
ok "refused with a clear message; the port 80 site stays"

echo "=== --install"
"$SELF" --install
grep -qxF 'renew_hook = /usr/local/sbin/neoqlick-rtc-site --hook' "$RENEWAL" || die "hook not in renewal file"
grep -q 'listen 443 ssl' "$SITE" || die "the full site wasn't written after the certificate"
[ "$(stat -c '%U:%G %a' "$SITE")" = "root:root 644" ] || die "site mode"
[ ! -e /srv/neoqlick ] || die "something was written under /srv/neoqlick"
ok "full site written after the certificate; hook only in the renewal file"
"$SELF" --install >/tmp/o
grep -q 'already in place' /tmp/o || die "second install rewrote the site"
ok "second --install is a no-op"

echo "=== what 443 proxies, and only that"
setsid /usr/local/bin/fake-livekit >/dev/null 2>&1 </dev/null &
sleep 1
: >/tmp/upstream.log
[ "$(https https://rtc.neoqlick.com/rtc/validate?access_token=abc)" = UPSTREAM ] || die "/rtc/validate not proxied"
[ "$(https -H 'Connection: Upgrade' -H 'Upgrade: websocket' 'https://rtc.neoqlick.com/rtc?access_token=abc&protocol=15')" = UPSTREAM ] || die "/rtc not proxied"
[ "$(https https://rtc.neoqlick.com/rtc/v1?access_token=abc)" = UPSTREAM ] || die "/rtc/v1 not proxied"
[ "$(https https://rtc.neoqlick.com/rtc/v1/validate)" = UPSTREAM ] || die "/rtc/v1/validate not proxied"
grep -q '^/rtc/validate?access_token=abc | upgrade=None' /tmp/upstream.log || { cat /tmp/upstream.log; die "query string lost"; }
grep -q '^/rtc?access_token=abc&protocol=15 | upgrade=websocket | connection=upgrade' /tmp/upstream.log || { cat /tmp/upstream.log; die "upgrade headers lost"; }
before="$(wc -l </tmp/upstream.log)"
for p in / /rtc/ /rtc/x /rtc/validate/x /rtc/v1/x /twirp/livekit.RoomService/ListRooms /twirp /rtcx /metrics; do
  [ "$(https -o /dev/null -w '%{http_code}' "https://rtc.neoqlick.com$p")" = 404 ] || die "$p is not 404"
done
[ "$(wc -l </tmp/upstream.log)" = "$before" ] || die "a path that must be 404 reached the upstream"
[ "$(code -H 'Host: rtc.neoqlick.com' http://127.0.0.1/rtc/validate)" = 404 ] || die "port 80 proxies or redirects"
ok "/rtc, /rtc/validate, /rtc/v1 and /rtc/v1/validate proxied with their query and upgrade headers; Twirp, prefixes, / and port 80 answer 404"

echo "=== the access token is in no log"
for f in "$LOGS"/*access*; do [ ! -e "$f" ] || die "an access log exists"; done
[ "$(stat -c '%U:%G %a' "$LOGS")" = "root:$(id -gn www-data) 750" ] || die "log folder made wrongly: $(stat -c '%U:%G %a' "$LOGS")"
ok "the missing log folder was made as root:$(id -gn www-data) 750"
killall -q python3 || true
sleep 1
https -o /dev/null 'https://rtc.neoqlick.com/rtc/validate?access_token=SECRETTOKEN123' || true
[ "$(https -o /dev/null -w '%{http_code}' 'https://rtc.neoqlick.com/rtc/validate?access_token=SECRETTOKEN123')" = 502 ] || die "upstream down is not a 502"
if grep -rq SECRETTOKEN123 /var/log/nginx; then grep -r SECRETTOKEN123 /var/log/nginx; die "the token reached a log"; fi
ok "no access log; an upstream error (502) writes nothing with the token"

echo "=== the hook"
before="$(workers)"
RENEWED_DOMAINS=example.org "$SELF" --hook
"$SELF" --hook
[ "$(workers)" = "$before" ] || die "the hook reloaded Nginx for another domain"
ok "ignored for other domains (workers unchanged)"
RENEWED_DOMAINS=rtc.neoqlick.com "$SELF" --hook
sleep 2
[ "$(workers)" != "$before" ] || die "the hook didn't reload Nginx"
ok "reloads Nginx for rtc.neoqlick.com (new workers)"
printf 'bogus_directive;\n' >/etc/nginx/conf.d/zz-broken.conf
before="$(workers)"
if RENEWED_DOMAINS=rtc.neoqlick.com "$SELF" --hook >/tmp/o 2>&1; then die "reloaded a broken configuration"; fi
sleep 1
[ "$(workers)" = "$before" ] || die "reload happened"
rm -f /etc/nginx/conf.d/zz-broken.conf
ok "a broken configuration is not reloaded (the hook fails loudly)"
certbot renew
ok "certbot renew runs the stored hook"

echo "=== a foreign sites-enabled link is refused and kept"
"$SELF" --remove >/dev/null
ln -s /etc/nginx/sites-available/default "$LINK"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "replaced a foreign link"; fi
grep -q "isn't a link to" /tmp/o
[ "$(readlink "$LINK")" = /etc/nginx/sites-available/default ] && [ ! -e "$SITE" ] || die "foreign link changed"
if "$SELF" --remove >/tmp/o 2>&1; then die "removed a foreign link"; fi
rm -f "$LINK"
ok "refused by --install and --remove, kept"

echo "=== a lineage that exists without the hook is renewed once to store it"
: >/tmp/certbot.log
printf '[renewalparams]\nauthenticator = webroot\n' >"$RENEWAL"
"$SELF" --install >/dev/null
grep -q -- '--force-renewal' /tmp/certbot.log || { cat /tmp/certbot.log; die "no --force-renewal for a lineage without the hook"; }
: >/tmp/certbot.log
"$SELF" --install >/dev/null
! grep -q -- '--force-renewal' /tmp/certbot.log || die "--force-renewal although the hook is stored"
ok "--force-renewal only when the lineage lacks the hook"

echo "=== --remove"
"$SELF" --remove
[ ! -e "$SITE" ] && [ ! -e "$LINK" ] || die "site left"
! grep -q renew_hook "$RENEWAL" || die "hook reference left"
[ -d "$LIVE" ] || die "certificate removed without --purge"
"$SELF" --remove >/dev/null
"$SELF" --remove --purge >/dev/null
[ ! -d "$LIVE" ] || die "purge left the certificate"
ok "site and hook reference removed, certificate kept until --purge, remove is idempotent"
echo "ALL DONE"
