#!/bin/sh
# Starts the media server of Swipe's Lives for the browser tests, in Docker on the host's network: the
# version of production (read from docker-compose.prod.yml), one node, no TURN, and a Redis only when
# LIVEKIT_REDIS_PASSWORD is set (the recorder needs it: start-egress.sh). Browsers
# and the API reach it on the machine's own address, printed as LIVEKIT_IP for the next steps.
#
# Usage: LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... .github/scripts/start-livekit.sh
# LIVEKIT_IP=... names another address: one of this machine's own, not loopback (its media listens there alone).
# LIVEKIT_REDIS_PASSWORD=... also starts production's Redis (version read from docker-compose.prod.yml) on
# 127.0.0.1:6390 with that password, and tells LiveKit about it.
# LIVEKIT_BIN=/path/to/livekit-server runs that program instead of the image (no Docker).
set -eu
: "${LIVEKIT_API_KEY:?}" "${LIVEKIT_API_SECRET:?}"
cd "$(dirname "$0")/../.."

ip="${LIVEKIT_IP:-$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)}"
test -n "$ip"

REDIS_YAML=""
if [ -n "${LIVEKIT_REDIS_PASSWORD:-}" ]; then
  redis_image="$(sed -n 's/^    image: \(redis:.*\)$/\1/p' docker-compose.prod.yml | head -n 1)"
  test -n "$redis_image"
  docker run -d --name livekit-redis --network host -e REDISCLI_AUTH="$LIVEKIT_REDIS_PASSWORD" "$redis_image" \
    sh -c 'exec redis-server --port 6390 --bind 127.0.0.1 --requirepass "$REDISCLI_AUTH" --save "" --maxmemory 128mb --maxmemory-policy noeviction'
  for _ in $(seq 1 30); do
    docker exec -e REDISCLI_AUTH="$LIVEKIT_REDIS_PASSWORD" livekit-redis redis-cli -p 6390 ping 2> /dev/null | grep -q PONG && break
    sleep 1
  done
  REDIS_YAML="redis:
  address: 127.0.0.1:6390
  password: $LIVEKIT_REDIS_PASSWORD
"
fi

# The same rooms and codecs as deploy/livekit/livekit.yaml.template.
LIVEKIT_CONFIG="$(cat <<YAML
port: 7885
log_level: info
rtc:
  udp_port: 7896
  tcp_port: 7895
  use_external_ip: false
  node_ip: $ip
  # That address alone, as in production. On Docker's bridge address too, an answer sent from it leaves
  # through Docker's address translation with another port, and the browser may settle on that one.
  ips:
    includes:
      - $ip/32
${REDIS_YAML}turn:
  enabled: false
room:
  auto_create: false
  empty_timeout: 60
  departure_timeout: 30
  enabled_codecs:
    - mime: audio/opus
    - mime: video/h264
    - mime: video/vp8
webhook:
  api_key: $LIVEKIT_API_KEY
  urls:
    - ${LIVEKIT_WEBHOOK_URL:-http://localhost:4000/v1/internal/livekit/webhook}
YAML
)"
LIVEKIT_KEYS="$LIVEKIT_API_KEY: $LIVEKIT_API_SECRET"
export LIVEKIT_CONFIG LIVEKIT_KEYS

# The browser also offers the address of Docker's bridges. Docker translates what leaves from there for
# this same machine, and then what LiveKit sends to it gets another port, which the browser may take.
# What stays on the machine needs no translation.
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  sudo iptables -t nat -I POSTROUTING -o lo -j RETURN
fi

if [ -n "${LIVEKIT_BIN:-}" ]; then
  nohup "$LIVEKIT_BIN" > "${LIVEKIT_LOG:-/tmp/livekit.log}" 2>&1 &
else
  image="$(sed -n 's/^    image: \(livekit\/livekit-server:.*\)$/\1/p' docker-compose.prod.yml)"
  test -n "$image"
  docker run -d --name livekit --network host -e LIVEKIT_CONFIG -e LIVEKIT_KEYS "$image"
fi

for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1:7885/ 2> /dev/null; then
    echo "LiveKit is up on $ip"
    [ -z "${GITHUB_ENV:-}" ] || echo "LIVEKIT_IP=$ip" >> "$GITHUB_ENV"
    exit 0
  fi
  sleep 1
done
echo "LiveKit did not start" >&2
[ -n "${LIVEKIT_BIN:-}" ] || docker logs livekit >&2
exit 1
