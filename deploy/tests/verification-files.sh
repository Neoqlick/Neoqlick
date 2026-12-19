#!/bin/sh
# Proves deploy/verification-files.sh without Docker: a stub stands in for the compose command line.
#
#   sh deploy/tests/verification-files.sh
#
# The stub's `run ... sh -c ls` lists $STUB_SWIPE_DIR (the Swipe volume's verification folder) and
# its `run ... node ...move...` exits with $STUB_MOVE_EXIT. Shows that the release fails, naming the
# files, when any is left behind, that an empty folder passes, and that a failed move fails.
set -eu

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/swipe"
cat >"$work/compose" <<'STUB'
#!/bin/sh
case "$*" in
  *"ls -A"*) ls -A "$STUB_SWIPE_DIR" ;;
  *move-verification-files*) exit "${STUB_MOVE_EXIT:-0}" ;;
  *) echo "unexpected: $*" >&2; exit 99 ;;
esac
STUB
chmod +x "$work/compose"
export STUB_SWIPE_DIR="$work/swipe"
COMPOSE="$work/compose"
export COMPOSE
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../verification-files.sh
. "$here/../verification-files.sh"

PASS=0
check() {
  desc="$1"; shift
  if "$@"; then PASS=$((PASS + 1)); echo "ok   - $desc"; else echo "FAIL - $desc"; exit 1; fi
}
not() { ! "$@"; }

check "an empty Swipe folder passes" verification_left_behind
touch "$work/swipe/a1b2c3.webp"
check "a file left behind fails the release" not verification_left_behind
verification_left_behind 2>"$work/err" || true
check "and its name is in the message" grep -q a1b2c3.webp "$work/err"
rm "$work/swipe/a1b2c3.webp"
check "a clean folder passes again" verification_left_behind
check "a successful move passes" verification_move
check "a failed move fails" not env STUB_MOVE_EXIT=1 sh -c ". '$here/../verification-files.sh'; COMPOSE='$work/compose'; verification_move"
echo "$PASS checks passed"
