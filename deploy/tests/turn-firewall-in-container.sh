#!/bin/sh
# Proves deploy/turn-firewall.sh against real ufw and real iptables, inside a PRIVILEGED throwaway
# Ubuntu container (it never touches the machine that runs it):
#
#   docker run --rm --privileged -v "$PWD/deploy:/deploy:ro" ubuntu:24.04 sh /deploy/tests/turn-firewall-in-container.sh
#
# (.github/workflows/coturn-checks.yml runs exactly that.) What it shows:
#   * uid 62500 can send to a process listening in the relay range on the server's own address;
#   * uid 62500 can NOT send to another UDP service on that address;
#   * uid 62500 can NOT send to a Docker-style published port: nat OUTPUT DNATs it to a container
#     address on another interface (a veth pair into a network namespace), as Docker does, before the
#     filter OUTPUT chain sees it (and it CAN before the rule is installed: the control);
#   * coturn's replies to a client's packets (same conntrack entry, reply direction) still flow;
#   * other uids are unaffected; the first backup is never overwritten; --remove undoes the rule and
#     the port reservation; reserved ports that were already there survive.
set -eu

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq ufw iptables iproute2 python3 util-linux kmod >/dev/null

SCRIPT=/usr/local/sbin/neoqlick-turn-firewall
install -o root -g root -m 0755 /deploy/turn-firewall.sh "$SCRIPT"

IP="$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
echo "server address: $IP"
PASS=0
check() { # check "description" command...
  desc="$1"; shift
  if "$@"; then PASS=$((PASS + 1)); echo "ok   - $desc"; else echo "FAIL - $desc"; exit 1; fi
}
not() { ! "$@"; }

cat >/tmp/udp.py <<'PY'
import socket, sys, time
mode = sys.argv[1]
if mode == "recv":  # recv BINDIP PORT OUTFILE [reply]
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind((sys.argv[2], int(sys.argv[3])))
    s.settimeout(6)
    try:
        data, addr = s.recvfrom(100)
    except socket.timeout:
        sys.exit(0)
    open(sys.argv[4], "w").write("got\n")
    if len(sys.argv) > 5:
        s.sendto(b"reply", addr)
elif mode == "send":  # send IP PORT
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.sendto(b"hello", (sys.argv[2], int(sys.argv[3])))
elif mode == "ask":  # ask IP PORT OUTFILE: send, wait for the reply
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(3)
    s.sendto(b"hello", (sys.argv[2], int(sys.argv[3])))
    try:
        s.recvfrom(100)
        open(sys.argv[4], "w").write("reply\n")
    except socket.timeout:
        pass
PY

# A "container": a network namespace behind a veth pair, with its own address (172.30.0.5).
ip netns add c1
ip link add veth0 type veth peer name veth1
ip link set veth1 netns c1
ip addr add 172.30.0.1/24 dev veth0
ip link set veth0 up
ip netns exec c1 ip addr add 172.30.0.5/24 dev veth1
ip netns exec c1 ip link set veth1 up
ip netns exec c1 ip link set lo up
ip netns exec c1 ip route add default via 172.30.0.1
sysctl -qw net.ipv4.conf.all.rp_filter=0 net.ipv4.conf.veth0.rp_filter=0

# Docker's own shape: OUTPUT sends local destinations to a chain that DNATs the published port.
iptables -t nat -N DOCKERLIKE
iptables -t nat -A OUTPUT -m addrtype --dst-type LOCAL -j DOCKERLIKE
iptables -t nat -A DOCKERLIKE -p udp --dport 9999 -j DNAT --to-destination 172.30.0.5:9998
# The SFU's published media port, mapped the way Docker maps it (same port in the container).
iptables -t nat -A DOCKERLIKE -p udp --dport 7896 -j DNAT --to-destination 172.30.0.5:7896

# What production has: ufw active, 3479 and the relay range open.
ufw --force reset >/dev/null
ufw --force enable >/dev/null
ufw allow 3479/udp >/dev/null
ufw allow 49500:50499/udp >/dev/null
ufw status | grep -q '^Status: active'

cp -p /etc/ufw/before.rules /tmp/before.rules.original
sysctl -w net.ipv4.ip_local_reserved_ports=22,8080 >/dev/null

as_uid() { uid="$1"; shift; setpriv --reuid="$uid" --regid="$uid" --clear-groups "$@"; }

# reaches UID IP PORT [NETNS LISTENPORT]: does a datagram from process uid UID arrive? (With a
# namespace the listener is inside it, on LISTENPORT: where the DNAT sends the packet.)
reaches() {
  uid="$1"; ip_="$2"; port="$3"; ns="${4:-}"; lport="${5:-$port}"
  out="/tmp/got-$uid-$port"; rm -f "$out"
  if [ -n "$ns" ]; then
    ip netns exec "$ns" python3 /tmp/udp.py recv 0.0.0.0 "$lport" "$out" &
  else
    python3 /tmp/udp.py recv "$ip_" "$port" "$out" &
  fi
  pid=$!
  sleep 0.5
  as_uid "$uid" python3 /tmp/udp.py send "$ip_" "$port"
  sleep 1
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  [ -f "$out" ]
}

echo "--- before the rule"
check "control: uid 62500 reaches a host service on the own address" reaches 62500 "$IP" 7900
check "control: uid 62500 reaches the DNAT'd published port (the bypass the rule must close)" reaches 62500 "$IP" 9999 c1 9998

echo "--- dry run changes nothing"
"$SCRIPT" --dry-run --server-ip "$IP" | grep -q 'ctorigdst'
check "dry run leaves before.rules alone" cmp /etc/ufw/before.rules /tmp/before.rules.original
check "dry run leaves the reservation alone" test "$(sysctl -n net.ipv4.ip_local_reserved_ports)" = "22,8080"
check "dry run writes no sysctl file" not test -e /etc/sysctl.d/60-neoqlick-coturn.conf

echo "--- install"
"$SCRIPT" --server-ip "$IP"
cat /etc/ufw/before.rules | sed -n '/BEGIN neoqlick/,/END neoqlick/p'
iptables -S ufw-before-output | grep -c 'uid-owner 62500' | grep -qx 3
check "the backup is the original file" cmp /etc/ufw/before.rules.neoqlick-bak /tmp/before.rules.original
check "reserved ports keep the earlier ones and add the relay range" \
  test "$(sysctl -n net.ipv4.ip_local_reserved_ports)" = "22,8080,49500-50499"
check "the reservation is persisted" grep -q '^net.ipv4.ip_local_reserved_ports = 22,8080,49500-50499$' /etc/sysctl.d/60-neoqlick-coturn.conf

check "uid 62500 reaches a listener in the relay range on the own address" reaches 62500 "$IP" 49600
check "uid 62500 reaches the SFU's port (7896/udp) through Docker's port mapping (DNAT to a container)" reaches 62500 "$IP" 7896 c1 7896
check "uid 62500 can NOT reach another UDP service on the own address" not reaches 62500 "$IP" 7900
check "uid 62500 can NOT reach a Docker-style published port (DNAT)" not reaches 62500 "$IP" 9999 c1 9998
check "root is unaffected (host service)" reaches 0 "$IP" 7900
check "root is unaffected (DNAT'd port)" reaches 0 "$IP" 9999 c1 9998
check "uid 1000 is unaffected (host service)" reaches 1000 "$IP" 7900
check "uid 1000 is unaffected (DNAT'd port)" reaches 1000 "$IP" 9999 c1 9998

# TCP to the own address (ssh, a database): the DROP has no protocol, so it covers TCP too.
python3 -c 'import socket,sys; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((sys.argv[1], 2222)); s.listen(8)
while True: s.accept()[0].close()' "$IP" &
TCP_PID=$!
sleep 0.5
tcp_reaches() { as_uid "$1" python3 -c 'import socket,sys; socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=2).close()' "$2" "$3"; }
check "uid 62500 can NOT open TCP to the own address" not tcp_reaches 62500 "$IP" 2222
check "uid 1000 still opens TCP to the own address" tcp_reaches 1000 "$IP" 2222
kill "$TCP_PID" 2>/dev/null || true

# coturn's own traffic to a client: an inbound request, answered by uid 62500 from the server's address.
rm -f /tmp/reply-got /tmp/reply-seen
as_uid 62500 python3 /tmp/udp.py recv "$IP" 3479 /tmp/reply-seen reply &
RPID=$!
sleep 0.5
ip netns exec c1 python3 /tmp/udp.py ask "$IP" 3479 /tmp/reply-got
wait "$RPID" 2>/dev/null || true
check "the server saw the client's request" test -f /tmp/reply-seen
check "uid 62500's reply to a client still flows (reply direction is not matched)" test -f /tmp/reply-got

echo "--- run again"
"$SCRIPT" --server-ip "$IP" | grep -q 'Nothing to change'
check "a second run keeps one block" test "$(grep -c 'BEGIN neoqlick-turn-firewall' /etc/ufw/before.rules)" = 1
check "a second run keeps the first backup" cmp /etc/ufw/before.rules.neoqlick-bak /tmp/before.rules.original
check "a second run keeps the reservation" test "$(sysctl -n net.ipv4.ip_local_reserved_ports)" = "22,8080,49500-50499"

echo "--- remove"
"$SCRIPT" --remove
check "before.rules is back to the original" cmp /etc/ufw/before.rules /tmp/before.rules.original
check "the backup is still the original" cmp /etc/ufw/before.rules.neoqlick-bak /tmp/before.rules.original
check "the reservation is back to what it was" test "$(sysctl -n net.ipv4.ip_local_reserved_ports)" = "22,8080"
check "the sysctl file is gone" not test -e /etc/sysctl.d/60-neoqlick-coturn.conf
check "uid 62500 reaches the host service again" reaches 62500 "$IP" 7900

echo "--- bad input"
sysctl -qw net.ipv4.ip_local_reserved_ports=22,8080,50500
check "a reservation that touches the relay range is refused" not "$SCRIPT" --server-ip "$IP"
check "the refusal changed nothing" test "$(sysctl -n net.ipv4.ip_local_reserved_ports)" = "22,8080,50500"
sysctl -qw net.ipv4.ip_local_reserved_ports=22,8080
check "a foreign address is refused" not "$SCRIPT" --server-ip 203.0.113.9
check "no address is refused" not "$SCRIPT"
check "before.rules unchanged after refusals" cmp /etc/ufw/before.rules /tmp/before.rules.original

echo "all $PASS checks passed"
