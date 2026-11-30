# Neoqlick — Architecture

> *Closer than you think*

This document is the source of truth for how Neoqlick is built. The API and the website follow it; change it in the same pull request as any change that breaks it. A feature's spec goes here before its code.

Neoqlick is a set of three 18+ web apps (Cruising, Swipe, Videochat) with one account system, one moderation panel and one brand, on `neoqlick.com`. It was split off in November 2026 from another product of the same owner and shares nothing with it (decisions 1 to 6 and 28 to 30).

Conventions: "built" means the code exists in this repository. "Planned" means it is specified and not built. Nothing planned is described as if it worked.

## 1. Overview

```mermaid
flowchart LR
  B["Browser"] -->|HTTPS| N["Nginx<br>*.neoqlick.com"]
  N --> W["neoqlick-frontend<br>Next.js 16 (SSR + BFF)"]
  W -->|"REST /v1 + Bearer token<br>(server-to-server)"| A["neoqlick-backend<br>NestJS 12 API"]
  N2["Nginx<br>api.neoqlick.com"] --> A
  B -.->|"wss videochat.neoqlick.com/ws"| N
  N -.->|/ws| A
  A --> P[("PostgreSQL 18")]
  A --> M["SMTP (OVH)<br>hello@neoqlick.com"]
  B -.->|"WebRTC"| T["coturn (TURN)"]
```

Two deployables in one repository:

| Directory | What it is | Runs on |
|---|---|---|
| `neoqlick-frontend/` | One Next.js app that serves every host of `neoqlick.com` by the host a request arrives on: portal, account, admin and the three apps | Node 24, port 3000 |
| `neoqlick-backend/` | REST API and the video chat's WebSocket: accounts, the three apps, adult verification and suspensions, moderation | Node 24, port 4000 |
| `deploy/` | Production stack on the OVH VPS under `/srv/neoqlick` | Deployed (section 13) |
| `docs/` | This document | |

Neoqlick shares nothing with any other project: no database, API, accounts, tokens, secrets, DNS credentials, containers, coturn, analytics or admin panel (decisions 1 to 5 and 28 to 30). No page, email or asset mentions another brand (decision 7).

## 2. Principles

1. **The backend owns data and rules.** The frontend never talks to the database and never re-implements validation it can get from the API (it validates for UX, the API validates for truth).
2. **Backend-for-frontend (BFF).** The browser only talks to `*.neoqlick.com`. Server Components, Server Actions and `src/proxy.ts` call the API server-to-server. Tokens never reach browser JavaScript. The video chat's WebSocket is the one direct browser connection, and it is authorised by a single-use ticket (6.1).
3. **Secure by default.** Every API route requires authentication unless marked `@Public()`. Admin routes also require the `ADMIN` role, and two-step verification in production.
4. **Validate at the edge.** Every request body, query and param is parsed with a Zod schema (NestJS 12 Standard Schema). Environment variables are validated at boot: the API refuses to start with bad config.
5. **Modules by domain, layers inside.** Each backend module owns its controller (HTTP), service (use cases), repository (persistence) and schemas.
6. **Exact dependency versions.** No `^` or `~` in any `package.json`.
7. **Adults only, and as little data as possible.** The date of birth is checked and never stored (only the year, where an age filter needs it). Photos are re-encoded without metadata. Positions are never stored. Messages and notifications reveal nothing outside the app.
8. **Boring infrastructure.** PostgreSQL, Docker Compose, Nginx, one VPS. No managed services required to run it.

## 3. Tech stack

| Concern | Choice | Notes |
|---|---|---|
| Runtime | Node.js 24 LTS | Both apps, Docker `node:24-alpine`; `@types/node` stays on 24.x |
| Language | TypeScript 7.0.2 | TS 7.0 ships only the `tsc` executable and no programmatic API: the API builds and watches with `tsc` (no Nest CLI; `@nestjs/swagger`'s optional TS peer is overridden). Anything needing the compiler API waits for 7.1 (decision 11) |
| Backend framework | NestJS 12 (ESM) | `"type": "module"`, NodeNext resolution |
| Validation | Zod 4 via Standard Schema | `@Body({ schema })` + `StandardSchemaValidationPipe` |
| ORM | Prisma 7.10.1 + `@prisma/adapter-pg` | Not 8.x RC (npm's `latest` tag points at it). Generator `prisma-client`, output `src/generated/prisma`, URL in `prisma.config.ts` |
| Database | PostgreSQL 18 | |
| Auth | JWT access token (15 min) + rotating refresh token (30 days) | Argon2id; TOTP; passkeys (WebAuthn) |
| API docs | `@nestjs/swagger` 12 | Swagger UI at `/docs` in development |
| Logging | `nestjs-pino` | JSON in production, request IDs |
| Rate limiting | `@nestjs/throttler` | 100 requests a minute per IP globally; every public route that changes something has its own stricter `@Throttle`, enforced by `common/throttle-coverage.spec.ts` |
| Health | `@nestjs/terminus` | `GET /v1/health` checks the database |
| Email | Nodemailer (SMTP) | Mailpit in development |
| Images and video | `sharp`, `ffmpeg` | Photos re-encoded to WebP; Cruising videos transcoded to H.264/AAC |
| Realtime | `ws` | The video chat's signaling; media is WebRTC with coturn |
| Push | `web-push` | VAPID |
| Backend tests | Vitest + `unplugin-swc` + Supertest | Unit specs next to the code, e2e in `neoqlick-backend/test` |
| Frontend | Next.js 16 (App Router) + React 19 | `src/proxy.ts` (formerly middleware) |
| i18n | `next-intl` 4 | Six languages on some hosts (4.3) |
| Styling | CSS Modules + design tokens | No Tailwind, no UI kits |
| Fonts | `next/font/local` | Montserrat, IBM Plex Sans, JetBrains Mono, latin subsets self-hosted (OFL) in `src/assets/fonts`; no request reaches Google |
| Map | Leaflet 1.x (npm) | OpenStreetMap tiles, Cruising only |
| Lint / format | oxlint + Prettier | `singleQuote`, `trailingComma: all`, `printWidth: 100` |
| Frontend tests | Vitest (node) + Playwright (Chromium) | Unit tests next to the code; browser tests in `neoqlick-frontend/e2e` against the dev stack |
| CI | GitHub Actions | Backend, Frontend and Attribution workflows (section 14) |

## 4. Hosts, brand and languages

### 4.1 Hosts

| Host | What it is | Session |
|---|---|---|
| `neoqlick.com`, `www.neoqlick.com` (301 to the apex) | Portal: the three apps, company details, contact, legal pages, safety contact page | none (public) |
| `account.neoqlick.com` | Sign-up, sign-in, recovery and every account setting; the single sign-on authority (5.3) | its own |
| `cruising.neoqlick.com`, `swipe.neoqlick.com`, `videochat.neoqlick.com` | The apps | its own, from single sign-on |
| `admin.neoqlick.com` | The moderation panel (section 8) | its own (own sign-in page today; see 5.3) |
| `api.neoqlick.com` | The API, base path `/v1` | Bearer token |

Any other subdomain of the main host answers 404. A request by IP address or `localhost` is the portal and is never redirected. In development the hosts are `*.neoqlick.localhost:3000` (browsers resolve `*.localhost`), with `SITE_URL=http://neoqlick.localhost:3000`.

Old hosts of the product Neoqlick was split from are not served or redirected by anything in this repository.

### 4.2 Host table and routing

`src/lib/hosts.ts` classifies every host from the request's host and `SITE_URL`: `portal` (the main host and anything that is not one of its subdomains), `account`, `admin`, `app` (the first label is one of `NEOQLICK_APPS`: `cruising`, `swipe`, `videochat`) or `site` (any other subdomain, answered 404). `webapps.ts`, `account-host.ts`, `admin-host.ts` and `sso.ts` hold the per-kind rules; `src/proxy.ts` applies them; `src/proxy.test.ts` and `src/lib/routing.test.ts` pin them.

- Route folders are `app/[locale]/{neoqlick,account,admin,cruising,swipe,videochat,auth}`. A host drops its folder name from its addresses: `videochat.neoqlick.com/es/room` is the route `/es/videochat/room`, `account.neoqlick.com/es/security` is `/es/account/security`, `admin.neoqlick.com/es/users` is `/es/admin/users`, `neoqlick.com/es/legal` is `/es/neoqlick/legal`. Old addresses that still carry the folder name redirect to the short ones.
- On an app host, `/login` and `/register` go to the account host; the app's other auth pages (`forgot-password`, `reset-password`, `confirm-email`) redirect to the same address on the account host. The admin host serves its own `login` page and sends account recovery to the account host.
- The portal pages are `/` (the three apps as cards with an "18+" warning; a company block with the trade name, the operator's details and `hello@neoqlick.com`; legal links), `/legal`, `/privacy` (the account-level policy), `/terms` (the account terms) and `/safety-contact` (the trusted-contact page of Cruising's safety alerts, 6.3). There is no contact form: the contact is the email address. The legal pages render only when `LEGAL_OWNER_NAME` is set.
- `robots.txt`, `sitemap.xml` and `manifest.webmanifest` answer per host.

### 4.3 Languages

`src/lib/locales.ts` decides what a host speaks: **six** (`en`, `es`, `fr`, `de`, `it`, `pt`) on the portal, the account host and Cruising; **English and Spanish** on Swipe, Videochat and the admin panel. A request in a language its host does not speak redirects to the same path in English. English is the default; the locale prefix is always present. Translations are made from the English texts and are to be reviewed by native speakers, above all the legal texts. `Locale` in the database has all six values: account emails fall back to English where an app has no translation. The tagline is never translated.

### 4.4 Brand and tokens (decision 7)

- **Name:** Neoqlick; wordmark `neoqlick` in lowercase, Montserrat SemiBold converted to paths (SVG). **Tagline:** "Closer than you think", always English, sentence case, no final period, never placed next to the logo. It is the constant `NEOQLICK_TAGLINE` in `src/lib/neoqlick-tagline.ts`, never a message. It shows in the portal footer and closing band, the portal's description, Open Graph title and manifest.
- **Logo, concept "Connection":** two overlapping circles and their lens in a 64×64 viewBox: circles `cx=24` and `cx=40`, `cy=32`, `r=18`; lens `M32 16.1 A18 18 0 0 1 32 47.9 A18 18 0 0 1 32 16.1 Z`; violet left, coral right, grape lens; on dark backgrounds the violet is lavender. The asset pack is in `neoqlick-frontend/public/neoqlick/` (SVG, PNG, favicons, maskable icons, `theme.css`). The installable apps' icons are the mark on night.
- **Colours:**

  | Token | Value |
  |---|---|
  | `--color-brand` violet (buttons, links, focus) | `#7C3AED` |
  | `--color-brand-dark` (hover, eyebrows) | `#5B21B6` |
  | `--color-brand-light` lavender (accents on dark) | `#A78BFA` |
  | `--color-accent` coral (badges, highlights; text on it is ink, never white) | `#FF5A7A` |
  | grape (the lens) | `#2B0F4D` |
  | `--color-night` (dark surfaces) | `#1A1033` |
  | `--color-ink` (text, dark sections) | `#160F2B` |
  | lilac / pale violet (soft backgrounds) | `#F1ECFD` (the theme's `--color-blush` is `#F3EEFE`) |

  Text/background pairs are checked for WCAG AA by a unit test. The theme is `public/neoqlick/theme.css`, linked by the root layout; the root element carries `data-brand="neoqlick"`.
- **Fonts:** display headings Montserrat (SemiBold, Bold, ExtraBold); UI text IBM Plex Sans; code and labels JetBrains Mono.
- **No Codeqlick anywhere (decision 7).** Messages, legal texts, manifests, metadata, emails and built output must not contain `codeqlick` in any case. `src/no-codeqlick.test.ts` (unit and built output, run in CI) and `e2e/no-codeqlick.spec.ts` enforce it.
- Contact: hello@neoqlick.com.

## 5. Backend (`neoqlick-backend`)

### 5.1 Folder structure

```
neoqlick-backend/
  prisma/            schema.prisma, migrations/, seed.ts
  src/
    main.ts, app.module.ts, app.setup.ts
    config/          env.schema.ts (Zod), AppConfigService
    prisma/          PrismaService (PrismaPg adapter)
    common/          guards (JwtAuthGuard, RolesGuard), decorators (@Public, @Roles, @CurrentUser),
                     filters (problem details), schemas, storage (private files, image types),
                     websocket (ws, TURN credentials), webapps.ts, sso-clients.ts, disk-space.ts,
                     disposable-email.ts, user-agent.ts, coverage specs
    modules/
      auth/          login, refresh, register, 2FA, passkeys, SSO, sessions, account, avatars
      users/         admin user management
      adult/         shared verification, suspensions, blocks, cross-app history (section 7)
      videochat/     controller, service, WebSocket gateway, Matchmaker, push, stats, suspicious
      swipe/         controller, service, photos, push, chat guard, admin
      cruising/      spots, social, media, community, safety, insights, rooms, notifications, admin
      mail/          MailService, email-layout.ts
      activity/      activity log (admin)
      errors/        error log and CSP reports
      health/
  test/              e2e specs (Supertest against a real database)
```

Layers: controller → service → repository → `PrismaService`. Only repositories touch Prisma. Relative imports end in `.js`.

### 5.2 Data model

Prisma schema, snake_case table names, UUID primary keys, `timestamptz(3)` dates. Everything that hangs from a `User` cascades with it.

- **Accounts:** `User` (`email` unique, `passwordHash`, `name`, `username?` unique, `birthYear?`, `adultConfirmedAt?`, `gender?` (WOMAN · MAN · NONBINARY), `country?`, `avatarKey?`, `role` ADMIN · CLIENT (`CLIENT` means a member: no staff rights), `isActive`, `locale` EN · ES · FR · DE · IT · PT, TOTP fields, `signupApp?`, `termsVersion?`, `termsAcceptedAt?`), `Session` (refresh-token families, with `client` and `parentFamilyId` for single sign-on), `SsoCode`, `Passkey`, `WebAuthnChallenge`, `PasswordResetToken`, `EmailChangeToken`, `SignupToken`.
- **Operations:** `ActivityLog` (admin audit), `ErrorGroup` (grouped website errors and CSP reports).
- **Videochat:** `VideochatProfile`, `VideochatReport`, `VideochatBlock`, `VideochatLike`, `VideochatSanction`, `VideochatAppeal`, `VideochatCallLog`, `VideochatActiveDay`, `VideochatPushSubscription`.
- **Swipe:** `SwipeProfile`, `SwipePhoto`, `SwipeVote`, `SwipeMatch`, `SwipeMessage`, `SwipeReport`, `SwipeBlock`, `SwipeTakedown`, `SwipePushSubscription`, `SwipeBlockedHash`.
- **Cruising:** `CruisingProfile`, `CruisingSpot`, `CruisingSpotHour`, `CruisingReview`, `CruisingReviewVote`, `CruisingReport`, `CruisingTakedown`, `CruisingMedia`, `CruisingBlockedHash`, `CruisingCheckIn`, `CruisingNicknameChange`, `CruisingConversationStart`, `CruisingConversation`, `CruisingMessage`, `CruisingBlock`, `CruisingFavorite`, `CruisingAlert`, `CruisingPushSubscription`, `CruisingTrustedContact`, `CruisingTimer`, `CruisingHealthCenter`, `CruisingMeetup`, `CruisingMeetupAttendee`, `CruisingTrip`, `CruisingSafetyAlert`, `CruisingSafetyVote`, `CruisingAlbumGrant`, `CruisingRoomMessage`, `CruisingWink`, `CruisingProfileView`, `CruisingNotification`.
- **Adult (shared):** `AdultVerification`, `AdultSuspension`, `AdultSuspensionReview`, `AdultBannedEmail`; enums `AdultApp` (CRUISING · SWIPE · VIDEOCHAT), `AdultVerificationStatus`, `AdultSuspensionCategory`.

There are no realms: one user base, one brand. Registration creates `CLIENT` accounts only; `ADMIN` accounts are created by the seed or by an admin (5.3, section 8). Each app's entry creates its profile row (6.1 to 6.3). The date of birth is never a column: only its year is kept, once, on the account (5.5).

### 5.3 Authentication

```mermaid
sequenceDiagram
  participant Br as Browser
  participant Web as Next.js (BFF)
  participant Api as NestJS API
  Br->>Web: POST login form (server action, account host)
  Web->>Api: POST /v1/auth/login {email, password, captcha}
  Api-->>Web: {accessToken, refreshToken, expiresIn, user}
  Web-->>Br: Set-Cookie cq_at, cq_rt (httpOnly, Secure, SameSite=Lax)
  Br->>Web: GET /en/map (cruising host)
  Web->>Api: GET /v1/cruising/me (Authorization: Bearer cq_at)
  Note over Web: proxy.ts refreshes cq_at with cq_rt when it has expired
```

- **Access token:** JWT (HS256, `JWT_ACCESS_SECRET`), 15 minutes, claims `sub`, `role`, `email`, `name`, `sid` (the session's family id). **Refresh token:** 48 random bytes, base64url, 30 days, only its SHA-256 stored. Each refresh rotates it; presenting a rotated token is treated as theft and revokes the family. Logout revokes the session. Cookie names (`cq_at`, `cq_rt`, `cq_2fa`, `cq_sso_*`) are host-only; the `cq_` prefix is historical and kept.
- **Passwords:** Argon2id, 12 to 256 characters. Login is limited to 5 a minute per IP and verifies a hash even for an unknown email, so timing reveals nothing. Deactivating a user revokes all sessions.
- **Sign-up:** `POST /auth/register` always answers `202` and emails a confirmation link; `POST /auth/register/confirm` creates the account (role `CLIENT`) and signs it in. It asks for a username, an email, a password and the **date of birth**, the only time Neoqlick asks for it (5.5). It needs `acceptTerms: true` (the account terms, stored as `termsVersion` from `TERMS_VERSION` and `termsAcceptedAt`), an optional `app` (the app the person came from, so the confirmation leads back to it), a honeypot and Turnstile. Each app asks only for its rules and consent the first time (6.1 to 6.3).
- **Bots and fake accounts:** disposable email domains are refused at sign-up and email change (`email: disposable`, package `disposable-email-domains-js`). **Cloudflare Turnstile** on sign-up and sign-in (`TURNSTILE_SITE_KEY` on the website, `TURNSTILE_SECRET_KEY` on the API; fails open if Cloudflare is unreachable; off without the keys). **Breached passwords:** every place that sets a password checks Have I Been Pwned's range API with k-anonymity (`PASSWORD_BREACH_CHECK`, fail open, never on sign-in; field error `breached`).
- **Two-step verification (TOTP):** RFC 6238, secret stored AES-256-GCM encrypted with a key derived from `JWT_ACCESS_SECRET`, ten single-use recovery codes. With it on, a correct password returns `{ twoFactorRequired, challengeToken }` (a 5-minute JWT, kept in the httpOnly cookie `cq_2fa`) instead of tokens. **Required for admins** (`ADMIN_TWO_FACTOR_REQUIRED`, true in production): `RolesGuard` answers 403 on admin routes until the admin has it set up; `/auth/*` carries no `@Roles`, so setup still works; turning it off is refused.
- **Passkeys (decision 14):** WebAuthn with `@simplewebauthn/server`. The relying party is `neoqlick.com` (`WEBAUTHN_RP_ID`, `localhost` in development), so one passkey works on every host; `WEBAUTHN_ORIGINS` defaults to the portal, the account host, the three apps and the admin host. Up to 10 per account, `residentKey: required`, `userVerification: required`. A passkey sign-in counts as both factors. Passwords are asked again to add or delete one. Admins still need an authenticator app.
- **Sessions:** `GET /auth/sessions` lists devices (one entry per app of a browser, labelled with the client); a device can be signed out, all others can, or all (`revoke-device` also ends the sessions made from it). Sessions and reset tokens are deleted 30 days after they expire.
- **New-device email:** an interactive sign-in from a browser and system pair the account has not used in about 60 days emails the account (time, browser, system, IP, a link to the account host's security page). Not sent for sign-up, single sign-on exchanges or when the agent cannot be told.
- **Single sign-on (decision 13).** The account host is where people sign in; every other host gets its own session by an authorization-code flow with PKCE, never through a cookie shared by the parent domain.
  - **Clients (`SSO_CLIENTS`, `common/sso-clients.ts`):** `cruising`, `swipe`, `videochat` and `admin`. The portal has no session; the account host is not a client. A client's callback is never read from a request: it is `<protocol>//<client host>/{locale}/auth/callback`, the client host derived from the account host.
  - **Start (client host):** the proxy turns `/{locale}/login?next=…` into a redirect to `account.<main>/{locale}/authorize?client=…&state=…&code_challenge=…&code_challenge_method=S256`; `state` (32 random bytes) and the PKCE `code_verifier` live in the httpOnly cookie `cq_sso_<state prefix>` (10 minutes, this host only). The return path never leaves the client host.
  - **Authorize (account host):** refuses an unknown client or malformed `state`/challenge; without a session it sends the person to sign in (password, two-step verification or passkey: those steps exist only there); with one it asks for a code and redirects to the callback.
  - **Code:** `POST /auth/sso/codes { client, codeChallenge }` needs a live account session that itself did not come from single sign-on. The code is 32 random bytes, stored hashed, bound to user, client, challenge and parent session, valid 60 seconds, single use. 30 a minute.
  - **Exchange:** the callback calls `POST /auth/sso/exchange { client, code, codeVerifier }` with its own client name. The API spends the code atomically, checks the verifier, the parent session and the account, and issues a new session family for that client. Every failure is `400 Invalid or expired code`; a code presented twice also revokes the session it made. On failure the callback shows `/{locale}/auth/failed`, never another redirect.
  - **Signing out:** "Sign out" on a host ends that host's session. The account host adds "Sign out of this device everywhere" and "Sign out of all devices".
  - Staging has no account host: `ACCOUNT_SSO=false` keeps sign-in on the host itself.
- **Admin sessions:** the website's admin host currently has its own sign-in page (`lib/admin-host.ts`) and host-only cookies, and does not start the flow above, although the API accepts `admin` as a client. Whether the panel should move to single sign-on is open; either way the admin routes require the `ADMIN` role and two-step verification.
- **Account data:** `GET /auth/me/export` returns everything the API keeps about the caller as JSON (account, sessions, the three apps' profiles, photos' refs and statuses, spots, reviews, check-ins, messages sent, reports made, notifications, push devices without endpoints, shared safety data, never a photo or a key). `DELETE /auth/me { password }` deletes the account and everything that hangs from it (uploaded files go within 6 hours) and emails a goodbye. Admin accounts cannot delete themselves.
- **Username:** one public name per account, the same in the three apps (5.5).

### 5.4 Errors

All errors are RFC 9457 *problem details* with `Content-Type: application/problem+json`:

```json
{ "type": "about:blank", "title": "Bad Request", "status": 400, "detail": "Validation failed", "instance": "/v1/auth/register", "errors": [{ "path": "email", "message": "Invalid email" }], "requestId": "…" }
```

Unknown errors return 500 without leaking internals; the stack goes to the logs with the request id.

### 5.5 Configuration (environment)

Validated at boot by `src/config/env.schema.ts` (the schema is the list of truth; `.env.example` mirrors it). Empty strings count as unset.

| Variable | Meaning |
|---|---|
| `NODE_ENV`, `PORT` (4000), `LOG_LEVEL` | Runtime |
| `DATABASE_URL` | PostgreSQL |
| `CORS_ORIGINS` | Comma-separated origins (the BFF is server-to-server, so this matters little) |
| `SITE_URL` | The portal (`https://neoqlick.com`), for links in emails |
| `ACCOUNT_URL` | The account host; unset: `account.` before `SITE_URL`'s host |
| `PUBLIC_API_URL` | The API as browsers and email clients reach it (`https://api.neoqlick.com/v1`) |
| `JWT_ACCESS_SECRET` (≥ 32), `JWT_ACCESS_TTL` (900), `REFRESH_TOKEN_TTL_DAYS` (30) | Tokens. Rotating the secret ends all sessions and two-step setups |
| `ADULT_BAN_HASH_KEY` | Keys the hash of a deleted, seriously suspended account's email (7); unset: derived from `JWT_ACCESS_SECRET` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` (`Neoqlick <hello@neoqlick.com>`) | Outgoing email |
| `TEAM_NOTIFY_TO` | The team's inbox: the 18+ digest, MINOR reports, removal requests |
| `MAIL_OUTBOX_DIR` | Tests only: each email is also written there as JSON |
| `UPLOADS_DIR`, `SWIPE_UPLOADS_DIR`, `CRUISING_UPLOADS_DIR` | Private file folders (avatars; Swipe photos and shared verification photos; Cruising media). Never served by name |
| `TERMS_VERSION`, `CRUISING_TERMS_VERSION` | Versions of the account terms and of Cruising's rules, terms and privacy; a new value asks everyone again. Swipe's and Videochat's versions are constants in `swipe.schemas.ts` and `videochat.schemas.ts` |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME` | The first admin, created by `npm run db:seed` |
| `ADMIN_TWO_FACTOR_REQUIRED` | Admins need two-step verification (production: true) |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS` | Passkeys (5.3) |
| `PASSWORD_BREACH_CHECK` | Check new passwords against Have I Been Pwned (production: true) |
| `VIDEOCHAT_ORIGINS` | `Origin`s allowed to open the video chat's WebSocket |
| `VIDEOCHAT_AGE_VERIFICATION_REQUIRED` | Only people with `ageVerifiedAt` may use the video chat (default off) |
| `TURN_SECRET`, `TURN_URLS` | coturn's `static-auth-secret` and the STUN/TURN URLs handed to browsers |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:hello@neoqlick.com`) | Web Push for the three apps; unset: push is off |
| `DISK_LOW_GB` (30), `DISK_MIN_GB` (15) | Free disk under which Cruising warns, then refuses uploads (507) |
| `LEGAL_TRADE_NAME`, `LEGAL_OWNER_NAME`, `LEGAL_OWNER_TAX_ID`, `LEGAL_OWNER_ADDRESS` | The operator in the emails' footer; the legal pages render only with a holder name |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile; unset: off |

The website's own variables (`neoqlick-frontend/src/lib/env.ts`): `API_URL`, `SITE_URL`, `NEXT_PUBLIC_SITE_URL`, `ACCOUNT_URL`, `PUBLIC_API_URL`, `UMAMI_URL`, `UMAMI_WEBSITE_ID`, `LEGAL_OWNER_NAME`, `LEGAL_OWNER_TAX_ID`, `LEGAL_OWNER_ADDRESS`, `TRADE_NAME`, `VIDEOCHAT_WS_URL` (unset: `wss://<page host>/ws` in production), `TURNSTILE_SITE_KEY`, `ACCOUNT_SSO`, `CSP_ENFORCE` (11). Only `NEXT_PUBLIC_SITE_URL` may reach the browser.

### 5.6 Background work

In-process timers (`setInterval`, unref'd), one API instance. They are idempotent and log failures instead of throwing.

| Work | Every |
|---|---|
| Delete expired sessions and reset/confirmation tokens | twice a day |
| Delete orphan avatar, Swipe, Cruising and verification files (files no row points to) | 6 hours (files younger than an hour are kept) |
| Swipe and Cruising unread-message emails (15 minutes unread, once per conversation) | 10 minutes |
| Team digest: one email "18+ apps: N things waiting", only when something is new, at most once an hour | 30 minutes |
| Videochat: ping sockets, pair people already waiting, peak-time check | 30 s, 5 s, 5 min |
| Videochat push when someone has waited alone 20 s | on event |
| Videochat statistics cleanup (data older than 180 days) | twice a day |
| Cruising: timers ("Check on me"), check-in cleanup, meetup/trip/alert/room-message/alert-row cleanup, hourly decay of busiest-hours counters, ffmpeg transcode queue | minutes to hourly |
| Adult: delete expired banned-email hashes and orphan verification photos | hourly |
| Error log cleanup | daily |

### 5.7 Email

- Sender `Neoqlick <hello@neoqlick.com>` through OVH's SMTP (`ssl0.ovh.net:465`) with the mailbox's own credentials; Reply-To the same address. DNS on `neoqlick.com`: MX of the mailbox, SPF (`v=spf1 include:mx.ovh.com ~all`), DKIM (the key OVH gives) and DMARC (`v=DMARC1; p=none; rua=mailto:hello@neoqlick.com`, raised to `quarantine` after two clean weeks). The mailbox and the records are owner tasks.
- `modules/mail/email-layout.ts` renders every email as plain text plus branded HTML (Neoqlick header with the logo PNG served by the website at `/email/neoqlick-logo.png`, the violet button, the night footer, "Neoqlick", `hello@neoqlick.com`, the operator's details) in the six languages. Links use `ACCOUNT_URL` and the apps' hosts.
- Emails reveal nothing outside the app: no spot name, nickname, photo or message text, so a glance at the inbox gives nothing away. The team's decisions (verification, takedown answers, suspensions) are always mailed; optional ones (match, "me encanta", unread messages, favourites' activity, spot published) respect each profile's `emailAlerts`. Cruising's trusted-contact emails name "Neoqlick's safety alert", not the app.
- **Planned:** optional emails will carry `List-Unsubscribe` (RFC 8058 one-click) to `PUBLIC_API_URL/email/unsubscribe?token=…`; today the switches are in each app's settings and there are no unsubscribe endpoints.

### 5.8 Error log and CSP reports (`modules/errors`)

`POST /errors` (the website reports a server or browser error, 30 a minute per IP) and `POST /csp-reports` (CSP violation reports, forwarded by the website's `/api/csp-report`) are public, grouped into `ErrorGroup` by fingerprint. Admins list, read, resolve and reopen groups through `/admin/errors` (API only; there is no panel page yet). An `HttpException` with a 5xx is a known state and is not logged as an error.

### 5.5 One profile for the three apps (decision 33)

People give their details once. The account (`User`) owns **username, age, gender and country**; the apps read them and never ask for them again. What only makes sense in one app stays there: Swipe's bio, `seeking` and filters, Videochat's `seeking`, language and interests, Cruising's bio and `lookingFor`.

- **Age.** The date of birth is asked **only at sign-up** (or once on the completion page below). The API checks it (under 18: 403 and nothing stored; over 120 or malformed: 400 on `birthDate`) and keeps only `birthYear` and `adultConfirmedAt`; `SignupToken` carries the year, never the date. The member can correct it on the account host's profile page (owner's decision 2026-11-30) by giving the date again: the same check runs, under 18 is refused with nothing changed, only the year is kept, and it reaches the app profiles at once. An admin can correct it too (`PATCH /admin/users/:id { birthYear }`, by year, so the year of the 18th birthday is refused; 409 when the person never gave one: an admin cannot stand in for that declaration). Both are logged with the old and new year (`account.birth_year_changed`, `user.birth_year_changed`), so the team can see an age that keeps changing. The sign-up form has no separate "I am 18" checkbox. No app shows a date or birth year field; only sign-up, the completion page and the account's profile do.
- **Username.** Chosen at sign-up, required: 3 to 20 of `a-z`, `0-9`, `_` (Cruising's pattern, so it works in every app; usernames with a `.` from before stay valid on the account until changed, but do not enter Cruising). The sign-up form and the profile page say that it is the name shown in the three apps. One availability rule for every place that sets it (`UsernameService.problem`): not reserved (the platform's and Cruising's reserved words; admins may take them), not another account's username, not another member's Cruising nickname, and not held for another member by the 14-day hold. Setting it writes `User.username` and the three `nickname` mirrors in one transaction (Videochat's is hidden until the member turns on "show my username", because it would name them to strangers on camera; a hidden one stays hidden), holds the old username and the old Cruising name for their owner for 14 days (`CruisingNicknameChange`, also for accounts without Cruising; the latest five per account, so renames cannot squat names), and re-checks the verification (`nameChanged`). It can be changed but not removed (`null` → 400 once set). `PATCH /cruising/profile` and `PUT /swipe/profile` no longer take a name.
- **At sign-up** a taken or reserved username answers 409/400 on `username` before the email is looked up, so the answer says nothing about the email (a username is public). The name is not held while the email is unconfirmed: if someone took it meanwhile, the account is created without it and the person chooses another on the completion page.
- **No real name at sign-up.** `User.name` starts as the username; it can be edited in the profile. It is never shown in the apps.
- **Gender and country** are optional, edited on the account host's profile page or in any app's settings; saving them anywhere writes the account and the app profiles that exist (`AccountProfileService`), and an app's entry copies them into its new profile. Every form offers the same full ISO country list, shows its own value (the account's on the account page, the app's in an app) and sends a field only when the person changed it; one that is not sent stays unchanged, and clearing the country turns off the "only my country" filters. 409s carry a `code`: `ACCOUNT_INCOMPLETE`, `USERNAME_TAKEN` or `ALREADY_SET`.
- **Completion page** (`account.<main>/{locale}/complete`; on the host itself when `ACCOUNT_SSO=false`): for accounts without an age (`birthYear` and `adultConfirmedAt`) or a username valid in every app (made by the seed, by an admin or before this decision). It asks only for what is missing. The single sign-on authorize step sends an incomplete account there and continues afterwards (not for the `admin` client); an app that gets `ACCOUNT_INCOMPLETE` sends the person there with `?app=<app>` and it returns to that app's home (never to an address from the request).
- **Entry to an app** is one screen without data: the app's rules, and the explicit consent to special category data where the app asks for it today, recorded per app. Consent under GDPR art. 9 has to be specific, so one tick at sign-up does not replace it. The same screen asks again when the app's terms version changes.
- **Places keep their own list.** Spots, imports, trips, meetups, rooms and health centres accept only the 41 countries of `PLACE_COUNTRIES`; the full ISO list is for people's own country.
- **Safety timers do not wait for terms.** A running "Check on me" timer can be seen, extended and ended, and a trusted contact removed, with old terms or while suspended, in the API and above Cruising's entry and suspension screens; starting one needs the current terms.
- **Existing accounts.** The migration fills `User.birthYear` from `CruisingProfile`/`SwipeProfile` (the later year when they differ), `adultConfirmedAt` from the earliest app entry, `gender` from Swipe, then Videochat, `country` from Swipe, then Videochat, then Cruising, and an empty username from the Cruising nickname when it is free as a username. It **renames nobody**: an account whose Cruising nickname differs from its username keeps both until it next changes its username, because joining two names people chose separately would link them without asking.

## 6. The apps

All three apps share these rules: signed-in accounts only (apart from the public pages named below); entry before use (an account with its age confirmed, 5.5, and the app's rules and terms; a new terms version asks again; no app asks for an age or a name); no identity document (declared age, decision 23, so the safeguards rest on the team's review); explicit sexual content between consenting adults is allowed; minors, non-consent, recording without permission, harassment, hate and anything illegal are not. There are no payments (decision 18). Public pages are indexed with `rating: adult`.

### 6.1 Videochat (`modules/videochat`, `videochat.neoqlick.com`)

A random 1:1 video chat, with contacts and group calls. Decision 16.

- **Entry:** `PUT /videochat/me { acceptTerms, termsVersion }` (409 for an old version; 409 with `code: "ACCOUNT_INCOMPLETE"` when the account lacks its age or a username valid in every app, 5.5). `VIDEOCHAT_AGE_VERIFICATION_REQUIRED=true` also requires `ageVerifiedAt` (a real age check by a provider or the team: `PUT /admin/videochat/users/:userId/age-verification`; off by default). The badge is not age verification.
- **Media never touches the server:** WebRTC browser to browser, or through **coturn** when no direct path exists. The API hands out STUN/TURN URLs (`TURN_URLS`) and TURN credentials valid 12 hours (`<expiry>:<userId>` signed with HMAC-SHA1 of `TURN_SECRET`).
- **Signaling:** a WebSocket at `/v1/videochat/ws` on the API's HTTP server (`ws`, no Nest adapter); Nginx maps `wss://videochat.neoqlick.com/ws` to it. It accepts only `Origin`s in `VIDEOCHAT_ORIGINS`, at most 5 sockets per IP and 64 KB per message, and a socket must send `{ type: 'auth', ticket }` within 5 s. The **ticket** comes from `POST /videochat/ticket`, which the website calls server-side: 32 random bytes, single use, 30 s, kept hashed in memory. One live socket per account (a new one closes the old, 4409). Pings every 30 s drop dead sockets.
- **Matching** is in memory (`Matchmaker`; one API instance; scaling out would need a shared store). A `join` pairs with a compatible waiting person, ranked by: someone not met in the last 24 hours, then most interests in common, then longest wait; among the best three it picks at random. Never two sockets of one account, two people who blocked each other, or the same pair within 60 s. Filters hold both ways: each person's gender is in the other's `seeking`, and each one's "same country/language only" is met. After 30 s with filters on, the room offers "Search without my filters this time" (`widen`).
- **Messages:** browser → server `auth`, `join`, `next`, `leave`, `widen`, `like`, `call`, `answer`, `signal`, `chat` (≤ 500), `typing`, `react` (six fixed emojis), `report`, `block` and the group messages; server → browser `ready`, `online`, `waiting`, `matched`, `liked`, `mutual`, `calling`, `incoming`, `call-ended`, `signal`, `chat`, `partner-left`, `reported`, `blocked`, `suspended`, `error { code }`. Limits per socket: 400 messages/min (over it, closed 4429), 20 `next`/min, 20 chat messages/10 s, 200 signals/min, 5 reports or blocks/min; tickets 10/min per account and 30/min per IP.
- **Report and block** act on the current partner or the one of a call that ended less than 5 minutes ago, and end the call. A report keeps the call's last 30 text messages. **Suspension:** automatic after reports from 3 different people within 24 hours, and at once after one MINOR report (which emails the team); both last until the team reviews them and stay per app (7). The team suspends for 24 hours, 7 days, 30 days or for good. A suspended account is disconnected (4403) and gets no tickets.
- **Mutual contacts:** during a call or up to 5 minutes after, "I like them" (`like`); when both have, they become contacts (`VideochatLike` rows both ways). A person can call a connected, free contact (`call`/`answer`, rings 30 s). Removing a contact deletes the caller's like; blocking deletes both.
- **Group calls:** up to 4 mutual contacts as a mesh over the same socket (`group-invite`, `group-answer`, `group-signal`, `group-leave`, `group-chat`, per-member report and block with the same suspensions as 1:1). Member ids are per connection, never account ids. Not in the statistics.
- **Profile and filters:** a nickname (the account's username), gender (WOMAN · MAN · NONBINARY, optional), `seeking`, country, language, "same country/language only", up to 5 interests from a fixed list (including a 18+ group; no free text, so nothing to moderate). `matched` carries `{ nickname, gender, country, language, interests, verified }`.
- **Appeals:** a suspended person appeals once per suspension (a message ≤ 2,000 characters); the team accepts (lifts) or rejects with an optional answer; the person is emailed. Every suspension and lift is a `VideochatSanction`.
- **Experience:** a public online count (`GET /videochat/online`), reconnect with backoff, mobile layout (switch camera, full screen, weak-connection badge, wake lock), and an installable app (`/manifest.webmanifest`, "Install the app"). Web Push, opt-in per device: "Someone is waiting in the video chat" when someone waited alone for 20 s (at most once per 6 hours per account), and opt-in peak-time alerts (`peakAlerts`), both with texts that carry no name. Subscriptions are `VideochatPushSubscription` (up to 10 per account; gone ones are deleted on 404/410). The service worker `/videochat-sw.js` only shows notifications. Chat translation runs in the browser (Translator API); nothing is sent to a server.
- **Verified badge:** see section 7; a tick next to the nickname in `matched`, contacts and calls.
- **Statistics (admin):** anonymous aggregates only: `VideochatCallLog` (start, end, length, average wait; never who) and `VideochatActiveDay` (which account used it on which day), both deleted after 180 days. The person's own week (`GET /videochat/stats`): chats, likes received, new contacts.
- **Suspicious accounts (admin):** a score from reports, calls skipped at once, machine-like volume, disposable email and new accounts with many calls; listed from a score of 3, with "not suspicious" hiding it for 30 days.
- **Ads and SEO:** banner zones, never on screen with a call (section 12); the landing and `/rules` are indexed (JSON-LD, keyword titles, FAQ); room, contacts and settings are `noindex`.
- **Data:** `VideochatProfile` (`adultConfirmedAt`, `termsVersion`, `termsAcceptedAt`, `ageVerifiedAt?`, suspension fields, `nickname?`, `gender?`, `seeking[]`, `country?`, `language?`, filters, `interests[]`, `peakAlerts`, push timestamps, `suspicionClearedAt?`), `VideochatReport` (reason MINOR · NON_CONSENSUAL · ILLEGAL · HARASSMENT · HATE · SPAM · OTHER; status OPEN · DISMISSED · ACTIONED; `transcript` JSON), `VideochatBlock`, `VideochatLike`, `VideochatSanction`, `VideochatAppeal`, `VideochatCallLog`, `VideochatActiveDay`, `VideochatPushSubscription`.

### 6.2 Swipe (`modules/swipe`, `swipe.neoqlick.com`)

Adults share intimate photos of themselves; others swipe them (right likes, left skips); two people who liked a photo of each other match and can chat. Decision 17.

- **Entry:** like Videochat (`PUT /swipe/me`, without `birthDate`; the age filter uses the account's birth year; `SWIPE_TERMS_VERSION`).
- **Verification before uploading:** to upload, a person first has an approved account-level verification (section 7). Moderators reject anyone who does not clearly look adult.
- **Photos:** up to 10 active public photos and up to 5 in a private album per person, 10 uploads a day, JPEG/PNG/WebP up to 10 MB with explicit consent ("only I appear, I am 18+, I took it or let it be taken, I want it here"). The browser shrinks them first (Nginx takes 1 MB). The API re-encodes with `sharp` (rotation applied, ≤ 1600 px, WebP, **metadata stripped**), computes a 64-bit dHash and refuses images within 6 bits of a blocked hash, and burns the nickname, the photo's ref and `swipe.neoqlick.com` into a corner (the hash is taken before). Files live in `SWIPE_UPLOADS_DIR` as `<uuid>.webp`, mode 0600. Every photo starts PENDING and only the team publishes it (LIVE).
- **Seeing photos:** `GET /swipe/photos/:id/file` streams one to its owner, an admin or a person who can see it in the deck (LIVE, not blocked either way, owner not suspended); album photos only to people matched with the owner; otherwise 404. The website proxies it with `Cache-Control: private`. Cards carry a watermark overlay; images cannot be dragged or long-pressed; a profile switch blurs photos until tapped.
- **Deck and matches:** 10 LIVE photos at a time, never my own, already voted, blocked or from a suspended owner, filtered by `seeking`, an age range (18 to 99, from the birth year) and "only my country". A like counts on the photo; when the owner has liked one of mine, a match is created once and returned with the vote. A «me encanta» (`superLike`, 3 a day) tells the owner (email and push) and puts the voter's photos first in the owner's deck. `POST /swipe/votes/undo` undoes the last vote (under 10 minutes, no match). A match's chat is text only (≤ 1000 characters, 20 a minute), polled every 4 s. Until each person has sent 5 messages, a phone number, email, link or outside app or handle is refused (scams). Ending a match deletes its chat; blocking hides both people from each other.
- **Reports:** MINOR · NON_CONSENSUAL · STOLEN · ILLEGAL · HARASSMENT · SPAM · OTHER, 20 a day, from a card or a chat (the last 30 messages are saved). MINOR, NON_CONSENSUAL and STOLEN hide the photo at once until reviewed; MINOR emails the team. The team dismisses or acts: remove the photo, block its image, suspend the person (24 h, 7 d, 30 d, permanent).
- **Removal requests (DSA):** a public form (`POST /swipe/takedown`, no account, 5 a minute per IP, honeypot): a matching photo ref hides it at once; answered from the admin within 24 hours (remove and block the image, or close and restore); the person is emailed the answer.
- **Push and installable app:** `/swipe-sw.js` shows notifications for a new match, message and «me encanta» (`SwipePushSubscription`; `PUT/DELETE /swipe/push`). Texts reveal nothing.
- **Privacy:** the date of birth is not stored; files reach browsers only through the access checks; the export includes the profile, photos (refs and statuses), likes given, messages sent and reports made; deleting the account deletes everything (files within 6 hours). Own legal texts (`/terms-of-use`, `/privacy-policy`, `/rules`, `/takedown`) name the operator and the special category data (sex life, GDPR art. 9.2.a, explicit consent at upload), OVHcloud as the only processor and the rights.
- **Data:** `SwipeProfile` (`nickname`, `gender`, `seeking`, `interests`, `bio`, `birthYear`, `country`, filters, `blurPhotos`, `emailAlerts`, suspension fields), `SwipePhoto` (`status` PENDING · LIVE · REJECTED · HIDDEN, `inAlbum`, `watermarked`, hash), `SwipeVote`, `SwipeMatch`, `SwipeMessage`, `SwipeReport`, `SwipeBlock`, `SwipeTakedown`, `SwipePushSubscription`, `SwipeBlockedHash`.

### 6.3 Cruising (`modules/cruising`, `cruising.neoqlick.com`)

Worldwide, six languages: a directory of gay cruising spots on a map with members' reviews, and a members' social network around it. Decisions 19 and 23. Built in six phases; all are in the code.

**Entry.** Browsing the map, spot pages, place lists, `/health` and search needs no account. Proposing a spot, reviewing or reporting as a member, and everything social needs a signed-in, complete account (5.5) that has entered: the rules, explicit consent to special category data (sexual orientation and sex life, GDPR art. 9.2.a, a separate checkbox) and `CRUISING_TERMS_VERSION`. Entry creates the `CruisingProfile`. Everything about presence, people or places' activity is only for entered members and respects blocks both ways; suspended members are hidden. Texts members write go through the contact filter (no phone number, email, link, outside app or handle) and can be reported.

**Directory (phase 1).**
- A spot has a `slug` (never changes), `name`, `type` (BEACH · PARK · FOREST · REST_AREA · SAUNA · BAR_CLUB · CINEMA · OTHER), `lat`/`lng` (5 decimals), `countryCode`, `city`, `description` (≤ 1000), `bestTimes`, `tags` (NUDIST · DAY · NIGHT · PARKING · PUBLIC_TRANSPORT · HARD_ACCESS · LIT · SECLUDED · INDOOR · ACCESSIBLE · GLORY_HOLES · DARKROOM), `openingHours`, `tips`, `status` PENDING · LIVE · REJECTED · HIDDEN · REMOVED, `ratingAvg`, `ratingCount`, and a time zone computed from its coordinates. A member proposes up to 5 a day. **Every spot starts PENDING and only the team publishes it or rejects it with a reason** (never near schools, playgrounds or places for children; moderators reject when in doubt). The proposer edits or deletes their own PENDING or REJECTED spot; a LIVE spot is corrected through a WRONG_INFO report; a REMOVED spot is final.
- **Map:** Leaflet with OpenStreetMap tiles and the required attribution. `GET /cruising/spots?bbox=` returns up to 500 LIVE spots (public). The device's position only centres the map and is **never sent to the API**. The map asks only for whole cells of a 0.25° grid, so no request reveals where the view is centred. Only Cruising's host allows `geolocation=(self)` and the tile host in `img-src` (section 11).
- **Reviews:** one per member per spot, rating 1 to 5, text ≤ 1000, published at once (post-moderation), 10 a day, visible only to entered members (the public page shows the average and count). Helpful votes sort them; contributor badges (Explorer, Guide, Helpful, Local) come from counters.
- **Reports:** spot, review, profile, conversation, media, meetup, alert, room message. Reasons MINOR · ILLEGAL · DANGER · WRONG_INFO (spots only) · HARASSMENT · SPAM · OTHER (media adds NON_CONSENSUAL · STOLEN), 20 a day. MINOR and ILLEGAL hide the target at once; MINOR emails the team. The team dismisses or acts (remove, suspend 24 h / 7 d / 30 d / permanent). A suspended member can browse but cannot propose, review, report, check in or message.
- **Removal requests (DSA):** `POST /cruising/takedown`, public, 5 a minute per IP, honeypot; a matching LIVE spot is hidden at once only for MINOR or ILLEGAL; answered within 24 hours.
- **Places and spot pages:** `/places`, `/places/<country>/<city>`, `/spots/<slug>` are public and indexed (JSON-LD `Place`, canonical and hreflang on the app's host); `GET /cruising/sitemap` feeds the sitemap.
- **Own content for some cities (Madrid and Barcelona first):** `src/content/cities` holds, per city (`es/madrid`, `es/barcelona`) and per language (all six), an introduction, a paragraph on how the places are grouped, four safety and respect notes and five frequently asked questions, all written by hand and general (no claim about a venue, hours, prices, crime or police). The shape is typed and complete in six languages, so a city is added by adding a file and one line to the index; a city without one renders as before. The page adds what only the data can say: the places by type with their counts (the type links are the page's own filter) and links to truly nearby cities (a configured slug list, kept to slugs the places list has; Barcelona: Sitges), or, when a city has none nearby (Madrid), to the country's largest cities by count; the section is skipped when there is nothing to link. The text never claims that the team checked every place (team imports skip the review queue), says the date of birth is checked at sign-up and only the year kept, and says the map's tiles come from OpenStreetMap's servers. Neither the text nor these sections describe outdoor spots or encourage anything unlawful: they remind of the law, consent, no minors, privacy, sexual health and the safety timer. The questions are also sent as `FAQPage` JSON-LD built from the very array that is rendered, so the markup equals the visible text. A filtered view (`?type=`) shows neither the long text nor the JSON-LD: it is `noindex` and canonical to the city, and repeating them there would only duplicate the page. The texts speak to the reader as the app does (tu in French and Portuguese, du in German) and use the app's own labels (the "Check on me" timer and its translations), which a test reads from the messages. Like 4.3's translations, the Madrid and Barcelona texts are pending review by native speakers, and a new city's text needs that review before it ships.
- **Search:** `GET /cruising/search?q=` returns up to 8 places and 8 spots (text only, nothing about the searcher's position). Map filters: type, tags, minimum rating.
- **Seeding:** the team adds spots without the review queue: `POST /admin/cruising/spots` and `POST /admin/cruising/spots/import` (CSV or GeoJSON, ≤ 2 MB and 500 rows, dry run, duplicates within 100 m skipped (for venues, saunas, bars and cinemas, only with a matching name too: decision 31), one transaction).

**Social (phase 2).**
- **Profile:** `nickname` (unique, 3 to 20 of `[a-z0-9_]`, reserved words refused), `bio` ≤ 160, `country`, `lookingFor` (CHAT · FRIENDS · DATES · FUN · GROUP), `showAge`. A nickname is needed for check-ins and messages; it can be changed at any time with no limit, and the old one stays reserved for its owner for 14 days (`CruisingNicknameChange`). It mirrors the account's username and is changed on the account (5.5); the pages call it "username". Conversations, blocks, reports and check-ins follow the account, not the nickname.
- **Check-ins:** "I'm here" at a LIVE spot for 1, 2 or 3 hours, one active per person, optional `anonymous`, 10 a day. The person's position is never stored or asked for: a check-in is the spot and nothing else.
- **Messages:** a conversation between two members (`userAId` < `userBId` unique), text ≤ 1000, 20 a minute, 10 new conversations a day (counted in `CruisingConversationStart`). Until each side sent 5 messages the contact filter applies. Polled every 4 s; unread messages email once after 15 minutes; leaving a conversation deletes it for both.
- **Blocks** hide both people from each other everywhere and are lifted from the blocks list. Shared with the other apps (section 7).

**Favourites, alerts and presence (phase 3).** Up to 100 favourites; a check-in alerts members who saved the spot ("Someone is at one of your favourite spots", never who), at most one per spot every 3 hours and 10 a day, by Web Push (`CruisingPushSubscription`, up to 5 devices) or, without a device, a daily email that is off by default. "Active now" (`GET /cruising/active`) is members-only, on the map's grid.

**Photos and videos (phase 4).** Up to 12 photos and 4 videos (60 s) of the member on their profile, 20 uploads a day, explicit consent at every upload, **published at once and reviewed afterwards** (post-moderation): every new item enters the team's "New media" queue. Photos follow Swipe's pipeline. Videos are transcoded one at a time at low priority with `ffmpeg` (H.264/AAC MP4, ≤ 720p, `-map_metadata -1`, faststart, a WebP poster whose hash is checked). Files live in `CRUISING_UPLOADS_DIR` (mode 0600, own volume). Uploads are refused with 507 while free disk is under `DISK_LOW_GB`. Media is visible only to entered members through access-checked routes with range requests and `Cache-Control: private, no-store`; a watermark overlay; MINOR, NON_CONSENSUAL, STOLEN and ILLEGAL reports hide an item at once; removed images are blocked by hash. Any member with a nickname may upload; verification (section 7) only gives the badge.

**Reasons to come back, trust and safety (phases 5 and 6).**
- **Meetups:** at a LIVE spot, 30 minutes to 30 days ahead, 1 to 4 hours, capacity optional; "I'm going" optionally anonymous; 3 a week per member; deleted 7 days after they end.
- **Busiest hours:** decaying hourly counters per spot in its local time (`CruisingSpotHour`), shown to members after 10 check-ins; no person or timestamp kept.
- **Traveller mode:** a city and dates (≤ 14 days, ≤ 60 days ahead, up to 3 trips), listed as "Visiting soon" unless kept private.
- **Safety alerts** on spots (POLICE · THEFT · AGGRESSION · SURVEILLANCE · CLOSED · OTHER): last 6 hours (CLOSED 7 days), confirmed or ended by other members, never show who posted.
- **Sexual health (opt-in):** PrEP status and last test month with their own explicit consent, private by default, reminders; a team-curated public map of testing centres (`CruisingHealthCenter`, `/health`).
- **"Check on me" timer:** up to 2 trusted contacts accepted by email (double opt-in); a timer of 30 minutes to 6 hours; when it runs out unended the contacts get an email with what the member chose to share. The email names Neoqlick's safety alert, not the app.
- **Winks** (one per pair a day) and **profile visits** (reciprocal, off by default, kept 30 days), a **notification centre** (30 days, 200 at most, ids and counts only), a **private album** shared per person and revocable, **city chat rooms** (accounts over 24 hours, text ≤ 500, no contact details or links, kept 7 days, mutable by the team), a skippable 4-step onboarding, and an **installable app** with an offline page (`cruising-sw.js`, `cruising-offline.html`).
- **Admin statistics:** weekly aggregates for 12 weeks and top places; no person listed.

**Profile pages.** A member's profile (`/members/:nickname`) is anchored sections under a sticky sub-nav (server-rendered, no JavaScript needed). One's own is an overview (`/me`: a running "Check on me" timer as `#timer`, how others see the member, what is missing, links to the sections) plus one page per section (`/me/profile`, `/me/media`, `/me/verification`, `/me/notifications`, `/me/safety`, `/me/privacy`) under the same sub-navigation, all behind the same gate, `noindex`. `/me/media` and `/me/verification` need a username (without one they go to `/me`). The emails keep linking to `/me#timer` (shown on the overview without JavaScript; any member can run a timer) and `/health`; the anchors of the old single page (`#health`, `#safety-contacts`, `#me-media`, `#me-verification`, `#me-visits`, `#me-favorites`…) are moved to their section's page by a small client script on the overview, which only follows sections the member can open (otherwise it would loop), and the overview links to every section as the fallback.

**Privacy.** The date of birth is not stored; the device's position never reaches the API; the export includes the profile, spots proposed, reviews, reports made, check-ins, messages, favourites, alerts, meetups, trips, album grants, room messages. Deleting the account deletes the profile, reviews, reports made and conversations; spots stay with `createdById` null. The privacy policy names the special category data, what is kept and for how long, OVHcloud as the only processor, the rights, and that the map's tiles come from the OpenStreetMap Foundation's servers, which receive the visitor's IP and the tile requested.

## 7. Adult verification and shared safety (`modules/adult`)

The three apps share their safety rules, built (decisions 20 and 21). `AdultApp` is `CRUISING · SWIPE · VIDEOCHAT`. The app modules call `modules/adult`, which reads and writes the apps' tables only through their repositories.

- **Blocks are shared.** A block in any app blocks both people in all three, both ways, at once: `AdultSafetyService.block` writes the row into the three block tables and runs each app's side effects in one transaction (Cruising deletes the conversation and album grants, Swipe ends the match, Videochat deletes both likes), then emits `adult.blocked`, which ends a live call or invitation between them. Lifting a block from any app lifts it everywhere. `GET /adult/blocks` and `DELETE /adult/blocks/:ref` list and lift them; the list names the person by their name in the current app, or "A member of another 18+ app".
- **One verification per account** (`AdultVerification`: `status` NONE · PENDING · APPROVED · REJECTED, `sourceApp`, `verifiedName`, `photoKey?`, `note?`, decision fields, `tries`, 5 photos a day). The member sends, from any app, a photo of themselves holding a paper with **their name in the app they send it from, "Neoqlick" and the date** (`POST /adult/verification`, multipart `file`, re-encoded to WebP without metadata). It is stored privately in `SWIPE_UPLOADS_DIR/verification/` (mode 0600). One queue appears in the verification tab of each app's admin; deciding in one decides for all. **APPROVED gives the "Verified" badge in all three apps** and meets Swipe's "verified before uploading". The tooltip says what it means without overstating: the team checked a photo of this person holding their name, the profile is theirs and they are an adult (no ID is checked). The approved photo is **kept privately while the verification stands**; it is deleted when the verification is withdrawn or lost (team withdrawal, shared suspension, or a name on the paper that is no longer one of the account's names), when the account is deleted, or when a new approved photo replaces it. A rejected photo is deleted at once. Optional for Cruising and Videochat (the badge is the incentive), required for uploading in Swipe. The person is emailed the decision. Videochat's `ageVerifiedAt` stays separate.
- **Serious suspensions are shared.** Every suspension the team makes carries a category. **MINOR, NON_CONSENSUAL and ILLEGAL are serious**: stored as an `AdultSuspension` (`category`, `sourceApp`, `reportId?`, `reason`, `until?` (null: permanent), `byId`, lift fields) and applied in all three apps with the same end date; each app's "is suspended" check is its own profile's suspension or an active `AdultSuspension`. Starting one ends what the person is doing live and withdraws their verification; lifting it from any admin lifts it in all three. Other categories (HARASSMENT, HATE, SPAM, STOLEN, DANGER, WRONG_INFO, OTHER) stay per app. **Automatic suspensions stay per app** (Videochat's after one MINOR report or three reports in 24 hours) until a moderator reviews the report; acting on it with a serious category is what shares it. Videochat's appeals work on a shared suspension. Suspensions that predate the shared model and would be serious are listed once in the admin for review (`AdultSuspensionReview`); nothing is shared automatically.
- **No coming back with a new account.** Deleting an account with an active serious shared suspension keeps only `AdultBannedEmail` (`emailHash` = HMAC-SHA256 of the normalised email (trimmed, lower-cased, Gmail dots and `+tags` removed) keyed by `ADULT_BAN_HASH_KEY`, `category`, `expiresAt` = the suspension's end or 2 years for a permanent one). Entering any app with a matching email is refused with a neutral message. The hourly cleanup deletes expired rows; the team can delete one on an accepted appeal (`DELETE /admin/adult/banned-emails`, logged). Legal basis: legitimate interest in members' safety (GDPR art. 6.1.f).
- **Cross-app history for the team:** `GET /admin/adult/users/:userId`: for each app whether and when the person entered, reports received and made, suspensions, how many people blocked them, the verification and its history. Report lists show "also reported in …". Only admins see it. Shared actions go to the activity log with target `adult`.
- **Legal:** each app's terms and privacy policy has a section "Safety across Neoqlick's 18+ apps": a block applies in all three, a serious suspension applies in all three, one verification gives the badge in all three and its photo is kept privately while it stands, a keyed email hash is kept after a serious suspension, the team sees a person's history across the apps. The basis is legitimate interest (art. 6.1.f) plus the explicit consent given at entry (art. 9.2.a), which names it. **A lawyer should confirm** that tying cross-app safety to entry is acceptable for art. 9 data and review the texts.
- **Planned, not built (decision 21):** one inbox across the apps; one notification centre across the apps (today `CruisingNotification` is Cruising's only); one push subscription table and routing across hosts; video calls started from a Cruising conversation or a Swipe match (`AdultCall`, running in Videochat's host); optional linked profiles (`AdultLink`: one name, one photo, reciprocal "Also on" links, on their own consent); Swipe and Videochat at Cruising's level (offline page, six languages). Before building any of them, specify it here first.

## 8. Admin and moderation

`admin.neoqlick.com` is Neoqlick's own moderation panel (decision 5), with its own administrators. Only `ADMIN` accounts enter, with two-step verification in production. The panel has its own sign-in; the API's admin routes are under `/admin/*`.

- **Pages built:** overview and queues per app (`/admin/videochat`, `/admin/swipe`, `/admin/cruising`, `/admin/adult`), users (`/admin/users`, list, create, edit, deactivate, delete), the account page, Videochat's statistics, suspicious accounts and users, Cruising's stats, media queue, health centres and "add spots" import, the shared verification queue and cross-app person pages. The activity log and the error log have API routes and no page yet.
- **Reports and takedowns:** each report shows the reported person's history; Videochat has keyboard shortcuts and bulk actions (`j`/`k`, `x`, `d`, `s`, `o`, `?`). Reports are dismissed or acted on; takedown requests are answered within 24 hours.
- **Accounts:** `POST /admin/users` creates an account (`CLIENT` or `ADMIN`) with a password the person changes; the first admin comes from `npm run db:seed` (`SEED_ADMIN_*`). An admin cannot delete their own account through `/auth/me`.
- **Activity log:** every admin action goes to `ActivityLog` (targets `adult`, `cruising`, `swipe`, `videochat`, users, errors). Members' blocks are not logged.
- **Digest and alerts:** one team email "18+ apps: N things waiting" every 30 minutes when something is new, at most hourly; MINOR reports and removal requests email at once.
- **Data protection:** the admin sees members by nickname and `@username`; an account's email appears only where moderation needs it (a person's page, sanctions, appeals).

## 9. API contract (v1)

Base URL: `https://api.neoqlick.com/v1`. JSON in and out. Dates are ISO 8601. Errors are problem details (5.4). Lists are paginated: `{ items, page, pageSize, total, totalPages }` with `page` (default 1) and `pageSize` (default 20, max 100). `Swagger` at `/docs` in development describes every body. This section lists every route group and the rules that matter; limits shown are per IP unless said. Routes below need a session unless marked **public**; **admin** needs the `ADMIN` role.

### Public

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Terminus health result |
| POST | `/auth/login` | `{ email, password, captcha? }` → `AuthTokens`, or `{ twoFactorRequired, challengeToken }`. 5/min |
| POST | `/auth/2fa/verify` | `{ challengeToken, code }` → `AuthTokens`. 5/min |
| POST | `/auth/passkeys/login/options` · `/login/verify` | Discoverable credentials; verify → `AuthTokens` (no second step) |
| POST | `/auth/refresh` | `{ refreshToken }` → `AuthTokens` |
| POST | `/auth/sso/exchange` | `{ client, code, codeVerifier }` → `AuthTokens` for a new session of that client. 20/min |
| POST | `/auth/register` | `{ username, birthDate, email, password, locale, acceptTerms: true, acceptPrivacy?, app?, website?, captcha? }` → `202` whatever the email (403 under 18; 400/409 on `username`) |
| POST | `/auth/register/confirm` | `{ token }` → `AuthTokens` (role CLIENT) |
| POST | `/auth/password-reset/request` · `/confirm` | `202` always; confirm sets the password and revokes every session |
| POST | `/auth/email/confirm` | `{ token }` → `{ email }` (the link may open on another device) |
| GET | `/avatars/:file` | A profile photo (256×256 WebP) |
| POST | `/errors` · `/csp-reports` | Error and CSP reports from the website (5.8) |
| POST | `/swipe/takedown` · `/cruising/takedown` | Removal requests (DSA), 5/min, honeypot |
| GET | `/cruising/spots` · `/spots/:slug` · `/search` · `/places` · `/places/:countryCode/:citySlug` · `/sitemap` | The public directory (LIVE spots only) |
| GET | `/cruising/health-centers` · `/health-centers/places` | Testing centres |
| POST | `/cruising/trusted-contacts/respond` | `{ token, accept }` from the invitation email |
| GET | `/videochat/online` | `{ online }`, cached 10 s, 60/min |

### Authenticated (any member or admin)

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/logout` | `{ refreshToken }` → 204 |
| GET | `/auth/me` | `AuthUser` (`id`, `email`, `name`, `role`, `username?`, `avatar?`, `sessionId?`) |
| PATCH | `/auth/me` | `{ name?, locale? }` |
| GET · PATCH | `/auth/me/profile` | Shared profile: `{ username, birthYear, adultConfirmedAt, gender, country, missing: ("birthDate" or "username")[] }`; PATCH `{ gender?, country?, birthDate? }` (null clears gender and country; `birthDate` is checked, 403 under 18, only its year kept) |
| PUT | `/auth/me/completion` | `{ birthDate?, username? }`: only what is missing (409 on a value already set); 403 under 18 → the shared profile |
| GET · PUT | `/auth/username/available` · `/auth/me/username` | Check and set the username |
| POST · DELETE | `/auth/me/avatar` | multipart `file` (PNG, JPEG, WebP ≤ 10 MB) → re-encoded 256×256 WebP |
| POST | `/auth/password` | `{ currentPassword, newPassword, refreshToken }`; revokes other sessions |
| POST | `/auth/email` | `{ email, password, locale }` → 202; emails a link to the new address |
| GET | `/auth/2fa` · POST `/2fa/setup` · `/2fa/enable` · `/2fa/disable` | Two-step verification (enable returns recovery codes once) |
| GET · POST · PATCH · DELETE | `/auth/passkeys`, `/register/options`, `/register/verify`, `/:id` | Passkeys; password needed to add and delete |
| GET · DELETE · POST | `/auth/sessions`, `/sessions/:id`, `/revoke-others`, `/revoke-device`, `/revoke-all` | Devices |
| POST | `/auth/sso/codes` | `{ client, codeChallenge }` → `{ code, expiresIn: 60 }`. 30/min |
| GET | `/auth/activity` | The caller's last 30 account events |
| GET | `/auth/apps` | `{ items: [{ app, count }] }`: `admin` for admins, then the apps the caller uses |
| GET · DELETE | `/auth/me/export` · `/auth/me` | Data export (JSON) and account deletion (`{ password }`; not for admins) |
| GET · PUT | `/videochat/me` · `/videochat/profile` | Status and entry; settings |
| PUT · DELETE · PUT | `/videochat/push` · `/videochat/push/peak` | Push device; peak alerts |
| GET | `/videochat/stats` · `/contacts` | My week; mutual contacts |
| DELETE | `/videochat/contacts/:id` | Remove a contact |
| POST | `/videochat/appeal` · `/verification` · `/ticket` | Appeal; verification (kept for the shared route, section 7); WebSocket ticket `{ ticket, expiresIn: 30, iceServers }` |
| GET | `/videochat/verification/file` | My photo while it waits |
| GET · PUT · PUT | `/swipe/me` · `/swipe/profile` · `/swipe/push` (+ GET, DELETE) | Status and entry; profile; push |
| GET · POST · PATCH · DELETE | `/swipe/photos`, `/swipe/photos/:id`, `/swipe/photos/:id/file` | My photos; upload (multipart, `consent=true`, `album=true`); move to album; delete; the file |
| GET · POST | `/swipe/deck` · `/swipe/votes` · `/swipe/votes/undo` | Deck and votes (`{ photoId, like, superLike? }`, 300/h) |
| GET | `/swipe/stats` · `/swipe/matches` · `/matches/:id/album` | My week; matches |
| GET · POST · DELETE | `/swipe/matches/:id/messages`, `/matches/:id`, `/matches/:id/block` | Chat (≤ 1000, 20/min), end match, block |
| POST | `/swipe/reports` | `{ photoId \| matchId, reason, details? }`, 20 a day |
| GET · PUT · PATCH | `/cruising/me`, `/cruising/profile` | Status and entry (`{ acceptTerms, consentSpecialData, termsVersion }`); profile settings |
| GET · POST · PATCH · DELETE | `/cruising/me/spots`, `/spots`, `/spots/:id` | My spots |
| GET · PUT · DELETE | `/cruising/spots/:id/reviews`, `/spots/:id/review`, `/reviews/:id/helpful` | Reviews |
| POST | `/cruising/reports` | `{ spotId \| reviewId \| nickname \| conversationId \| mediaId \| meetupId \| alertId \| roomMessageId, reason, details? }` |
| GET | `/cruising/members/:nickname` · `/activity` · `/media` | Profiles (404 when unknown, suspended or blocked) |
| GET · POST · DELETE | `/cruising/check-in`, `/check-ins`, `/spots/:id/presence`, `/active` | Check-ins and presence |
| GET · POST · DELETE | `/cruising/conversations`, `/conversations/:id/messages`, `/conversations/:id`, `/conversations/:id/block` | Messages |
| GET · POST · DELETE | `/cruising/blocks`, `/blocks/:nickname` | Blocks (fan out to the three apps, section 7) |
| GET · PUT · DELETE | `/cruising/favorites`, `/favorites/:spotId`, `/push` | Favourites and push |
| GET · POST · PATCH · DELETE | `/cruising/media`, `/media/:id`, `/media/:id/file`, `/media/:id/poster` | Photos and videos; range requests |
| POST · GET | `/cruising/verification`, `/verification/file` | Kept for the shared route (section 7) |
| GET · POST · PUT · DELETE | `/cruising/meetups`, `/meetups/:id/attendance`, `/trips`, `/places/:countryCode/:citySlug/visitors`, `/alerts`, `/spots/:id/alerts`, `/alerts/:id/confirm`, `/alerts/:id/gone`, `/spots/:id/hours` | Meetups, trips, safety alerts, busiest hours |
| GET · PUT | `/cruising/health` · `/trusted-contacts` · `/timer` (+ `/timer/extend`) | Sexual health, trusted contacts, the timer |
| PUT · GET · POST | `/cruising/winks/:nickname`, `/winks`, `/visits`, `/visits/settings`, `/notifications`, `/notifications/read` | Winks, visits, notification centre |
| GET · PUT · DELETE | `/cruising/album-grants`, `/album-grants/:nickname` | Private album grants |
| GET · POST | `/cruising/rooms`, `/rooms/:countryCode/:citySlug/messages` | City rooms (messages ≤ 500) |
| GET | `/cruising/suggestions` | Onboarding suggestions |
| GET · POST | `/adult/verification` | `{ status, sourceApp, verifiedAt, note }` / multipart `file` (section 7) |
| GET | `/adult/verification/file` | My photo while it waits |
| GET · DELETE | `/adult/blocks` · `/adult/blocks/:ref` | My blocks across the three apps |

### Admin (role `ADMIN`)

| Group | Routes |
|---|---|
| Users | `GET/POST /admin/users`, `GET/PATCH/DELETE /admin/users/:id` (PATCH also takes `birthYear`, 5.5) |
| Activity, errors | `GET /admin/activity`; `GET /admin/errors`, `GET /admin/errors/:id`, `POST …/resolve`, `…/reopen`, `/admin/errors/resolve-all` |
| Adult | `GET /admin/adult/users/:userId` (cross-app history); `GET /admin/adult/verifications`, `GET …/verifications/:userId/file`, `POST …/verifications/:userId` (decide); `DELETE …/users/:userId/verification` (withdraw); `POST/DELETE …/users/:userId/suspension` (shared); `GET …/review-suspensions`, `POST …/review-suspensions/:app/:userId/share`, `…/keep`; `DELETE …/banned-emails` |
| Videochat | `/admin/videochat/`: `reports`, `reports/:id/dismiss`, `reports/bulk`, `reports/:id/suspend`, `suspensions`, `suspensions/:userId` (DELETE), `users/:userId`, `users/:userId/suspend`, `users/:userId/age-verification` (PUT/DELETE), `appeals`, `appeals/:id/accept`, `…/reject`, `suspicious`, `users/:userId/not-suspicious`, `stats`, `stats/history`, `verifications` (+ file, decide), `users/:userId/verification` (DELETE) |
| Swipe | `/admin/swipe/`: `overview`, `verifications` (+ file, decide), `photos`, `photos/:id/approve`, `…/reject`, `…/hide`, `reports`, `reports/:id/dismiss`, `…/action`, `takedowns`, `takedowns/:id`, `suspensions`, `users/:userId/suspend`, `users/:userId/suspension` (DELETE) |
| Cruising | `/admin/cruising/`: `overview`, `stats`, `spots` (GET, POST), `spots/import`, `spots/:id` (PATCH), `spots/:id/approve`, `…/hide`, `…/reject`, `reports`, `reports/:id/dismiss`, `…/action`, `takedowns`, `takedowns/:id`, `suspensions`, `users/:userId/suspend`, `users/:userId/suspension` (DELETE), `media`, `media/:id/reviewed`, `…/remove`, `verifications` (+ file, decide), `users/:userId/verification` (DELETE), `room-messages/:id` (DELETE), `users/:userId/room-mute` (POST/DELETE), `health-centers` (GET, POST, import, PATCH, DELETE) |

### Rules that apply to the contract

- A controller without `@Public()` requires a valid access token; a controller under `/admin` has `@Roles('ADMIN')` (`common/admin-coverage.spec.ts` fails the build otherwise).
- Entry gates: a member-only route of an app answers `403` before the person has entered with the current terms or while they are suspended, `409` for an old `termsVersion`, `403` under 18 (nothing stored).
- Breaking changes to v1 are documented here in the same pull request; an additive field is not breaking.
- `AuthTokens`: `{ accessToken, refreshToken, expiresIn, user: AuthUser }`.

## 10. Frontend (`neoqlick-frontend`)

### 10.1 Folder structure

```
neoqlick-frontend/
  src/
    app/                 [locale]/{neoqlick,account,admin,cruising,swipe,videochat,auth}, api/{csp-report,stats},
                         avatar/[file], manifest.ts, robots.ts, sitemap.ts, fonts.ts, layout.tsx
    components/          account, adult, app (header, footer, menus), brand, cruising, layout, markdown,
                         neoqlick, seo, swipe, ui, videochat
    content/legal/       the legal texts per app and for the portal
    i18n/                routing, request, navigation, messages loading
    lib/                 hosts, webapps, account-host, admin-host, sso, locales, security-headers,
                         api client (BFF), auth cookies, per-app helpers, ad zones
    messages/            en, es, fr, de, it, pt (JSON)
    styles/              tokens.css and globals
    proxy.ts             host routing, SSO start, session refresh, route protection, CSP nonce
    instrumentation.ts
  public/                neoqlick/ (brand pack, theme.css), email/, og-fonts/, service workers, offline page
  e2e/                   Playwright specs
```

### 10.2 Rules

- **BFF:** the browser never calls the API; server code calls it with the access token from the httpOnly cookie `cq_at`, refreshed in `proxy.ts` with `cq_rt`. The one exception is the video chat's WebSocket (6.1).
- Next.js 16: middleware is `src/proxy.ts`; `params`/`searchParams` are Promises; `cookies()` is async; `revalidatePath`, not `revalidateTag`; no `next lint` (oxlint). Read `neoqlick-frontend/AGENTS.md` before using a Next.js API.
- Styling: CSS Modules plus tokens; no Tailwind. Every user-facing string goes through next-intl, in every language the host speaks (4.3).
- Accessibility: semantic HTML, labels, keyboard reachable, visible focus, contrast checked.
- Run `next build` on the host, not in a dev container with `NODE_ENV=development`.
- Route protection in `proxy.ts`: `/{locale}/admin/*` and the app rooms need a session; the API still decides.

### 10.3 Apps on subdomains

See 4.2. Each app has its own `layout.tsx` (metadata, `rating: adult`, ExoClick verification), manifest, service worker (`/cruising-sw.js`, `/swipe-sw.js`, `/videochat-sw.js`, caches named `neoqlick-…`), `robots.txt` that keeps account pages, rooms and images out, and its own sitemap listing the public pages in the host's languages. Canonical and hreflang are absolute on the app's host (`lib/webapp-seo.ts`). Open Graph images are at `/{locale}/og`.

### 10.4 Account host (`account.neoqlick.com`)

Sign-in, sign-up (username, date of birth, email, password, Turnstile, acceptance of the account terms and privacy policy, and being 18 or older), recovery, email confirmation, and the settings: overview, profile (name, username, gender, country, age, photo, language), security (password, two-step verification, passkeys, devices, "sign out everywhere", sign-in activity), privacy (data export, account deletion), notifications and apps (the three apps the person uses; admins also see the admin panel). It is also the single sign-on authority (5.3). The sign-up redirects back to the app it came from.

### 10.5 Design system

One set of tokens (4.4) plus type, spacing, radius and width tokens; three button sizes (36, 44, 52 px; 44 px touch areas on phones); the mobile rules of the shared components: one header and one menu drawer per app (logo, wordmark, the app's main links from 64rem, its call to action, bell, a ☰ button opening a native `<dialog>` with the app's links, the other apps, the language and the account), apps' footers listing the languages, cards of 24 px radius, the logo's two circles as a decorative device.

### 10.5.1 Design improvements (decision 34)

From the audit of 2026-11-30, in five pull requests. All of it meets WCAG 2.2 AA in both themes.

1. **Quick fixes.** The active language of every menu is readable. Videochat's landing shows the online count only above zero. Landings of apps that need an account put "Create account" first, "Sign in" second. The sign-in, sign-up and admin sign-in cards fit 320 px (compact Turnstile under 22rem of card). Map markers centre their letter and carry a small shadow. A spot imported from OpenStreetMap shows its attribution as a source line, not under "Tips". The exit link of the three landings has one wording. Text on the portal's cards reaches 4.5:1; touch targets reach 44 px on phones; no link prefetches another host. Font sizes use the type scale and breakpoints the shared set (40, 48 and 64rem), changed only where the result looks the same.
2. **Cruising.** The map opens on the places there are (the last view kept in this browser's session storage, never sent; else the bounds of the LIVE spots; else the world). Markers are grouped by a small grid clustering of our own (no dependency): a group is one button saying how many places it holds, opens by zooming in, and is one tab stop; the list under the map stays the text alternative. A city page has filters by type, a map of the city and an invitation to write the first review. `/places` is a grid of cities with the biggest first.
3. **Landings and sign-up.** Each app's landing shows the product with our own illustrations (SVG, no photos of people, no third-party images). From 64rem the header shows the app's main links; the drawer stays for the rest and for smaller screens. Signing in and up is never in the header (it would come before the 18+ notice): the landing and the drawer have it. Videochat's drawer lists the room for entered members. The 18+ notice is compact, always visible before the first action, with its wording kept. Sign-up asks for the password once, with the "show" button.
4. **Loading and dark theme.** `loading.tsx` skeletons for the private lists (messages, deck, matches and contacts), not for indexed pages, which must answer with their real status and work without JavaScript; they respect reduced motion and announce loading once. The dark theme follows the system (`prefers-color-scheme`) with a System / Light / Dark choice in the menus and the account's profile, kept in a host-only cookie read by the server so the page never flashes; it uses semantic tokens (surface, text, line) over the night colours. Emails and Open Graph images stay light.
5. **Signed-in screens** (owner's decision 2026-11-30, after reviewing them with test accounts). Videochat's room: before starting only the start button and what it needs show; the call controls, the reactions and the chat appear with the camera on, and the self view never covers an action. Cruising's `/me` becomes a short overview (how others see me, what is missing) and one page per section (profile, photos and videos, verification, notifications, safety, privacy) under the same sub-navigation; every older anchor (`#timer`, `#health`, `#me-media`, `#safety-contacts`…) still leads to its content, and a running safety timer shows on the overview. Empty lists (messages, matches, contacts and the like) say what to do next with one button. No keyboard hint on touch screens; fieldsets, spacing between paragraphs, lists and cards, unique landmark names and 44 px targets follow the design system.

### 10.6 SEO and installable apps

Public pages carry metadata, canonical, hreflang, JSON-LD where useful (`FAQPage` on the cities with own content, see Cruising's places), `rating: adult`, and per-host `robots.txt`/`sitemap.xml`. Account pages, rooms, matches, contacts, settings and images are `noindex` and disallowed. Each app's manifest (`name`, `start_url` the app's home, `display: standalone`, `theme_color` `#7C3AED`, white background, the Neoqlick icons) installs it; the browser's install prompt is offered in the settings. Service workers only show notifications and, for Cruising, cache an offline page and the app shell, never personal data.

### 10.7 The portal links to Cruising's cities and the apps' footers to each other

The portal's home has a "Cities" block with the twelve cities that have the most places (ties by name) and how many each has, each a link to its page on Cruising's host in the page's language ("Cruising in Barcelona"), and a link to all places. The data is the public `GET /cruising/places`, read on the server, cached five minutes, with no visitor headers and a hard 2 s limit for the whole call (after a failure the API is not asked again for 20 s); when the API fails or answers no city, the block is left out and the page still answers 200. Every app's footer also links to the portal and to the other two apps (plain links, not prefetched, as they are other hosts), in the languages of the target host.

## 11. Security headers and Content Security Policy

`src/lib/security-headers.ts` builds every host's headers; `src/proxy.ts` sends the per-response CSP with a nonce; `next.config.ts` sends the static headers.

- **CSP:** `default-src 'self'`; `script-src 'self' 'nonce-…' 'strict-dynamic'` plus Turnstile; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `font-src 'self'`; `media-src 'self' blob:`; `connect-src 'self'` plus Turnstile and, on Videochat, the WebSocket origin; `frame-src 'self'` plus Turnstile; `worker-src`, `manifest-src` `'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action` the site's origins (no payment processor: there are none); `frame-ancestors 'none'`; `upgrade-insecure-requests` over HTTPS; `report-uri /api/csp-report` and `report-to`. The strict policy ships report-only first, behind `CSP_ENFORCE`, with the previous looser policy enforced until it is switched on. Next.js takes its scripts' nonce from the response's enforced policy, so the looser one carries it in `script-src-nonce`, a directive browsers do not know and ignore (in its `script-src` it would turn `'unsafe-inline'` off): otherwise every script is reported and the reports say nothing. Violations are forwarded to the API and grouped in the error log (5.8).
- **Per-host widening:** only the hosts that show ads (Videochat and Swipe) add ExoClick's hosts (`*.magsrv.com`, `*.exoclick.com`, `*.exosrv.com`, `*.exdynsrv.com`, `*.realsrv.com`) to `script-src`, `connect-src` and `frame-src`, allow `https:` images and `script-src-attr 'unsafe-inline'` (ExoClick's tag uses inline handlers; `<script>` elements still need the nonce). Cruising's host adds `https://tile.openstreetmap.org` to `img-src`. No other host loads anything third-party.
- **Permissions-Policy:** everything off except passkeys; `camera`, `microphone` and `display-capture` `(self)` only on Videochat; `geolocation=(self)` only on Cruising; `payment=()` everywhere.
- **Other headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains` (production, no `preload`). `/.well-known/security.txt` is served (`lib/security-txt.ts`).
- **Cookies:** `cq_at`, `cq_rt`, `cq_2fa` and `cq_sso_*` are httpOnly, `Secure` in production, `SameSite=Lax`, host-only. `neoqlick_theme` (`light` or `dark`, 1 year; absent: the system's) is httpOnly, host-only, `SameSite=Lax`, `Secure` in production: each host keeps its own choice.
- **API:** CORS limited to `CORS_ORIGINS`; the global and per-route throttles (3); the WebSocket's `Origin` allowlist, per-IP socket cap and message size cap (6.1); private files never served by name.

## 12. Ads (ExoClick)

Neoqlick has its own ExoClick account, separate from any other of the owner's.

- **Banner zones only** (300×250, ExoClick's asynchronous tag); no popunders, interstitials or push; never on screen with a call, over a photo or inside a chat. `components/videochat/AdZone` (and the Swipe equivalent) shows a labelled box ("Advertisement" / "Publicidad") with the `<ins>` tag, adds `https://a.magsrv.com/ad-provider.js` once per page and asks it to serve on every mount. A zone without an ID renders nothing, so a release that fills the IDs turns it on.
- **Zones:** Videochat (`lib/videochat-ads.ts`): `waiting` (under the room while searching), `between` (after "Stop"), `pages` (bottom of the landing and settings); their IDs are filled. Swipe (`SWIPE_AD_ZONES`): `deck` (under the deck) and `pages`; the IDs are empty until the zones exist in ExoClick. Cruising shows no ads.
- **Verification meta tag:** the ownership tag of Neoqlick's ExoClick account (`NEOQLICK_EXOCLICK_VERIFICATION`, a `<meta>` in `src/lib/neoqlick-exoclick.ts`) is on all four public hosts: `neoqlick.com` (the portal's layout) and the three app hosts (their layouts). Each site is registered in ExoClick for its own host (owner task).
- **CSP:** the rules of section 11 follow the hosts: only Videochat and Swipe widen.

## 13. Environments and deployment

- **Development:** `docker compose up --build -d` from the repository root starts `db` (PostgreSQL 18), `mailpit` (SMTP :1025, inbox :8025) and `api` (:4000, Swagger at `/docs`, hot reload from the bind-mounted `neoqlick-backend/`). The `web` service in `docker-compose.yml` is still commented out ("joins here once the website lands"): until it is enabled, run the website on the host (`npm run dev` in `neoqlick-frontend`, with `SITE_URL=http://neoqlick.localhost:3000`). Host ports can be overridden in a git-ignored root `.env` (`API_PORT`, `DB_PORT`, `SMTP_PORT`, `MAILPIT_PORT`, `WEB_PORT`).
- **Production:** the OVH VPS, isolated from every other project on it by user, compose project, volumes, ports and secrets. Neoqlick lives under `/srv/neoqlick` with its own deploy user (`nqadmin`), compose project `neoqlick-prod`, PostgreSQL container and volume, uploads volumes (Swipe's and Cruising's are out of the backups, being private media), `.env` and backups. Loopback ports: web `127.0.0.1:3030`, API `127.0.0.1:4030`, Umami `127.0.0.1:3040`. Services: `db`, `backup`, `api` (with `ffmpeg`), `web`, `coturn` (host network, `3479/tcp+udp`, relay `49500-49740/udp`, realm `videochat.neoqlick.com`, its own `TURN_SECRET`) and `umami` + `umami-db` (its own database, served at `stats.neoqlick.com`; the site proxies the tracker to it inside the Compose network). Nginx has a site per host (`neoqlick.com` and `www`, `account.`, `cruising.`, `swipe.`, `videochat.` with its `/ws` block to the API, `admin.`, `stats.`, and `api.`, which proxies only to the API), Let's Encrypt certificates for each name, 1 MB request bodies except 100 MB on Cruising's media upload route. The sites come from `deploy/nginx/*.template`. Merging to `main` deploys through `.github/workflows/deploy.yml`; agents never deploy. The firewall must allow `3479/tcp`, `3479/udp` and `49500:49740/udp` (`deploy/setup-server.sh` opens them when ufw is active).
- **DNS and third parties (owner tasks):** `A` records for `@`, `www`, `account`, `api`, `cruising`, `swipe`, `videochat`, `stats`, `admin` to the VPS, added by hand in the OVH manager (Neoqlick holds no DNS API keys); the OVH mailbox `hello@neoqlick.com` and its SPF, DKIM and DMARC; Neoqlick's ExoClick sites; Cloudflare Turnstile hostnames (`neoqlick.com` and its subdomains); VAPID keys; the operator's legal variables.
- **Start (decision 28):** Neoqlick starts from an empty database, with new secrets generated for it alone (`deploy/setup-server.sh`; `deploy/rotate-secrets.sh` replaced the ones of a server set up earlier). The hosts are routed to this stack by `deploy/switch-to-neoqlick.sh` (own Nginx sites from the templates, existing certificates kept, a backup of the sites it replaces, `--rollback`); there is no data to move and so no maintenance window. The first administrator is created with the seed script.
- **Single server:** everything runs on the one VPS; no extra servers and no off-server backups for now (decision 26).

## 14. Quality gates (CI)

GitHub Actions in `.github/workflows/`:

| Workflow | Runs | Steps |
|---|---|---|
| `backend.yml` | on `neoqlick-backend/**` | Ubuntu: Postgres 18 service; install, lint, format check, typecheck, unit tests, e2e tests, build. Windows: install, lint, format check, typecheck, unit tests |
| `frontend.yml` | on `neoqlick-frontend/**` | Ubuntu: install, lint, format check, typecheck, unit tests, build, and "No Codeqlick in the built output". Windows: install, lint, format check, typecheck, unit tests |
| `attribution.yml` | every pull request | blocks the merge when a commit or PR text carries AI attribution (decision 25) |

Lint warnings fail the job like errors (`oxlint --deny-warnings` in both apps' `npm run lint`). The Windows jobs check out with `core.autocrlf=true`, as a Windows machine does, so they catch line endings, path separators and other platform differences that the Ubuntu jobs can't see (decision 32).

Browser tests (`npm run test:e2e` in `neoqlick-frontend`, Playwright) run against the dev stack (`E2E_BASE_URL`) and are not yet a CI job. `.nvmrc` pins Node 24.

## 15. Decisions log

The log restarts at 1. Some comments in the code still cite the numbers of the product Neoqlick was split from; they have no meaning here.

| # | Decision | Why |
|---|---|---|
| 1 | Neoqlick lives in its own repository, `Neoqlick/Neoqlick` (GitHub organisation Neoqlick), with `neoqlick-backend/` and `neoqlick-frontend/` | Owner's decision (2026-11-17). Two products' code, access and history stay apart |
| 2 | Its own API process and PostgreSQL database; no realms: one user base, one brand | A full separation: no shared tables, keys or deploys |
| 3 | The code started as a copy of the parts of the original product that became Neoqlick, not a shared package | Two products that will diverge; a shared package would couple their releases |
| 4 | Same OVH VPS under `/srv/neoqlick`: own user, compose project, database, volumes, `.env`, Nginx sites | The single-server rule stands; isolation by user, project and volume |
| 5 | Own moderation panel at `admin.neoqlick.com` with its own administrators | The owner's two products must not see each other's people |
| 6 | **Superseded by 28:** no data is copied from anywhere | Owner's decision (2026-11-17): two projects that share nothing |
| 7 | Brand: logo "Connection", violet `#7C3AED` and coral `#FF5A7A`, Montserrat for headings, tagline "Closer than you think" (English only, never beside the logo); no other brand anywhere, enforced by tests | A person using Neoqlick never sees another brand; the tagline is identical in every language |
| 8 | Email as `Neoqlick <hello@neoqlick.com>` through OVH's SMTP, own mailbox, SPF/DKIM/DMARC and layout; push with its own VAPID subject | Deliverability and brand |
| 9 | Legal operator is "Neoqlick", trade name of the owner (sole trader), from `LEGAL_*` variables; the legal pages render only with a holder name; terms accepted at sign-up and at each app's entry | If a company is created later only the variables change |
| 10 | Superseded by 28: Neoqlick does nothing about the old hosts of the product it was split from | They are not ours |
| 11 | TypeScript 7.0.2 with `tsc` only (no Nest CLI), Prisma 7.10.1, Node 24 LTS | The Go compiler type-checks fast; 7.0 has no programmatic API |
| 12 | Strict CSP with a nonce and `'strict-dynamic'`, report-only first behind `CSP_ENFORCE`; HSTS with `includeSubDomains`, no `preload`; the Permissions-Policy denies every capability except where an app needs it | Third-party ad scripts make CSP the main XSS defence |
| 13 | One account site; every other host gets its own session by an authorization-code flow with PKCE (one-time hashed codes, 60 s, fixed callbacks), never a shared parent-domain cookie | One place for sign-in, two-step verification and passkeys; hosts stay isolated |
| 14 | Passkeys (WebAuthn) with `neoqlick.com` as relying party; a passkey counts as both factors; admins still need an authenticator app | Phishing-proof and faster |
| 15 | New passwords are checked against Have I Been Pwned with k-anonymity, failing open | NIST 800-63B; credential stuffing |
| 16 | Videochat: signaling in the API over a WebSocket with a single-use ticket; media browser to browser with our own coturn; explicit content allowed between consenting adults | Reuses accounts, bans and moderation; tokens stay out of the browser |
| 17 | Swipe: 18+ photo swiping, declared age, every photo reviewed before it goes live, verification before uploading | Zero budget for a paid age-verification provider; the review compensates |
| 18 | No payments, no Stripe, no paid tiers in the apps; the CSP has no payment origin | Stripe does not allow adult businesses; nothing here charges |
| 19 | Cruising: directory plus social network; every spot reviewed before going live; nicknames changeable with a 14-day hold; favourites and alerts that never say who; photos and videos published at once and reviewed afterwards; meetups, busiest hours, traveller mode, safety alerts, sexual health opt-in, "check on me" timer, winks, notification centre, private albums, city rooms, six languages | Owner's requests, 2026-11-15 to 17; each reuses Swipe's patterns and the members-only rule |
| 20 | Shared adult safety: blocks written into the three apps, one verification per account, serious suspensions (MINOR, NON_CONSENSUAL, ILLEGAL) applied in the three, a keyed email hash after a serious suspension, cross-app history for the team, legal basis art. 6.1.f plus explicit consent | A person removed for sexual content involving minors must not stay in a sister app on the same account |
| 21 | Inbox, notification centre, cross-app push, video calls from a conversation, linked profiles and Swipe/Videochat at Cruising's level are **not built** | Each needs its spec copied here and adapted before code |
| 22 | ExoClick banners only, never with a call, zones per app; Neoqlick's own ExoClick account; the verification tag on the portal and the three app hosts; only ad hosts widen the CSP | Ads are the only revenue, and the least intrusive format |
| 23 | Declared age: the date of birth is checked ≥ 18 and not stored; no identity document; safeguards rest on the team's review and the optional verification badge | Zero budget; minimises special category data |
| 24 | Six languages on the portal, the account host and Cruising; English and Spanish on Swipe, Videochat and the admin; machine-made translations to be reviewed | Cruising is worldwide and each language multiplies what search engines index |
| 25 | **No AI attribution:** no `Co-Authored-By: Claude…` or `Claude-Session:` trailers, no "Generated with" footers or session links in commits, PRs or comments, no `claude/…` branch names; commits are made as the owner; `.claude/settings.json` turns the footers off and the Attribution CI check blocks the merge | Owner's rule |
| 26 | Everything on one VPS for now; no extra servers or off-server backups | Owner's rule |
| 27 | One design system: tokens, three button sizes, mobile rules, one header and one drawer per app | Consistency without changing the brand |
| 28 | **Fresh start, nothing shared:** Neoqlick starts from an empty database and volumes; no account, row or file is copied from any other project; every secret (`JWT_ACCESS_SECRET`, `ADULT_BAN_HASH_KEY`, `POSTGRES_PASSWORD`, `TURN_SECRET`, Umami's) is generated for Neoqlick alone, and the key-derivation salt of the two-step verification secrets is `neoqlick`. The only values moved once from another project's `.env` are Neoqlick's own (mailbox, push, Turnstile) | The owner re-registers; a shared secret would tie two products together |
| 29 | **Own coturn and own Umami:** coturn is a `neoqlick-prod` service on its own ports (`3479`, relay `49500-49740`, realm `videochat.neoqlick.com`, own secret); Umami runs with its own database and is served at `stats.neoqlick.com` | No process, port or dashboard shared with another project |
| 30 | **No other project's credentials, DNS keys or files:** no script reads `/srv/<other project>` or its containers; Neoqlick has no OVH API keys, so DNS records are added by hand in the OVH manager; the Nginx sites are Neoqlick's own templates (`deploy/switch-to-neoqlick.sh`) | Isolation must hold in both directions |
| 31 | **Venues are duplicates only by name too:** an imported or team spot of type sauna, bar/club or cinema is skipped as a duplicate only when one within 100 m of the same type also has a matching name (case, accents and punctuation ignored; one name containing the other counts); outdoor spots keep one place per 100 m | On a gay street several bars and saunas stand within 100 m; the old rule dropped 45 of 126 real venues in the first seeding |
| 32 | **CI is as strict as the editor:** lint warnings fail CI (`oxlint --deny-warnings`); a Windows job per app runs lint, format check, typecheck and unit tests; `.gitattributes` checks every text file out with LF | Warnings that never failed CI had piled up to 110, and a Windows checkout showed ~760 Prettier problems (CRLF) and a test that only failed with `\` paths, all invisible to the Ubuntu jobs |
| 33 | **One profile for the three apps:** username, age, gender and country belong to the account; the date of birth is asked once, at sign-up, and only its year is kept; an app's entry is its rules and consent, without data; Cruising's nickname becomes the username; the migration renames nobody (5.5) | Owner's decision (2026-11-30): people typed the same details in every app and met an age form in each. Consent stays per app because GDPR art. 9 consent is specific |
| 34 | **Design improvements in five steps** (10.5.1): fixes, Cruising's map and places, landings and sign-up, loading and a dark theme, signed-in screens; own clustering and illustrations, no new dependency and no photos of people | Owner's decision (2026-11-30) after a UI/UX audit: solid technically, but the first impression and the map lost people |
