#!/bin/sh
# Prints LiveKit's configuration: deploy/livekit/livekit.yaml.template with the two non-secret values
# filled in. deploy.sh exports the output as LIVEKIT_CONFIG before every Compose call; CI runs it too.
#
#   sh deploy/livekit/render.sh                 # reads SITES_SERVER_IP and LIVEKIT_API_KEY from ./.env
#   ENV_FILE=/path/.env sh deploy/livekit/render.sh
#
# Both values are validated (an IPv4 address; letters and digits) and the output is checked for any
# placeholder left over, so a typo never reaches the container. Nothing secret is read or printed.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
env_file="${ENV_FILE:-$here/../../.env}"
setting() { sed -n "s/^$1=//p" "$env_file" 2>/dev/null | tail -n 1; }

ip="${SITES_SERVER_IP:-$(setting SITES_SERVER_IP)}"
key="${LIVEKIT_API_KEY:-$(setting LIVEKIT_API_KEY)}"

bad_ip() { echo "render.sh: SITES_SERVER_IP isn't an IPv4 address" >&2; exit 1; }
printf '%s' "$ip" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || bad_ip
for octet in $(printf '%s' "$ip" | tr '.' ' '); do
  [ "$octet" -le 255 ] || bad_ip
done
printf '%s' "$key" | grep -Eq '^[A-Za-z0-9]{8,64}$' || {
  echo "render.sh: LIVEKIT_API_KEY must be 8 to 64 letters and digits" >&2
  exit 1
}

out="$(sed -e "s|@SITES_SERVER_IP@|$ip|g" -e "s|@LIVEKIT_API_KEY@|$key|g" "$here/livekit.yaml.template")"
if printf '%s\n' "$out" | grep -v '^[[:space:]]*#' | grep -q '@[A-Z_]*@'; then
  echo "render.sh: a placeholder is left in the rendered configuration" >&2
  exit 1
fi
printf '%s\n' "$out"
