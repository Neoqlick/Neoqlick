# Deploying Neoqlick

Production runs on the OVH VPS under `/srv/neoqlick` with Docker Compose (project `neoqlick-prod`),
beside Codeqlick's stack (architecture 4.19). The host's Nginx terminates TLS (Let's Encrypt) and
proxies to containers that only listen on `127.0.0.1`.

| Public host | Proxies to | Container |
|---|---|---|
| `neoqlick.com` (`www.` redirects to it), `account.`, `admin.`, `cruising.`, `swipe.`, `videochat.neoqlick.com` | `127.0.0.1:3030` | `web` (Next.js) |
| `api.neoqlick.com`, and `/ws` of the three apps (`/v1/<app>/ws`) | `127.0.0.1:4030` | `api` (NestJS) |
| `stats.neoqlick.com` | Codeqlick's Umami (not in this repository) | |

PostgreSQL (`db`) is reachable only inside the Compose network. Volumes: `neoqlick-prod_db-data`,
`_uploads-data` (profile photos), `_swipe-data`, `_cruising-data` (private media). The ports 3030 and
4030 were free when this was written; the VPS also uses 3000, 3001, 3010, 3011, 3020, 3900, 3902,
4010, 4011, 8082-8084 and others (`ss -ltnp | grep 127.0.0.1`). `/srv/domfeliu` and
`/srv/circlesfera*` belong to other projects: never touch them.

| File | What |
|---|---|
| `docker-compose.prod.yml` | The stack: `db`, `backup`, `api`, `web` |
| `docker-compose.umami.yml` | Optional overlay: the website reaches Codeqlick's Umami |
| `deploy/.env.example` | Every setting, documented |
| `deploy/setup-server.sh` | Once, by the owner: user, clone, `.env`, deploy key |
| `deploy/setup-nginx.sh` | Nginx sites + certificates + DNS for hosts that don't exist yet (today: `admin.`) |
| `deploy/deploy.sh`, `deploy/ci-deploy.sh` | A release; the entry point of GitHub Actions |
| `deploy/migrate-from-codeqlick.sh` | One-off copy of the data and files out of Codeqlick |
| `deploy/cutover.sh` | The switch of the hosts from Codeqlick's stack to this one |
| `deploy/nginx/*.template` | The sites; `maintenance.conf.template` is the cut-over's 503 page |

## 1. Set up the server (once, by the owner)

On your machine, make the key GitHub Actions will deploy with, and put its private half in GitHub:

```bash
ssh-keygen -t ed25519 -N '' -C github-actions-deploy@neoqlick -f ~/nq_deploy
gh secret set DEPLOY_SSH_KEY   --repo Neoqlick/Neoqlick < ~/nq_deploy
gh secret set DEPLOY_TARGET    --repo Neoqlick/Neoqlick --body 'nqadmin@54.37.159.171'
ssh-keyscan -t ed25519,ecdsa,rsa 54.37.159.171 | gh secret set DEPLOY_KNOWN_HOSTS --repo Neoqlick/Neoqlick
```

Optional secrets (a release writes them to `.env`; empty ones are ignored): `TURNSTILE_SITE_KEY`,
`TURNSTILE_SECRET_KEY`. `setup-server.sh` already copies Neoqlick's Turnstile keys from Codeqlick's
`.env`, so these are only needed to rotate them from GitHub.

The repository is private, so there is no checkout yet: copy the script and the public key to the
server and run it with sudo.

```bash
scp deploy/setup-server.sh ~/nq_deploy.pub easyfeliu@54.37.159.171:/tmp/
ssh easyfeliu@54.37.159.171
sudo sh /tmp/setup-server.sh --dry-run                                  # what it would do
sudo sh /tmp/setup-server.sh --deploy-pubkey-file /tmp/nq_deploy.pub
```

It creates `nqadmin` (docker group, no sudo) and `/srv/neoqlick`, and makes an SSH key for reading
the private repository. **The first run stops there** (exit 3) and prints that key's PUBLIC half:
add it at https://github.com/Neoqlick/Neoqlick/settings/keys as a deploy key **without** write
access, then run the same command again. The second run clones `main`, writes `/srv/neoqlick/.env`
(mode 600, owned by `nqadmin`) and pins the deploy key to `deploy/ci-deploy.sh`. It reads
`/srv/codeqlick/.env` only as root and prints variable names, never values. It is safe to run again:
a variable already in `.env` is kept.

How `.env` is built from Codeqlick's `.env`:

| Neoqlick | From Codeqlick |
|---|---|
| `JWT_ACCESS_SECRET` | `JWT_ACCESS_SECRET`, **copied**: the two-step verification secrets in the copied users are encrypted with it |
| `ADULT_BAN_HASH_KEY` | **Derived as Codeqlick's API does** (below) |
| `POSTGRES_PASSWORD` | new random value |
| `SITE_URL`, `ACCOUNT_URL`, `PUBLIC_API_URL` | `NEOQLICK_URL`, `NEOQLICK_ACCOUNT_URL`, `NEOQLICK_PUBLIC_API_URL` (else `https://neoqlick.com`, `https://account.neoqlick.com`, `https://api.neoqlick.com/v1`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | the same names |
| `SMTP_USER`, `SMTP_PASSWORD` | `SMTP_USER_NEOQLICK`, `SMTP_PASSWORD_NEOQLICK` (else the plain ones) |
| `MAIL_FROM` | `MAIL_FROM_NEOQLICK` |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS` | `WEBAUTHN_RP_ID_NEOQLICK`, `WEBAUTHN_ORIGINS_NEOQLICK` (passkeys keep working only with `neoqlick.com`) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | `NEOQLICK_VAPID_*` when it has both keys, else `VAPID_*` (browsers stay subscribed) |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | `TURNSTILE_SITE_KEY_NEOQLICK`, `TURNSTILE_SECRET_KEY_NEOQLICK` (never Codeqlick's) |
| `LEGAL_TRADE_NAME`, `LEGAL_OWNER_NAME`, `LEGAL_OWNER_TAX_ID`, `LEGAL_OWNER_ADDRESS` | `NEOQLICK_TRADE_NAME`, `NEOQLICK_LEGAL_OWNER_*` (else `LEGAL_OWNER_*`) |
| `TERMS_VERSION` | `NEOQLICK_TERMS_VERSION`; `CRUISING_TERMS_VERSION` the same name |
| `TURN_SECRET`, `TURN_URLS`, `VIDEOCHAT_AGE_VERIFICATION_REQUIRED`, `ADMIN_TWO_FACTOR_REQUIRED`, `PASSWORD_BREACH_CHECK`, `CSP_ENFORCE`, `SITES_SERVER_IP` | the same names |
| `DISK_LOW_GB` | `CLOUD_DISK_LOW_GB` |
| `UMAMI_WEBSITE_ID` (+ `UMAMI_URL=http://umami:3000`) | `NEOQLICK_UMAMI_WEBSITE_ID` |
| `TEAM_NOTIFY_TO` | not copied: `hello@neoqlick.com` |

**`ADULT_BAN_HASH_KEY`.** Codeqlick's API (`src/config/app-config.service.ts`, `adultBanHashKey`) uses
its `ADULT_BAN_HASH_KEY` when set, else `HMAC-SHA256(key = CREDENTIALS_SECRET, message = "adult-ban-hash-v1")`
as hex (`JWT_ACCESS_SECRET` replaces `CREDENTIALS_SECRET` when that is unset). The script asks the
running `codeqlick-prod-api-1` container to compute exactly that from its own environment (nothing
on a command line), and falls back to OpenSSL on the `.env` values. The result is stored as an
explicit `ADULT_BAN_HASH_KEY` in Neoqlick's `.env`, so the banned-email hashes copied from
`adult_banned_emails` keep matching. Never change it afterwards.

## 2. First deploy (not routed)

Nothing public changes: the new containers listen on 3030 and 4030 and no host points at them yet.

```bash
sudo -iu nqadmin
cd /srv/neoqlick && ./deploy/deploy.sh      # builds, starts, applies the migrations, waits until healthy
curl -sS -H 'Host: neoqlick.com' http://127.0.0.1:3030/en | head -c 200
curl -sS http://127.0.0.1:4030/v1/health
```

Or merge to `main` once the repository's secrets exist: `.github/workflows/deploy.yml` releases when
the Backend and Frontend runs of that commit pass. A change that touches only `deploy/` or docs
triggers no CI: run Actions > Deploy > Run workflow. Before this step is done a merge to `main`
that triggers CI will fail the deploy job (no SSH target yet); that is harmless.

Check `docker compose -f docker-compose.prod.yml ps`: `db`, `api`, `web` and `backup` healthy.
Do **not** create the administrator yet: the data copy refuses a database that already has rows.

## 3. Cut-over

Preconditions: step 2 done; Codeqlick's stack running; `neoqlick.com`'s DNS records and the seven
certificates exist (they do today). Plan a quiet moment: the hosts are in maintenance (503) for a
few minutes.

```bash
cd /srv/neoqlick
sudo ./deploy/cutover.sh --dry-run     # checks, rehearses the data copy (rolled back), shows the Nginx diff
sudo ./deploy/cutover.sh               # type CUTOVER when asked
```

It first publishes `admin.neoqlick.com` (`setup-nginx.sh`: the A record through OVH's API with the
keys Codeqlick's stack holds, the site, the certificate), then: backups of both databases in
`/srv/neoqlick/backups/cutover-<time>/`, maintenance pages on the six sites, the data copy
(`migrate-from-codeqlick.sh --apply`: dry run first, then committed), a restart of `api` and `web`,
the switch of the sites to the new ports (the saved originals with `3010`/`4010` replaced by
`3030`/`4030`; the certbot settings stay), and checks of every host. A failure before the switch
puts the original sites back by itself.

What is copied: the `users` of realm `NEOQLICK` (minus `weekly_digest`, `last_digest_at`,
`monthly_report`, `registered_at`, `member_of_id`, `realm`) and, for them, `sessions`, `sso_codes`,
`passkeys`, `password_reset_tokens`, `email_change_tokens`, `activity_log` (rows they acted in);
`signup_tokens` of realm `NEOQLICK`; every row of all `videochat_*`, `swipe_*`, `cruising_*` and
`adult_*` tables (62 tables); the volumes of Swipe and Cruising, and the profile photos of the copied
users. References from those tables to accounts outside Neoqlick (a Codeqlick administrator who
moderated something: `reviewed_by_id`, `created_by_id`, ...) are set to NULL and listed; any other
reference that would dangle aborts the transaction. Not copied: `webauthn_challenges`,
`error_groups`, the CODEQLICK accounts and everything of Codeqlick's business.

The copy can also be run alone (as `nqadmin`): `./deploy/migrate-from-codeqlick.sh` is a dry run,
`--apply` commits, `--files-only [--apply]` resumes the files after a failed copy.

Checks by hand afterwards:

```bash
for h in neoqlick.com account.neoqlick.com admin.neoqlick.com cruising.neoqlick.com swipe.neoqlick.com videochat.neoqlick.com; do
  printf '%s ' "$h"; curl -sSL -o /dev/null -w '%{http_code}\n' "https://$h/en"
done
curl -sS https://api.neoqlick.com/v1/health
curl -sI https://www.neoqlick.com/es | grep -i '^location'      # https://neoqlick.com/es
```

Sign in with an existing Neoqlick account (a password, and a passkey if it has one), check that
two-step verification still accepts its code, open a Videochat room from two devices, and sign up a
new account (the confirmation email must come from `Neoqlick <hello@neoqlick.com>`).

### Rollback

- Before or during the switch: automatic.
- After it: `sudo ./deploy/cutover.sh --rollback` puts the saved sites (`*.conf.bak-nqcutover-<time>`)
  back and reloads Nginx: Codeqlick's stack serves Neoqlick again with the data it had at the freeze.
  Whatever was written on the new stack since is not in Codeqlick's database. The sites as they were are kept as
  `*.conf.after-cutover-<time>`. Codeqlick's data is never deleted by any of this.
- To try again, Neoqlick's stack must be empty again:
  `docker compose -f docker-compose.prod.yml down -v && ./deploy/deploy.sh` (this deletes the new
  database and the three upload volumes; `backups/` stays).

## 4. After the cut-over

1. Create the administrator (an account that is not in the copied data), then sign in at
   https://admin.neoqlick.com and turn on two-step verification:

   ```bash
   cd /srv/neoqlick
   docker compose -f docker-compose.prod.yml exec \
     -e SEED_ADMIN_EMAIL=you@neoqlick.com -e SEED_ADMIN_NAME='Your Name' \
     -e SEED_ADMIN_PASSWORD='at-least-12-characters' api npx prisma db seed
   ```

2. Keep an eye on `docker compose logs -f api web` and the backups (below) for a day.
3. Codeqlick's clean-up pull request is separate (its `deploy/README.md`): it removes the Neoqlick code,
   the realm column (a migration deletes the NEOQLICK rows first) and the Neoqlick settings, and keeps
   the 301 redirects of the old `*.codeqlick.com` app hosts. Do not merge it before the checks above pass.
4. coturn (video chat's TURN) still runs in **Codeqlick's** stack and `TURN_SECRET` / `TURN_URLS` in
   `.env` are copies of its values: moving it into this repository is a follow-up.
5. Analytics: `stats.neoqlick.com` stays Codeqlick's Umami. With `UMAMI_WEBSITE_ID` (and
   `UMAMI_URL=http://umami:3000`) in `.env`, `deploy.sh` adds `docker-compose.umami.yml`, which joins
   `web` to Codeqlick's Docker network (`codeqlick-prod_default`); without them there is no tracker.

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

**Push keys.** `VAPID_*` must stay the pair browsers subscribed with. A new pair
(`deploy/.env.example` has the command) unsubscribes everybody.

**Secrets.** Only in `/srv/neoqlick/.env` (mode 600) and GitHub's Actions secrets. To revoke the
deploy key, delete its line (comment `github-actions-deploy@neoqlick`) from `~nqadmin/.ssh/authorized_keys`.

**Monitoring.** Not set up here yet: Codeqlick's `deploy/monitor/monitor.sh` is the model.
