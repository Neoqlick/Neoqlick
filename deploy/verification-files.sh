#!/bin/sh
# Sourced by deploy.sh (and by deploy/tests/verification-files.sh): moves the verification photos
# from the Swipe volume to the safety volume, and refuses a release that left any behind.
#
# $COMPOSE is the compose command line. The API image of this release holds the move script
# (node dist/scripts/move-verification-files.js: copy with mode 0600 and fsync, size and SHA-256
# checked, source deleted, idempotent, never overwrites); a throwaway container runs it with both
# volumes mounted, so the move works while the old API still serves.

# Moves what is in swipe-data/verification into safety-data/verification. Non-zero when a file
# could not be moved (the script prints which).
verification_move() {
  $COMPOSE run --rm --no-deps -T api node dist/scripts/move-verification-files.js
}

# Fails loudly, with the file names, when swipe-data/verification still holds files. An upload that
# reached the old API during the move is caught by the second move after the new containers are up.
verification_left_behind() {
  left="$($COMPOSE run --rm --no-deps -T api sh -c 'ls -A /app/swipe-uploads/verification 2>/dev/null || true')" || return 1
  [ -z "$left" ] && return 0
  echo "RELEASE FAILED: verification photos are still in the Swipe volume (swipe-data/verification):" >&2
  printf '%s\n' "$left" >&2
  return 1
}
