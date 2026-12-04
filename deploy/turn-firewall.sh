#!/bin/sh
# Neoqlick's coturn host rules. Run as root, from a ROOT-OWNED copy, in exactly this form (it is the
# only one /etc/sudoers.d/neoqlick-ops allows):
#
#   sudo /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-turn-firewall /usr/local/sbin/neoqlick-turn-firewall
#   sudo /usr/local/sbin/neoqlick-turn-firewall --dry-run --server-ip <SITES_SERVER_IP>
#   sudo /usr/local/sbin/neoqlick-turn-firewall --server-ip <SITES_SERVER_IP>
#
# Never run it from /srv/neoqlick: nqadmin can edit that folder, and root must not run a file a
# project user can edit (deploy/README.md, "coturn firewall"). /tmp/neoqlick-turn-firewall is the
# reviewed blob of the pull request's head commit, its sha256 checked first.
#
# Why: coturn shares the VPS's public IPv4 with every service of the server. A relay may send to
# its own address (relay-to-relay media needs it, so `allowed-peer-ip` is the server's IPv4), but
# then a TURN client could also reach UDP services bound to that address. Two cases:
#
#   * a process listening on the host: the packet leaves through `lo`, which ufw accepts in
#     /etc/ufw/before.rules (`-A ufw-before-output -o lo -j ACCEPT`), so a plain `ufw deny out` never
#     sees it;
#   * a port that Docker publishes: for host-originated traffic the nat OUTPUT chain (Docker's DNAT)
#     runs BEFORE the filter OUTPUT chain, so by then the destination is already the container's
#     172.x address and the packet leaves on a bridge, not on `lo`.
#
# So the rules do not look at the interface or the rewritten destination: they match the ORIGINAL
# destination that conntrack remembers (`--ctorigdst`, `--ctorigdstport`), in the original direction
# only (`--ctdir ORIGINAL`: coturn's replies to a client's own packets also have the server's address
# as their original destination and must keep flowing). Both go BEFORE the `-o lo` line, and match
# only coturn's user (uid 62500, set as `user:` in docker-compose.prod.yml, so no other process):
#
#   original destination = the server's IPv4, udp port 49500-50499 (the relay range)    -> ACCEPT
#   original destination = the server's IPv4, udp port 7896 (the SFU's muxed media port:
#   a client behind TURN reaches LiveKit through its relay)                              -> ACCEPT
#   original destination = the server's IPv4, anything else                              -> DROP
#
# The same run reserves the relay range, so that no other program is handed one of its ports as an
# ephemeral source port: net.ipv4.ip_local_reserved_ports gets 49500-50499 (added to what is
# already reserved; persisted in /etc/sysctl.d/60-neoqlick-coturn.conf).
#
# Only the block between the BEGIN and END markers is touched, the file is validated with
# iptables-restore --test before it replaces the old one, and the FIRST version of before.rules is
# kept as before.rules.neoqlick-bak (never overwritten, not even by --remove). Safe to run again.
# Options: --server-ip IP, --dry-run, --remove (takes the block and the reservation out).
set -eu

RULES=/etc/ufw/before.rules
COTURN_UID=62500
RELAY_PORTS=49500:50499
SFU_PORT=7896
RESERVED_PORTS=49500-50499
SYSCTL_KEY=net.ipv4.ip_local_reserved_ports
SYSCTL_FILE=/etc/sysctl.d/60-neoqlick-coturn.conf
BEGIN='# BEGIN neoqlick-turn-firewall (managed by /usr/local/sbin/neoqlick-turn-firewall, do not edit)'
END='# END neoqlick-turn-firewall'
ANCHOR='-A ufw-before-output -o lo -j ACCEPT'

SERVER_IP=""
DRY_RUN=0
REMOVE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --server-ip) [ $# -ge 2 ] || { echo "--server-ip needs an address" >&2; exit 2; }; SERVER_IP="$2"; shift 2 ;;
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
  awk -v b="$BEGIN" -v e="$END" -v a="$ANCHOR" -v ip="$SERVER_IP" -v uid="$COTURN_UID" -v ports="$RELAY_PORTS" -v sfu="$SFU_PORT" '
    $0 == a {
      print b
      print "-A ufw-before-output -p udp -m conntrack --ctdir ORIGINAL --ctorigdst " ip " --ctorigdstport " ports " -m owner --uid-owner " uid " -j ACCEPT"
      print "-A ufw-before-output -p udp -m conntrack --ctdir ORIGINAL --ctorigdst " ip " --ctorigdstport " sfu " -m owner --uid-owner " uid " -j ACCEPT"
      print "-A ufw-before-output -m conntrack --ctdir ORIGINAL --ctorigdst " ip " -m owner --uid-owner " uid " -j DROP"
      print e
    }
    { print }' "$WORK" >"$NEW"
  mv "$NEW" "$WORK"
fi

# The reserved ports: what is reserved now, without our range, plus our range (or without it).
CURRENT_RESERVED="$(sysctl -n "$SYSCTL_KEY" 2>/dev/null || true)"
OTHERS="$(printf '%s' "$CURRENT_RESERVED" | tr ',' '
' | grep -vxF -e "$RESERVED_PORTS" -e '' | paste -sd, - || true)"
# The kernel prints overlapping or adjacent reservations as one range, so a reservation that touches
# ours could not be told apart from it (and --remove would drop or keep it by accident): refuse.
TOUCHING="$(printf '%s' "$OTHERS" | tr ',' '
' | awk -F- -v lo=49500 -v hi=50499 '
  NF && $1 != "" { a = $1 + 0; b = (NF > 1 ? $2 : $1) + 0; if (a <= hi + 1 && b >= lo - 1) print }' | paste -sd, -)"
if [ -n "$TOUCHING" ]; then
  echo "Refusing: reserved ports $TOUCHING overlap or touch $RESERVED_PORTS; resolve them by hand first." >&2
  exit 1
fi
if [ "$REMOVE" -eq 1 ]; then
  WANT_RESERVED="$OTHERS"
elif [ -n "$OTHERS" ]; then
  WANT_RESERVED="$OTHERS,$RESERVED_PORTS"
else
  WANT_RESERVED="$RESERVED_PORTS"
fi

RULES_CHANGED=1
if cmp -s "$WORK" "$RULES"; then
  RULES_CHANGED=0
else
  # Validate before installing: a broken before.rules would stop ufw from loading.
  iptables-restore --test --noflush <"$WORK" || fail "iptables-restore rejected the new rules; $RULES is untouched"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  if [ "$RULES_CHANGED" -eq 1 ]; then
    echo "Dry run: the block that would be in $RULES:"
    awk -v b="$BEGIN" -v e="$END" '$0 == b { show = 1 } show { print } $0 == e { show = 0 }' "$WORK"
  else
    echo "Dry run: $RULES already has this rule."
  fi
  echo "Dry run: $SYSCTL_KEY is '$CURRENT_RESERVED' and would be '$WANT_RESERVED'."
  exit 0
fi

if [ "$RULES_CHANGED" -eq 1 ]; then
  # The first backup is the original: later runs (and --remove) never replace it.
  [ -e "$RULES.neoqlick-bak" ] || cp -p "$RULES" "$RULES.neoqlick-bak"
  cat "$WORK" >"$RULES"
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    ufw reload >/dev/null
    echo "ufw reloaded."
  else
    echo "ufw isn't active: the rule loads the next time ufw starts."
  fi
else
  echo "Nothing to change in $RULES: it already has this rule."
fi

# Reserve (or release) the relay range, now and at every boot.
if [ "$REMOVE" -eq 1 ]; then
  rm -f "$SYSCTL_FILE"
else
  printf '# Managed by /usr/local/sbin/neoqlick-turn-firewall: coturn'"'"'s relay range.
%s = %s
' "$SYSCTL_KEY" "$WANT_RESERVED" >"$SYSCTL_FILE"
  chmod 0644 "$SYSCTL_FILE"
fi
sysctl -w "$SYSCTL_KEY=$WANT_RESERVED" >/dev/null
echo "$SYSCTL_KEY = $(sysctl -n "$SYSCTL_KEY")"

if [ "$REMOVE" -eq 1 ]; then
  echo "Removed."
else
  echo "Installed: coturn (uid $COTURN_UID) may send to $SERVER_IP (original destination) only on udp $RELAY_PORTS and $SFU_PORT."
fi
