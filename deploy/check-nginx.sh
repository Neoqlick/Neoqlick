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
  --entrypoint sh "$NGINX_IMAGE" -c 'mkdir -p /var/log/nginx/neoqlick && nginx -t'
echo "nginx -t passed for $count rendered site(s)."
