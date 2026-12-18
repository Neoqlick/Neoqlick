# neoqlick-backend

REST API of Neoqlick (`api.neoqlick.com`, base path `/v1`): the account system and the three 18+ apps,
Cruising, Swipe and Videochat, with their safety and moderation tools. NestJS 12 (ESM), Prisma 7 on
PostgreSQL 18, Zod 4 (Standard Schema), TypeScript 7.

The design lives in `docs/architecture.md` at the repository root. This README is the practical
companion.

## Quick start

The API normally runs in Docker with the rest of the platform: `docker compose up --build -d` from
the repository root (API :4000 with Swagger at `/docs`, PostgreSQL, Mailpit's inbox on :8025). To
run it on the host instead:

```bash
docker compose up -d db mailpit      # from the repository root

cd neoqlick-backend
cp .env.example .env
npm ci
npm run prisma:generate
npm run db:migrate                   # applies prisma/migrations to the local database
npm run db:seed                      # creates admin@neoqlick.com from SEED_ADMIN_* in .env
npm run dev                          # http://localhost:4000/v1
```

Node.js 24 is required. `.npmrc` enforces `save-exact` and `engine-strict`: every dependency is
pinned to an exact version on purpose.

## Scripts

| Script                             | What it does                                                          |
| ---------------------------------- | --------------------------------------------------------------------- |
| `npm run dev`                      | `tsc --watch` plus `node --watch` on `dist/`                          |
| `npm run build`                    | Compiles `src/` (including the generated Prisma client) to `dist/`    |
| `npm start`                        | Runs `dist/main.js`                                                   |
| `npm run lint`                     | oxlint; warnings fail it too                                          |
| `npm run format` / `format:check`  | Prettier write / check                                                |
| `npm run typecheck`                | `tsc --noEmit`                                                        |
| `npm test`                         | Vitest unit tests (`src/**/*.spec.ts`)                                |
| `npm run test:e2e`                 | Vitest + Supertest against a real, migrated database (`test/`)        |
| `npm run db:migrate` / `db:deploy` | `prisma migrate dev` / `prisma migrate deploy`                        |
| `npm run db:seed`                  | Upserts the first admin from `SEED_ADMIN_EMAIL` / `PASSWORD` / `NAME` |

E2E tests need a throwaway PostgreSQL reachable at `DATABASE_URL` with the migrations applied; they create and
remove their own users and content. There is no default database: `npm run test:e2e` refuses to
start unless `DATABASE_URL` is set and the database name contains `test` as a whole word (for example
`postgresql://neoqlick:neoqlick@127.0.0.1:55433/neoqlick_test`, a throwaway container of your own,
migrated with `npx prisma migrate deploy`). Never point it at the development database.

## Modules

```
src/modules/
  auth/        password sign-in, email confirmation, password reset, two-step verification,
               passkeys (WebAuthn), sessions and refresh rotation, single sign-on between the
               account host and the apps, own-account routes (profile, email, export, deletion)
  users/       /v1/admin/users: the administrators' user management
  activity/    the activity log of the team's actions (/v1/admin/activity)
  mail/        MailService over Nodemailer; plain text plus the branded HTML layout, EN and ES
  adult/       shared 18+ safety: age verification, suspensions, banned-email hashes, reviews
  cruising/    the map of places, profiles, chat, media, safety alerts, meetups, moderation
  swipe/       photo cards, matches, chat, takedown requests, moderation
  videochat/   random 1:1 video chat (WebSocket signalling), reports, sanctions, appeals
  errors/      error and CSP reports from the website, and the team's list of them
  health/      GET /v1/health
```

Inside a module the dependency direction is **controller → service → repository →
PrismaService**; only repositories touch Prisma. Request bodies, queries and params are validated
with Zod schemas through `@Body({ schema })` and the global `StandardSchemaValidationPipe`. Errors are
RFC 9457 problem documents (`application/problem+json`).

## Auth in short

- Access token: HS256 JWT (`sub`, `email`, `name`, `role`, `sid`), 15 minutes. Refresh token: 48
  random bytes, only its hash is stored, rotated on every use; reuse revokes the whole family.
- `JwtAuthGuard` is global: every route needs a token unless it is `@Public()`. `RolesGuard` enforces
  `@Roles('ADMIN')`; with `ADMIN_TWO_FACTOR_REQUIRED` an admin needs two-step verification on.
  Every controller under `admin/` is `@Roles('ADMIN')` (a unit test fails otherwise).
- Single account base: there are no realms. The `ADMIN` role marks the team; `npm run db:seed`
  creates the first administrator.
- Single sign-on clients are `videochat`, `swipe`, `cruising` and `admin`.

## Environment

See `.env.example`; the schema is `src/config/env.schema.ts` and an invalid value aborts the boot.
