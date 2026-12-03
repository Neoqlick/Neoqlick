#!/bin/sh
# Neoqlick's coturn OUTPUT firewall rule. Run as root, from a ROOT-OWNED copy:
#
#   sudo install -o root -g root -m 0755 deploy/turn-firewall.sh /usr/local/sbin/neoqlick-turn-firewall
#   sudo /usr/local/sbin/neoqlick-turn-firewall --server-ip <SITES_SERVER_IP>
#
# Never run it from /srv/neoqlick: nqadmin can edit that folder, and root must not run a file a
# project user can edit (deploy/README.md, "coturn firewall"). Install the copy from a reviewed
# commit (`git show <commit>:deploy/turn-firewall.sh`) or compare it with `cmp` after installing.
#
# Why: coturn shares the VPS's public IPv4 with every service of the server. A relay may send to
# its own address (relay-to-relay media needs it, so `allowed-peer-ip` is the server's IPv4), but
# then a TURN client could also reach UDP services bound to that address. ufw lets loopback traffic
# through in /etc/ufw/before.rules (`-A ufw-before-output -o lo -j ACCEPT`), and a packet from the
# host's address to itself leaves through `lo`, so a plain `ufw deny out` never sees it. This script
# puts two rules BEFORE that line:
#
#   from the server's IPv4 to the server's IPv4, sent by coturn's user (uid 62500, set as
#   `user:` in docker-compose.prod.yml, so no other process matches):
#     udp to 49500-50499 (the relay range; 7896/udp joins when the SFU ships)  -> ACCEPT
#     anything else                                                            -> DROP
#
# Only the block between the BEGIN and END markers is touched, the file is validated with
# iptables-restore --test before it replaces the old one, and the old one is kept as
# before.rules.neoqlick-bak. Safe to run again. Options: --server-ip IP, --dry-run, --remove.
set -eu

RULES=/etc/ufw/before.rules
COTURN_UID=62500
RELAY_PORTS=49500:50499
BEGIN='# BEGIN neoqlick-turn-firewall (managed by /usr/local/sbin/neoqlick-turn-firewall, do not edit)'
END='# END neoqlick-turn-firewall'
ANCHOR='-A ufw-before-output -o lo -j ACCEPT'

SERVER_IP=""
DRY_RUN=0
REMOVE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --server-ip) SERVER_IP="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --remove) REMOVE=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "error: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "run as root"
[ -f "$RULES" ] || fail "$RULES not found: this server doesn't use ufw"
if [ "$REMOVE" -eq 0 ]; then
  printf '%s' "$SERVER_IP" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || fail "pass --server-ip <public IPv4>"
  for octet in $(printf '%s' "$SERVER_IP" | tr '.' ' '); do
    [ "$octet" -le 255 ] || fail "not an IPv4 address: $SERVER_IP"
  done
  ip -4 addr show 2>/dev/null | grep -q "inet $SERVER_IP/" || fail "$SERVER_IP is not an address of this server"
fi

WORK="$(mktemp)"
trap 'rm -f "$WORK"' EXIT

# The file without any earlier block of ours.
awk -v b="$BEGIN" -v e="$END" '
  $0 == b { skip = 1; next }
  $0 == e { skip = 0; next }
  !skip { print }' "$RULES" >"$WORK"

if [ "$REMOVE" -eq 0 ]; then
  [ "$(grep -cxF -- "$ANCHOR" "$WORK")" -eq 1 ] || fail "expected exactly one '$ANCHOR' line in $RULES; not changing anything"
  NEW="$(mktemp)"
  trap 'rm -f "$WORK" "$NEW"' EXIT
  awk -v b="$BEGIN" -v e="$END" -v a="$ANCHOR" -v ip="$SERVER_IP" -v uid="$COTURN_UID" -v ports="$RELAY_PORTS" '
    $0 == a {
      print b
      print "-A ufw-before-output -s " ip " -d " ip " -p udp --dport " ports " -m owner --uid-owner " uid " -j ACCEPT"
      print "-A ufw-before-output -s " ip " -d " ip " -m owner --uid-owner " uid " -j DROP"
      print e
    }
    { print }' "$WORK" >"$NEW"
  mv "$NEW" "$WORK"
fi

if cmp -s "$WORK" "$RULES"; then
  echo "Nothing to change: $RULES already has this rule."
  exit 0
fi

# Validate before installing: a broken before.rules would stop ufw from loading.
iptables-restore --test --noflush <"$WORK" || fail "iptables-restore rejected the new rules; $RULES is untouched"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry run: the block that would be in $RULES:"
  awk -v b="$BEGIN" -v e="$END" '$0 == b { show = 1 } show { print } $0 == e { show = 0 }' "$WORK"
  exit 0
fi

cp -p "$RULES" "$RULES.neoqlick-bak"
cat "$WORK" >"$RULES"
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  ufw reload >/dev/null
  echo "ufw reloaded."
else
  echo "ufw isn't active: the rule loads the next time ufw starts."
fi
[ "$REMOVE" -eq 1 ] && echo "Removed." || echo "Installed: coturn (uid $COTURN_UID) may send from $SERVER_IP to $SERVER_IP only on udp $RELAY_PORTS."
