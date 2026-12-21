#!/bin/sh
# Proves `deploy/rtc-site.sh --site app` (app.neoqlick.com) inside a throwaway Ubuntu container; it never
# touches the machine that runs it:
#
#   docker run --rm -v "$PWD/deploy:/deploy:ro" ubuntu:24.04 sh /deploy/tests/app-site-in-container.sh
#
# The refusals, the roll-back and the webroot checks are the same code as rtc's and are proven by
# rtc-site-in-container.sh. Here: before the certificate, port 80 only; afterwards a redirect to HTTPS,
# pages to the website, each WebSocket to its own gateway, the body limits of the upload routes, the
# throttle; the hook is this site's only; both sites live side by side and one is removed without the other.
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq software-properties-common openssl curl python3 ca-certificates gnupg >/dev/null 2>&1
# `http2 on` needs Nginx 1.25, as on the server: Nginx's own repository.
curl -fsS https://nginx.org/keys/nginx_signing.key | gpg --dearmor >/usr/share/keyrings/nginx.gpg
echo "deb [signed-by=/usr/share/keyrings/nginx.gpg] https://nginx.org/packages/ubuntu noble nginx" >/etc/apt/sources.list.d/nginx.list
apt-get update -qq >/dev/null
apt-get install -y -qq nginx >/dev/null 2>&1
nginx -v

ok() { echo "PASS: $*"; }
die() { echo "FAIL: $*"; exit 1; }
SELF=/usr/local/sbin/neoqlick-rtc-site
D=app.neoqlick.com
mkdir -p /etc/letsencrypt/renewal /etc/nginx/sites-available /etc/nginx/sites-enabled
sed -i 's|include /etc/nginx/conf.d/\*.conf;|include /etc/nginx/conf.d/*.conf; include /etc/nginx/sites-enabled/*;|' /etc/nginx/nginx.conf
rm -f /etc/nginx/conf.d/default.conf
install -m 0755 /deploy/rtc-site.sh "$SELF"
openssl dhparam -dsaparam -out /etc/letsencrypt/ssl-dhparams.pem 2048 2>/dev/null
printf 'ssl_session_cache shared:le_nginx_SSL:10m;\nssl_protocols TLSv1.2 TLSv1.3;\n' >/etc/letsencrypt/options-ssl-nginx.conf

# Fake certbot: records its arguments and keeps a self-signed certificate per domain.
cat >/usr/local/bin/certbot <<'EOF'
#!/bin/sh
echo "certbot $*" >>/tmp/certbot.log
[ "$1" = certonly ] || exit 0
d=""; hook=""; prev=""
for a in "$@"; do
  [ "$a" != --dry-run ] || exit 0
  [ "$prev" != -d ] || d="$a"
  [ "$prev" != --deploy-hook ] || hook="$a"
  prev="$a"
done
mkdir -p "/etc/letsencrypt/live/$d"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$d" -keyout "/etc/letsencrypt/live/$d/privkey.pem" -out "/etc/letsencrypt/live/$d/fullchain.pem" 2>/dev/null
printf 'renew_hook = %s\n' "$hook" >"/etc/letsencrypt/renewal/$d.conf"
EOF
chmod +x /usr/local/bin/certbot

# Stand-ins for the website (3030) and the API (4030): answer their name, the path and the headers.
cat >/tmp/up.py <<'EOF'
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
name, port = sys.argv[1], int(sys.argv[2])
class H(BaseHTTPRequestHandler):
    def answer(self):
        n = int(self.headers.get("Content-Length") or 0)
        while n > 0:
            n -= len(self.rfile.read(min(n, 65536)))
        h = self.headers
        body = "%s %s host=%s proto=%s up=%s origin=%s" % (name, self.path, h.get("X-Forwarded-Host") or h.get("Host"), h.get("X-Forwarded-Proto"), h.get("Upgrade"), h.get("Origin"))
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body.encode())
    do_GET = do_POST = answer
    def log_message(self, *a): pass
ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
EOF
python3 /tmp/up.py WEB 3030 & python3 /tmp/up.py API 4030 &
nginx
sleep 1
q() { curl -sk --resolve "$D:443:127.0.0.1" "$@"; }
st() { q -o /dev/null -w '%{http_code}' "$@"; }

"$SELF" --site app --install --dry-run >/dev/null
grep -q -- "-d $D --non-interactive --agree-tos -m hello@neoqlick.com --deploy-hook $SELF --site app --hook --dry-run" /tmp/certbot.log || die "certbot arguments"
! grep -q 'listen.*443' "/etc/nginx/sites-available/$D.conf" || die "443 before the certificate"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $D" http://127.0.0.1/)" = 404 ] || die "port 80 before the certificate"
[ ! -e /etc/nginx/sites-available/rtc.neoqlick.com.conf ] || die "the rtc site was touched"
ok "before the certificate: port 80 only; exact certbot arguments"

"$SELF" --site app --install >/dev/null
grep -qxF "renew_hook = $SELF --site app --hook" "/etc/letsencrypt/renewal/$D.conf" || die "hook"
[ "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "Host: $D" 'http://127.0.0.1/es/swipe/deck?a=1')" = "301 https://$D/es/swipe/deck?a=1" ] || die "redirect to HTTPS"
[ "$(q https://$D/es/swipe/deck?a=1)" = "WEB /es/swipe/deck?a=1 host=$D proto=https up=None origin=None" ] || die "page"
q -o /dev/null "https://$D/es/swipe/flash/probe"
curl -s -o /dev/null -H "Host: $D" http://127.0.0.1/plain-probe
sleep 1
for p in /es/swipe/flash/probe /plain-probe; do
  grep -q "GET $p " "/var/log/nginx/neoqlick/$D.access.log" || die "$p is not in the access log"
done
q -D - -o /dev/null "https://$D/es" | grep -qi '^x-robots-tag: noindex' || die "noindex"
ok "HTTPS redirect, pages reach the website, every request is logged, nothing is indexed"

for a in swipe videochat; do
  [ "$(q --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H "Origin: https://$D" "https://$D/$a/ws?ticket=t")" = "API /v1/$a/ws?ticket=t host=$D proto=https up=websocket origin=https://$D" ] || die "$a socket"
done
for p in /ws /cruising/ws /swipe/ws/x /es/swipe/ws /v1/swipe/ws; do
  case "$(q "https://$D$p")" in WEB*) ;; *) die "$p reached the API" ;; esac
done
ok "each WebSocket reaches its own gateway, and nothing else reaches the API"

head -c 2000000 /dev/zero >/tmp/2m; head -c 17000000 /dev/zero >/tmp/17m
post() { st -X POST --data-binary "@$1" "https://$D$2"; }
[ "$(post /tmp/2m /es/swipe/deck)" = 413 ] || die "2 MB on a page"
for l in es pt-br; do [ "$(post /tmp/2m /$l/swipe/api/flash)" = 200 ] || die "Flash 2 MB in $l"; done
[ "$(post /tmp/17m /es/swipe/api/flash)" = 413 ] || die "Flash 17 MB"
for l in es pt-br; do [ "$(post /tmp/17m /$l/cruising/api/media)" = 200 ] || die "media 17 MB in $l"; done
[ "$(post /tmp/2m /xx/cruising/api/media)" = 413 ] || die "a language that does not exist"
refused=no
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do if [ "$(post /tmp/2m /es/swipe/api/flash)" = 429 ]; then refused=yes; break; fi; done
[ "$refused" = yes ] || die "Flash upload is not throttled"
ok "body limits and throttle"

"$SELF" --install >/dev/null
nginx -t >/dev/null 2>&1 || die "both sites together"
[ "$(st https://$D/es)" = 200 ] || die "the app site with the rtc site"
"$SELF" --site app --install | grep -q 'already in place' || die "second install is not a no-op"
p1="$(pgrep -f 'nginx: worker' | sort | tr '\n' ' ')"
RENEWED_DOMAINS=rtc.neoqlick.com "$SELF" --site app --hook; sleep 1
[ "$(pgrep -f 'nginx: worker' | sort | tr '\n' ' ')" = "$p1" ] || die "the app hook ran for rtc"
RENEWED_DOMAINS="$D" "$SELF" --site app --hook >/dev/null; sleep 2
[ "$(pgrep -f 'nginx: worker' | sort | tr '\n' ' ')" != "$p1" ] || die "the app hook did not reload"
"$SELF" --site app --remove >/dev/null
[ ! -e "/etc/nginx/sites-available/$D.conf" ] && [ -e /etc/nginx/sites-available/rtc.neoqlick.com.conf ] || die "remove"
if "$SELF" --site other --render >/dev/null 2>&1; then die "an unknown site"; fi
if "$SELF" --site app --site rtc --render >/dev/null 2>&1; then die "two sites at once"; fi
ok "side by side with rtc; its own hook; removed alone; other sites refused"
echo "ALL DONE"
