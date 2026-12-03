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

PostgreSQL (`db`, `umami-db`) is reachable only inside the Compose network. Volumes:
`neoqlick-prod_db-data`, `_uploads-data` (profile photos), `_swipe-data`, `_cruising-data` (private
media), `_umami-db-data`. `coturn` (video chat's TURN) uses the host network.

**Ports.** Loopback: 3030, 4030, 3040 (free when chosen; the VPS also uses 3000, 3001, 3010, 3011,
3020, 3900, 3902, 4010, 4011, 5432, 7880-7894, 8026, 8082-8084 and others: `ss -ltnp`). coturn:
3479/tcp+udp (STUN/TURN; its unused alternate port is 3481) and the relay range 49500-50499/udp. Never
touch `/srv/domfeliu` or `/srv/circlesfera*`, nor any other project's folders.

| File | What |
|---|---|
| `docker-compose.prod.yml` | The stack: `db`, `backup`, `api`, `web`, `coturn`, `umami-db`, `umami` |
| `deploy/coturn/turnserver.conf` | coturn's options (mounted read-only; CI starts the pinned image with this same file). Secrets and addresses stay as arguments in the Compose file |
| `deploy/turn-firewall.sh` | The OUTPUT rule for coturn: installed by root as `/usr/local/sbin/neoqlick-turn-firewall` ("coturn firewall" below) |
| `deploy/.env.example` | Every setting, documented |
| `deploy/setup-server.sh` | Once, by the owner (sudo): user, clone, `.env` with new secrets, deploy key, firewall for coturn, Nginx's log folder and its rotation |
| `deploy/rotate-secrets.sh` | One-off (sudo) for the server set up before the split: new secrets in the existing `.env` |
| `deploy/switch-to-neoqlick.sh` | One-off (sudo): routes the hosts to this stack (`--dry-run`, `--rollback`) |
| `deploy/setup-nginx.sh` | Nginx sites + certificates for hosts that don't exist yet, on a fresh server |
| `deploy/deploy.sh`, `deploy/ci-deploy.sh` | A release; the entry point of GitHub Actions |
| `deploy/nginx/*.template`, `deploy/nginx/*.inc`, `deploy/nginx-lib.sh` | The sites, the Cruising upload and Swipe Flash route blocks they include, and the code that renders them |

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
| 3479 | TCP and UDP | STUN/TURN |
| 49500-50499 | UDP | TURN relay range (1000 ports; it was 49500-49740) |

With ufw: `sudo ufw allow 3479/tcp && sudo ufw allow 3479/udp && sudo ufw allow 49500:50499/udp`
(`setup-server.sh` does exactly this when ufw is active, and drops the old 49500:49740 rule). These
ports don't overlap with any other project's: check first with `ss -lunp | grep -E ':(49[5-9][0-9]{2}|50[0-4][0-9]{2}) '`
(it must print nothing that isn't coturn).

### coturn firewall: the OUTPUT rule

coturn shares the VPS's public IPv4 with every other service on the server. A relay may send to its
own address (relay-to-relay media needs it, so `allowed-peer-ip` is the server's IPv4), which would also
let a TURN client reach UDP services bound to that address. ufw accepts everything leaving through
loopback in `/etc/ufw/before.rules` (`-A ufw-before-output -o lo -j ACCEPT`) and a packet from the
host's address to itself uses `lo`, so `ufw deny out` never sees it. `deploy/turn-firewall.sh` puts two
rules before that line, in a marked block of `before.rules`:

```
from <server IPv4> to <server IPv4>, sent by uid 62500 (coturn's `user:` in the Compose file):
  udp to 49500-50499  -> ACCEPT      (7896/udp joins when the SFU ships)
  anything else       -> DROP
```

Only coturn's uid matches, so no other project's process is touched. It is run by **root from a
root-owned copy**: `/srv/neoqlick` is writable by `nqadmin`, and root never runs a file that a project
user can edit. Install it from a reviewed commit (an owner or team step, as root; `<commit>` is the merge
commit of the pull request):

```bash
sudo -u nqadmin git -C /srv/neoqlick show <commit>:deploy/turn-firewall.sh | sudo tee /usr/local/sbin/neoqlick-turn-firewall >/dev/null
sudo chown root:root /usr/local/sbin/neoqlick-turn-firewall && sudo chmod 0755 /usr/local/sbin/neoqlick-turn-firewall
sudo /usr/local/sbin/neoqlick-turn-firewall --server-ip "$(sed -n 's/^SITES_SERVER_IP=//p' /srv/neoqlick/.env)" --dry-run
sudo /usr/local/sbin/neoqlick-turn-firewall --server-ip "$(sed -n 's/^SITES_SERVER_IP=//p' /srv/neoqlick/.env)"
```

(`git show` of a commit, not a checkout of the folder, so the copy is exactly the reviewed text.) The
script validates the new `before.rules` with `iptables-restore --test` before replacing it, keeps the
old file as `before.rules.neoqlick-bak`, reloads ufw, and is safe to run again. `--remove` takes the
block out. Check: `sudo iptables -S ufw-before-output | grep owner` shows the two rules before `-o lo`.
Changing the rule later (the SFU's 7896/udp) means installing the new reviewed copy and running it
again. A server rebuilt with `setup-server.sh` must repeat this step.

### TURN_USER_KEY (before the first deploy of this change)

The API signs opaque TURN usernames with `TURN_USER_KEY` and Compose refuses to start without it
(`required variable TURN_USER_KEY is missing`; `deploy.sh` stops earlier and says so), so the key must be
in `/srv/neoqlick/.env` **before** the release. `.env` belongs to `nqadmin`, so the owner (or a root-owned
script) appends it once; it never prints the value and keeps an existing one:

```bash
sudo -u nqadmin sh -c 'cd /srv/neoqlick && if ! grep -q "^TURN_USER_KEY=" .env; then
  [ -z "$(tail -c1 .env)" ] || echo >> .env
  printf "TURN_USER_KEY=%s\n" "$(openssl rand -hex 32)" >> .env
fi; grep -c "^TURN_USER_KEY=." .env'
```

It must print `1`. A new server gets the key from `setup-server.sh`; `rotate-secrets.sh` adds it when
missing. Rotating it only changes the usernames from the next ticket on. If the server has a global IPv6
address (`ip -6 addr show scope global`), add `SITES_SERVER_IPV6=<address>` to `.env` too: coturn denies it as a peer.

### Order for the release that changes coturn

1. Firewall (ufw, passwordless for the main session): `sudo ufw allow 49500:50499/udp`, then
   `sudo ufw status | grep 49500`. If OVH's Edge firewall is on, allow UDP 49500-50499 there too.
2. Install the OUTPUT rule (above). The rule matches uid 62500, which no process has yet, so it changes nothing until the deploy.
3. Append `TURN_USER_KEY` to `.env` (above).
4. Merge: the deploy recreates `coturn` (calls relayed at that moment drop and reconnect) with the new
   image, the shared configuration, the wider range and uid 62500.
5. Check: `docker compose -p neoqlick-prod ps coturn` (running); `ss -lun | grep ':3479 '`;
   `curl -s http://127.0.0.1:9741/metrics | head -3`; `docker exec neoqlick-prod-coturn-1 id` (uid=62500);
   `docker logs neoqlick-prod-coturn-1 2>&1 | grep -E ' ERROR |Bad configuration|unrecognized'` (nothing);
   a Videochat call connects relayed.
6. Then `sudo ufw delete allow 49500:49740/udp` (the old rule is covered by the new one; skip it if `ufw status` doesn't list it).

`stun:` is still in `TURN_URLS`, so `secure-stun` and TLS (5349, `no-tls` in the configuration) wait for the
certificate step.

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

## Rollback

- While switching: automatic.
- After it: `sudo ./deploy/switch-to-neoqlick.sh --rollback` puts the saved sites back and reloads
  Nginx (the hosts then serve whatever they served before; certificates are kept).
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
`swipe_now_choices`, `swipe_flash_views` and `swipe_flash_reactions` (Swipe's Flash and Now: rows that
are deleted when they end must not survive in a dump). `swipe_held_cases` stays in on purpose (held
evidence). A table that does not exist yet is not an error. The script is
baked into `deploy/backup/Dockerfile`, so `deploy/deploy.sh` recreates the `backup` container
automatically whenever `backup.sh` changes (and dumps at once). To verify what the container has
loaded:

```bash
docker compose -f docker-compose.prod.yml exec backup sh -c 'grep -o exclude-table-data /usr/local/bin/backup.sh | wc -l'   # 4
```

Repeat the dump check after those tables exist, **on a dump made
after the recreation** (an older dump has their data), with the newest file:

```bash
docker compose -f docker-compose.prod.yml exec backup sh -c \
  'pg_restore -l "$(ls -1 /backups/neoqlick-*.dump | tail -n 1)" | grep -E "TABLE DATA public swipe_(availabilities|now_choices|flash_views|flash_reactions|held_cases) "'
```

Only `swipe_held_cases` may show up there. After a **restore**, those four tables come back empty: a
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
   and print what to paste:

   ```bash
   cd /srv/neoqlick
   sudo cp -p /etc/nginx/sites-available/swipe.neoqlick.com.conf backups/swipe.neoqlick.com.conf.before-flash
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
   sudo cp -p backups/swipe.neoqlick.com.conf.before-flash /etc/nginx/sites-available/swipe.neoqlick.com.conf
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

`SWIPE_SOCIAL_KILL` and `SWIPE_SOCIAL_LAUNCH_OK` are optional in `/srv/neoqlick/.env` (empty is the
default; `deploy/.env.example` documents them). Nothing needs adding for an ordinary deploy.
