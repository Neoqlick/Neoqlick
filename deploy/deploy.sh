#!/bin/sh
# Releases what is on `main`: run on the server from /srv/neoqlick as the deploy user (nqadmin).
#
#   ./deploy/deploy.sh             pull, build, restart, verify
#   ./deploy/deploy.sh --no-pull   rebuild and restart the current checkout
#
# Images are built while the old containers keep serving, so downtime is limited to the restart. The
# API applies pending database migrations (`prisma migrate deploy`) every time it starts. Afterwards
# every service must report healthy and the site and API must answer; if not, the stack is started
# once more (a failed container replacement is the usual cause) and checked again. Exits non-zero
# when the release is not serving.
set -eu

cd "$(dirname "$0")/.."
# The script that is running, before the pull replaces it on disk (see the re-exec after the pull).
SELF_SHA="$(sha256sum deploy/deploy.sh | cut -d ' ' -f 1)"
COMPOSE="docker compose -f docker-compose.prod.yml"
SERVICES="db api web backup umami-db umami livekit-redis livekit"

# Values as configured in .env, with the same defaults as docker-compose.prod.yml.
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }
WEB_PORT="$(setting WEB_PORT)"
API_PORT="$(setting API_PORT)"
WEB_PORT="${WEB_PORT:-3030}"
API_PORT="${API_PORT:-4030}"

log() { printf '\n==> %s\n' "$*"; }

[ -f .env ] || {
  echo "There is no .env here: run deploy/setup-server.sh first." >&2
  exit 1
}

# Settings added with this stack's own coturn and Umami: say what is missing instead of letting
# `docker compose` fail with a long message. A server that had an older .env runs
# deploy/rotate-secrets.sh once (deploy/README.md).
for name in TURN_SECRET SITES_SERVER_IP UMAMI_DB_PASSWORD UMAMI_APP_SECRET; do
  [ -n "$(setting "$name")" ] || {
    echo "$name isn't in .env: on a server set up earlier, run deploy/rotate-secrets.sh first (deploy/README.md)." >&2
    exit 1
  }
done

# TURN_USER_KEY keys the API's opaque TURN usernames and Compose refuses to start without it. It is a
# new variable on a server set up earlier, and rotate-secrets.sh would regenerate every secret, so
# the one-off command that appends only this one is in deploy/README.md ("TURN_USER_KEY").
[ -n "$(setting TURN_USER_KEY)" ] || {
  echo "TURN_USER_KEY isn't in .env: append one (deploy/README.md, \"TURN_USER_KEY\") and run this again." >&2
  exit 1
}

# The SFU's key pair signs the API's Live tokens and the SFU's webhooks; Compose refuses to start without it. New
# variables on a server set up earlier, and rotate-secrets.sh would regenerate every secret, so the
# one-off command that appends only these is in deploy/README.md ("LiveKit keys").
for name in LIVEKIT_API_KEY LIVEKIT_API_SECRET LIVEKIT_REDIS_PASSWORD; do
  [ -n "$(setting "$name")" ] || {
    echo "$name isn't in .env: append the LiveKit keys (deploy/README.md, \"LiveKit keys\") and run this again." >&2
    exit 1
  }
done

# SFU_IDENTITY_KEY keys the stable, opaque identity of a person in an SFU room and Compose refuses to start
# without it. Like TURN_USER_KEY it is new on a server set up earlier, and rotate-secrets.sh would regenerate
# every secret, so the one-off command that appends only this one is in deploy/README.md ("SFU_IDENTITY_KEY").
[ -n "$(setting SFU_IDENTITY_KEY)" ] || {
  echo "SFU_IDENTITY_KEY isn't in .env: append one (deploy/README.md, \"SFU_IDENTITY_KEY\") and run this again." >&2
  exit 1
}

# coturn serves TURNS from the certificate that /usr/local/sbin/neoqlick-turn-cert placed in
# /etc/neoqlick/turn-certs (root:62500, 0750; mounted at /certs). nqadmin can't read that folder, so
# deploy/check-turn-certs.sh reads it from a throwaway container run as coturn's own uid (62500). A
# missing or unreadable certificate would send coturn into a restart loop: refuse instead.
if ! sh deploy/check-turn-certs.sh >/dev/null 2>&1; then
  echo "/etc/neoqlick/turn-certs/fullchain.pem and privkey.pem aren't in place, or coturn (62500) can't read them: install the TURNS certificate first with" >&2
  echo "  sudo /usr/local/sbin/neoqlick-turn-cert --install   (deploy/README.md, \"TURNS certificate\")" >&2
  exit 1
fi

all_healthy() {
  for service in $SERVICES; do
    $COMPOSE ps --format '{{.Service}} {{.Health}}' "$service" 2>/dev/null | grep -q "^$service healthy$" ||
      return 1
  done
}

# coturn has no health check of its own: it must be running.
turn_running() {
  $COMPOSE ps --format '{{.Service}} {{.State}}' coturn 2>/dev/null | grep -q '^coturn running$'
}

serving() {
  curl -fsS -o /dev/null --max-time 10 -H 'Host: neoqlick.com' "http://127.0.0.1:$WEB_PORT/en" &&
    curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$API_PORT/v1/health"
}

# Prints the services whose container lacks its own service name in the DNS names of one of its
# networks. When Compose recreates a network (its subnet or options changed) it reconnects the
# containers it does not recreate WITHOUT their service alias (Compose 5.6 and 5.7 with Engine 29,
# reproduced; explicit `aliases:` in the Compose file don't survive it either), so `livekit-redis`
# or `api` stops resolving and LiveKit crash-loops. Fresh networks (CI, a new server) never show it.
# A container on no network, or an engine that reports no DNS names, is not judged.
services_missing_alias() {
  ids="$($COMPOSE ps -q)" || return 1
  out=""
  for id in $ids; do
    info="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.oneoff"}} {{index .Config.Labels "com.docker.compose.service"}}' "$id")" || return 1
    # A one-off container (`run --rm api ...`) has no alias by design: never recreate it.
    case "$info" in
      "True "*) continue ;;
    esac
    svc="${info#* }"
    [ -n "$svc" ] || continue
    nets="$(docker inspect -f '{{range $net, $conf := .NetworkSettings.Networks}}{{if $conf.DNSNames}}{{$net}}:{{range $conf.DNSNames}},{{.}}{{end}},{{"\n"}}{{end}}{{end}}' "$id")" || return 1
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      case "$line" in
        *",$svc,"*) ;;
        *) out="$out$svc
" ;;
      esac
    done <<EOF
$nets
EOF
  done
  printf '%s' "$out" | sort -u
}

# After a start: every service must resolve under its own name on every network; if not, recreate
# exactly those services (a recreated container is attached with its aliases) and check again. A
# failing `ps` or `inspect` stops the release, it doesn't pass as "nothing missing".
ensure_aliases() {
  missing="$(services_missing_alias)" || {
    log "RELEASE FAILED: couldn't read the containers' DNS names from Docker"
    exit 1
  }
  [ -n "$missing" ] || return 0
  missing="$(printf '%s' "$missing" | tr '\n' ' ')"
  log "Services without their DNS alias on a network (Compose reconnected them): ${missing% }: recreating them"
  # shellcheck disable=SC2086
  $COMPOSE up -d --force-recreate --no-deps $missing || true
  sleep 5
  found="$(services_missing_alias)" || {
    log "RELEASE FAILED: couldn't read the containers' DNS names from Docker"
    exit 1
  }
  if [ -n "$found" ]; then
    log "RELEASE FAILED: still no DNS alias for: $(printf '%s' "$found" | tr '\n' ' ')(deploy/README.md, \"Service names stop resolving after a network change\")"
    $COMPOSE ps -a
    # shellcheck disable=SC2086
    $COMPOSE logs --tail 40 $found
    exit 1
  fi
}
# Waits up to three minutes for every service to be healthy and both endpoints to answer.
verify() {
  attempts=0
  until all_healthy && turn_running && serving; do
    attempts=$((attempts + 1))
    [ "$attempts" -ge 36 ] && return 1
    sleep 5
  done
}

if [ "${1:-}" != "--no-pull" ]; then
  log "Pulling main"
  git fetch origin main
  if ! git merge --ff-only FETCH_HEAD; then
    # main's history was rewritten (only commit messages changed): find the new main's commit with
    # exactly the files checked out, move onto it and fast-forward from there. Refuse anything else.
    tree="$(git rev-parse 'HEAD^{tree}')"
    same="$(git log --format='%H %T' FETCH_HEAD | awk -v t="$tree" '$2 == t { print $1; exit }')"
    if [ -n "$same" ]; then
      log "main's history was rewritten: following it from $(git log --oneline -1 "$same")"
      git reset --hard "$same"
      git merge --ff-only FETCH_HEAD
    else
      log "main can't be fast-forwarded and no commit of it has these files: not releasing"
      exit 1
    fi
  fi
  # sh reads a script as it runs, and the pull may have replaced this very file: what follows would be
  # the OLD text of the release script (its checks, its Compose variables) applied to the NEW files.
  # When the pull changed deploy.sh, run the new one from the top; --no-pull skips this block, so it
  # can't loop. (The first release after this guard was added still runs the old text: README, "A
  # release that changes deploy.sh".)
  if [ "$(sha256sum deploy/deploy.sh | cut -d ' ' -f 1)" != "$SELF_SHA" ]; then
    log "deploy/deploy.sh changed in the pull: continuing with the new one"
    exec sh deploy/deploy.sh --no-pull
  fi
fi
log "Releasing $(git log --oneline -1)"

if [ -z "$(setting UMAMI_WEBSITE_ID)" ]; then
  echo "Note: no UMAMI_WEBSITE_ID in .env, so the site has no analytics tracker (deploy/README.md, \"Analytics\")."
fi
if [ -z "$(setting VAPID_PUBLIC_KEY)" ] || [ -z "$(setting VAPID_PRIVATE_KEY)" ]; then
  echo "Note: no VAPID keys in .env, so push notifications stay off (deploy/README.md, \"Push keys\")."
fi

# coturn's configuration is a bind-mounted file, which `docker compose up` does not watch. Its hash is a
# label of the service (docker-compose.prod.yml), so a changed file recreates coturn. Computed after the
# pull, so the label is the hash of the file this release ships; exported so every compose call below
# sees the same value (a manual `docker compose up` without it labels coturn "unset" and recreates it).
COTURN_CONF_SHA256="$(sha256sum deploy/coturn/turnserver.conf | cut -d ' ' -f 1)"
export COTURN_CONF_SHA256

# LiveKit's configuration is rendered from the template of this release (the server's address and the
# key's name; no secret) and handed to the container as LIVEKIT_CONFIG: a changed template or setting
# is a changed environment, so Compose recreates the container by itself. Exported for the same reason
# as above. A value that doesn't validate stops the release before anything is built.
LIVEKIT_CONFIG="$(sh deploy/livekit/render.sh)" || {
  echo "deploy/livekit/render.sh couldn't render LiveKit's configuration (SITES_SERVER_IP and LIVEKIT_API_KEY in .env)." >&2
  exit 1
}
export LIVEKIT_CONFIG

log "Building images (the running containers keep serving)"
$COMPOSE build

# The verification photos live on the safety volume. Moved once before the API is recreated and
# once more after the new containers are up (an upload that reached the old API in between); the
# release fails, naming the files, if any is left in the Swipe volume.
. deploy/verification-files.sh
log "Moving the verification photos to the safety volume"
verification_move || {
  log "RELEASE FAILED: the verification photos could not be moved (deploy/README.md, \"Safety volume\")"
  exit 1
}

log "Starting the new containers (the API migrates the database when it starts)"
$COMPOSE up -d || true
ensure_aliases

log "Waiting for every service to be healthy and the site and API to answer"
if ! verify; then
  log "Not serving yet: starting the stack again"
  $COMPOSE up -d || true
  ensure_aliases
  if ! verify; then
    log "RELEASE FAILED: the site is not serving"
    $COMPOSE ps -a
    $COMPOSE logs --tail 40 api web livekit
    exit 1
  fi
fi

log "Moving the verification photos again (an upload during the release)"
verification_move || {
  log "RELEASE FAILED: the verification photos could not be moved (deploy/README.md, \"Safety volume\")"
  exit 1
}
verification_left_behind || exit 1

# coturn must run as uid 62500: the host's OUTPUT rule (deploy/turn-firewall.sh) matches that uid. Read
# it on the host, from our container's own process (other projects run their own turnserver here).
turn_pid="$(docker inspect -f '{{.State.Pid}}' "$($COMPOSE ps -q coturn)" 2>/dev/null || true)"
turn_uid="$( [ -n "$turn_pid" ] && [ "$turn_pid" != 0 ] && ps -o uid= -p "$turn_pid" | tr -d ' ' || true)"
if [ "$turn_uid" != 62500 ]; then
  echo "Warning: turnserver runs as uid '$turn_uid', not 62500: the OUTPUT rule doesn't cover it (deploy/README.md, \"coturn firewall\")."
fi

log "Serving"
$COMPOSE ps --format 'table {{.Service}}\t{{.Status}}'
docker image prune -f >/dev/null
