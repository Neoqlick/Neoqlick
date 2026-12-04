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
mkdir "$work/rtc-cert"
MSYS2_ARG_CONV_EXCL="/CN=" openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=rtc.neoqlick.com" \
  -keyout "$work/rtc-cert/privkey.pem" -out "$work/rtc-cert/fullchain.pem" 2>/dev/null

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

# The sites log under /var/log/nginx/neoqlick (made by deploy/setup-server.sh on the server).
docker run --rm \
  -v "$work/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "$work/sites:/etc/nginx/sites:ro" \
  -v "$work/rtc-cert:/etc/letsencrypt/live/rtc.neoqlick.com:ro" \
  --entrypoint sh "$NGINX_IMAGE" -c 'mkdir -p /var/log/nginx/neoqlick && nginx -t'
echo "nginx -t passed for $count rendered site(s)."
