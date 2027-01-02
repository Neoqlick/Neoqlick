# Deploying Neoqlick

Production runs on the OVH VPS under `/srv/neoqlick` with Docker Compose (project `neoqlick-prod`).
Neoqlick shares nothing with any other project on that server: its
own user, database, volumes, secrets, coturn and Umami, and no script here reads another project's
files, containers or credentials. The host's Nginx terminates TLS (Let's Encrypt) and proxies to
containers that only listen on `127.0.0.1`.

| Public host | Proxies to | Container |
|---|---|---|
| `neoqlick.com` (`www.` redirects to it), `account.`, `admin.`, `cruising.`, `swipe.`, `videochat.neoqlick.com` | `127.0.0.1:3030` | `web` (Next.js) |
| `api.neoqlick.com` (only the API), and `/ws` of the three apps (`/v1/<app>/ws`) | `127.0.0.1:4030` | `api` (NestJS) |
| `stats.neoqlick.com` | `127.0.0.1:3040` | `umami` (own database: `umami-db`) |
| `rtc.neoqlick.com` (only `/rtc`, `/rtc/validate` and `/rtc/v1`) | `127.0.0.1:7885` | `livekit` (the SFU of Swipe's Live; its media is on 7896/udp and 7895/tcp, not behind Nginx) |

PostgreSQL (`db`, `umami-db`) is reachable only inside the Compose network. Volumes:
`neoqlick-prod_db-data`, `_uploads-data` (profile photos), `_swipe-data`, `_cruising-data` (private
media), `_safety-data` (verification photos and the files set apart; outside the backups on purpose,
"Safety volume" below), `_umami-db-data`. `coturn` (video chat's TURN) uses the host network.

**Ports.** Loopback: 3030, 4030, 3040 (free when chosen; the VPS also uses 3000, 3001, 3010, 3011,
3020, 3900, 3902, 4010, 4011, 5432, 7880-7894 except our 7885 and 7889, 8026, 8082-8084 and others: `ss -ltnp`). LiveKit: loopback 7885 (signalling) and 7889 (Prometheus), and on the server's address 7896/udp and 7895/tcp (7881, 7891, 7893 TCP and 7882, 7892, 7894 UDP are other projects'). coturn:
3479/tcp+udp (STUN/TURN; its unused alternate port is 3481), 5349/tcp (TURNS; alternate 5351, unused) and the relay range 49500-50499/udp. Never
touch `/srv/domfeliu` or `/srv/circlesfera*`, nor any other project's folders.

| File | What |
|---|---|
| `docker-compose.prod.yml` | The stack: `db`, `backup`, `api`, `web`, `coturn`, `livekit`, `livekit-redis`, `umami-db`, `umami` |
| `deploy/livekit/` | `livekit.yaml.template` (the SFU's configuration, rendered by `render.sh` into `LIVEKIT_CONFIG` on every release) |
| `deploy/rtc-site.sh` | The `rtc.neoqlick.com` Nginx site and certificate: installed by root as `/usr/local/sbin/neoqlick-rtc-site` ("rtc.neoqlick.com" below). `deploy/nginx/rtc.neoqlick.com.conf.template` is its reviewed copy (CI compares them) |
| `deploy/coturn/turnserver.conf` | coturn's options (mounted read-only; CI starts the pinned image with this same file). Secrets and addresses stay as arguments in the Compose file |
| `deploy/turn-firewall.sh` | The OUTPUT rule and the relay-port reservation for coturn: installed by root as `/usr/local/sbin/neoqlick-turn-firewall` ("coturn firewall" below) |
| `deploy/turn-cert.sh` | The TURNS certificate for `turn.neoqlick.com` (Nginx port 80 site, certbot, renewal hook for coturn): installed by root as `/usr/local/sbin/neoqlick-turn-cert` ("TURNS certificate" below) |
| `deploy/.env.example` | Every setting, documented |
| `deploy/setup-server.sh` | Once, by the owner (sudo): user, clone, `.env` with new secrets, deploy key, firewall for coturn, Nginx's log folder and its rotation |
| `deploy/rotate-secrets.sh` | One-off (sudo) for the server set up before the split: new secrets in the existing `.env` |
| `deploy/switch-to-neoqlick.sh` | One-off (sudo): routes the hosts to this stack (`--dry-run`, `--rollback`) |
| `deploy/setup-nginx.sh` | Nginx sites + certificates for hosts that don't exist yet, on a fresh server |
| `deploy/deploy.sh`, `deploy/ci-deploy.sh` | A release; the entry point of GitHub Actions |
| `deploy/nginx/*.template`, `deploy/nginx/*.inc`, `deploy/nginx-lib.sh` | The sites, the Cruising upload, Swipe upload and Swipe Flash route blocks they include, and the code that renders them |

## A. This server today (already set up, not routed): owner steps in order

The stack runs under `/srv/neoqlick` with the old `.env` and no host is routed to it. To bring it to
this release, in this order. **Do steps 2 and 3 before merging the pull request: a merge deploys by
itself and the new release needs the new settings.**

1. **DNS.** In the OVH manager (Web Cloud > Domains > neoqlick.com > DNS zone) add an `A` record
   `admin` -> `54.37.159.171`. Neoqlick has no OVH API keys, so nobody else can do it. Check later with
   `dig +short admin.neoqlick.com`.
2. **New secrets.** From the pull request's branch, on your machine:

   ```bash
   scp deploy/rotate-secrets.sh deploy/setup-server.sh easyfeliu@54.37.159.171:/tmp/
   ssh easyfeliu@54.37.159.171
   sudo sh /tmp/rotate-secrets.sh --dry-run     # names only; changes nothing
   sudo sh /tmp/rotate-secrets.sh               # keeps a copy as /srv/neoqlick/.env.bak-rotate-<time>
   ```

   It regenerates `JWT_ACCESS_SECRET`, `ADULT_BAN_HASH_KEY` and `TURN_SECRET`, adds Umami's settings
   and the new `TURN_URLS`, and removes `UMAMI_WEBSITE_ID` (it belonged to another Umami). The mailbox,
   push keys and Turnstile pair already in that `.env` are Neoqlick's and are kept. It reads and writes
   only `/srv/neoqlick/.env`.
3. **Firewall.** Still on the server (`setup-server.sh` is safe to run again; it only adds what's missing, which includes any variable missing from `.env`, added with its default, any missing ufw rule and the Nginx log folder; `--dry-run` lists them):

   ```bash
   sudo sh /tmp/setup-server.sh --dry-run
   sudo sh /tmp/setup-server.sh
   ```

   Its last step opens the three rules below with ufw when ufw is active, otherwise it only prints them.
4. **Merge the pull request.** Once CI passes, the Deploy workflow releases it (or Actions > Deploy >
   Run workflow). Check as `nqadmin`:

   ```bash
   sudo -iu nqadmin
   cd /srv/neoqlick
   docker compose -f docker-compose.prod.yml ps          # db api web backup umami-db umami healthy, coturn running
   curl -sS http://127.0.0.1:4030/v1/health
   curl -sS http://127.0.0.1:3040/api/heartbeat
   ss -lun | grep -E ':3479 '                             # coturn
   ```

5. **Route the hosts** (as a user with sudo, from `/srv/neoqlick`):

   ```bash
   sudo ./deploy/switch-to-neoqlick.sh --dry-run          # what it would replace; changes nothing
   sudo ./deploy/switch-to-neoqlick.sh --wait             # type SWITCH when asked; waits for admin's DNS
   ```

   See "Switching the hosts" below. Rollback: `sudo ./deploy/switch-to-neoqlick.sh --rollback`.
6. **Create the administrator** and sign in at https://admin.neoqlick.com (turn on two-step verification):

   ```bash
   cd /srv/neoqlick
   docker compose -f docker-compose.prod.yml exec \
     -e SEED_ADMIN_EMAIL=you@neoqlick.com -e SEED_ADMIN_NAME='Your Name' \
     -e SEED_ADMIN_PASSWORD='at-least-12-characters' api npx prisma db seed
   ```

   Then register your own player account on https://neoqlick.com (the database starts empty).
7. **Umami** (below), then a video call from two devices on different networks (one on mobile data
   checks TURN).
8. When everything works, delete `/srv/neoqlick/.env.bak-rotate-*` (it holds the old secrets).

## B. A new server

On your machine, make the key GitHub Actions will deploy with, and put its private half in GitHub:

```bash
ssh-keygen -t ed25519 -N '' -C github-actions-deploy@neoqlick -f ~/nq_deploy
gh secret set DEPLOY_SSH_KEY   --repo Neoqlick/Neoqlick < ~/nq_deploy
gh secret set DEPLOY_TARGET    --repo Neoqlick/Neoqlick --body 'nqadmin@<server ip>'
ssh-keyscan -t ed25519,ecdsa,rsa <server ip> | gh secret set DEPLOY_KNOWN_HOSTS --repo Neoqlick/Neoqlick
```

Optional secrets (a release writes them to `.env`; empty ones are ignored): `TURNSTILE_SITE_KEY`,
`TURNSTILE_SECRET_KEY`.

The repository is private, so there is no checkout yet: copy the script and the public key to the
server and run it with sudo.

```bash
scp deploy/setup-server.sh ~/nq_deploy.pub <user>@<server ip>:/tmp/
ssh <user>@<server ip>
sudo sh /tmp/setup-server.sh --dry-run                                  # what it would do
sudo sh /tmp/setup-server.sh --deploy-pubkey-file /tmp/nq_deploy.pub
```

It creates `nqadmin` (docker group, no sudo) and `/srv/neoqlick`, and makes an SSH key for reading the
private repository. **The first run stops there** (exit 3) and prints that key's PUBLIC half: add it at
https://github.com/Neoqlick/Neoqlick/settings/keys as a deploy key **without** write access, then run
the same command again. The second run clones `main`, writes `/srv/neoqlick/.env` (mode 600, owned by
`nqadmin`) with **new random secrets**, pins the deploy key to `deploy/ci-deploy.sh` and opens the
coturn ports in ufw. It reads no other project's files. It lists what only you can fill in by hand
(`SMTP_PASSWORD`, push keys, Turnstile, the legal operator). Safe to run again: a variable already in
`.env` is kept.

Then add the DNS `A` records of every host (`@`, `www`, `account`, `api`, `admin`, `cruising`, `swipe`,
`videochat`, `stats`) in the OVH manager, deploy (below) and publish the hosts with
`sudo ./deploy/setup-nginx.sh --wait` (sites and certificates for what doesn't exist yet).

## First deploy (not routed)

```bash
sudo -iu nqadmin
cd /srv/neoqlick && ./deploy/deploy.sh      # builds, starts, applies the migrations, waits until healthy
curl -sS -H 'Host: neoqlick.com' http://127.0.0.1:3030/en | head -c 200
curl -sS http://127.0.0.1:4030/v1/health
```

Or merge to `main` once the repository's secrets exist: `.github/workflows/deploy.yml` releases when
the Backend and Frontend runs of that commit pass. A change that touches only `deploy/` or docs
triggers no CI: run Actions > Deploy > Run workflow.

## Firewall

coturn needs these open to the internet (OVH's network firewall too, if it is on: Network > Edge
Network Firewall):

| Port | Protocol | What |
|---|---|---|
| 3479 | TCP and UDP | TURN (STUN needs credentials: `secure-stun`) |
| 5349 | TCP | TURNS (TLS) at `turn.neoqlick.com` |
| 49500-50499 | UDP | TURN relay range (1000 ports; it was 49500-49740) |
| 7895 | TCP | The SFU's media over TCP (`livekit`, on the server's address) |
| 7896 | UDP | The SFU's media, one muxed port (`livekit`, on the server's address) |

**ufw does not filter 7895 and 7896.** `livekit` publishes them through Docker (`ports:`), whose iptables rules are evaluated before ufw's, so a published port is open to everybody whatever `ufw status` says (the same holds for every published port of every project on this server, the loopback ones excepted). Nothing in this repository claims otherwise: the rules above are ufw's only for coturn (host network). What can restrict 7895 and 7896 is OVH's Edge firewall; they must stay open to the internet for the SFU to work, and they carry nothing but LiveKit's authenticated media.

With ufw: `sudo ufw allow 3479/tcp && sudo ufw allow 3479/udp && sudo ufw allow 5349/tcp && sudo ufw allow 49500:50499/udp`
(`setup-server.sh` does exactly this when ufw is active, and drops the old 49500:49740 rule). These
ports don't overlap with any other project's: check first with `ss -lunp | grep -E ':(49[5-9][0-9]{2}|50[0-4][0-9]{2}) '`
(it must print nothing that isn't coturn).

### coturn firewall: the OUTPUT rule and the reserved ports

coturn shares the VPS's public IPv4 with every other service on the server. A relay may send to its
own address (relay-to-relay media needs it, so `allowed-peer-ip` is the server's IPv4), which would also
let a TURN client send UDP to any port on that address. Two paths exist, and `deploy/turn-firewall.sh`
closes both with rules in a marked block of `/etc/ufw/before.rules`, ahead of ufw's `-o lo -j ACCEPT`:

- a process listening on the host: the packet leaves through `lo`, which ufw accepts;
- a port Docker publishes: for host-originated traffic the nat OUTPUT chain (Docker's DNAT) runs before
  the filter OUTPUT chain, so the packet already has a container's 172.x address and leaves on a bridge,
  not on `lo`. An `-o lo` or "destination = server IP" rule never sees it.

So the rules match the ORIGINAL destination that conntrack remembers, in the original direction only
(coturn's replies to a client's packets have the same original destination and must keep flowing):

```
sent by uid 62500 (coturn's `user:` in the Compose file), original destination = <server IPv4>:
  udp port 49500-50499  -> ACCEPT      (the relay range)
  udp port 7896         -> ACCEPT      (the SFU's media port: a viewer behind TURN reaches LiveKit through its relay)
  anything else         -> DROP
```

Only coturn's uid matches, so no other project's process is touched. The same run reserves the relay
range (`net.ipv4.ip_local_reserved_ports`, added to what is already reserved, persisted in
`/etc/sysctl.d/60-neoqlick-coturn.conf`), so no other program is handed one of coturn's ports as an
ephemeral source port. `deploy/tests/turn-firewall-in-container.sh` proves all of it against real ufw in
a throwaway privileged container (CI runs it): uid 62500 reaches a listener in the relay range, cannot
reach another service on the address nor a Docker-style DNAT'd port, replies still flow, other uids are
unaffected, and `--remove` undoes everything.

It runs as **root from a root-owned copy**: `/srv/neoqlick` is writable by `nqadmin`, and root never
runs a file that a project user can edit. **The main session (the team) performs these steps** over
`ssh neoqlick` as `easyfeliu`; `/etc/sudoers.d/neoqlick-ops` allows only the three `sudo` forms below.
`<head-sha>` is the pull request's head commit and `<reviewed-sha256>` is the sha256 of
`deploy/turn-firewall.sh` that the reviewer approved at that commit; install nothing else.

```bash
# 1. Get the reviewed blob (not the merge commit, not a checkout of /srv/neoqlick). Either from a clone
#    that has the commit, with replace refs ignored ...
rm -f /tmp/neoqlick-turn-firewall && (umask 077 && git --no-replace-objects cat-file blob <head-sha>:deploy/turn-firewall.sh > /tmp/neoqlick-turn-firewall)
#    ... or from GitHub at that exact commit:
#    (umask 077 && curl -fsSL https://raw.githubusercontent.com/Neoqlick/Neoqlick/<head-sha>/deploy/turn-firewall.sh -o /tmp/neoqlick-turn-firewall)

# 2. Compare, then install in the same breath (the file is easyfeliu's, mode 0600, in sticky /tmp)
#    One chained command: nothing is installed unless the hash and the file's owner and mode match.
echo "<reviewed-sha256>  /tmp/neoqlick-turn-firewall" | sha256sum -c -   && [ "$(stat -c '%U %a' /tmp/neoqlick-turn-firewall)" = "easyfeliu 600" ]   && sudo /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-turn-firewall /usr/local/sbin/neoqlick-turn-firewall

# 3. Dry run (prints the block and the reservation it would make), then for real
sudo /usr/local/sbin/neoqlick-turn-firewall --dry-run --server-ip <SITES_SERVER_IP>
sudo /usr/local/sbin/neoqlick-turn-firewall --server-ip <SITES_SERVER_IP>
```

`<SITES_SERVER_IP>` is the value in `/srv/neoqlick/.env`. The script validates the new `before.rules`
with `iptables-restore --test` before replacing it, keeps the FIRST version as
`before.rules.neoqlick-bak` (later runs and `--remove` never overwrite it), reloads ufw and is safe to
run again. `sudo /usr/local/sbin/neoqlick-turn-firewall --remove` takes the block and the reservation
out. Check afterwards: `--dry-run --server-ip <ip>` again says the rule is already there, and
`sysctl net.ipv4.ip_local_reserved_ports` ends with `49500-50499`. The rule for the SFU's 7896/udp is in this file since the SFU release: installing the new reviewed copy
the same way (steps 1 to 3 above, with the new sha256) is part of "Release order for the SFU". A server rebuilt with `setup-server.sh`
must repeat this step. One caveat: the sysctl file persists the full list as it was at install time
(`22,8080,49500-50499`), because a later file would otherwise replace what other projects reserved.

### TURN_USER_KEY (before the first deploy of this change)

The API signs opaque TURN usernames with `TURN_USER_KEY` and Compose refuses to start without it
(`required variable TURN_USER_KEY is missing`; `deploy.sh` stops earlier and says so), so the key must be
in `/srv/neoqlick/.env` **before** the release. `.env` belongs to `nqadmin`, so the main session appends it once; it never prints the value and keeps an existing one:

```bash
sudo -u nqadmin sh -c 'cd /srv/neoqlick && if ! grep -q "^TURN_USER_KEY=" .env; then
  [ -z "$(tail -c1 .env)" ] || echo >> .env
  printf "TURN_USER_KEY=%s\n" "$(openssl rand -hex 32)" >> .env
fi; grep -c "^TURN_USER_KEY=." .env'
```

It must print `1`. A new server gets the key from `setup-server.sh`; `rotate-secrets.sh` adds it when
missing. Rotating it only changes the usernames from the next ticket on. If the server has a global IPv6
address (`ip -6 addr show scope global`), add `SITES_SERVER_IPV6=<address>` to `.env` too: coturn denies it as a peer.

### SFU_IDENTITY_KEY (before the first deploy of the shared SFU module)

The API derives the stable, opaque identity of a person in an SFU room with `SFU_IDENTITY_KEY` (a secret of its own,
at least 32 characters) and Compose refuses to start without it (`deploy.sh` stops earlier and says so), so the key
must be in `/srv/neoqlick/.env` **before** the release. Nothing uses it yet when it ships, but the API refuses to boot
in production without it. `.env` belongs to `nqadmin`, so the main session appends it once; it never prints the value
and keeps an existing one:

```bash
sudo -u nqadmin sh -c 'cd /srv/neoqlick && if ! grep -q "^SFU_IDENTITY_KEY=" .env; then
  [ -z "$(tail -c1 .env)" ] || echo >> .env
  printf "SFU_IDENTITY_KEY=%s\n" "$(openssl rand -hex 32)" >> .env
fi; grep -c "^SFU_IDENTITY_KEY=." .env'
```

It must print `1`. A new server gets the key from `setup-server.sh`. On an existing server use the command above: `rotate-secrets.sh` only
adds it to a `.env` that has not been rotated yet (it exits once its marker is there) and never replaces one. The identity is recomputed for every token, so changing it changes the identity of anyone who
rejoins a running room: it is never rotated while calls or Lives run.

### TURNS certificate: `turn.neoqlick.com` on 5349

coturn serves TLS (TURNS) on 5349 at `turn.neoqlick.com` (DNS `A` record to the server's IPv4, already
there), with a Let's Encrypt certificate that only root may request and renew. All the root work is ONE
script, `deploy/turn-cert.sh`, installed as `/usr/local/sbin/neoqlick-turn-cert` the same way as the
firewall script (a root-owned copy, never run from `/srv/neoqlick`):

- `--install [--dry-run]`: writes a port-80-only Nginx site `turn.neoqlick.com.conf` (the ACME challenge
  from `/var/www/neoqlick-acme`, root-owned 0755; everything else 404; no 443 server), runs `nginx -t`
  and reloads (the file is rolled back when the test fails, and an existing file that this script did not
  write is never touched), then `certbot certonly --webroot -w /var/www/neoqlick-acme -d turn.neoqlick.com
  --non-interactive --agree-tos -m hello@neoqlick.com --deploy-hook "/usr/local/sbin/neoqlick-turn-cert --hook"`.
  The hook is stored only in that certificate's renewal file (`/etc/letsencrypt/renewal/turn.neoqlick.com.conf`),
  so it never runs for another project's certificates. `--dry-run` is certbot's own `--dry-run` against
  Let's Encrypt staging: it writes the site (the challenge needs it) but keeps no certificate and places
  nothing. Last, it runs the hook once to place the first certificate.
- `--hook` (certbot runs it as root after a renewal): exits 0 unless `$RENEWED_DOMAINS` has
  `turn.neoqlick.com`; checks that the key belongs to the certificate; copies `fullchain.pem` and
  `privkey.pem` to `/etc/neoqlick/turn-certs/` (root-owned and outside `/srv/neoqlick`, see below; owner
  `root:62500`, the directory 0750, `privkey.pem` 0640, `fullchain.pem` 0644), each through a temp file in the same folder and a rename;
  `docker kill --signal=SIGUSR2 Neoqlick-Coturn`; after 5 s compares the serial coturn serves on
  5349 with the file and, when they differ, `docker restart Neoqlick-Coturn`. It logs to syslog
  (`journalctl -t neoqlick-turn-cert`) and stdout. While coturn's container has no `/certs` mount yet (the first
  `--install`, before the release) nothing is sent to coturn: it reads the files when it starts.
- `--remove [--purge]`: takes the site and the hook reference out; the certificate stays unless
  `--purge` (then the lineage and the copies in `/etc/neoqlick/turn-certs` go too, and coturn's TLS stops working).

It touches only `turn.neoqlick.com.conf` in Nginx's `sites-available` and `sites-enabled`,
`/var/www/neoqlick-acme`, the certificate "turn.neoqlick.com", `/etc/neoqlick/turn-certs` and coturn's own
container.

**Why the copies are not under `/srv/neoqlick`:** root writes them, and `nqadmin` owns `/srv/neoqlick`: it
could replace a folder there with a symlink, and root's `install`, `chown`, `chmod`, `mv` and `rm` would then
hit `/etc` or another project's certificates. `/etc/neoqlick` (root:root 0755, made when missing) and
`/etc/neoqlick/turn-certs` (root:62500 0750) are root's alone. The script refuses, and changes nothing,
when either is a symlink, isn't a directory, isn't owned by root or is writable by group or others (`--hook`,
`--install` and `--remove --purge` all check first). coturn (uid 62500) reads the key through the group;
`docker-compose.prod.yml` mounts the folder read-only at `/certs`.

`deploy.sh` refuses to release while `fullchain.pem` or `privkey.pem` is missing or unreadable for uid 62500
(coturn would restart in a loop) and names the install command. nqadmin can't read the folder, so
`deploy/check-turn-certs.sh` reads it from a throwaway container of coturn's own image run as
`--user 62500:62500` (the image's default user is `nobody`, which couldn't). CI runs that same script
against a folder with the production owner and modes.

A certificate for `turn.neoqlick.com` that already exists and isn't due for renewal is kept by certbot as it
is, and the `--deploy-hook` of the new command may not be stored in its renewal file. `--install` notices
(`renew_hook` missing) and renews it once with `--force-renewal`, one more issuance, so the hook is written;
nothing else is needed. Each `--remove --purge` followed by `--install` costs one issuance, and Let's
Encrypt allows 5 duplicate certificates per week: don't repeat it in a loop. If you ever have to do it by hand, only through the script: `sudo
/usr/local/sbin/neoqlick-turn-cert --install` again (the check at its end fails loudly if the hook is
still missing). A site entry `sites-enabled/turn.neoqlick.com.conf` that is a link to somewhere else makes
`--install` stop: it is not this script's to replace.

`<head-sha>` is the pull request's head commit and `<reviewed-sha256>` the sha256 of `deploy/turn-cert.sh`
that the reviewer approved at that commit.

```bash
# 1. The reviewed blob (a clone with the commit, replace refs ignored; or GitHub at that exact commit)
rm -f /tmp/neoqlick-turn-cert && (umask 077 && git --no-replace-objects cat-file blob <head-sha>:deploy/turn-cert.sh > /tmp/neoqlick-turn-cert)
#    (umask 077 && curl -fsSL https://raw.githubusercontent.com/Neoqlick/Neoqlick/<head-sha>/deploy/turn-cert.sh -o /tmp/neoqlick-turn-cert)

# 2. Compare and install in one chained command
echo "<reviewed-sha256>  /tmp/neoqlick-turn-cert" | sha256sum -c -   && [ "$(stat -c '%U %a' /tmp/neoqlick-turn-cert)" = "easyfeliu 600" ]   && sudo /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-turn-cert /usr/local/sbin/neoqlick-turn-cert

# 3. Dry run against Let's Encrypt staging, then for real
sudo /usr/local/sbin/neoqlick-turn-cert --install --dry-run
sudo /usr/local/sbin/neoqlick-turn-cert --install
```

Check afterwards: `sudo ls -ld /etc/neoqlick /etc/neoqlick/turn-certs` (root:root 755, root:62500 750) and
`sudo ls -l /etc/neoqlick/turn-certs` (root:62500, `fullchain.pem` 644, `privkey.pem` 640),
`sudo grep renew_hook /etc/letsencrypt/renewal/turn.neoqlick.com.conf` (the hook, only there),
`sudo certbot renew --cert-name turn.neoqlick.com --dry-run` (the renewal path) and
`curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: turn.neoqlick.com' http://127.0.0.1/` prints `404`.
Changing the script later means installing the new reviewed copy the same way.

### Release order for TURNS (5349, `secure-stun`, the new `TURN_URLS`)

The order, stated once: **certificate, then a transitional `TURN_URLS`, then merge, then the final
`TURN_URLS`.** Before the merge a `turns:` entry only points at a port nobody listens on yet: that connection is
refused at once and ICE uses the other entries. The transitional list keeps `turn:` over TCP 3479 next to the
new `turns:`, so people on networks that block UDP keep a relay path until 5349 really answers; once it does,
the TCP entry goes. No moment hands out a list without a working path for them. (`stun:` entries never reach
browsers: the API drops them, so `secure-stun` changes nothing for clients.) The main session does it all
(`ssh neoqlick`, as `easyfeliu`).

1. **Read-only checks.** Nothing else listens on 5349 or 5351: `ss -ltnH 'sport = :5349 or sport = :5351'`
   prints nothing. `getent hosts turn.neoqlick.com` is the server's IPv4 (and has no AAAA, or one that is this server's).
2. **Firewall:** `sudo ufw allow 5349/tcp`, then `sudo ufw status | grep 5349`. If OVH's Edge firewall is on,
   allow TCP 5349 there too. (`setup-server.sh` does this for a new server.)
3. **Install the certificate script** and run it: the three commands above (fetch and verify, `--dry-run`,
   for real). coturn still runs the old configuration (`no-tls`), so nothing changes for calls yet.
4. **Transitional `TURN_URLS`** (no `stun:` entry; the `turn:` UDP and TCP entries kept; `turns:` added;
   `.env` is nqadmin's) and recreate the API:

   ```bash
   sudo -u nqadmin sh -c 'cd /srv/neoqlick && cp -p .env .env.bak-turns &&
     grep -v "^TURN_URLS=" .env.bak-turns > .env.new &&
     printf "TURN_URLS=%s\n" "turn:turn.neoqlick.com:3479?transport=udp,turn:turn.neoqlick.com:3479?transport=tcp,turns:turn.neoqlick.com:5349?transport=tcp" >> .env.new &&
     chmod 600 .env.new && mv .env.new .env && grep "^TURN_URLS=" .env'
   sudo -u nqadmin sh -c 'cd /srv/neoqlick && docker compose -p neoqlick-prod -f docker-compose.prod.yml up -d --no-deps api'
   ```

   (`.env.bak-turns` holds the old file, mode 600; `sudo -u nqadmin rm /srv/neoqlick/.env.bak-turns` once verified.)
   The API's `iceServersFor` already accepts `turns:` and adds no `stun:` entry when there is none.
5. **Merge.** The deploy checks the certificate (as uid 62500) and recreates coturn from the new
   `turnserver.conf` (TLS on 5349, `secure-stun`, `/certs`); calls relayed at that moment reconnect.
6. **Verify:**
   - `ss -ltnH 'sport = :5349'` shows the listener on the server's IPv4;
     `docker logs Neoqlick-Coturn 2>&1 | grep -E ' ERROR |Bad configuration|unrecognized'` prints nothing;
   - `echo | openssl s_client -connect turn.neoqlick.com:5349 -servername turn.neoqlick.com 2>/dev/null | openssl x509 -noout -issuer -subject -dates`
     (Let's Encrypt, `CN=turn.neoqlick.com`);
   - a Videochat call still connects relayed, and its ticket lists `turn:` and `turns:` entries only;
   - `docker run --rm --network host --entrypoint turnutils_stunclient coturn/coturn:4.19.2-alpine -p 3479 <SITES_SERVER_IP>`
     answers `error 401` (an anonymous binding is refused);
   - `sudo certbot renew --cert-name turn.neoqlick.com --dry-run` succeeds.
7. **Final `TURN_URLS`**, once step 6 passes: the same commands as step 4 with
   `turn:turn.neoqlick.com:3479?transport=udp,turns:turn.neoqlick.com:5349?transport=tcp` (the TCP 3479 entry goes; TURNS covers networks without UDP).

Rollback: to turn TLS off, revert the pull request (coturn is recreated with the old file; the `turns:` URL
then fails over to UDP, harmless) and, when `stun:` is wanted back, restore `.env`
(`sudo -u nqadmin sh -c 'cd /srv/neoqlick && mv .env.bak-turns .env'`) only AFTER the revert has deployed
(`secure-stun` is gone with it), and recreate the API.

### Order for the release that changes coturn

The main session does every step (`ssh neoqlick`, as `easyfeliu`).

1. **Before touching anything, read-only checks.**
   - uid 62500 must be free on the host: `getent passwd 62500; getent group 62500` print nothing, and
     `ps -eo uid= | awk '$1 == 62500'` prints nothing (coturn's container runs as that uid, and the
     firewall rule matches it, so no other process may have it).
   - Nothing listens in the part of the relay range that is new: `ss -lunH | awk '{n = split($4, a, ":"); if (a[n] >= 49741 && a[n] <= 50499) print}'`
     prints nothing (the old range was 49500-49740; the reservation below needs the new part free).
   - `sysctl net.ipv4.ip_local_reserved_ports` (what is reserved now; it is kept).
2. Firewall (ufw, passwordless for the main session): `sudo ufw allow 49500:50499/udp`, then
   `sudo ufw status | grep 49500`. If OVH's Edge firewall is on, allow UDP 49500-50499 there too.
3. Install the OUTPUT rule and the port reservation (above). The rule matches uid 62500, which no
   process has yet, so it changes nothing until the deploy.
4. Append `TURN_USER_KEY` to `.env` (below).
5. Merge: the deploy recreates `coturn` (calls relayed at that moment drop and reconnect) with the new
   image, the shared configuration, the wider range and uid 62500. From now on a changed
   `deploy/coturn/turnserver.conf` also recreates coturn: `deploy.sh` passes its sha256 as a label of the
   service (a bind-mounted file alone is not noticed by `docker compose up`).
6. Check:
   - `docker compose -p neoqlick-prod ps coturn` (running); `ss -lun | grep ':3479 '`;
     `curl -s http://127.0.0.1:9741/metrics | head -3`;
   - `ps -o uid= -C turnserver` prints `62500` (on the host; not `docker exec ... id`);
   - `docker logs Neoqlick-Coturn 2>&1 | grep -E ' ERROR |Bad configuration|unrecognized'` prints nothing;
   - `ss -lunH | awk '{n = split($4, a, ":"); if (a[n] >= 49741 && a[n] <= 50499) print}'` prints only
     coturn's relays (nothing else listens in 49741-50499);
   - `sudo /usr/local/sbin/neoqlick-turn-firewall --dry-run --server-ip <SITES_SERVER_IP>` says the rule is already in place;
   - a Videochat call connects relayed.
7. Then `sudo ufw delete allow 49500:49740/udp` (the old rule is covered by the new one; skip it if `ufw status` doesn't list it).

coturn's total bandwidth is not capped by coturn (there is no `bps-capacity`: coturn would reserve
`max-bps` of it per allocation and refuse the 67th, see `turnserver.conf`). The relay range, the quotas
and the per-session limit bound it, and the admin real-time health watches it.

TURNS (5349, `secure-stun`, the TURN_URLS without `stun:`) follows its own release order ("Release order for TURNS" above).

### LiveKit keys (before the first deploy of the SFU release)

`livekit` reads `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (the pair that signs the API's tokens and the
SFU's webhooks) and Compose refuses to start without them (`deploy.sh` stops earlier and says so).
They must be in `/srv/neoqlick/.env` **before** the release. `.env` belongs to `nqadmin`, so the main
session appends them once; it never prints a value, and keeps any value already there:

```bash
sudo -u nqadmin sh -c 'cd /srv/neoqlick && [ -z "$(tail -c1 .env)" ] || echo >> .env
add() { grep -q "^$1=." .env || printf "%s=%s\n" "$1" "$2" >> .env; }
add LIVEKIT_API_KEY "NQ$(openssl rand -hex 8)"
add LIVEKIT_API_SECRET "$(openssl rand -hex 32)"
add LIVEKIT_REDIS_PASSWORD "$(openssl rand -hex 24)"
add LIVEKIT_URL http://livekit:7880
add LIVEKIT_PUBLIC_URL wss://rtc.neoqlick.com
grep -c "^LIVEKIT_[A-Z_]*=." .env'
```

It must print `5` (the five `LIVEKIT_` names). A new server gets the pair from `setup-server.sh`; `rotate-secrets.sh` regenerates it.
Rotating the pair only invalidates tokens of 120 seconds and the webhook signature until the API is
recreated (`deploy.sh` does both).

### Satellite view: `ESRI_API_KEY` and `PLACE_TOKEN_SECRET` ("Cruising" in `docs/architecture.md`)

The API proxies Esri World Imagery tiles with a key only it holds. Satellite is on only when **both**
`ESRI_API_KEY` (the owner's ArcGIS Location Platform key, basemap privilege only; set by the owner on the
server as `nqadmin`, never in chat or a repository) and `PLACE_TOKEN_SECRET` (a secret of its own) are in
`/srv/neoqlick/.env`; with either missing the API runs and the website draws no toggle. The secret is added
once, without printing it, and a value already there is kept:

```bash
sudo -u nqadmin sh -c 'cd /srv/neoqlick && [ -z "$(tail -c1 .env)" ] || echo >> .env
grep -q "^PLACE_TOKEN_SECRET=." .env || printf "PLACE_TOKEN_SECRET=%s\n" "$(openssl rand -hex 32)" >> .env
grep -c "^PLACE_TOKEN_SECRET=." .env'
```

It must print `1`. Optional `ESRI_DAILY_TILE_CAP` (default 40000) and `ESRI_MONTHLY_TILE_CAP` (default 1200000) are the
tiles the API may fetch from Esri in a UTC day and in a UTC month; Esri's free allowance is 2,000,000 basemap tiles
a month. The counts are in the database (`esri_tile_usage`), so a deploy does not reset them. Run the Deploy workflow
so the API restarts with the variables.

### `rtc.neoqlick.com`: Swipe Live's SFU

The SFU is the `livekit` service (with `livekit-redis`, alone on the internal Compose network `sfu`). Its
configuration is `deploy/livekit/livekit.yaml.template`, rendered by `deploy/livekit/render.sh` into
`LIVEKIT_CONFIG` on every release (so a changed template recreates the container; the key pair is the
container's `LIVEKIT_KEYS`, and `TURN_SECRET` a Compose secret file, mode 0400: neither is in the rendered
text). Compose needs `LIVEKIT_CONFIG` for every command, so by hand use
`LIVEKIT_CONFIG="$(sh deploy/livekit/render.sh)" docker compose -f docker-compose.prod.yml ps`.
Browsers reach it in two ways: signalling through `wss://rtc.neoqlick.com/rtc` (Nginx, below) and the media
directly on the server's address, `7896/udp` (one muxed port) and `7895/tcp`. The health check is
BusyBox's `wget` against LiveKit's own `OK` on its HTTP port (the image is Alpine; no shell is run).

Redis is there because LiveKit's mode changes with it (the recording component joins later). It has no
published port and **a password** (`LIVEKIT_REDIS_PASSWORD`; Redis `--requirepass`, LiveKit reads it from the same
variable as `redis.password`, which has no file form). It sits on the `sfu` network (shared with `livekit` alone,
`internal`: no route to or from the outside), but the host keeps an address on every bridge and any process of the
server (other projects' included) can open a connection to Redis's container address: the password is what stops
them. `gateway_mode_ipv4: isolated` on that network is set as well where the Docker engine knows it (Engine 28 or
later; an older engine ignores the option), and nothing depends on it alone. CI checks that the host gets no `PONG`
and a container on the network gets `NOAUTH` without the password. Redis holds room and node state only (nothing
personal), and the volume exists so a restart keeps what LiveKit last wrote. `livekit` itself is on two small
networks, `sfu` (Redis) and `live` (the API: webhook and the API's calls), so it cannot reach `db`, `umami-db` or
`web`. Its subnets are pinned (`live` 10.88.27.0/24, `sfu` 10.88.28.0/24, outside Docker's default pools so no other project can take them) and `rtc.ips.includes` in the LiveKit template lists the `live` one alone: with both addresses LiveKit answered some clients from the `sfu` address, which the published port's translation never maps back, and their connection timed out. Its memory is limited to 3 GB (about 100 MB base plus at most 8 MB for each of Live's 240 viewers, about 2 GB,
with headroom: an estimate, idle it uses about 20 MB; check it against the admin health numbers).

**First deploy of the pinned subnets.** The networks `neoqlick-prod_live` and `neoqlick-prod_sfu` existed
with automatic subnets (172.27.0.0/16 and 172.28.0.0/16). Compose v2.24 or later (the server has v5.6.0)
sees the changed network configuration through the `com.docker.compose.config-hash` label and recreates
both networks by itself on `up -d`: `api`, `livekit` and `livekit-redis` restart for a moment and the Lives
in progress end. If a network has no such label, Compose refuses to touch it: run once, in
`/srv/neoqlick`, `docker compose -f docker-compose.prod.yml stop api livekit livekit-redis`, then
`docker network rm neoqlick-prod_live neoqlick-prod_sfu`, then `up -d` (or the Deploy workflow). After the
deploy, check that LiveKit's address on `neoqlick-prod_live` is inside 10.88.27.0/24:
`docker inspect -f '{{(index .NetworkSettings.Networks "neoqlick-prod_live").IPAddress}}' $(docker compose -f docker-compose.prod.yml ps -q livekit)`.

**Service names stop resolving after a network change (incident, 2026-12-04, 17:08 to 17:16 UTC).** The
release that pinned those subnets made Compose 5.6 (Engine 29) recreate both networks and reconnect the
containers it did not recreate (`livekit-redis` on `sfu`, `api` on `live`) WITHOUT their service aliases:
their `DNSNames` held only the container name and id, so LiveKit could not resolve `livekit-redis` ("server
misbehaving") and crash-looped, and the Deploy run failed (it does fail when LiveKit is not healthy: every
service must report healthy before a release counts as serving). CI could not see it because it always
creates fresh networks. Reproduced in a throwaway project with Compose 5.7: after the subnet change no
service had its own name in `DNSNames`, and explicit `aliases:` in the Compose file did not survive the
reconnect either. `deploy.sh` now checks after every `up -d` that each container has its service name in
the DNS names of every network (`docker inspect`); a service without it is recreated with
`up -d --force-recreate --no-deps <service>` (a recreated container is attached with its aliases), and the
release fails loudly if the name is still missing. By hand, in `/srv/neoqlick`:
`docker compose -f docker-compose.prod.yml up -d --force-recreate --no-deps livekit-redis api livekit` (with
`LIVEKIT_CONFIG` set as deploy.sh does: run `./deploy/deploy.sh --no-pull` instead), or per container
`docker network disconnect <network> <container>` then
`docker network connect --alias <service> <network> <container>`, then `docker restart` whatever
crash-looped. Check with
`docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{$v.DNSNames}} {{end}}' <container>`.

**The Nginx site and its certificate** are done by ONE root-owned script, `deploy/rtc-site.sh`, installed
as `/usr/local/sbin/neoqlick-rtc-site` like the other two (a root-owned copy, never run from
`/srv/neoqlick`). It reads nothing a project user can write and writes the site itself; the reviewed copy
`deploy/nginx/rtc.neoqlick.com.conf.template` is what `--render` prints, and CI fails when they differ.

- `--install [--dry-run]`: writes `rtc.neoqlick.com.conf` in two steps: until a certificate exists, a
  port-80-only site (the ACME challenge from `/var/www/neoqlick-acme`, 404 for everything else); then
  `certbot certonly --webroot -w /var/www/neoqlick-acme -d rtc.neoqlick.com --non-interactive --agree-tos
  -m hello@neoqlick.com --deploy-hook "/usr/local/sbin/neoqlick-rtc-site --hook"`; then the full site. Each
  write is followed by `nginx -t` (rolled back when it fails) and a reload; an existing file this script
  did not write, a symlink, a foreign `sites-enabled` link and a webroot that is a symlink, not root's or
  writable by others are refused and left alone. `--dry-run` is certbot's own against Let's Encrypt staging.
- The full site: TLS 1.2 and 1.3 on 443 and, **only** for `/rtc`, `/rtc/validate`, `/rtc/v1` and
  `/rtc/v1/validate` (exact paths), a WebSocket-capable proxy to `127.0.0.1:7885` (3600 s). Everything else,
  LiveKit's Twirp API included, and port 80 apart from the challenge, answers 404. `access_log off` and
  `error_log ... crit`, because the access token is in the query string and Nginx writes the request line into
  its `error` entries.
- `--hook` (certbot runs it as root after a renewal): does nothing unless `$RENEWED_DOMAINS` has
  `rtc.neoqlick.com`; otherwise `nginx -t` and a reload, and nothing else (Nginx reads the certificate from
  `/etc/letsencrypt/live`; nothing is copied). The hook is stored only in this certificate's renewal file.
- `--remove [--purge]` undoes the site and the hook reference (the certificate too with `--purge`);
  `--render` prints the full site and changes nothing.

It touches only `rtc.neoqlick.com.conf` in `sites-available` and `sites-enabled`, `/var/www/neoqlick-acme`
and the certificate "rtc.neoqlick.com".

**The sudoers line the owner adds** (next to the ones that install the other two scripts; check with
`visudo -c`). It lets `easyfeliu` install exactly this file from exactly this path, and nothing else; the
run of the script itself is already covered by `/usr/local/sbin/neoqlick-*`:

```
easyfeliu ALL=(root) NOPASSWD: /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-rtc-site /usr/local/sbin/neoqlick-rtc-site
```

`api.neoqlick.com` denies `/v1/internal/` (the SFU's webhook arrives over the Docker network, never from
outside): that is in its template. The site already on the server is not rewritten by the release (an
existing site is never changed by `setup-nginx.sh`); the webhook verifies its signature either way, so the
only effect of the deny is one door fewer. To apply it, add `location ~* ^/v1/internal(/|$) { return 404; }` (case-insensitive: the API
routes are not)
before `location / {` in `/etc/nginx/sites-available/api.neoqlick.com.conf` (the owner, as root) or run
`deploy/switch-to-neoqlick.sh` for that host.

### `app.neoqlick.com`: the signed-in screens

The same script writes this site with `--site app` (one file for both, because its path is the one sudo
lets the team install). Without `--site` it does exactly what it did for `rtc.neoqlick.com`. The reviewed
copy of the site is `deploy/nginx/app.neoqlick.com.conf.template`; CI fails when they differ and runs
`deploy/tests/app-site-in-container.sh`. The site sends pages to the website, `/swipe/ws` and
`/videochat/ws` to each app's gateway, and gives the two upload routes their own limits. It logs every request, Flash included. Its Flash upload throttle
is its own, so until the redirects ship a person has one allowance on each host.

The main session does every step (`ssh neoqlick`, as `easyfeliu`), once the release that knows the host is
in production. `<head-sha>` and `<sha256>` are the approved commit and the script's hash at it.

1. `A` record of `app` in the `neoqlick.com` zone (OVH API); wait until `getent hosts app.neoqlick.com` is
   the server's IPv4.
2. Install the script exactly as in step 3 of "Release order for the SFU", with the new hash.
3. `sudo /usr/local/sbin/neoqlick-rtc-site --site app --install --dry-run`, then without `--dry-run`.
4. Check: `https://app.neoqlick.com/es` redirects to sign in, `http://` redirects to `https://`, the answer
   carries `X-Robots-Tag: noindex`, and every other Neoqlick host and `rtc.neoqlick.com` answer as before.

Undo: `sudo /usr/local/sbin/neoqlick-rtc-site --site app --remove --purge`, and delete the DNS record.

### Release order for the SFU

`<head-sha>` is the pull request's head commit; `<sha256-rtc>` and `<sha256-fw>` are the sha256 of
`deploy/rtc-site.sh` and `deploy/turn-firewall.sh` the reviewer approved at that commit. The main session
does every step but the first (`ssh neoqlick`, as `easyfeliu`).

1. **Owner:** add the sudoers line above (and check with `sudo visudo -c`).
2. **Read-only checks.** `getent hosts rtc.neoqlick.com` is the server's IPv4 (the team adds the `A` record
   with the OVH API credential). Nothing listens on our ports:
   `ss -lunH 'sport = :7896'` and `ss -ltnH 'sport = :7895 or sport = :7885 or sport = :7889'` print nothing.
   Note `docker compose version`: the TURN secret reaches `livekit` as a file with uid 65534 and mode 0400,
   which CI proves on the runner's Compose. If the server's Compose ignored that mode (it warns "mode is not
   supported outside Swarm mode" on `config` either way), LiveKit would stop at start with "turn secret file
   others permissions must be set to 0" and `deploy.sh` would report the release failed (`livekit` never healthy;
   the other services already run the new version, and no Live uses the SFU yet).
3. **Install the site script** (the blob of the head commit, hash first, owner and mode checked, in one
   chained command), then dry run, then for real:

   ```bash
   rm -f /tmp/neoqlick-rtc-site && (umask 077 && git --no-replace-objects cat-file blob <head-sha>:deploy/rtc-site.sh > /tmp/neoqlick-rtc-site)
   echo "<sha256-rtc>  /tmp/neoqlick-rtc-site" | sha256sum -c -   && [ "$(stat -c '%U %a' /tmp/neoqlick-rtc-site)" = "easyfeliu 600" ]   && sudo /usr/bin/install -o root -g root -m 0755 /tmp/neoqlick-rtc-site /usr/local/sbin/neoqlick-rtc-site
   sudo /usr/local/sbin/neoqlick-rtc-site --install --dry-run
   sudo /usr/local/sbin/neoqlick-rtc-site --install
   ```

4. **LiveKit keys** into `.env` (the command in "LiveKit keys" above; it must print `5`).
5. **Firewall.** No `ufw` rule is needed for 7895 and 7896: Docker publishes them and ufw does not filter
   published ports (see "Firewall" above); if OVH's Edge firewall is on, allow TCP 7895 and UDP 7896 there. Install
   the new `turn-firewall.sh` (its rule for 7896/udp; steps 1 to 3 of "coturn firewall" with `<sha256-fw>`,
   `--dry-run` first), because without it a viewer behind TURN could not reach the SFU through coturn's relay.
6. **Merge, in this order: this pull request (#98) first, with the `LIVEKIT_*` keys already in `.env` (step 4),
   and the backend pull request (#97) after it.** #98 puts `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY`
   and `LIVEKIT_API_SECRET` into the `api` service's environment (Compose passes them whether
   or not the API reads them); merged the other way round, #97's API would start without those variables, which it
   requires in production, and refuse to boot: the API would be down until #98 is deployed. **The first Deploy run after #98 fails, safely, before anything is started; run the Deploy
   workflow again.** What happens: `ci-deploy.sh` runs the release script on the server (`deploy.sh`, the OLD text);
   it pulls, which replaces `deploy.sh` and the Compose file on disk, then keeps executing its old text, which never
   renders `LIVEKIT_CONFIG`, so its `docker compose build` stops on `required variable LIVEKIT_CONFIG` and `set -e`
   ends it: no image was built from the new files into a running container and `up` never ran, so the old containers
   keep serving. The checkout is now at the new commit, so the second run (Actions > Deploy > Run workflow, or
   `ssh neoqlick` then `sudo -u nqadmin /srv/neoqlick/deploy/deploy.sh --no-pull`) runs the new script and releases.
   From then on a pull that changes `deploy.sh` re-executes the new one (`exec sh deploy/deploy.sh --no-pull`,
   guarded by `--no-pull`), so this never repeats. The release renders the configuration, starts `livekit-redis` and
   `livekit` and waits until both are healthy. The mesh Live keeps working: nothing in the API uses the SFU until the
   website asks for it.
7. **Verify:**
   - `LIVEKIT_CONFIG="$(sh deploy/livekit/render.sh)" docker compose -f docker-compose.prod.yml ps livekit livekit-redis`
     (both healthy); `curl -s http://127.0.0.1:7885/` prints `OK`; `curl -s http://127.0.0.1:7889/metrics | head -2`;
   - `ss -lunH 'sport = :7896'` and `ss -ltnH 'sport = :7895'` show the server's address;
     `docker logs Neoqlick-LiveKit 2>&1 | grep -E ' (WARN|ERROR) '` prints nothing unexpected (a webhook
     error before the API knows the route is expected on the first deploy only);
   - `curl -s -o /dev/null -w '%{http_code}\n' https://rtc.neoqlick.com/` is `404`, `https://rtc.neoqlick.com/twirp/livekit.RoomService/ListRooms` is `404`,
     `https://rtc.neoqlick.com/rtc/validate` is `401` (no token), and `http://rtc.neoqlick.com/` is `404`;
   - `echo | openssl s_client -connect rtc.neoqlick.com:443 -servername rtc.neoqlick.com 2>/dev/null | openssl x509 -noout -issuer -subject -dates`
     (Let's Encrypt, `CN=rtc.neoqlick.com`); `sudo /usr/local/sbin/neoqlick-rtc-site --install --dry-run`
     repeats the renewal check; `ls /var/log/nginx/neoqlick | grep rtc` shows no `.access.log`;
   - `sudo /usr/local/sbin/neoqlick-turn-firewall --dry-run --server-ip <SITES_SERVER_IP>` says the rule is in place.

Rollback: revert the pull request; the next deploy no longer defines `livekit` and `livekit-redis`, so remove
them by hand once (`docker rm -f Neoqlick-LiveKit Neoqlick-LiveKit-Redis`; the volume
`neoqlick-prod_livekit-redis-data` and the network can stay or go with `docker volume rm` and `docker network rm`
of their own names). `sudo /usr/local/sbin/neoqlick-rtc-site --remove` takes the site down (and `--purge` the
certificate). The ports close when the containers are gone (Docker publishes them; there is no ufw rule to delete,
and none to add: ufw does not filter published ports).

## Container names

Every service has a fixed `container_name`, without Compose's `-1` suffix: `Neoqlick-Frontend` (web),
`Neoqlick-Backend` (api), `Neoqlick-Postgres` (db), `Neoqlick-Backup`, `Neoqlick-LiveKit`,
`Neoqlick-LiveKit-Redis`, `Neoqlick-Coturn`, `Neoqlick-Umami` and `Neoqlick-Umami-Postgres` (umami-db). Service
names, and so the DNS names on the networks (`db`, `api`, `livekit`...), are unchanged. The first release
that carries the names recreates every container, so the stack is down for a few seconds (the databases,
LiveKit and coturn included; a call in progress drops). The old name of a container (`neoqlick-prod-coturn-1`)
is not reused. The root-owned `/usr/local/sbin/neoqlick-turn-cert` is a copy of `deploy/turn-cert.sh`: the
repository version finds coturn under either name, the installed copy (old name only) does not, so after
this release the owner reinstalls it from the reviewed blob (sha256 check, as in "TURNS certificate"); until
then a renewal copies the new certificate but does not signal coturn, which reads it when it next starts.

## Switching the hosts

`deploy/switch-to-neoqlick.sh` (once, with sudo). Preconditions it checks: every service healthy,
coturn running, Umami answering, and for any host without a certificate (`admin.` today) its DNS record.
For each of `neoqlick.com` (+ `www`), `account.`, `api.`, `admin.`, `cruising.`, `swipe.`,
`videochat.` and `stats.neoqlick.com` it saves the site that is there in
`/srv/neoqlick/backups/switch-<time>/`, writes Neoqlick's own site from `deploy/nginx/*.template`,
keeps the Let's Encrypt certificate the host already has (`certbot install`: nothing is issued again;
`admin.` gets a new one) and finally runs `nginx -t`, reloads and checks every host (HTTP 200, no
no mention of the other brand in the page, `/v1/health`, `api.` serving only the API, the `www` redirect, Umami, coturn's
port). There is no data to move, so no maintenance window; a failure while switching puts the saved
sites back by itself. `api.neoqlick.com` proxies only to the API port: the website's pages must not
come out of it.

## Analytics (Umami)

Umami runs in this stack with its own database and is served at https://stats.neoqlick.com. First
login (the database starts with the default account):

1. Sign in with `admin` / `umami` and **change the password at once** (Settings > Profile).
2. Settings > Websites > Add website: name `Neoqlick`, domain `neoqlick.com`. Open it and copy its
   **Website ID** (a UUID).
3. On the server add `UMAMI_WEBSITE_ID=<that id>` to `/srv/neoqlick/.env` (`UMAMI_URL=http://umami:3000`
   is already there) and rebuild the website, which bakes the tag into its pages:
   `./deploy/deploy.sh --no-pull`.

Until then the site has no tracker.

## Safety volume

`safety-data` (mounted at `/app/safety-uploads`, `SAFETY_UPLOADS_DIR`) holds the verification photos
(`verification/`), the photos a team member opened that were then withdrawn or left by a deleted
account (`hold/`, 24 hours) and a possible minor's files (`quarantine/`, 90 days). Nothing serves
`hold/` or `quarantine/`: there is no route that opens them. It is **not in the backups**, files are
mode 0600 and the volume is owned by uid 1000 (`node`).

**The move.** The release that adds the volume moves the existing photos from `swipe-data/verification`
with `node dist/scripts/move-verification-files.js` (the same key, mode 0600, flushed, size and SHA-256
checked, then the source is deleted; idempotent, never overwrites). `deploy/deploy.sh` runs it after the
images are built and before the API is recreated, runs it again once the new containers are up (an upload
that reached the old API in between), and **fails the release, naming the files, if `swipe-data/verification`
is not empty afterwards**. Between the first move and the new API starting, the old API still looks in
`swipe-data/verification`, so for a short moment an admin who opens a photo gets a 404: harmless, nothing is
lost and the photo opens again once the release is up. If the first move fails part-way, the photos already moved are missing for the old API until a re-run succeeds; nothing is lost. To run it by hand:
`docker compose -f docker-compose.prod.yml run --rm --no-deps api node dist/scripts/move-verification-files.js`.

**Rollback.** Once a photo sent by the new method (a full-body photo) exists, this release **rolls
forward, it does not go back**: the old code does not know those files and would show them as missing.
Before an older release, within 24 hours of this one (the old code purges no hold or quarantine and does
not know them), and after deleting the expired holds by hand, run the move the other way:
`... api node dist/scripts/move-verification-files.js --reverse`. It moves back only the photos of rows
with `method = PAPER` (the only ones the old code understands); every other file, and the `hold/` and
`quarantine/` folders, stay on the new volume.

**Handing a quarantined file to an authority.** Only after the team reported the case in the panel
(`reportedAt` and the authority's reference are set) and only the operator, on the server, with the
script, never from the panel and never by email. Nobody views the photo.

1. Make a private folder on the host and mount it in the throwaway container: `install -d -m 0700 ~/handover`. The container writes as uid 1000 (`node`), so the folder must belong to uid 1000 (on the server, `nqadmin` is not 1000: ask the owner to `chown 1000:1000` it once as root; it is a folder, not a script, so the root rule is not touched).
2. Run, with the quarantine id the panel shows and the email of an existing admin account (it is written,
   with the operator named in `HANDOVER_OPERATOR`, in the activity log entry `adult.quarantine_handed_over`, which is
   written first: if it cannot be written nothing is read):
   `docker compose -f docker-compose.prod.yml run --rm --no-deps -e HANDOVER_OPERATOR="$(id -un)" -v ~/handover:/handover api node dist/scripts/hand-over-quarantine.js --id <id> --actor <admin email> --out /handover/<id>.age`
3. The script refuses unless the case is quarantined and reported, the actor is an admin and `--out` is a
   new regular file (never a terminal, `/dev/stdout` or an existing file). It writes only an `age`-encrypted
   file (the `age-encryption` package, a passphrase it prints once) and never prints the photo.
4. Hand the file and, **by a different channel**, the passphrase to the authority. Delete your copy
   (`shred -u` or `rm`) after the delivery. If a step needs root, follow the root rule: a root-owned copy
   under `/usr/local/sbin/neoqlick-*` installed after checking it against the reviewed version.

## Rollback

- While switching: automatic.
- After it: `sudo ./deploy/switch-to-neoqlick.sh --rollback` puts the saved sites back and reloads
  Nginx (the hosts then serve whatever they served before; certificates are kept).
- Brazilian Portuguese (`pt-br`): once a member saves it as the language of their account, the database
  holds the `PT_BR` value of the `Locale` enum, and an API image from before that release cannot read
  that row (the request fails). Rolling back to an older API image therefore needs those rows moved
  first: set every `locale` column of the schema (the `Locale` enum is used by several tables) from
  `PT_BR` to `PT`, before the old image starts. The `/pt-br` Nginx locations are harmless in an older
  stack.
- To start the stack from empty again: `docker compose -f docker-compose.prod.yml down -v &&
  ./deploy/deploy.sh` (this deletes the databases and the volumes; `backups/` stays).

## Operations

```bash
docker compose -f docker-compose.prod.yml logs -f --tail 100 api web   # logs
docker compose -f docker-compose.prod.yml restart web                  # restart one service
./deploy/deploy.sh                                                     # release main (also: --no-pull)
```

**Backups.** The `backup` service dumps the database to `/srv/neoqlick/backups/neoqlick-<time>.dump`
at start and then daily (14 days kept, `BACKUP_*` in `.env`) and mirrors the profile photos to
`backups/uploads/`. Swipe's and Cruising's private media are **not** backed up, on purpose (a removed
intimate photo must not survive in a backup). The dumps sit on the same disk: copy them elsewhere
from time to time (`rsync -a nqadmin@<server>:/srv/neoqlick/backups/ ~/neoqlick-backups/`).
Restore (replaces the data):

```bash
docker compose -f docker-compose.prod.yml stop api web
docker compose -f docker-compose.prod.yml exec backup \
  pg_restore --clean --if-exists --no-owner -d neoqlick /backups/neoqlick-<time>.dump
docker compose -f docker-compose.prod.yml start api web
```

**What the backups leave out.** `pg_dump` skips the *data* of `swipe_availabilities`,
`swipe_now_choices`, `swipe_flash_views`, `swipe_flash_reactions`, `swipe_flash_answers` and
`swipe_live_attendance` (Swipe's Flash, Now and Live: rows that are deleted when they end, or 30
minutes after it for a Live, must not survive in a dump). `swipe_held_cases` stays in on purpose (held
evidence). A table that does not exist yet is not an error. The script is
baked into `deploy/backup/Dockerfile`, so `deploy/deploy.sh` recreates the `backup` container
automatically whenever `backup.sh` changes (and dumps at once). To verify what the container has
loaded:

```bash
docker compose -f docker-compose.prod.yml exec backup sh -c 'grep -o exclude-table-data /usr/local/bin/backup.sh | wc -l'   # 6
```

Repeat the dump check after those tables exist, **on a dump made
after the recreation** (an older dump has their data), with the newest file:

```bash
docker compose -f docker-compose.prod.yml exec backup sh -c \
  'pg_restore -l "$(ls -1 /backups/neoqlick-*.dump | tail -n 1)" | grep -E "TABLE DATA public swipe_(availabilities|now_choices|flash_views|flash_reactions|flash_answers|live_attendance|held_cases) "'
```

Only `swipe_held_cases` may show up there. After a **restore**, those six tables come back empty: a
living `ONCE` Flash whose `swipe_flash_views` rows were lost can be opened again by people who had
opened it, and the kept views of Flashes under a report are lost. Say so to the team before restoring.
`pg_restore --clean --if-exists` of an **older** dump over a database that has newer tables ends with
"errors ignored on restore": the tables the dump does not know are not dropped, and their foreign keys
or constraints can complain. Read the errors: those about objects that are not in the dump are harmless;
for a clean result restore into a new database (`createdb`, `pg_restore -d <new>`), check it, and only
then swap it in with `api` and `web` stopped. `./deploy/deploy.sh` applies the newer migrations afterwards.

**Push keys.** `VAPID_*` must stay the pair browsers subscribed with. A new pair
(`deploy/.env.example` has the command) unsubscribes everybody.

**Secrets.** Only in `/srv/neoqlick/.env` (mode 600) and GitHub's Actions secrets. To revoke the
deploy key, delete its line (comment `github-actions-deploy@neoqlick`) from `~nqadmin/.ssh/authorized_keys`.

**Monitoring.** Not set up here yet.

## Logs

| Log | Where | Kept | Not written |
|---|---|---|---|
| Nginx, per site | `/var/log/nginx/neoqlick/<host>.access.log` and `<host>.error.log` | 14 daily rotations (`/etc/logrotate.d/neoqlick-nginx`, that folder only) | Swipe's Flash routes (`[/<lang>][/swipe]/flash/...` and `[/<lang>][/swipe]/flash-file/...`; the language prefix is optional): `access_log off` and the site's own error log at level `emerg` in their location of `swipe.neoqlick.com`, and `access_log off` in its port 80 block |
| API and website | Docker's `json-file`: `docker compose -f docker-compose.prod.yml logs api web` | At most 14 files of 25 MB per service (a size limit, not a time limit) | Flash's member routes (`/v1/swipe/flashes`, `/v1/swipe/flash-files`, in any case of letters): the API's request log writes no line for them, and the error lines it still writes say their path with every id and token replaced |

**What can still be written** (the rule only covers requests that reach that location on the Swipe
host): requests Nginx rejects before routing (a malformed request line, a `400`) go to the server's
common log; a request to another host name that lands on the server's default site; a direct call
to `api.neoqlick.com` (`/v1/swipe/flash-files/<token>`), which `api.`'s own log would record (the
website never makes it from a browser: it is the BFF). The API's own request log, in the Docker logs above, no longer writes them. The token
in a path is single-use, which is why this is accepted.

`deploy/setup-server.sh` makes the folder (`root:<the Nginx user's group>`, mode 750: the workers reopen
the files by path after a rotation, which fails in a folder they can't enter) and the logrotate file
for that folder only, and `setup-nginx.sh` and `switch-to-neoqlick.sh` run the same folder check
before they write a site (a missing folder makes `nginx -t` fail; a wrong one is corrected). For a
site they write now they also give Swipe's port 80 block (the redirect certbot adds) its log lines.
**Nothing rewrites a live site**: those two scripts never change a site that already exists (or is
already routed to this stack), so the sites the server has today keep their logs where they are until
you do the steps below.

**Owner's steps for Swipe's Flash (on the server, as a user with sudo).** This pull request changes
only `deploy/`, `docker-compose.prod.yml` and docs, so it triggers no CI and no Deploy: it reaches the server with the next
release (or Actions > Deploy > Run workflow). **Do step 2 only after that**: it reads a file of the
repository on the server (`sudo -u nqadmin git -C /srv/neoqlick log -1 --oneline -- deploy/nginx/swipe-flash.conf.inc`
must print the commit). Nothing here is needed for the release itself.

1. The folder and the rotation, from the branch's `deploy/setup-server.sh` (copy it as in section B).
   Re-running it also adds any variable missing from `.env` (with its default) and any missing ufw
   rule: read the `--dry-run` first.

   ```bash
   sudo sh /tmp/setup-server.sh --dry-run    # step 7 lists the folder, its owner and /etc/logrotate.d/neoqlick-nginx
   sudo sh /tmp/setup-server.sh
   ls -ld /var/log/nginx/neoqlick            # drwxr-x--- root <the Nginx user's group>
   sudo logrotate -d /etc/logrotate.d/neoqlick-nginx     # a dry run: no error expected
   ```

   Do this **before** step 2, or `nginx -t` will refuse the new log lines.
2. The live `swipe.neoqlick.com` site (certbot has edited it, so it is changed by hand). First save it
   and print what to paste (the copy goes to a folder only root can enter, never to one that
   `nqadmin` owns):

   ```bash
   cd /srv/neoqlick
   sudo install -d -m 700 /root/neoqlick-nginx
   sudo cp -p /etc/nginx/sites-available/swipe.neoqlick.com.conf /root/neoqlick-nginx/swipe.neoqlick.com.conf.before-flash
   sed -e 's|@WEB_PORT@|3030|' -e 's|@HOST@|swipe.neoqlick.com|' deploy/nginx/swipe-flash.conf.inc   # your WEB_PORT from .env
   ```

   (The copy stays outside `sites-enabled`, so Nginx never reads it.) In
   `/etc/nginx/sites-available/swipe.neoqlick.com.conf`:
   - in the `server` block that has `listen 443 ssl`, after its `server_name` line, add

     ```nginx
         access_log /var/log/nginx/neoqlick/swipe.neoqlick.com.access.log;
         error_log /var/log/nginx/neoqlick/swipe.neoqlick.com.error.log;
     ```

     and paste the printed `location ~ "^(/[a-z]{2})?/(swipe/)?(flash|flash-file)/" { ... }` block just
     before `location / {`;
   - in the other `server` block (port 80, the one ending in `return 404; # managed by Certbot`), after
     its `server_name` line, add

     ```nginx
         access_log off;
         error_log /var/log/nginx/neoqlick/swipe.neoqlick.com.error.log emerg;
     ```

   Then `sudo nginx -t`. **If it fails**, put the copy back and test again; do not reload:

   ```bash
   sudo cp -p /root/neoqlick-nginx/swipe.neoqlick.com.conf.before-flash /etc/nginx/sites-available/swipe.neoqlick.com.conf
   sudo nginx -t
   ```

   If it passes, `sudo systemctl reload nginx`. **To undo it later**, do the same copy back, then
   `sudo nginx -t && sudo systemctl reload nginx`. (A site that does not exist yet gets all of this
   from the template and the scripts.)
3. The other live sites keep writing to Nginx's default logs. To give each its own, add the same
   `access_log` and `error_log` lines (with its host name) to its `server` blocks, and reload.
4. Check with a path nobody else uses:

   ```bash
   p=/en/flash/check-$(date +%s)
   curl -s -o /dev/null https://swipe.neoqlick.com$p; curl -s -o /dev/null http://swipe.neoqlick.com$p
   curl -s -o /dev/null https://swipe.neoqlick.com/en
   sudo grep -c "$p" /var/log/nginx/neoqlick/swipe.neoqlick.com.access.log /var/log/nginx/access.log   # 0 and 0
   sudo tail -n 1 /var/log/nginx/neoqlick/swipe.neoqlick.com.access.log                              # the /en request
   ```
5. The backup check above ("What the backups leave out"): the script check now; the dump check once
   the Flash views, reactions and Now tables exist. The script check must be done **before** the first pull request that creates Swipe's
   Flash tables is merged.

### Swipe's Flash upload route (owner step, before the website that uploads)

The Flash composer's website posts the original (up to 10 MB) and its overlay (up to 4 MiB) to its
route handler by its own folder address, `POST /{en|es|fr|de|it|pt|pt-br}/swipe/api/flash` (outside the
website's proxy matcher, as Cruising's media upload: the proxy would buffer the body in memory before
the route could answer 401). The Swipe site caps every body at 1 MB, so that exact path gets its own
location, `deploy/nginx/swipe-upload.conf.inc`: `client_max_body_size 16m` (the two files plus the
multipart envelope; the website and the API refuse what is over their own limits with their own
codes), the body streamed (`proxy_request_buffering off`, so the photo never rests in Nginx's temp
files), 300 s timeouts like Cruising's upload, the same proxy headers, and a throttle of 10 a minute
per address with a burst of 8 (answer 429, before the body is read). The throttle's zone
`neoqlick_swipe_flash_upload` is declared at the top of the site file; its name starts with `neoqlick_`
because zone names are global to Nginx on this shared server. It is logged like any request (the Flash
rule of no access logging is for the routes that open a Flash). Nothing else gets a bigger body, the
public form `/{locale}/api/flash` included. Nothing changes at `api.neoqlick.com` (2 MB): the website
reaches the API over the Docker network (`API_URL=http://api:4000/v1`), not through that Nginx.

A new Swipe site gets both blocks from the template. The **live** site is not rewritten by any script
(see "Nothing rewrites a live site"), so this is one edit by hand, **before the website that uploads is
released** (without it every Flash upload would answer 413 in production). The text to paste is given
here in full (with `WEB_PORT` 3030; use your value from `.env` if it differs), so nothing is printed
from files that `nqadmin` can edit. The copy of the site goes to a folder only root can enter:

```bash
sudo install -d -m 700 /root/neoqlick-nginx
sudo cp -p /etc/nginx/sites-available/swipe.neoqlick.com.conf /root/neoqlick-nginx/swipe.neoqlick.com.conf.before-flash-upload
```

In `/etc/nginx/sites-available/swipe.neoqlick.com.conf`, paste this line **outside any `server` block**,
at the top of the file (the file is read at http level, as the `map` already there is):

```nginx
limit_req_zone $binary_remote_addr zone=neoqlick_swipe_flash_upload:1m rate=10r/m;
```

and this block into the `server` block that has `listen 443 ssl`, just before `location / {`:

```nginx
    location ~ "^/(en|es|fr|de|it|pt|pt-br)/swipe/api/flash$" {
        limit_req zone=neoqlick_swipe_flash_upload burst=8 nodelay;
        limit_req_status 429;
        client_max_body_size 16m;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        proxy_pass http://127.0.0.1:3030;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
```

Then `sudo nginx -t`. If it fails, copy the saved file back and test again, without reloading:

```bash
sudo cp -p /root/neoqlick-nginx/swipe.neoqlick.com.conf.before-flash-upload /etc/nginx/sites-available/swipe.neoqlick.com.conf
sudo nginx -t
```

If it passes, `sudo systemctl reload nginx`. To undo later, the same copy back, then
`sudo nginx -t && sudo systemctl reload nginx`. Check (a 2 MB body must pass Nginx, a 17 MB one must
not, and the public form keeps 1 MB):

```bash
post() { head -c "$2" /dev/zero | curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: multipart/form-data; boundary=x' --data-binary @- "https://swipe.neoqlick.com$1"; }
post /en/swipe/api/flash 2097152    # whatever the website says (a 404 until the route exists), never 413
post /en/swipe/api/flash 17825792   # 413
post /en/api/flash 2097152          # 413
```

No root script is needed: it is the same hand edit as the Flash log block above, in a file certbot
also writes.

No environment variable or switch controls Flash, Now or Live: they are always on.
Nothing needs adding for an ordinary deploy.

### Compression of the website's pages (owner step for the live sites)

`deploy/nginx/gzip.conf.inc` holds the compression settings of the sites that proxy the website
(`neoqlick.com`, `account.`, `admin.` and the three apps): `gzip on`, `gzip_vary on`, level 5 and the
types `text/x-component` (the RSC payload), CSS, JS, JSON, XML and SVG (`text/html` is always compressed).
`deploy/nginx-lib.sh` splices it at the `#@GZIP@` marker of each template, so `setup-nginx.sh` and
`switch-to-neoqlick.sh` write it into any site they create. **It does not reach a live site by itself**:
the Deploy workflow never edits an Nginx site that exists ("Nothing rewrites a live site").

Next.js compresses its own responses (gzip), and Nginx leaves a response that already has
`Content-Encoding` alone, so the block changes nothing the website sends today: it is the safety net for
what Next.js does not compress, and the place where Brotli goes. To apply it to a live site, once, as
root: save a copy of the site file, paste the contents of
`deploy/nginx/gzip.conf.inc` inside the `server { ... }` block that has `proxy_pass`
(after `client_max_body_size`), `sudo nginx -t` (on failure put the copy back and test again, no reload),
then `sudo systemctl reload nginx`. Check with
`curl -sI -H 'Accept-Encoding: gzip' https://neoqlick.com/es | grep -i 'content-encoding\|vary'`.

**Brotli** needs a module that the repository cannot see. On the server:
`nginx -V 2>&1 | grep -o brotli` and `ls /etc/nginx/modules-enabled | grep -i brotli`. If nothing shows,
the Debian and Ubuntu package is `libnginx-mod-http-brotli-filter` (with `-static`); once installed, add
`brotli on; brotli_comp_level 5; brotli_types` (the same list as `gzip_types`) to the same block, and
only then consider `compress: false` in `next.config.ts` so Nginx compresses instead of Next.js.

### Place search and tiles (Swipe's location sticker)

The API keeps the place tiles in a disk cache (`SWIPE_TILES_DIR=/app/swipe-tiles`, at most 1 GB, oldest
first) on the named volume `swipe-tiles` (`neoqlick-prod_swipe-tiles`). The `Dockerfile` makes the folder
owned by `node` (uid 1000), so the volume starts out writable and the tiles survive a deploy. It is a
disposable cache: **the backups do not include it** (the `backup` service mounts only `uploads-data`), and
losing it only means tiles are fetched again. `PLACES_SEARCH_URL` and `TILES_URL` (both optional, empty means
Photon and OpenStreetMap's tile server) are passed through from `.env`; `PLACE_TOKEN_SECRET` is already
there. No variable has to be added for the release.

Place pages, lookups and tiles are logged like any other request, with the full path and the client's address,
for security (owner, 2026-12-19); the API's request log never writes a body or the value of `t=` or `token=`,
so no position and no search text reaches a log. Nothing in Nginx changes for them. The only step on the server
is the volume, created by the first `docker compose up` of the release; check it with
`docker volume inspect neoqlick-prod_swipe-tiles` and
`docker exec Neoqlick-Backend sh -c 'touch /app/swipe-tiles/.w && rm /app/swipe-tiles/.w && echo ok'`.

## OpenStreetMap import (osmium and its work volume)

The Cruising team's import of OpenStreetMap venues runs inside the API, only when an admin starts a run
(`POST /admin/cruising/osm/runs`). It needs two things from the image and the Compose file:

- **`osmium` 1.19.0.** Alpine has no package for `osmium-tool`, so the API `Dockerfile` compiles it in a build
  stage from the pinned release tarball (its SHA-256 is checked, and the stage fails unless `osmium --version`
  reports exactly that version) and copies the binary and its shared libraries into the runtime image (about 5 MB
  more). Raising the version means changing `OSMIUM_TOOL_VERSION` and `OSMIUM_TOOL_SHA256` together. CI builds the
  base stage and runs `osmium tags-filter` and `osmium export` on `neoqlick-backend/test/fixtures/osm/tiny.osm`.
- **The `osm-work` volume** (`neoqlick-prod_osm-work`, mounted at `/app/osm-work`, `OSM_WORK_DIR`). One extract is
  downloaded and filtered there at a time (the largest, Spain's, is about 1.3 GB), the folder is emptied when a run
  ends and at boot, and a run refuses to start when the free disk after the download would be under `DISK_LOW_GB`.
  The volume is disposable: it is not in the backups. The `Dockerfile` makes the folder `node`'s (mode 0700), so
  there is no step on the server beyond the first `docker compose up` of the release.

`OSM_EXTRACT_BASE_URL` (default `https://download.geofabrik.de`, https only) is optional in `/srv/neoqlick/.env`.
Nothing is downloaded until an admin starts a run, and the image never reaches Geofabrik at build or boot.

## Set up IndexNow

IndexNow tells Bing, Yandex, Seznam and the others that share it when a public Cruising page is new, changed or
gone ("IndexNow" under SEO in `docs/architecture.md`). Google does not take part. It needs one secret-like value,
`INDEXNOW_KEY`, and nothing else: with it empty the API sends nothing and the website serves no key file.

1. Generate the key once, on the server (16 random bytes as 32 hexadecimal characters; 8 to 128 are allowed):
   `openssl rand -hex 16`.
2. Put it in `/srv/neoqlick/.env` as `INDEXNOW_KEY=<the key>`. The same variable feeds the API (the pings) and the
   website (the key file), so there is one place to set it. Keep it out of the repository and of chats.
3. Deploy (or `docker compose -f docker-compose.prod.yml up -d api web` in `/srv/neoqlick`). The API refuses to start
   with a value that is not 8 to 128 hexadecimal characters.
4. Check the key file: `curl -s https://cruising.neoqlick.com/<the key>.txt` answers 200 with the key and nothing
   else, and `curl -s -o /dev/null -w '%{http_code}' https://cruising.neoqlick.com/abcdef12.txt` answers 404.
5. The first run, within 10 minutes of the API's start, queues every indexable Cruising page once (the first
   submission, in requests of at most 10,000 URLs). The API's log then has lines `IndexNow: sent N URLs (200)`
   (without the key or any address); a failure of any kind (429, 5xx, no answer, or a refusal such as a
   wrong key file or an address of another host) is retried after a growing wait of up to an hour, and the first
   refusal is logged as an error.

To rotate the key, set a new value and deploy: the old file stops being served and the new one starts, in the
same release. Removing the value turns the pings and the file off; nothing else changes. The only data sent to
IndexNow is public page addresses, the host and the key.
