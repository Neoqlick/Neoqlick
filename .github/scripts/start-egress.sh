#!/bin/sh
# Starts the recorder of Swipe's Lives for the browser tests: the image and the settings of production
# (the `egress` service of docker-compose.prod.yml), on the host's network, against the LiveKit and the Redis
# that start-livekit.sh started with LIVEKIT_REDIS_PASSWORD. It writes the pieces under RECORDINGS_DIR, which is
# the API's LIVE_RECORDINGS_DIR (production shares that folder through a volume).
#
# Usage: LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... LIVEKIT_REDIS_PASSWORD=... RECORDINGS_DIR=/tmp/nq-rt/live-recordings \
#          .github/scripts/start-egress.sh
set -eu
: "${LIVEKIT_API_KEY:?}" "${LIVEKIT_API_SECRET:?}" "${LIVEKIT_REDIS_PASSWORD:?}" "${RECORDINGS_DIR:?}"
cd "$(dirname "$0")/../.."

image="$(sed -n 's/^    image: \(livekit\/egress:.*\)$/\1/p' docker-compose.prod.yml)"
test -n "$image"

# The recorder's user (1001:0 in production) writes in the folders the API makes inside this one.
mkdir -p "$RECORDINGS_DIR"
chmod 0777 "$RECORDINGS_DIR"

EGRESS_CONFIG_BODY="$(cat <<YAML
ws_url: ws://127.0.0.1:7885
insecure: true
health_port: 9091
redis:
  address: 127.0.0.1:6390
  password: $LIVEKIT_REDIS_PASSWORD
cpu_cost:
  track_composite_cpu_cost: 0.3
logging:
  level: info
YAML
)"
export EGRESS_CONFIG_BODY

# As in production: that user, no capabilities, the limits, and no way to try the TURN server LiveKit hands it.
docker run -d --name egress --network host --user 1001:0 --cap-drop ALL \
  --security-opt no-new-privileges:true --cpus 4 --cpu-shares 512 --memory 3g --stop-signal SIGINT \
  --add-host turn.neoqlick.com:127.0.0.1 \
  -e LIVEKIT_API_KEY -e LIVEKIT_API_SECRET -e EGRESS_CONFIG_BODY \
  -v "$RECORDINGS_DIR:/out" "$image"

for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1:9091/ 2> /dev/null; then
    echo "The recorder is up"
    exit 0
  fi
  sleep 1
done
echo "The recorder did not start" >&2
docker logs egress >&2
exit 1
