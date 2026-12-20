#!/bin/sh
# Renders Neoqlick's Nginx sites with default ports (deploy/setup-nginx.sh --render) and runs `nginx -t`
# on them in a throwaway container of the official image. Touches nothing outside a temporary folder.
# Needs Docker; run from anywhere:  ./deploy/check-nginx.sh
set -eu

NGINX_IMAGE="${NGINX_IMAGE:-nginx:1.30.8-alpine}"
cd "$(dirname "$0")/.."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM
mkdir "$work/sites"

./deploy/setup-nginx.sh --render "$work/sites"
# rtc.neoqlick.com is written by deploy/rtc-site.sh (root-owned, no template rendering on the server): its
# reviewed copy must equal what the script writes, and the site is checked with a throwaway certificate
# where Let's Encrypt's would be.
sh deploy/rtc-site.sh --render >"$work/rtc.conf"
cmp "$work/rtc.conf" deploy/nginx/rtc.neoqlick.com.conf.template || {
  echo "Error: deploy/nginx/rtc.neoqlick.com.conf.template differs from what deploy/rtc-site.sh --render writes" >&2
  exit 1
}
cp "$work/rtc.conf" "$work/sites/rtc.neoqlick.com.conf"
# What /etc/letsencrypt holds on the server: the certificate, and the two files that certbot made for
# the other sites (stand-ins here).
mkdir -p "$work/le/live/rtc.neoqlick.com"
MSYS2_ARG_CONV_EXCL="/CN=" openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=rtc.neoqlick.com" \
  -keyout "$work/le/live/rtc.neoqlick.com/privkey.pem" -out "$work/le/live/rtc.neoqlick.com/fullchain.pem" 2>/dev/null
openssl dhparam -dsaparam -out "$work/le/ssl-dhparams.pem" 2048 2>/dev/null
printf 'ssl_session_cache shared:le_nginx_SSL:10m;\nssl_session_timeout 1440m;\nssl_session_tickets off;\nssl_protocols TLSv1.2 TLSv1.3;\nssl_prefer_server_ciphers off;\n' >"$work/le/options-ssl-nginx.conf"

count="$(find "$work/sites" -name '*.conf' | wc -l | tr -d ' ')"
[ "$count" -gt 0 ] || { echo "Error: nothing was rendered" >&2; exit 1; }

cat >"$work/nginx.conf" <<'CONF'
user nginx;
worker_processes 1;
pid /tmp/nginx.pid;
events {}
http {
    include /etc/nginx/mime.types;
    include /etc/nginx/sites/*.conf;
}
CONF

# The sites log under /var/log/nginx/neoqlick (made by deploy/setup-server.sh on the server). Besides
# `nginx -t`, Nginx is started to prove that the API host's /v1/internal block holds whatever the case or
# the escaping, and that the normal paths still reach the (absent) upstream.
docker run --rm \
  -v "$work/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "$work/sites:/etc/nginx/sites:ro" \
  -v "$work/le:/etc/letsencrypt:ro" \
  --entrypoint sh "$NGINX_IMAGE" -c '
    mkdir -p /var/log/nginx/neoqlick && nginx -t || exit 1
    nginx
    sleep 1
    echo "127.0.0.1 api.neoqlick.com" >>/etc/hosts
    status() { wget -q -S -O /dev/null "http://api.neoqlick.com$1" 2>&1 | awk "/HTTP\//{ print \$2; exit }"; }
    for p in /v1/internal /v1/internal/livekit/webhook /V1/Internal/livekit/webhook /v1/INTERNAL/x //v1//internal/x /v1/./internal/x /v1/x/../internal/x /v1/%69nternal/x /v1/Internal; do
      [ "$(status "$p")" = 404 ] || { echo "Error: $p is not 404" >&2; exit 1; }
    done
    # Not internal: reaches the proxy (no upstream here: 502), so it is not the 404 of the block.
    for p in /v1/health /v1/internals /v1/x/internal; do
      [ "$(status "$p")" = 502 ] || { echo "Error: $p did not reach the proxy" >&2; exit 1; }
    done
    echo "the /v1/internal block holds"
    # Request bodies: 1 MB everywhere but the two upload routes. A body Nginx accepts reaches the proxy
    # (no upstream here: 502); one over the limit is 413.
    echo "127.0.0.1 swipe.neoqlick.com cruising.neoqlick.com account.neoqlick.com" >>/etc/hosts
    # Only the headers are sent, with the Content-Length that decides it: Nginx answers 413 at once for
    # a length over the limit, and (the upload routes stream their body) hands the others to the proxy.
    post() {
      { printf "POST %s HTTP/1.1\r\nHost: %s\r\nContent-Length: %s\r\nContent-Type: multipart/form-data; boundary=x\r\nConnection: close\r\n\r\n" "$2" "$1" "$3"; sleep 1; } |
        nc -w 3 127.0.0.1 80 | awk "/^HTTP/{ print \$2; exit }"
    }
    expect() {
      got="$(post "$2" "$3" "$4")"
      [ "$got" = "$1" ] || { echo "Error: POST $3 to $2 with $4 bytes answered \"$got\", not $1" >&2; exit 1; }
    }
    m2=2097152 m16=16777216 m17=17825792
    # The Flash upload is called by its own folder address, /{locale}/swipe/api/flash. A rate-limited
    # request (429) is refused before its body is read; the zone allows a burst of 8 after the first.
    for l in en es fr de it pt pt-br; do
      expect 502 swipe.neoqlick.com "/$l/swipe/api/flash" $m2
      expect 502 cruising.neoqlick.com "/$l/cruising/api/media" $m2
    done
    expect 502 swipe.neoqlick.com /en/swipe/api/flash $m16
    # Over the limit: 413 comes before the throttle, so these do not use up its burst.
    expect 413 swipe.neoqlick.com /en/swipe/api/flash $((m16 + 1))
    expect 413 swipe.neoqlick.com /en/swipe/api/flash $m17
    # Nothing else of the Swipe host, and no other host, gets the bigger body: not the public form
    # /{locale}/api/flash, nor another language, a longer or a shorter path.
    for p in /en/api/flash /es/api/flash /xx/swipe/api/flash /en/swipe/api/flash/ /en/swipe/api/flashes /en/swipe/api/flash/x /en/swipe/flash /en/api/notifications /en; do
      expect 413 swipe.neoqlick.com "$p" $m2
    done
    for h in cruising.neoqlick.com account.neoqlick.com; do
      expect 413 "$h" /en/swipe/api/flash $m2
    done
    expect 413 api.neoqlick.com /v1/swipe/flashes $m17
    expect 502 cruising.neoqlick.com /en/cruising/api/media $m2
    # The throttle: the zone allows 10 a minute and a burst of 8, and refills as the test goes on, so
    # keep sending until a request is refused with 429 (it must come within 30 tries).
    refused=no
    for _ in $(seq 30); do
      if [ "$(post swipe.neoqlick.com /en/swipe/api/flash $m2)" = 429 ]; then refused=yes; break; fi
    done
    [ "$refused" = yes ] || { echo "Error: the Flash upload route was never throttled (429)" >&2; exit 1; }
    echo "the upload routes hold"
  '
echo "nginx -t passed for $count rendered site(s)."
