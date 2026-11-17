# CLAUDE.md

Context for anyone working in this repository. Read `docs/architecture.md` before changing anything: it is the binding spec (structure, hosts, data model, auth, the three apps, API contract v1, decisions).

## Project

Neoqlick is a set of 18+ web apps on `neoqlick.com`: **Cruising** (a map and community of cruising spots), **Swipe** (photo swiping and chat) and **Videochat** (random video chat), with one account system and one moderation panel. Tagline: *Closer than you think* (always in English, sentence case, never translated, never placed next to the logo; the constant is `neoqlick-frontend/src/lib/neoqlick-tagline.ts`).

Neoqlick is its own product. It has no runtime link to Codeqlick (another studio of the same owner): no shared database, API, accounts, secrets or deploys, and **the word "Codeqlick" never appears in this repository's pages, emails, messages or assets** (tests enforce it). The code began as a copy of Codeqlick's Neoqlick parts; Codeqlick's `docs/architecture.md` is background only, and `docs/architecture.md` here lists the mapping of its section and decision numbers (section 15), because some code comments still cite them.

| Folder | What | Status |
|---|---|---|
| `neoqlick-backend/` | NestJS 12 (ESM) + Prisma 7.10 + PostgreSQL 18 REST API under `/v1` (`api.neoqlick.com`), the video chat's WebSocket | Running; lint, typecheck, unit and e2e tests and build pass in CI |
| `neoqlick-frontend/` | Next.js 16 + React 19 + next-intl: portal `neoqlick.com`, `account.`, `cruising.`, `swipe.`, `videochat.` and `admin.neoqlick.com` (hosts in architecture 4) | Running; lint, typecheck, unit tests and build pass in CI |
| `docs/architecture.md` | Architecture and API contract | Source of truth |
| `deploy/` + production compose | Production stack on the OVH VPS under `/srv/neoqlick` | Planned: no `deploy/` yet (architecture 13) |
| `.claude/` | The agent team and `/next-feature` | Ready |

## Non-negotiable rules

- **Exact dependency versions, no `^` or `~`.** Use the latest *stable* release. `.npmrc` has `save-exact=true`. Install with `npm install <pkg>@<exact-version>`.
- **TypeScript 7.0.2** in the API and the website (decision 11). TS 7.0 ships only the `tsc` executable, no programmatic API: the API builds and watches with `tsc` (no Nest CLI), and anything needing the compiler API stays out until 7.1. Prisma **7.10.1, not 8.x RC** (npm's `latest` tag points at the RC). Node **24 LTS**, so `@types/node` stays on 24.x.
- Backend is **ESM**: relative imports end in `.js`, use `import.meta.dirname`, no `require`.
- Backend validation uses **Zod 4 via NestJS 12 Standard Schema**: `@Body({ schema })` + global `StandardSchemaValidationPipe`. Not class-validator.
- Backend layers: controller → service → repository → PrismaService. Only repositories touch Prisma.
- Prisma 7: generator `prisma-client` with output `src/generated/prisma`, no `url` in `schema.prisma`, URL in `prisma.config.ts`, `PrismaClient` needs the `PrismaPg` adapter.
- Frontend: **BFF pattern**: the browser never calls the API; Server Components, Server Actions and `src/proxy.ts` call it server-side. Tokens live in httpOnly cookies `cq_at` / `cq_rt` (the `cq_` prefix is historical). The video chat's WebSocket is the one direct connection, authorised by a single-use ticket.
- Next.js 16: middleware is **`src/proxy.ts`**, `params`/`searchParams` are Promises, `cookies()` is async, use `revalidatePath` (not `revalidateTag`), no `next lint` (we use oxlint). Read `neoqlick-frontend/AGENTS.md` before using a Next.js API.
- Styling: CSS Modules + brand tokens. No Tailwind or UI kits.
- Lint with oxlint, format with Prettier (`singleQuote`, `trailingComma: all`, `printWidth: 100`).
- **No payments.** No Stripe, no paid tiers, no payment origins in the CSP (decision 18).
- **Adults only, minimal data.** The date of birth is checked and never stored; no photo leaves the server without an access check; positions are never stored (architecture 2 and 6).
- **Document before implementing:** a feature's spec goes into `docs/architecture.md` (and its row into the Neoqlick roadmap, when it exists) before its code.
- Commits: Conventional Commits. Work on branches, open PRs to `main` (`gh pr create -R Neoqlick/Neoqlick`).
- **No AI attribution** (decision 25): no `Co-Authored-By: Claude…` or `Claude-Session:` trailers, no "Generated with/by Claude Code" footers or session links in commits, pull requests or comments, and no `claude/…` branch names. Commit as the owner: `git config user.name EasyFeliu` and `git config user.email 216972881+EasyFeliu@users.noreply.github.com`. `.claude/settings.json` turns the footers off and the **Attribution** CI check blocks the merge otherwise.

## Agent team

Development runs with an agent team defined in `.claude/`. Start a run with **`/next-feature`** (or `/next-feature <roadmap item>`): the main session acts as tech lead and delegates to the specialists in `.claude/agents/`. **Neoqlick has no Notion roadmap database yet**: the command points at a placeholder, so give it the item as an argument until the owner creates the roadmap and puts its data source ID in `.claude/commands/next-feature.md`.

| Agent | Scope |
|---|---|
| `docs-writer` | Spec in `docs/architecture.md` before code; READMEs, CLAUDE.md and (later) Notion after |
| `backend-dev` | `neoqlick-backend/` |
| `frontend-dev` | `neoqlick-frontend/` |
| `devops` | Compose, Nginx, `deploy/`, workflows |
| `qa` | Tests and quality gates |
| `reviewer` | Read-only review: security, correctness, repo rules |

A run ends at an open pull request. Agents never merge, push to `main` or deploy: the owner reviews and merges.

## Brand

Violet `#7C3AED` (primary), coral `#FF5A7A` (accent; text on it is ink), grape `#2B0F4D`, lavender `#A78BFA` (violet on dark), night `#1A1033` (dark surfaces), ink `#160F2B` (text), lilac `#F1ECFD` (soft backgrounds). Fonts: Montserrat (wordmark and display headings), IBM Plex Sans (body), JetBrains Mono (code and labels). Logo "Connection": two overlapping circles and their lens (`cx=24` and `cx=40`, `cy=32`, `r=18` in a 64×64 viewBox) + the lowercase wordmark `neoqlick`. Details in architecture 4.4.

Contact: hello@neoqlick.com

## Local setup

The API runs in Docker with hot reload (the backend folder is bind-mounted):

```bash
docker compose up --build -d                     # api :4000 (/docs) · db :5432 · Mailpit :8025
docker compose exec api npx prisma db seed       # first time: admin@neoqlick.com / change-me-please-123
docker compose exec api npx prisma migrate dev   # after editing schema.prisma
```

The `web` service in `docker-compose.yml` is still commented out. Until it is enabled, run the website on the host: `cd neoqlick-frontend && cp .env.example .env.local && npm ci && npm run dev`, then open `http://neoqlick.localhost:3000/en` (browsers resolve `*.localhost`: `cruising.neoqlick.localhost:3000`, `account.neoqlick.localhost:3000`, `admin.neoqlick.localhost:3000`). Host ports can be overridden in a git-ignored root `.env` (`API_PORT`, `DB_PORT`, `SMTP_PORT`, `MAILPIT_PORT`, `WEB_PORT`).

Run checks with `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` in each app; `npm run test:e2e` in `neoqlick-backend` (needs the database) and in `neoqlick-frontend` (Playwright, against the running stack with `E2E_BASE_URL`). Run `next build` on the host, not inside a dev container that sets `NODE_ENV=development`.

## Next steps (in order)

1. **Deploy to the VPS.** `deploy/` (compose project `neoqlick-prod`, Nginx sites per host, certificates, coturn, env template, runbook) and a deploy workflow. Architecture 13 is the spec; write any missing detail there first.
2. **Cut-over.** Copy the NEOQLICK realm's data and files from Codeqlick's database to Neoqlick's (decision 6), then switch Nginx.
3. **Owner tasks outside the code:** the OVH mailbox `hello@neoqlick.com` with SPF, DKIM and DMARC; DNS `A` records for every host; Neoqlick's ExoClick zones (Swipe's IDs are empty); Turnstile hostnames; VAPID keys; the operator's legal variables.
4. **Planned apps work** (not built, architecture 7): one inbox and notification centre, calls from a conversation, linked profiles.
5. **A Neoqlick roadmap in Notion** for `/next-feature`.

## Production

Planned. It will live on the shared OVH VPS under `/srv/neoqlick` (own user, compose project, database, volumes and `.env`), at https://neoqlick.com, https://account.neoqlick.com, the three app hosts, https://admin.neoqlick.com and https://api.neoqlick.com. The setup, the deploy script and the runbook will be in `deploy/README.md` once the deploy PR lands. Other projects on that server (Codeqlick under `/srv/codeqlick`, `/srv/domfeliu`, `/srv/circlesfera*`) are not ours: don't touch them.

Outgoing email goes through OVH's SMTP (`ssl0.ovh.net:465`) as `hello@neoqlick.com`; the settings will live in `/srv/neoqlick/.env`. Every email is plain text plus branded HTML (`neoqlick-backend/src/modules/mail/email-layout.ts`).
