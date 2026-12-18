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
# hook ignores other domains, copies to /etc/neoqlick/turn-certs with the exact owners and modes
# (root:62500, folder 0750, key 0640, chain 0644; uid 62500 reads them, nobody else), signals coturn only
# when its container has /certs, and restarts it when the served serial still differs; a symlink at
# /etc/neoqlick or at /etc/neoqlick/turn-certs, or a folder not owned by root, is refused with nothing
# written through it (the root rule); --remove undoes it.
set -eu

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq nginx openssl iproute2 curl psmisc util-linux >/dev/null 2>&1

ok() { echo "PASS: $*"; }
die() { echo "FAIL: $*"; exit 1; }
SELF=/usr/local/sbin/neoqlick-turn-cert
SITE=/etc/nginx/sites-available/turn.neoqlick.com.conf
LINK=/etc/nginx/sites-enabled/turn.neoqlick.com.conf
RENEWAL=/etc/letsencrypt/renewal/turn.neoqlick.com.conf
LIVE=/etc/letsencrypt/live/turn.neoqlick.com
PARENT=/etc/neoqlick
CERTS=/etc/neoqlick/turn-certs

mkdir -p /var/log/nginx/neoqlick /etc/letsencrypt/renewal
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
    else
      # certbot keeps a lineage that isn't due; only --force-renewal stores the new hook in it.
      for a in "$@"; do
        [ "$a" != --force-renewal ] ||
          printf '[renewalparams]
authenticator = webroot
renew_hook = %s
' "$hook" >/etc/letsencrypt/renewal/turn.neoqlick.com.conf
      done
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
sleep 100000 | openssl s_server -accept 5349 -cert /etc/neoqlick/turn-certs/fullchain.pem -key /etc/neoqlick/turn-certs/privkey.pem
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
  inspect)
    # A container named in /tmp/dockermissing doesn't exist (inspect fails, as the real one does).
    for a in "$@"; do grep -qxF "$a" /tmp/dockermissing 2>/dev/null && exit 1; done
    cat /tmp/dockermounts 2>/dev/null || true ;;
  kill) if [ "$(cat /tmp/dockermode)" = reload ]; then start; fi ;;
  restart) start ;;
esac
EOF
chmod +x /usr/local/bin/docker
: >/tmp/docker.log
: >/tmp/dockermounts
: >/tmp/certbot.log
: >/tmp/dockermissing
echo none >/tmp/dockermode

nginx
sleep 1
serial_file() { openssl x509 -in $CERTS/fullchain.pem -noout -serial; }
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
[ ! -d "$LIVE" ] && [ ! -e "$PARENT" ] || die "dry run kept something"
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
[ "$(stat -c '%u:%g %a' "$PARENT")" = "0:0 755" ] || die "/etc/neoqlick"
[ "$(stat -c '%u:%g %a' "$CERTS")" = "0:62500 750" ] || die "dir"
[ "$(stat -c '%u:%g %a' "$CERTS/fullchain.pem")" = "0:62500 644" ] || die "fullchain"
[ "$(stat -c '%u:%g %a' "$CERTS/privkey.pem")" = "0:62500 640" ] || die "privkey"
cmp "$LIVE/fullchain.pem" "$CERTS/fullchain.pem"
cmp "$LIVE/privkey.pem" "$CERTS/privkey.pem"
[ -z "$(find "$CERTS" -name '.*' -type f)" ] || die "temp file left behind"
[ ! -e /srv/neoqlick ] || die "something was written under /srv/neoqlick"
# coturn's uid reads the files (and can't write the folder); nobody else (uid 65534) reads neither the
# folder nor the key; the chain is world-readable but its folder is not traversable.
setpriv --reuid=62500 --regid=62500 --clear-groups sh -c "cat $CERTS/privkey.pem $CERTS/fullchain.pem >/dev/null" || die "62500 can't read"
if setpriv --reuid=62500 --regid=62500 --clear-groups sh -c "touch $CERTS/x" 2>/dev/null; then die "62500 can write the folder"; fi
if setpriv --reuid=65534 --regid=65534 --clear-groups sh -c "cat $CERTS/privkey.pem" 2>/dev/null; then die "nobody reads the key"; fi
if setpriv --reuid=65534 --regid=65534 --clear-groups sh -c "ls $CERTS" >/dev/null 2>&1; then die "nobody lists the folder"; fi
! grep -qE 'kill|restart' /tmp/docker.log || die "coturn was touched before the release"
ok "certificate placed with the exact owners and modes, read by 62500 only; coturn untouched; hook only in the renewal file"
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
grep -q 'docker kill --signal=SIGUSR2 Neoqlick-Coturn' /tmp/docker.log || die "no SIGUSR2"
! grep -q 'docker restart' /tmp/docker.log || die "restarted although the reload worked"
[ "$(serial_file)" = "$(serial_served)" ] || die "served serial differs"
ok "SIGUSR2 sent, serial served equals the file, no restart"

echo "=== a reload that does nothing: restart fallback"
echo none >/tmp/dockermode
: >/tmp/docker.log
certbot renew
grep -q 'docker restart Neoqlick-Coturn' /tmp/docker.log || die "no restart"
[ "$(serial_file)" = "$(serial_served)" ] || die "served serial differs after restart"
ok "restarted; served serial equals the file"

echo "=== a coturn still under its old Compose name is found too"
echo Neoqlick-Coturn >/tmp/dockermissing
: >/tmp/docker.log
certbot renew
grep -q 'docker restart neoqlick-prod-coturn-1' /tmp/docker.log || die "legacy name not used"
! grep -q 'docker restart Neoqlick-Coturn' /tmp/docker.log || die "missing container addressed"
: >/tmp/dockermissing
ok "falls back to neoqlick-prod-coturn-1 when Neoqlick-Coturn doesn't exist"

echo "=== the hook ignores other domains"
: >/tmp/docker.log
before="$(serial_file)"
RENEWED_DOMAINS=example.org "$SELF" --hook
"$SELF" --hook
[ ! -s /tmp/docker.log ] && [ "$before" = "$(serial_file)" ] || die "hook acted for another domain"
ok "exit 0, nothing touched"

echo "=== the root rule: links and foreign owners are refused, nothing is written through them"
export RENEWED_DOMAINS=turn.neoqlick.com
snapshot() { find "$1" -printf '%p %u:%g %m %s %T@\n' 2>/dev/null | sort; }
refused() { # refused "<what>" <expected stderr text>
  if "$SELF" --hook >/tmp/o 2>&1; then cat /tmp/o; die "$1: the hook ran"; fi
  grep -q "$2" /tmp/o || { cat /tmp/o; die "$1: wrong message"; }
}
mkdir -p /victim && echo keep >/victim/keep
chmod 0755 /victim
before="$(snapshot /victim)"

# 1. /etc/neoqlick is a symlink
mv "$PARENT" /etc/neoqlick.real
ln -s /victim "$PARENT"
refused "symlinked /etc/neoqlick" "is a symlink"
"$SELF" --remove --purge >/tmp/o 2>&1 && die "purge followed a symlink"
[ -L "$PARENT" ] && [ "$(snapshot /victim)" = "$before" ] || die "symlinked /etc/neoqlick: something changed"
rm "$PARENT"
mv /etc/neoqlick.real "$PARENT"
ok "/etc/neoqlick as a symlink: refused (hook and purge), the target untouched"

# 2. /etc/neoqlick/turn-certs is a symlink
mv "$CERTS" /certs.real
ln -s /victim "$CERTS"
refused "symlinked turn-certs" "is a symlink"
"$SELF" --remove --purge >/tmp/o 2>&1 && die "purge followed a symlink"
[ -L "$CERTS" ] && [ "$(snapshot /victim)" = "$before" ] || die "symlinked turn-certs: something changed"
rm "$CERTS"
mv /certs.real "$CERTS"
ok "/etc/neoqlick/turn-certs as a symlink: refused (hook and purge), the target untouched"

# 3. the folder exists but isn't owned by root (somebody else's)
mv "$CERTS" /certs.real
mkdir "$CERTS"
chown 1000:1000 "$CERTS"
chmod 0750 "$CERTS"
refused "foreign folder" "isn't owned by root"
[ "$(stat -c '%u:%g %a' "$CERTS")" = "1000:1000 750" ] && [ -z "$(ls -A "$CERTS")" ] || die "foreign folder was changed"
rmdir "$CERTS"
mv /certs.real "$CERTS"
# ... and /etc/neoqlick itself owned by somebody else
chown 1000:1000 "$PARENT"
refused "foreign /etc/neoqlick" "isn't owned by root"
chown 0:0 "$PARENT"
# ... or writable by others
chmod 0777 "$CERTS"
refused "world-writable folder" "writable by group or others"
chmod 0750 "$CERTS"
ok "a folder not owned by root (or writable by others) is refused and left as it was"

# 4. the sites-enabled entry is somebody else's link: refused, kept
"$SELF" --remove >/dev/null
ln -s /etc/nginx/sites-available/default "$LINK"
if "$SELF" --install --dry-run >/tmp/o 2>&1; then die "replaced a foreign link"; fi
grep -q "isn't a link to" /tmp/o
[ "$(readlink "$LINK")" = /etc/nginx/sites-available/default ] && [ ! -e "$SITE" ] || die "foreign link changed"
if "$SELF" --remove >/tmp/o 2>&1; then die "removed a foreign link"; fi
[ "$(readlink "$LINK")" = /etc/nginx/sites-available/default ] || die "foreign link removed"
rm -f "$LINK"
unset RENEWED_DOMAINS
ok "a foreign sites-enabled link: refused by --install and --remove, kept"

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
[ ! -d "$LIVE" ] && [ ! -e "$CERTS/privkey.pem" ] && [ ! -e "$CERTS" ] || die "purge left files"
ok "site and hook reference removed, certificate kept until --purge, remove is idempotent"
echo "ALL DONE"
