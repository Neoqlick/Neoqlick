#!/bin/sh
# Proves deploy/turn-cert.sh inside a throwaway Ubuntu container (it never touches the machine that
# runs it):
#
#   docker run --rm -v "$PWD/deploy:/deploy:ro" ubuntu:24.04 sh /deploy/tests/turn-cert-in-container.sh
#
# Real Nginx, real openssl, real file modes and owners. certbot and docker are small fakes that record
# their arguments (the real ACME flow against a local Pebble server was run by hand for the pull
# request). What it shows: a foreign site file is never overwritten; a failing `nginx -t` rolls the
# site back; the site serves only the challenge path and 404 elsewhere, with no 443 server; certbot is
# called with the exact arguments and the hook ends up only in this certificate's renewal file; the
# hook ignores other domains, copies with the right owner and modes, signals coturn only when its
# container has /certs, and restarts it when the served serial still differs; --remove undoes it.
set -eu

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq nginx openssl iproute2 curl psmisc >/dev/null 2>&1

ok() { echo "PASS: $*"; }
die() { echo "FAIL: $*"; exit 1; }
SELF=/usr/local/sbin/neoqlick-turn-cert
SITE=/etc/nginx/sites-available/turn.neoqlick.com.conf
LINK=/etc/nginx/sites-enabled/turn.neoqlick.com.conf
RENEWAL=/etc/letsencrypt/renewal/turn.neoqlick.com.conf
LIVE=/etc/letsencrypt/live/turn.neoqlick.com

mkdir -p /srv/neoqlick /var/log/nginx/neoqlick /etc/letsencrypt/renewal
install -m 0755 /deploy/turn-cert.sh "$SELF"
mkdir -p /ca

# Fake certbot: records the arguments; `certonly` makes a certificate (kept when it exists, like the
# real one) and stores the deploy hook in the renewal file; `renew` renews and runs the stored hook with
# RENEWED_DOMAINS; `delete` removes the lineage.
cat >/usr/local/bin/certbot <<'EOF'
#!/bin/sh
echo "certbot $*" >>/tmp/certbot.log
case "$1" in
  certonly)
    for a in "$@"; do [ "$a" != --dry-run ] || exit 0; done
    hook=""; prev=""
    for a in "$@"; do [ "$prev" != --deploy-hook ] || hook="$a"; prev="$a"; done
    if [ ! -d /etc/letsencrypt/live/turn.neoqlick.com ]; then
      sh /deploy/tests/make-turn-test-cert.sh /ca
      mkdir -p /etc/letsencrypt/live/turn.neoqlick.com
      cp /ca/fullchain.pem /ca/privkey.pem /etc/letsencrypt/live/turn.neoqlick.com/
      printf '[renewalparams]\nauthenticator = webroot\nrenew_hook = %s\n' "$hook" >/etc/letsencrypt/renewal/turn.neoqlick.com.conf
      RENEWED_DOMAINS=turn.neoqlick.com sh -c "$hook"
    fi ;;
  renew)
    sh /deploy/tests/make-turn-test-cert.sh /ca "$(date +%s)"
    cp /ca/fullchain.pem /ca/privkey.pem /etc/letsencrypt/live/turn.neoqlick.com/
    hook="$(sed -n 's/^renew_hook = //p' /etc/letsencrypt/renewal/turn.neoqlick.com.conf)"
    [ -z "$hook" ] || RENEWED_DOMAINS=turn.neoqlick.com sh -c "$hook" ;;
  delete)
    rm -rf /etc/letsencrypt/live/turn.neoqlick.com /etc/letsencrypt/renewal/turn.neoqlick.com.conf ;;
esac
EOF
chmod +x /usr/local/bin/certbot

# A stand-in for coturn's TLS listener: serves whatever certificate is in turn-certs (stdin is held
# open because s_server quits at the end of its input).
cat >/usr/local/bin/fake-turns-server <<'EOF'
#!/bin/sh
sleep 100000 | openssl s_server -accept 5349 -cert /srv/neoqlick/turn-certs/fullchain.pem -key /srv/neoqlick/turn-certs/privkey.pem
EOF
chmod +x /usr/local/bin/fake-turns-server

# Fake docker: inspect prints the mounts (file), kill reloads the fake server when asked to, restart
# always does.
cat >/usr/local/bin/docker <<'EOF'
#!/bin/sh
echo "docker $*" >>/tmp/docker.log
start() {
  fuser -k 5349/tcp >/dev/null 2>&1 || true
  sleep 1
  setsid /usr/local/bin/fake-turns-server >/dev/null 2>&1 </dev/null &
  sleep 1
}
case "$1" in
  inspect) cat /tmp/dockermounts 2>/dev/null || true ;;
  kill) if [ "$(cat /tmp/dockermode)" = reload ]; then start; fi ;;
  restart) start ;;
esac
EOF
chmod +x /usr/local/bin/docker
: >/tmp/docker.log
: >/tmp/dockermounts
: >/tmp/certbot.log
echo none >/tmp/dockermode

nginx
sleep 1
serial_file() { openssl x509 -in /srv/neoqlick/turn-certs/fullchain.pem -noout -serial; }
serial_served() { echo | openssl s_client -connect 127.0.0.1:5349 -servername turn.neoqlick.com 2>/dev/null | openssl x509 -noout -serial; }

echo "=== a site this script did not write is refused"
printf 'server { listen 8081; }\n' >"$SITE"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "overwrote a foreign site"; fi
grep -q "isn't written by this script" /tmp/o
grep -q 'listen 8081' "$SITE"
ok "foreign site refused and untouched"
rm -f "$SITE"

echo "=== a failing nginx -t rolls the site back"
printf 'bogus_directive;\n' >/etc/nginx/conf.d/zz-broken.conf
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "install passed with a broken nginx"; fi
[ ! -e "$SITE" ] && [ ! -e "$LINK" ] || die "site left behind"
rm -f /etc/nginx/conf.d/zz-broken.conf
ok "rolled back"

echo "=== --install --dry-run"
"$SELF" --install --dry-run
grep -q -- 'certbot certonly --webroot -w /var/www/neoqlick-acme -d turn.neoqlick.com --non-interactive --agree-tos -m hello@neoqlick.com --deploy-hook /usr/local/sbin/neoqlick-turn-cert --hook --dry-run' /tmp/certbot.log ||
  { cat /tmp/certbot.log; die "certbot arguments"; }
[ ! -d "$LIVE" ] && [ ! -e /srv/neoqlick/turn-certs ] || die "dry run kept something"
ok "dry run: exact certbot arguments, nothing kept"
mkdir -p /var/www/neoqlick-acme/.well-known/acme-challenge
echo hi >/var/www/neoqlick-acme/.well-known/acme-challenge/probe
echo hi >/var/www/neoqlick-acme/secret
sleep 2 # nginx -s reload is asynchronous
[ "$(curl -s -H "Host: turn.neoqlick.com" http://127.0.0.1/.well-known/acme-challenge/probe)" = hi ] || { die "challenge not served"; }
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: turn.neoqlick.com' http://127.0.0.1/)" = 404 ] || die "/ not 404"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: turn.neoqlick.com' http://127.0.0.1/secret)" = 404 ] || die "webroot file served"
[ "$(stat -c '%U %a' /var/www/neoqlick-acme)" = "root 755" ] || die "webroot mode"
grep -q 'listen 80;' "$SITE" && ! grep -q 'listen.*443' "$SITE" && ! ss -ltnH 'sport = :443' | grep -q . || die "443"
ok "site: challenge path served, everything else 404, no 443"

echo "=== --install (coturn has no /certs yet)"
"$SELF" --install
grep -qxF 'renew_hook = /usr/local/sbin/neoqlick-turn-cert --hook' "$RENEWAL" || die "hook not in renewal file"
[ "$(stat -c '%u:%g %a' /srv/neoqlick/turn-certs)" = "62500:62500 750" ] || die "dir"
[ "$(stat -c '%u:%g %a' /srv/neoqlick/turn-certs/fullchain.pem)" = "62500:62500 644" ] || die "fullchain"
[ "$(stat -c '%u:%g %a' /srv/neoqlick/turn-certs/privkey.pem)" = "62500:62500 600" ] || die "privkey"
cmp "$LIVE/fullchain.pem" /srv/neoqlick/turn-certs/fullchain.pem
! grep -qE 'kill|restart' /tmp/docker.log || die "coturn was touched before the release"
ok "certificate placed; coturn untouched; hook only in the renewal file"
"$SELF" --install >/dev/null
ok "second --install runs again"

echo "=== renewal: SIGUSR2 reloads coturn"
echo reload >/tmp/dockermode
echo "/certs /etc/coturn/turnserver.conf " >/tmp/dockermounts
setsid /usr/local/bin/fake-turns-server >/dev/null 2>&1 </dev/null &
sleep 1
old="$(serial_file)"
certbot renew
[ "$old" != "$(serial_file)" ] || die "not copied"
grep -q 'docker kill --signal=SIGUSR2 neoqlick-prod-coturn-1' /tmp/docker.log || die "no SIGUSR2"
! grep -q 'docker restart' /tmp/docker.log || die "restarted although the reload worked"
[ "$(serial_file)" = "$(serial_served)" ] || die "served serial differs"
ok "SIGUSR2 sent, serial served equals the file, no restart"

echo "=== a reload that does nothing: restart fallback"
echo none >/tmp/dockermode
: >/tmp/docker.log
certbot renew
grep -q 'docker restart neoqlick-prod-coturn-1' /tmp/docker.log || die "no restart"
[ "$(serial_file)" = "$(serial_served)" ] || die "served serial differs after restart"
ok "restarted; served serial equals the file"

echo "=== the hook ignores other domains"
: >/tmp/docker.log
before="$(serial_file)"
RENEWED_DOMAINS=example.org "$SELF" --hook
"$SELF" --hook
[ ! -s /tmp/docker.log ] && [ "$before" = "$(serial_file)" ] || die "hook acted for another domain"
ok "exit 0, nothing touched"

echo "=== --remove"
"$SELF" --remove
[ ! -e "$SITE" ] && [ ! -e "$LINK" ] || die "site left"
! grep -q renew_hook "$RENEWAL" || die "hook reference left"
[ -d "$LIVE" ] || die "certificate removed without --purge"
"$SELF" --remove >/dev/null
"$SELF" --remove --purge >/dev/null
[ ! -d "$LIVE" ] && [ ! -e /srv/neoqlick/turn-certs/privkey.pem ] || die "purge left files"
ok "site and hook reference removed, certificate kept until --purge, remove is idempotent"
echo "ALL DONE"
