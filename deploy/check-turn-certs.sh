#!/bin/sh
# Succeeds when coturn could read its TURNS certificate: fullchain.pem and privkey.pem exist, are not
# empty and are readable by coturn's own uid. deploy.sh runs it before every release, and CI runs the
# same script against a folder with the production owner and modes, so a folder coturn can't read is
# caught there and not on the server.
#
#   deploy/check-turn-certs.sh [FOLDER]     (default /etc/neoqlick/turn-certs)
#
# The folder is root:62500 with mode 0750 (placed by /usr/local/sbin/neoqlick-turn-cert), which
# nqadmin can't read: it is read from a throwaway container of coturn's own image, run as 62500:62500
# exactly like the service (the image's default user is `nobody`, which couldn't read it). --mount makes
# a missing folder an error, where -v would create an empty one. A FOLDER that doesn't start with "/" is
# a Docker volume name (the container tests use that).
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
dir="${1:-/etc/neoqlick/turn-certs}"
image="$(sed -n 's/^    image: \(coturn\/coturn:.*\)$/\1/p' "$here/../docker-compose.prod.yml")"
[ -n "$image" ] || { echo "no coturn image in docker-compose.prod.yml" >&2; exit 2; }
case "$dir" in
  /*) mount="type=bind,src=$dir,dst=/c,readonly" ;;
  *) mount="type=volume,src=$dir,dst=/c,readonly" ;;
esac
# -r as well as -s: a key left root:root 0600 (a copy by hand) is there and not empty, yet coturn
# could not load it.
exec docker run --rm --user 62500:62500 --entrypoint test --mount "$mount" \
  "$image" -r /c/fullchain.pem -a -s /c/fullchain.pem -a -r /c/privkey.pem -a -s /c/privkey.pem
