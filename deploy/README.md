# Deploying Neoqlick

Production runs on the OVH VPS under `/srv/neoqlick` with Docker Compose (project `neoqlick-prod`).
Neoqlick shares nothing with any other project on that server (architecture, decisions 28 to 30): its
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
3479/tcp+udp (STUN/TURN; its unused alternate port is 3481) and the relay range 49500-49740/udp. Never
touch `/srv/domfeliu` or `/srv/circlesfera*`, nor any other project's folders.

| File | What |
|---|---|
| `docker-compose.prod.yml` | The stack: `db`, `backup`, `api`, `web`, `coturn`, `umami-db`, `umami` |
| `deploy/.env.example` | Every setting, documented |
| `deploy/setup-server.sh` | Once, by the owner (sudo): user, clone, `.env` with new secrets, deploy key, firewall for coturn |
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
3. **Firewall.** Still on the server (`setup-server.sh` is safe to run again; it only adds what's missing):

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
| 49500-49740 | UDP | TURN relay range |

With ufw: `sudo ufw allow 3479/tcp && sudo ufw allow 3479/udp && sudo ufw allow 49500:49740/udp`
(`setup-server.sh` does exactly this when ufw is active). These ports don't overlap with any other
project's.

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
evidence, architecture 6.2.1.14). A table that does not exist yet is not an error. The script is
bind-mounted: a running `backup` container keeps the old one until it is recreated. Check the newest
dump (the four excluded tables must not appear; `swipe_held_cases`, once it exists, must):

```bash
cd /srv/neoqlick
docker compose -f docker-compose.prod.yml up -d --force-recreate backup    # picks up the new script; dumps at once
docker compose -f docker-compose.prod.yml exec backup sh -c \
  'pg_restore -l "$(ls -1 /backups/neoqlick-*.dump | tail -n 1)" | grep -E "TABLE DATA public swipe_(availabilities|now_choices|flash_views|flash_reactions|held_cases) "'
```

**Push keys.** `VAPID_*` must stay the pair browsers subscribed with. A new pair
(`deploy/.env.example` has the command) unsubscribes everybody.

**Secrets.** Only in `/srv/neoqlick/.env` (mode 600) and GitHub's Actions secrets. To revoke the
deploy key, delete its line (comment `github-actions-deploy@neoqlick`) from `~nqadmin/.ssh/authorized_keys`.

**Monitoring.** Not set up here yet.

## Logs

| Log | Where | Kept | Not written |
|---|---|---|---|
| Nginx, per site | `/var/log/nginx/neoqlick/<host>.access.log` and `<host>.error.log` | 14 daily rotations (`/etc/logrotate.d/neoqlick-nginx`, that folder only) | Swipe's Flash routes (`/<lang>/flash/...`, `/<lang>/swipe/flash/...`, `/<lang>/flash-file/...`, `/<lang>/swipe/flash-file/...`): `access_log off` and `error_log /dev/null crit` in their location of `swipe.neoqlick.com` |
| API and website | Docker's `json-file`: `docker compose -f docker-compose.prod.yml logs api web` | At most 14 files of 25 MB per service | The API's own request log skips Flash routes (done in the backend) |

`deploy/setup-server.sh` makes the folder and the logrotate file (it is safe to run again);
`setup-nginx.sh` and `switch-to-neoqlick.sh` also create the folder before they write a site, because
`nginx -t` fails when a log path's folder is missing. **Nothing rewrites a live site**: those two
scripts never change a site that already exists (or is already routed to this stack), so the sites
the server has today keep their logs where they are until you do the step below.

**Owner's steps for Swipe's Flash (on the server, as a user with sudo; no step is needed for an
ordinary deploy):**

1. The folder and the rotation. From the branch's `deploy/setup-server.sh` (copy it as in section B):

   ```bash
   sudo sh /tmp/setup-server.sh --dry-run    # step 7 lists the folder and /etc/logrotate.d/neoqlick-nginx
   sudo sh /tmp/setup-server.sh
   sudo logrotate -d /etc/logrotate.d/neoqlick-nginx     # a dry run: no error expected
   ```

   Do this **before** step 2, or `nginx -t` will refuse the new log lines.
2. The live `swipe.neoqlick.com` site (certbot has edited it, so it is changed by hand). Print the
   lines to paste:

   ```bash
   cd /srv/neoqlick
   sed 's|@WEB_PORT@|3030|' deploy/nginx/swipe-flash.conf.inc    # use your WEB_PORT from .env
   ```

   In `/etc/nginx/sites-available/swipe.neoqlick.com.conf`, in the `server` block that has
   `listen 443 ssl` (after its `server_name` line) add

   ```nginx
       access_log /var/log/nginx/neoqlick/swipe.neoqlick.com.access.log;
       error_log /var/log/nginx/neoqlick/swipe.neoqlick.com.error.log;
   ```

   and paste the printed `location ~ "^/[a-z]{2}/(swipe/)?(flash|flash-file)/" { ... }` block just
   before `location / {`. Then `sudo nginx -t && sudo systemctl reload nginx`. (A site that does not
   exist yet gets all of this from the template; `switch-to-neoqlick.sh` renders it.)
3. The other live sites keep writing to Nginx's default logs. To give each its own, add the same two
   `access_log` and `error_log` lines (with its host name) to its `server` blocks, and reload.
4. Check: request `https://swipe.neoqlick.com/en/flash/x` and `https://swipe.neoqlick.com/en`; then
   `sudo grep -c 'flash' /var/log/nginx/neoqlick/swipe.neoqlick.com.access.log` prints `0` while
   `sudo tail -n 2` of that file shows the `/en` request.
5. The backup check above ("What the backups leave out"). It must be done **before** the first pull
   request that creates Swipe's Flash tables is merged: until then it excludes nothing.

`SWIPE_SOCIAL_KILL` and `SWIPE_SOCIAL_LAUNCH_OK` are optional in `/srv/neoqlick/.env` (empty is the
default; `deploy/.env.example` documents them). Nothing needs adding for an ordinary deploy.
