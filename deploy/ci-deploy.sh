#!/bin/sh
# Entry point for automatic deploys from GitHub Actions (.github/workflows/deploy.yml).
#
# The deploy key in nqadmin's ~/.ssh/authorized_keys is pinned to this script with `command="…"`
# (deploy/setup-server.sh), so whatever the client asks for, that key can only run a release. A lock
# keeps releases one at a time (two CI workflows can finish at once).
#
# A release may get settings on its standard input, `NAME=value` lines from GitHub's Actions secrets
# (deploy.yml). Only the names in SETTINGS are taken, with plain values, and they are written to .env
# before the release, so the new containers start with them.
set -eu

SETTINGS="TURNSTILE_SITE_KEY TURNSTILE_SECRET_KEY"

cd "$(dirname "$0")/.."

input="$(timeout 10 cat 2>/dev/null || true)"
printf '%s\n' "$input" | while IFS= read -r line; do
  name="${line%%=*}"
  value="${line#*=}"
  case " $SETTINGS " in *" $name "*) ;; *) continue ;; esac
  [ -n "$value" ] || continue
  if ! printf '%s' "$value" | grep -Eq '^[A-Za-z0-9._-]{1,200}$'; then
    echo "Ignoring $name: unexpected characters" >&2
    continue
  fi
  [ "$(sed -n "s/^$name=//p" .env | tail -n 1)" = "$value" ] && continue
  sed -i "/^$name=/d" .env
  printf '%s=%s\n' "$name" "$value" >>.env
  echo "$name updated from GitHub."
done
exec flock --wait 1200 /tmp/neoqlick-deploy.lock ./deploy/deploy.sh
