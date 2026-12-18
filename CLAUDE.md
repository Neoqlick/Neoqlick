# CLAUDE.md

Context for anyone working in this repository. Read `docs/architecture.md` before changing anything: it is the binding spec (structure, hosts, data model, auth, the three apps, API contract v1, environments and deployment). Sections of the spec are named, never numbered: refer to one by its title.

## Project

Neoqlick is a set of 18+ web apps on `neoqlick.com`: **Cruising** (a map and community of cruising spots), **Swipe** (photo swiping and chat) and **Videochat** (random video chat), with one account system and one moderation panel. Tagline: _Closer than you think_ (always in English, sentence case, never translated, never placed next to the logo; the constant is `neoqlick-frontend/src/lib/neoqlick-tagline.ts`).

Neoqlick is its own product, split off in November 2026 from another product of the same owner. It shares nothing with it: no database, API, accounts, secrets, coturn, Umami or deploys, no script reads another project's files, and **the word "Codeqlick" never appears in this repository's pages, emails, messages or assets** (tests enforce it). Some code comments still cite the numbers of the original product's architecture; ignore them. One exception is a credential, not data: the owner's OVH API credential is a master credential for all of the owner's sites, and Neoqlick uses it for its own DNS zone (owner, 2026-12-03). It lives user-level in `~/.ovh.conf`, never in a repository, and is used only for the `neoqlick.com` zone.

| Folder                         | What                                                                                                                                                                                           | Status                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `neoqlick-backend/`            | NestJS 12 (ESM) + Prisma 7.10 + PostgreSQL 18 REST API under `/v1` (`api.neoqlick.com`), the video chat's WebSocket                                                                            | Running; lint, typecheck, unit and e2e tests and build pass in CI                                         |
| `neoqlick-frontend/`           | Next.js 16 + React 19 + next-intl: portal `neoqlick.com`, `account.`, `cruising.`, `swipe.`, `videochat.` and `admin.neoqlick.com` (hosts in "Hosts, brand and languages" of the architecture) | Running; lint, typecheck, unit tests and build pass in CI                                                 |
| `docs/architecture.md`         | Architecture and API contract                                                                                                                                                                  | Source of truth                                                                                           |
| `deploy/` + production compose | Production stack on the OVH VPS under `/srv/neoqlick`                                                                                                                                          | Running: every merge to `main` deploys once CI passes ("Environments and deployment" of the architecture) |
| `.claude/`                     | The agent team and `/next-feature`                                                                                                                                                             | Ready                                                                                                     |

## Non-negotiable rules

- **Exact dependency versions, no `^` or `~`.** Use the latest _stable_ release. `.npmrc` has `save-exact=true`. Install with `npm install <pkg>@<exact-version>`.
- **TypeScript 7.0.2** in the API and the website. TS 7.0 ships only the `tsc` executable, no programmatic API: the API builds and watches with `tsc` (no Nest CLI), and anything needing the compiler API stays out until 7.1. Prisma **7.10.1, not 8.x RC** (npm's `latest` tag points at the RC). Node **24 LTS**, so `@types/node` stays on 24.x.
- Backend is **ESM**: relative imports end in `.js`, use `import.meta.dirname`, no `require`.
- Backend validation uses **Zod 4 via NestJS 12 Standard Schema**: `@Body({ schema })` + global `StandardSchemaValidationPipe`. Not class-validator.
- Backend layers: controller → service → repository → PrismaService. Only repositories touch Prisma.
- Prisma 7: generator `prisma-client` with output `src/generated/prisma`, no `url` in `schema.prisma`, URL in `prisma.config.ts`, `PrismaClient` needs the `PrismaPg` adapter.
- Frontend: **BFF pattern**: the browser never calls the API; Server Components, Server Actions and `src/proxy.ts` call it server-side. Tokens live in httpOnly cookies `cq_at` / `cq_rt` (the `cq_` prefix is historical). The browser's direct connections are the video chat's and Swipe's WebSockets (authorised by a single-use ticket) and, with the move to LiveKit ("Environments and deployment" of the architecture), the SFU at `rtc.neoqlick.com` (a token of 120 s from the API).
- Next.js 16: middleware is **`src/proxy.ts`**, `params`/`searchParams` are Promises, `cookies()` is async, use `revalidatePath` (not `revalidateTag`), no `next lint` (we use oxlint). Read `neoqlick-frontend/AGENTS.md` before using a Next.js API.
- Styling: CSS Modules + brand tokens. No Tailwind or UI kits.
- Lint with oxlint, format with Prettier (`singleQuote`, `trailingComma: all`, `printWidth: 100`). Lint warnings fail CI like errors (`--deny-warnings`), and CI also runs on Windows: fix warnings, don't leave them.
- **No payments.** No Stripe, no paid tiers, no payment origins in the CSP.
- **Adults only, minimal data.** The date of birth is checked and never stored; no photo leaves the server without an access check ("Principles" and "The apps" of the architecture). Location data (GPS or IP-derived) is decided feature by feature with the owner: what is asked for, what is stored and for how long (owner, 2026-12-04); a feature's spec says it before its code.
- **No spec numbers anywhere.** The spec has no section numbers and no decisions table. Commit messages, pull request titles and bodies, code comments and tests never cite spec section numbers, decision numbers or plan-step ids (such as "architecture 6.2", "decision 40", "PR 5" or "RT7"): say what the rule is, or name the section by its title.
- **Document before implementing:** a feature's spec goes into `docs/architecture.md` (and its row into the Neoqlick roadmap in Notion) before its code.
- Commits: Conventional Commits. Work on branches, open PRs to `main` (`gh pr create -R Neoqlick/Neoqlick`).
- **No AI attribution:** no `Co-Authored-By: Claude…` or `Claude-Session:` trailers, no "Generated with/by Claude Code" footers or session links in commits, pull requests or comments, and no `claude/…` branch names. Commit as the owner: `git config user.name EasyFeliu` and `git config user.email 216972881+EasyFeliu@users.noreply.github.com`. `.claude/settings.json` turns the footers off and the **Attribution** CI check blocks the merge otherwise.

## Agent team

Development runs with an agent team defined in `.claude/`. Start a run with **`/next-feature`** (or `/next-feature <roadmap item>`): the main session acts as tech lead and delegates to the specialists in `.claude/agents/`. The roadmap and backlog are the **Neoqlick Roadmap** database in Notion (data source in `.claude/commands/next-feature.md`).

| Agent          | Scope                                                                                   |
| -------------- | --------------------------------------------------------------------------------------- |
| `docs-writer`  | Spec in `docs/architecture.md` before code; READMEs, CLAUDE.md and (later) Notion after |
| `backend-dev`  | `neoqlick-backend/`                                                                     |
| `frontend-dev` | `neoqlick-frontend/`                                                                    |
| `devops`       | Compose, Nginx, `deploy/`, workflows                                                    |
| `qa`           | Tests and quality gates                                                                 |
| `reviewer`     | Read-only review: security, correctness, repo rules                                     |

A run ends with its pull requests merged (owner's decision, 2026-11-30): the main session merges each one, with a merge commit and never bypassing a protection, once its review says "Aprobado" and CI is green. Merging to `main` deploys, so it goes one at a time, in order, and checks the Deploy run and the public hosts before the next. It stops and tells the owner when something fails or when a step that only the owner can perform (such as external secrets or the OVH mailbox) must come first. The specialists never merge, and nobody pushes to `main` directly.

## Brand

Violet `#7C3AED` (primary), coral `#FF5A7A` (accent; text on it is ink), grape `#2B0F4D`, lavender `#A78BFA` (violet on dark), night `#1A1033` (dark surfaces), ink `#160F2B` (text), lilac `#F1ECFD` (soft backgrounds). Fonts: Montserrat (wordmark and display headings), IBM Plex Sans (body), JetBrains Mono (code and labels). Logo "Connection": two overlapping circles and their lens (`cx=24` and `cx=40`, `cy=32`, `r=18` in a 64×64 viewBox) + the lowercase wordmark `neoqlick`. Details in "Brand and tokens" of the architecture.

Contact: hello@neoqlick.com

## Local setup

The website and the API run in Docker with hot reload (their folders are bind-mounted):

```bash
docker compose up --build -d                     # web :3000 · api :4000 (/docs) · db :5432 · Mailpit :8025
docker compose exec api npx prisma db seed       # first time: admin@neoqlick.com / change-me-please-123
docker compose exec api npx prisma migrate dev   # after editing schema.prisma
```

Open `http://neoqlick.localhost:3000/en` (browsers resolve `*.localhost`: `cruising.neoqlick.localhost:3000`, `account.neoqlick.localhost:3000`, `admin.neoqlick.localhost:3000`). Host ports can be overridden in a git-ignored root `.env` (`API_PORT`, `DB_PORT`, `SMTP_PORT`, `MAILPIT_PORT`, `WEB_PORT`).

The containers have fixed names (`Neoqlick-Backend`, `Neoqlick-Frontend`, `Neoqlick-Postgres`, `Neoqlick-Mailpit`), so only one local stack runs at a time. If `web` fails with `EACCES` on `/app/.next` (a cache volume created before the image made that folder node's), run `docker compose rm -sf web && docker volume rm neoqlick_web-next` and `docker compose up --build -d`. On a Linux host whose user id is not 1000, the bind-mounted folders must be writable by uid 1000 (`node`), as for the API's `dist/`.

E2E tests wipe what they create, so they never get a default database: `npm run test:e2e` in `neoqlick-backend` refuses to start unless `DATABASE_URL` is set and the database name contains `test`. Run them against a throwaway database of your own, not the development one and not whatever listens on `localhost:5432` (on the owner's machine that can be another project's):

```bash
docker run -d --name neoqlick-test-db --label com.docker.compose.project=neoqlick -e POSTGRES_USER=neoqlick -e POSTGRES_PASSWORD=neoqlick -e POSTGRES_DB=neoqlick_test -p 127.0.0.1:55432:5432 postgres:18.7-alpine
export DATABASE_URL=postgresql://neoqlick:neoqlick@127.0.0.1:55432/neoqlick_test
(cd neoqlick-backend && npx prisma migrate deploy && npm run test:e2e)
docker rm -f neoqlick-test-db
```

Run checks with `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` in each app; `npm run test:e2e` in `neoqlick-backend` (needs the database) and in `neoqlick-frontend` (Playwright, against the running stack with `E2E_BASE_URL`). Run `next build` on the host, not inside a dev container that sets `NODE_ENV=development`.

## Next steps (in order)

1. **Start from scratch:** Neoqlick has no data to move; the owner registers again.
2. **Owner tasks outside the code:** the OVH mailbox `hello@neoqlick.com` with SPF, DKIM and DMARC; Neoqlick's ExoClick zones (Swipe's IDs are empty); Turnstile hostnames; VAPID keys; the operator's legal variables. **Optional:** widen coturn's TURN relay range (now `49500-49740/udp`, 241 ports shared by Videochat and Swipe's Directos; about 60 relayed connections in all, at about four ports each) in the coturn configuration and the server firewall, then raise `LIVE_RELAY_VIEWER_BUDGET` (default 40). The architecture's "Swipe Live (Directos)" section has the details.
3. **Planned apps work** (not built, "Adult verification and shared safety" of the architecture): one inbox and notification centre, calls from a conversation, linked profiles.
   **Planned real-time move (owner, 2026-12-04; spec in the architecture's "Videochat", "Swipe Live (Directos)" and "Environments and deployment" sections):** all media on LiveKit in this order: Lives (the website on the SFU, then the mesh removal), Videochat on LiveKit, LiveKit's own TURN, then coturn is removed in checked steps (a few of them are owner or root steps).
4. **The Neoqlick roadmap in Notion** has everything planned, starting with growth. Swipe's Flash, Ahora (Now) and Directos (Live) are shipped and on for everyone: no feature switches.

## Production

On the shared OVH VPS under `/srv/neoqlick` (user `nqadmin`, compose project `neoqlick-prod`; web `127.0.0.1:3030`, API `127.0.0.1:4030`, Umami `127.0.0.1:3040`; coturn on 3479 and 49500-49740/udp), at https://neoqlick.com, https://account.neoqlick.com, the three app hosts, https://admin.neoqlick.com, https://api.neoqlick.com and https://stats.neoqlick.com. Everything is Neoqlick's own: database, volumes, `.env` and its secrets, coturn, Umami; nothing is shared with other projects on that server (`/srv/codeqlick`, `/srv/domfeliu`, `/srv/circlesfera*`: not ours, don't touch them, and no script here reads them). To release: merge to `main`; the Deploy workflow (`.github/workflows/deploy.yml`) runs `./deploy/deploy.sh` on the server once CI passes. A change with no CI (only `deploy/` or docs) needs the workflow run by hand. Code changes still release through reviewed pull requests merged to `main`, but the main session may SSH into the VPS (`ssh neoqlick`, strictly inside `/srv/neoqlick`, Neoqlick's own Nginx sites, `ufw`, and `/etc/letsencrypt` for Neoqlick's own certificates) when the owner asks or to run documented Neoqlick server steps (such as recreating `backup`, checking dumps, or verifying the stack), without ever touching other projects on the server. Setup, secrets rotation, firewall, switching the hosts, Umami and rollback are in `deploy/README.md`. DNS records of `neoqlick.com` are added with the OVH API credential in `~/.ovh.conf` (see Project; only that zone, never another site's), or by hand in the OVH manager. **Root rule:** never run as root a file that a project user can edit. The VPS users are `easyfeliu` (the owner's master user) and one per project, limited to its files: Neoqlick `nqadmin` (the GitHub deploy), Codeqlick `cqadmin`, CircleSfera `csadmin`. Root-run steps use root-owned copies in `/usr/local/sbin/neoqlick-*`, installed only after their content is checked against the reviewed version in the repository; `certbot` runs only through a root-owned wrapper with fixed arguments for `turn.neoqlick.com` (and later `rtc.`). The current `/etc/sudoers.d/neoqlick-ops` (`ufw`, `certbot`, scripts under `/srv/neoqlick/deploy`) is unsafe and is to be replaced by the owner with one rule listing `/usr/sbin/ufw` and those `/usr/local/sbin/neoqlick-*` paths only (exact rule in "Environments and deployment" of the architecture). Until then the team uses only `ufw` through sudo.

Outgoing email goes through OVH's SMTP (`ssl0.ovh.net:465`) as `hello@neoqlick.com`; the settings live in `/srv/neoqlick/.env`. Every email is plain text plus branded HTML (`neoqlick-backend/src/modules/mail/email-layout.ts`).
