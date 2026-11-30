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
| Rate limiting | `@nestjs/throttler` | 100 requests a minute globally, per member on routes that need a session and per IP on public ones (11.1); every public route that changes something has its own stricter `@Throttle`, enforced by `common/throttle-coverage.spec.ts` |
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
- **Swipe:** `SwipeProfile`, `SwipePhoto`, `SwipeVote`, `SwipeMatch`, `SwipeMessage`, `SwipeReport`, `SwipeBlock`, `SwipeTakedown`, `SwipePushSubscription`, `SwipeBlockedHash`, and, built in B1 and off (6.2.1.3), `SwipeSocialSwitch`, `SwipeSocialInvite` and `SwipeNowCity`, and, built in B2a and off, `SwipeFlash` (with `flashId` and `about` on `SwipeReport`, `flashId` on `SwipeTakedown`). **Planned (6.2.1.3):** `SwipeFlashView`, `SwipeFlashReaction`, `SwipeAvailability`, `SwipeNowChoice`, `SwipeSocialDay`, `SwipeModerationNotice`, `SwipeAppeal`, `SwipeHeldCase`, and new fields on `SwipeProfile`, `SwipeMessage`, `SwipeMatch`, `SwipeReport` and `SwipeTakedown`.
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
| `DISK_LOW_GB` (30), `DISK_MIN_GB` (15) | Free disk under which Cruising warns, then refuses uploads (507); Flash uploads too since B2a (6.2.1.7) |
| `SWIPE_SOCIAL_KILL`, `SWIPE_SOCIAL_LAUNCH_OK` | Comma lists of `flash` and `now` (6.2.1.9); an unknown value stops the boot. The first is a boot-level backstop (the switch itself is in the database and acts at once); the second is the owner's confirmation that allows the `INVITED` and `EVERYONE` stages. Both default to empty. `docker-compose.prod.yml` and `deploy/.env.example` get them with D1 |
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
| Planned (6.2.1.6): Flash expiry, file deletion and the held rules; Now availability expiry; catch-up of stray files, views and the watchdog; social cleanup (reactions, rows, cases, notices, log entries, counters) | 5 minutes; 1 minute; hourly; twice a day |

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
- **Username.** Chosen at sign-up, required: 3 to 20 of `a-z`, `0-9`, `_` (Cruising's pattern, so it works in every app; usernames with a `.` from before stay valid on the account until changed, but do not enter Cruising). The sign-up form and the completion page say that it is the name others see, without naming the apps; the profile page says that it is the same in the three apps. One availability rule for every place that sets it (`UsernameService.problem`): not reserved (the platform's and Cruising's reserved words; admins may take them), not another account's username, not another member's Cruising nickname, and not held for another member by the 14-day hold. Setting it writes `User.username` and the three `nickname` mirrors in one transaction (Videochat's is hidden until the member turns on "show my username", because it would name them to strangers on camera; a hidden one stays hidden), holds the old username and the old Cruising name for their owner for 14 days (`CruisingNicknameChange`, also for accounts without Cruising; the latest five per account, so renames cannot squat names), and re-checks the verification (`nameChanged`). It can be changed but not removed (`null` → 400 once set). `PATCH /cruising/profile` and `PUT /swipe/profile` no longer take a name.
- **At sign-up** a taken or reserved username answers 409/400 on `username` before the email is looked up, so the answer says nothing about the email (a username is public). The name is not held while the email is unconfirmed: if someone took it meanwhile, the account is created without it and the person chooses another on the completion page.
- **No real name at sign-up.** `User.name` starts as the username; it can be edited in the profile. It is never shown in the apps.
- **Gender and country** are optional, edited on the account host's profile page or in any app's settings; saving them anywhere writes the account and the app profiles that exist (`AccountProfileService`), and an app's entry copies them into its new profile. Every form offers the same full ISO country list, shows its own value (the account's on the account page, the app's in an app) and sends a field only when the person changed it; one that is not sent stays unchanged, and clearing the country turns off the "only my country" filters. 409s carry a `code`: `ACCOUNT_INCOMPLETE`, `USERNAME_TAKEN` or `ALREADY_SET`. **Planned (6.2.1.1, O9):** while the person's Swipe availability (Now) is on, a request that *changes* gender, country or the birth year answers 409 `NOW_ACTIVE`; Swipe registers a `ProfileLock` provider that `AccountProfileService` asks, so the auth module does not import Swipe.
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
- **Messages:** browser → server `auth`, `join`, `next`, `leave`, `widen`, `like`, `call`, `answer`, `signal`, `chat` (≤ 500), `typing`, `react` (six fixed emojis), `report`, `block` and the group messages; server → browser `ready`, `online`, `waiting`, `matched`, `liked`, `mutual`, `calling`, `incoming`, `call-ended`, `signal`, `chat`, `partner-left`, `reported`, `blocked`, `suspended`, `error { code }`. Limits per socket: 400 messages/min (over it, closed 4429), 20 `next`/min, 20 chat messages/10 s, 200 signals/min, 5 reports, 5 blocks and 5 likes/min, each with its own limit; tickets 10/min per account and 30/min per member (11.1).
- **Report and block** act on the current partner or the one of a call that ended less than 5 minutes ago, and end the call. A report keeps the call's last 30 text messages. **Suspension:** automatic after reports from 3 different people within 24 hours, and at once after one MINOR report (which emails the team); both last until the team reviews them and stay per app (7). The team suspends for 24 hours, 7 days, 30 days or for good. A suspended account is disconnected (4403) and gets no tickets.
- **A block acts at once** (from any of the three apps): from the event sent right after the commit, the two are never paired, called, invited or told "mutual", in either direction, and whatever is live between them ends. The gateway registers a socket and merges its block list in one step, so a block landing while the list is read is kept (both ways); a failed read closes the socket (1011). Every `await` of `like`, `call` and `group-invite` is followed by a new check. A call between them ends with `partner-left` for the blocked person and `blocked` for the blocker; a ringing call with `call-ended` (`offline`) for both and no `blocked` (it would start a search); an invitation with `group-invite-ended` (`blocked` only for the blocker, `declined` or `gone` for the rest); a shared group loses the blocker (`blocked` to them, `group-left` to the rest). Who blocked is never named. A block from a call is applied in memory before it is written; the write is tried twice, and if it still fails the two stay separated in memory and the person hears `error { code }` (never `blocked` or `reported`, which promise no new pairing): `block-failed`, `report-failed` (the report may already be stored: a suspension that failed after the report was stored is made only if the person tries again) or `report-block-failed` (stored, the block is not). The room then stops without searching, with a text to try again, and Block and Report reach the same person for 5 minutes. A report is made even when the block fails, and `blocked` or `reported` never start a search for someone who is stopped. Each call has an opaque reference for its connection (a random UUID that carries no account: `ref` in `matched` and in the retry errors); `report`, `block`, `like` and `next` may carry it, and the server resolves exactly that person, for 5 minutes after the call ended (10 calls are remembered per connection), or answers `error target-gone`, never someone else; a `next` whose reference is not the current call is ignored; without a reference everything works as before. The room sends the reference it had when the report dialog was opened (a reconnect does not clear it: the new connection answers `target-gone`), and says so when the person has changed; a report with no reference is not sent after a change or a reconnect. The dialog stays open, with its reason, until the server answers (stored, or why not), and a closed socket never closes it. `liked`, `reported`, `blocked` and the failure errors carry the reference they answer. The person's place changes only at the press: the server takes them out of the call or group before its first write and the room does the same at once (it closes the peer and waits for the answer apart, searching again after a success unless it was stopped, stopped after a failure, said after 60 s without one); an answer by reference ends nothing. A failed press is kept 5 minutes with a Retry that carries its own reference. `group-block` and `group-report` may carry `ref` equal to the member id (anything else is invalid), which marks a page that does this; they take the person out only of the group the member was in, and the rate-limit, gone and not-in-group errors of a press name its reference (`ready` carries `refs: true`, so a room tells an answer to a press from a chat limited); a reference is resolved in one place (the calls, then the group members who left), for the same 5 minutes. The room starts a search by itself only when nothing else is going on (no ring, no invitation shown, no call, no group, not stopped), and a retry stays until its answer comes; without a reference everything is as it was. A like to someone blocked is answered `liked` and writes nothing. A member who left a group, or whom the person left, can be reported or blocked for 5 minutes. Two reports of one person with different reasons are both stored. A group invitation to a contact whom a member blocked looks like one that nobody answered (it ends as `timeout`), and `not-contact` carries no nickname. It costs no query beyond the list read at sign-in; a lifted block reaches a live socket on its next connection.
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
- **Removal requests (DSA):** a public form (`POST /swipe/takedown`, no account, 5 a minute per IP, honeypot): a matching photo ref hides it at once; answered from the admin within 24 hours (remove and block the image, or close and restore); the person is emailed the answer. A hidden photo comes back (a report dismissed, a request closed) only when no other case is open, and to LIVE only if a person approved it before (`reviewedAt`), otherwise to PENDING and the review queue, never published without review.
- **Push and installable app:** `/swipe-sw.js` shows notifications for a new match, message and «me encanta» (`SwipePushSubscription`; `PUT/DELETE /swipe/push`). Texts reveal nothing.
- **Privacy:** the date of birth is not stored; files reach browsers only through the access checks; the export includes the profile, photos (refs and statuses), likes given, messages sent and reports made; deleting the account deletes everything (files within 6 hours). Own legal texts (`/terms-of-use`, `/privacy-policy`, `/rules`, `/takedown`) name the operator and the special category data (sex life, GDPR art. 9.2.a, explicit consent at upload), OVHcloud as the only processor and the rights.
- **Planned** (only its switch, B1, is built, and it is off): Flash (photos that end after 24 hours) and Now (a 1 or 2 hour availability in a city), both off behind a switch: 6.2.1.
- **Data:** `SwipeProfile` (`nickname`, `gender`, `seeking`, `interests`, `bio`, `birthYear`, `country`, filters, `blurPhotos`, `emailAlerts`, suspension fields), `SwipePhoto` (`status` PENDING · LIVE · REJECTED · HIDDEN, `inAlbum`, `watermarked`, hash), `SwipeVote`, `SwipeMatch`, `SwipeMessage`, `SwipeReport`, `SwipeBlock`, `SwipeTakedown`, `SwipePushSubscription`, `SwipeBlockedHash`.

#### 6.2.1 Swipe social: Flash and Now (decision 35)

**Status: planned; only the switch (B1) and publishing a Flash (B2a) are built, and everything is off.** Owner's rules of 2026-11-30. Both features live inside Swipe (`modules/swipe`, `swipe.neoqlick.com`): no new app, no new host, no payments, no ads on them. Both ship **off** behind a switch (6.2.1.9). Items marked *(choice)* were open in the owner's rules and are fixed here by the safest simple option. Items marked **O1** to **O12** are owner decisions, all accepted on 2026-11-30 (list below); **O13** was answered no. Live, a third feature of the same family, is out of scope: its tab is hidden and it has no route.

**What exists and is reused (named, not copied):** the image pipeline `processImage`, `watermark` and `dHash` (`swipe-image.ts`), `SwipeBlockedHash` and `isBlockedImage`, `PrivateFileStorage` (`common/storage/private-storage.ts`), the disk guard (`common/disk-space.ts`, `DISK_LOW_GB`/`DISK_MIN_GB`), `AdultVerificationService.isVerified` (7), `AdultSafetyService.block` and the `AdultAppStore` hooks on `SwipeRepository` (7), the shared suspensions (`isSuspended`, `suspend`), `AdultBannedEmail`, `SwipeReport`/`SwipeTakedown` and their admin routes (6.2), `SwipePushService`, `swipeNoticeEmail`, `sharesContact` (`swipe-chat-guard.ts`), `SwipeMatch`, the 30-minute team digest (`AdultAdminService.sendDigest`), `ActivityService`, the account export and deletion (`modules/auth/account.repository.ts`), `PLACE_COUNTRIES` and Cruising's `slugify` for city ids, `common/unique-violation.ts`, and the throttle and admin coverage specs. Cruising's cities are **not** reused as a list: they are derived from spots, so they include small places and change with the data. Now uses its own team-curated list (6.2.1.3).

**What this feature needs that does not exist yet** (each is a named change in the build plan, 6.2.1.16):
- **Per-member rate limits.** The API throttles by IP (`ThrottlerGuard`, `trust proxy 1`), and the website sets `forwardClientIp` only in `lib/api/auth.ts`, `cruising.ts`, `cruising-safety.ts`, `error-reports.ts`, `videochat.ts` and, for the takedown only, `swipe.ts`. Swipe's member calls (deck, votes, chat) do not set it, so the API sees the web server's IP for them. New Flash and Now calls set `forwardClientIp: true`. Limits marked † in 6.2.1.7 must hold per member and depend on the roadmap item **"Rate limits per member"**, which is its own pull request in progress; this feature depends on it and does not build it. Until it has merged they are counted from rows or by an in-memory counter on the single instance. The `forwardClientIp` change is frontend work (F2, F3).
- **Block and match exclude each other** *(built: roadmap item "A match made at the instant of a block must not survive")*. `createMatch` and `addMessage` take the pair's lock and re-read the block, a block either way answers 404 on every route that reads or writes the chat (leaving, blocking and reporting still work), and the lock is `lockPair` of `modules/adult` (section 7). Now's interest and match pull request (B10) builds on it and does not change the lock (6.2.1.5).
- A `createMatch` that returns the match and whether it was created, a decision-notice path that reaches suspended people, a log write that cannot be skipped, and a digest that also fires for old items (6.2.1.8).

##### Owner's decisions O1 to O12 (2026-11-30)

The owner **accepted every one** on 2026-11-30, with 12 hours instead of 6 in O5. Launch waits until **O1** is built (B8).

| # | Decision | Answer |
|---|---|---|
| **O1** | **Deleting an account while a serious case about it is open.** A serious case is: an open report or takedown with reason MINOR, NON_CONSENSUAL or ILLEGAL about one of its Flashes (whatever the Flash's status: `LIVE`, `HIDDEN`, `HELD`, `REMOVED` with its file kept, or `EXPIRED` with the file still present) or about its Now availability; a Flash under `preserve`; a serious removal less than 30 days old. Today deletion removes everything, including held files and the reports (their foreign keys cascade) | The file and a copy of the report are **detached from the account** into `SwipeHeldCase` (no user key), visible to the moderation team only, kept until the case is decided and **at most 30 days after** (plus up to 14 days in the daily backups); under `preserve` the case follows the preservation. A **reporter's** deletion only sets `reporterId` to null: no case. An account deleted while a case is open **can register again** meanwhile (see O13). The privacy text says so. A lawyer's look is recommended |
| **O2** | Whether a Flash's `expiresAt` is extended by the time it was hidden when it is restored | No. A restored Flash keeps its end time; the notice tells the author they may publish again |
| **O3** | Whether a **takedown by reference alone** hides a Flash (the form is public and anonymous). Today it hides a photo for any reason | Yes for the reasons MINOR, NON_CONSENSUAL, STOLEN and ILLEGAL, no for OTHER (queued only). After a team review a takedown never re-hides, except one with the reason MINOR (6.2.1.8) |
| **O4** | Keep a Flash's dHash for the row's 30 days (so a removed image cannot be uploaded again until the permanent block) | Yes |
| **O5** | **Stop publishing when the review queue is too old.** Publishing pauses (`POST /swipe/flashes` answers 503 `FLASH_PAUSED`) while the oldest unreviewed LIVE Flash is older than 12 hours; applies at stages `INVITED` and `EVERYONE` | Yes, **12 hours**. Publishing pauses whenever nobody reviews for 12 hours and something is waiting; with one moderator, a review in the evening and one in the morning keep it open |
| **O6** | Whether a Flash for `MATCHES` also needs the author to have a LIVE public photo | Yes, required for both audiences (one rule, one message) |
| **O7** | The **block on publishing and on starting Now while a MINOR report on the person is open** can be abused by one false report | Target of 4 hours for the team to decide; the block lifts by itself after **24 hours** unless the team confirms the report |
| **O8** | Serious cases (MINOR, NON_CONSENSUAL, ILLEGAL) that are never auto-closed stay undecided without any limit | A monthly review by the owner of every open serious case older than 30 days |
| **O9** | Locking the person's own gender, `seeking`, age range, country and "only my country" while their Now is on | Yes (6.2.1.1, Now rule 10) |
| **O10** | Notices (statement of reasons) and appeals also for photo removals and Swipe suspensions, not only for Flash and Now | Yes, from the first stage above `OFF`; with every stage `OFF` photos and suspensions behave as today |
| **O11** | Reports about Flashes and Now and the log of file openings kept 12 months | Yes |
| **O12** | Reports outliving their reporter in **all** of Swipe: `SwipeReport.reporterId` becomes nullable (`SetNull`) | Yes, 12 months like any report; the admin page is made null-safe **first** (F0); closed reports with no reporter follow the 12 months, not earlier |

**O13: no (owner, 2026-11-30).** There is **no** provisional ban on entry to the three apps while a detached case is open: it would act on a report nobody has proven. A person who deletes their account with an open case can register again meanwhile, and the case stays with the moderation team.

##### 6.2.1.1 Rules

**Flash**
1. A Flash is one photo of the author. It ends 24 hours after publishing. The author chooses the **view mode**: `WINDOW` (anyone allowed can open it as often as they like until it ends) or `ONCE` (each person can open it one time; it still ends at 24 hours at the latest) *(choice: `ONCE` keeps the 24-hour cap)*.
2. The author chooses the **audience**: `DECK` (whoever could see the author in the deck) or `MATCHES` (only the author's matches). `DECK` means: the viewer has entered Swipe with the current terms, is not suspended, is not blocked either way, the viewer's own filters (`seeking`, age range, "only my country") fit the author, and the author still has at least one LIVE public photo at the time of the read *(choice)*. The viewer's votes on the author are **not** looked at, so the circles say nothing about who passed whom. The author's own filters are not applied, so nothing reveals the author's preferences. **The team can open any LIVE Flash to review it, whatever its audience or mode, without a report.** The Create screen says so next to the choice, and the rules say so.
3. Only people in **good standing** publish, and only with at least one LIVE public photo, for both audiences *(choice, **O6**)*. **Good standing** means: the account is active (`User.isActive`), the person has entered Swipe with the current terms, is not suspended (in Swipe or by a shared suspension), has an approved account verification (7) and has a nickname. It is checked **on every read** (circles, token, file, Now list), not only at publishing: a verification that is withdrawn or a deactivated account makes the person's Flashes invisible at once and removes their availability; the jobs then end them (`endReason = STANDING`). They cannot publish while suspended or **while a MINOR report on them is open** (403 with a generic message that names no report; it lifts by itself after 24 hours unless the team confirms the report, **O7**; today the check looks at Swipe's own reports about the person only, photo and chat ones, not at Cruising's or the video chat's). Every upload carries two ticks: the photo consent of 6.2 ("only I appear, I am 18+, I took it or let it be taken, I want it here") and "I know that anyone who sees it can take a screenshot" *(choice)*. The page and the rules say plainly, before publishing, that **whoever sees a Flash can capture it and a screenshot cannot be stopped**.
4. It is **published at once**, status `LIVE`, and enters the team's queue of new Flashes to be **reviewed afterwards when the team can**. The spec does not promise that every Flash is reviewed: a Flash lasts 24 hours and a review after that has nothing to look at. Reports are the safeguard; the queue is oldest first; the digest warns when it grows; and publishing pauses when it is too old (**O5**).
5. MINOR, NON_CONSENSUAL and STOLEN reports hide a Flash at once (`HIDDEN`), as they do for photos. It is an automatic precaution that a person reviews; the notice to the author and the rules say so (6.2.1.8). A report after a team review re-hides only under the rule of 6.2.1.8.
6. **Reactions:** anyone who has opened the Flash can send one fixed reaction (`HEART`, `FIRE`, `EYES`, `WOW`, `LAUGH`, `CLAP`; stored as the enum, drawn as emoji by the website), change it or remove it. The author sees who reacted (accepted rule), and **the reactor is told first**, next to the buttons: "The author will see that it was you". Nothing else about viewers is shown. The author sees the reactions **only when the Flash has ended and only from 3 opens on**, the same threshold as the count (below).
7. **Replies** are text and only between matches, inside their conversation: a chat message with a `flashId`. Anyone else can only react.
8. When it ends, the **file is deleted within 24 hours** (in practice within 5 minutes; the rules promise no exact moment), unless it was reported or an authority asked to keep it: then it is kept privately (6.2.1.2, 6.2.1.8). The author sees **how many** people opened it, and who reacted, **only after it has ended** and only from 3 opens on ("fewer than 3" below that), never who opened it. A live count or a push at each reaction would tell the author when someone looked *(choice)*. The author's own opening never counts; opens served while the Flash was `LIVE` count even if it was hidden afterwards, and a `HIDDEN` Flash cannot be opened.
9. The pipeline is Swipe's: re-encode to WebP without metadata, at most 1600 px, the watermark `@nickname · ref · swipe.neoqlick.com`. An upload is refused when its dHash is within the hash distance of: `SwipeBlockedHash`; any Flash that is `HIDDEN`, `HELD` or `REMOVED` (while its row exists, **O4**); and the uploader's own photos that are `PENDING`, `HIDDEN` or `REJECTED`. The answer is the same 400 as today and does not say which. A distance of 6 bits of 64 can also match a different, common image (a dark or blank photo): such a refusal is rare and the person can write to the team, who can unblock a hash (6.2.1.8).

**Now**
1. Now is an availability for **1 or 2 hours** with an **intention** (`CHAT`, `DRINK`, `WALK`, `DATE`, `FUN`) and an optional **short line** (at most 80 characters). The form says: "Do not write a place or an address". The line always goes through the contact filter and is **reviewed afterwards** by the team in the live list. Starting needs the same standing as publishing a Flash (verified, nickname, good standing, no open MINOR report) and one LIVE public photo.
2. **A city from a fixed, team-curated list.** The person's position is **never asked, received or stored**: no geolocation prompt (Swipe's Permissions-Policy keeps `geolocation` off), no city inferred from the IP.
3. **Off by default, expires by itself, removable in one tap, no history.** A person has at most one availability. Stopping or expiring **deletes the row**; nothing records that it happened except anonymous counters without city (6.2.1.12) and a start counter that is cleared after 24 hours (6.2.1.7).
4. It is shown **only to people who fit the filters both ways**: each one's gender is in the other's `seeking` (empty: everyone), each one's age is in the other's range, "only my country" holds both ways, and they are in the same city. Blocks and suspensions apply as everywhere.
5. **To see the list, a person needs their own availability on in the same city** *(choice)*: nobody can watch without being visible. The list is empty (the screen says "waiting") until **at least 5 other people who fit the viewer both ways** are on in the city *(choice)*. The count includes the people the viewer has already answered in this activation and the people the viewer already has a match with, and counts nobody who does not fit or is blocked; only the **listing** leaves the answered ones out (rule 9), so answering cards never empties the list by itself or reveals how many are on.
6. **Contact needs interest from both sides.** "Interested" is private: nobody is told, and a "not interested" is shown to nobody. When both are interested, a normal `SwipeMatch` is created and both get the usual match notice. Both availabilities must be live when the interest is recorded.
7. The match screen and the chat's first card offer **safety advice** (static, translated texts: tell someone, meet in a public place, keep your phone, leave when it feels wrong) and a link to Cruising's "Check on me" timer (`cruising.<main>/{locale}/me/safety#timer`). The link carries no data; Cruising asks for its own entry if the person has not entered it. The card shows while `SwipeMatch.safetyUntil` (48 hours after creation) is in the future; there is no permanent record that a match came from Now.
8. A card shows: nickname, verified mark, gender, intention, line and the person's first LIVE public photo through the access-checked route. No age, no distance of any kind.
9. **Who is listed.** A card the viewer has answered (interested or not) is not listed again while the viewer's availability stands. People the viewer already has a match with are **not** listed (their chat stays as it is). Nobody blocked either way is listed.
10. **No probing of filters** (**O9**). While a person's availability is on, a request that **changes the value of** their own gender, `seeking`, age range, country or "only my country" answers 409 `NOW_ACTIVE`; a request that sends the same value changes nothing and passes. It covers `PUT /swipe/profile`, `PATCH /auth/me/profile`, `PUT /auth/me/completion` and `PATCH /cruising/profile` (which write through `AccountProfileService`). The auth module does not import Swipe: Swipe registers a small `ProfileLock` provider that `AccountProfileService` asks, so there is no cycle. Otherwise someone could change them one by one and watch who appears. Changing them needs stopping Now first, and starting is limited to 3 a day, so probing is bounded.
11. **Reports.** Reporting a Flash hides that Flash from the reporter for good (as a photo report records a skip). Reporting a Now card hides that card from the reporter (a `SwipeNowChoice` with `interested = false`). The report form offers "Also block this person" unticked; a report from a match's chat blocks as it does today.

##### 6.2.1.2 State machines

**Visibility (`status`) and file retention are separate.** `status` says who can see a Flash; `storageKey` (the file exists) and `fileKeepUntil` say how long the file stays. A Flash is shown to others only when `status = LIVE AND expiresAt > now`.

**Flash (`SwipeFlashStatus`)**

```mermaid
stateDiagram-v2
  [*] --> LIVE: publish
  LIVE --> EXPIRED: 24 h pass, author deletes or standing lost, no open case
  LIVE --> HELD: 24 h pass, author deletes or standing lost, with an open case; serious suspension
  LIVE --> HIDDEN: at-once report, takedown (O3), team hides, suspension
  HIDDEN --> LIVE: restore (guards below)
  HIDDEN --> HELD: 24 h pass or author deletes (cause report, takedown, team, or suspension with an open case); serious suspension
  HIDDEN --> EXPIRED: 24 h pass or author deletes (cause non-serious suspension, no open case)
  HIDDEN --> REMOVED: team removes
  EXPIRED --> HELD: file still present and a case opens or a serious suspension starts
  HELD --> EXPIRED: decision no action, team release, or 30 days with no open case
  HELD --> REMOVED: decision remove
  REMOVED --> LIVE: accepted appeal, file kept, not expired, guards hold
  REMOVED --> [*]: file deleted at fileKeepUntil
  EXPIRED --> [*]: file deleted, row deleted after 30 days
```

**Transitions, with their guards.** Every one runs in a transaction that starts with `SELECT ... FROM swipe_flashes WHERE id = $1 FOR UPDATE` and re-reads status, `expiresAt`, open reports and takedowns before deciding (6.2.1.5).

| Transition | Trigger | Guard and effect |
|---|---|---|
| publish -> `LIVE` | author | Limits and checks of 6.2.1.1 and 6.2.1.7; `expiresAt = now + 24 h` |
| `LIVE` -> `EXPIRED` | time, the author deletes, or the owner loses good standing (`STANDING`) | No open report or takedown (a `STANDING` end follows the same rule: with an open case it is `HELD`); `endedAt` set; the job nulls `storageKey`, commits, then deletes the file |
| `LIVE` -> `HELD` | time, the author deletes, or `STANDING` lost | An open report or takedown exists; file kept |
| `LIVE` -> `HIDDEN` | at-once report (MINOR, NON_CONSENSUAL, STOLEN), takedown (**O3**), the team hides it, the owner's suspension | `hiddenCause` is `REPORT`, `TAKEDOWN`, `TEAM` or `SUSPENSION`; the author gets a notice (6.2.1.8) |
| `HIDDEN` -> `LIVE` | the team restores | Only if: not expired; **no other open report or takedown**; owner not suspended. Sets `restoredAt` |
| `HIDDEN` -> `HELD` | time passes, or the author deletes it | For causes `REPORT`, `TAKEDOWN`, `TEAM`, and for `SUSPENSION` when a report or takedown is open: the hide needs a decision, so the author cannot make the file disappear by deleting |
| `HIDDEN` -> `EXPIRED` | time passes, or the author deletes it | Only for cause `SUSPENSION` of a non-serious category **and no open report or takedown** |
| any with a file -> `HELD` | a suspension in a **serious** category (MINOR, NON_CONSENSUAL, ILLEGAL) starts | **All** of the author's Flashes that still have a file (`LIVE`, `HIDDEN`, and `EXPIRED` whose file is not yet deleted) become `HELD` |
| `HELD` -> `EXPIRED` | decision "no action" (the last open case is dismissed or closed), **the team's release** (`POST /admin/swipe/flashes/:id/release`), or **the term**: a `HELD` Flash with no open report or takedown has `fileKeepUntil = the time it became HELD + 30 days` and `flashCatchUp` releases it then | Never while `preserve`; `release` answers 409 while a report or takedown is open, and when a case on a `HELD` Flash is decided `ACTIONED` without removing the Flash, the 30-day term is set again from that moment; `fileKeepUntil = now`; the job deletes the file. A case opening on a `HELD` Flash clears the term |
| dismissing a report or closing a takedown | the team | On a `HIDDEN` Flash it **does not restore it**: the Flash stays `HIDDEN` until a person restores or removes it (the queue shows "no open case"). On a `HELD` one it is the "no action" decision above |
| `HELD` or `HIDDEN` -> `REMOVED` | decision "remove" | Reason MINOR, NON_CONSENSUAL or ILLEGAL: the file stays privately, `fileKeepUntil = now + 30 days` (**reachable**: the job only deletes when `fileKeepUntil` has passed). Any other reason: file deleted at once. Option "block the image": its dHash goes to `SwipeBlockedHash` |
| `REMOVED` -> `LIVE` | an accepted appeal | Only while the file is still kept (`storageKey` not null: a non-serious removal deleted it), `expiresAt` is in the future and the guards of restore hold (no other open case, owner not suspended); otherwise nothing is restored (6.2.1.8) |
| preservation | the team, when an authority asks | `preserve = true` with a note: **no cap and no job deletes the file** until the team clears it |

**The file: when it exists and who may open it**

| `status` | File | Opened by |
|---|---|---|
| `LIVE` | On disk | The author (their own, no count), allowed viewers while `expiresAt > now`, admins (logged) |
| `HIDDEN` | On disk | **Admins only.** The author sees the Flash's status and notice, not the file |
| `HELD` | On disk, private | Admins only, every opening logged |
| `REMOVED` | On disk until `fileKeepUntil` (serious reasons) or deleted at once | Admins only, logged |
| `EXPIRED` | Deleted by the job within 5 minutes (24 hours at the latest) | Nobody |

`fileKeepUntil` is null for `HELD` while a case is open and undecided; a `HELD` Flash with no open case has the 30-day term above. **The file goes in this order:** under the row lock the job re-checks, sets `storageKey = null` and commits; only then it removes the file. If the removal fails the file has no row any more and the hourly orphan sweep (files older than 1 hour) removes it. The same order applies when the team clears `preserve` or a serious removal's `fileKeepUntil` passes. A report that is undecided 90 days after the Flash ended: for reasons other than MINOR, NON_CONSENSUAL and ILLEGAL it closes as `EXPIRED` and the file is deleted; for those three it is **never auto-closed**: the digest and a daily email to the team escalate it (6.2.1.8; **O8**: the owner reviews them monthly). A row is deleted 30 days after the Flash ended once its file is gone and no case is open.

**Per person and Flash (`SwipeFlashView`), not a Flash state:** `none` -> `opening` (`POST view` made or renewed the row and a token) -> `seen` (the file was served, once). For `ONCE`, `seen` and every later try answer 404. For `WINDOW`, `seen` goes back to `opening` with a new token until the Flash ends.

**Availability (`SwipeAvailability`):** `on` -> `expired`. `expired` is the row not existing: it ends by time (`expiresAt`), by the person (one tap) or by suspension. The one in-between mark is `hiddenAt`: set by a MINOR report **or by the team's "end"** (invisible to others, the person is told, the row is **kept until `expiresAt`** and then deleted). Keeping the row stops an immediate restart: `PUT /swipe/now` answers 409 while a row with `hiddenAt` exists. **Stop** on such a row blanks the `line` and keeps the row (the person is told; nothing of the line stays) until `expiresAt`.

##### 6.2.1.3 Data model

Prisma models, planned except `SwipeSocialSwitch`, `SwipeSocialInvite` and `SwipeNowCity` (B1) and `SwipeFlash` (B2a), which are built (snake_case tables, UUID keys, `timestamptz(3)`). Rows that belong to a person cascade with their `User`: `SwipeFlash`, `SwipeFlashView`, `SwipeFlashReaction`, `SwipeAvailability`, `SwipeModerationNotice`, `SwipeAppeal` and `SwipeSocialInvite`. **Three kinds do not cascade:** the switch, the city list and the daily counters belong to nobody, and `SwipeHeldCase` has no foreign key to a user on purpose. Every reference to an administrator (`reviewedById`, `preservedById`, `authorityNotifiedById`, `byId`, `updatedById`, and the like) is nullable with `onDelete: SetNull`, so deleting an administrator's account changes no Flash or case. **Every `SetNull` column also gets an index** (`SwipeFlash.reviewedById` and `preservedById`, `SwipeMessage.flashId`, `SwipeReport.flashId`, `SwipeReport.authorityNotifiedById`, `SwipeTakedown.flashId`, `SwipeAppeal.reviewedById`, `SwipeSocialSwitch.updatedById`, `SwipeSocialInvite.byId`), because PostgreSQL does not index foreign keys and deleting an administrator would otherwise scan the tables.

| Model | Fields | Indexes |
|---|---|---|
| `SwipeFlash` (`swipe_flashes`) | `id`, `ref` unique (`F` + 9 characters of the existing alphabet: 10 long, so it never equals a photo ref of 8), `ownerId`, `storageKey?` unique (null once deleted), `width`, `height`, `hash` (dHash; kept for the row's 30 days, **O4**), `viewMode` (`WINDOW` · `ONCE`), `audience` (`DECK` · `MATCHES`), `status` (`LIVE` · `EXPIRED` · `HIDDEN` · `REMOVED` · `HELD`), `hiddenCause?` (`REPORT` · `TAKEDOWN` · `TEAM` · `SUSPENSION`), `createdAt`, `expiresAt`, `endedAt?`, `endReason?` (`TIME` · `AUTHOR` · `TEAM` · `STANDING`), `reviewedAt?`, `reviewedById?`, `restoredAt?`, `fileKeepUntil?`, `preserve` (default false), `preserveNote?`, `preservedById?`, `viewCount`, `watermarked` | `(status, expiresAt)`; `(status, fileKeepUntil)`; `(ownerId, createdAt)`; `(status, reviewedAt, createdAt)`; `(hash)` |
| `SwipeFlashView` | `flashId`, `viewerId`, `createdAt`, `tokenHash?` unique, `tokenExpiresAt?`, `servedAt?`, `reportedAt?`. **Deleted when the Flash ends**, unless it is reported (then until the decision) | unique `(flashId, viewerId)` |
| `SwipeFlashReaction` | `flashId`, `userId`, `kind` (`HEART` · `FIRE` · `EYES` · `WOW` · `LAUGH` · `CLAP`), `createdAt` | primary key `(flashId, userId)` |
| `SwipeAvailability` (`swipe_availabilities`) | `userId` primary key (one at a time), `id` unique (a fresh random handle per activation: cards, reports and interests use it, never the user id. It is **not unlinkable**: the nickname and the photo on the card identify the person across activations), `cityId`, `intention`, `line?` (≤ 80), `startedAt`, `expiresAt`, `hiddenAt?`, `reviewedAt?` | `(cityId, expiresAt)`; `(expiresAt)` |
| `SwipeNowChoice` | `viewerAvailabilityId` and `targetAvailabilityId`, both foreign keys to `SwipeAvailability.id` with **cascade**, `interested`, `createdAt`. A row goes when **either** availability ends, so nothing outlives the two people being on together | primary key `(viewerAvailabilityId, targetAvailabilityId)`; `(targetAvailabilityId)` |
| `SwipeNowCity` | `id` (`<countryCode>-<slug>`, the slug made by Cruising's `slugify`, so a link to Cruising's city page is possible), `countryCode` (one of `PLACE_COUNTRIES`), `name` (as written locally), `stage` (`SwipeSocialStage`, default `OFF`), `createdAt` | `(countryCode)` |
| `SwipeSocialSwitch` | `feature` (`FLASH` · `NOW`) primary key, `stage` (`OFF` · `TEAM` · `INVITED` · `EVERYONE`), `updatedAt`, `updatedById?`. Flash uses its row; Now's row is a ceiling over the cities' stages. No row means `OFF` | |
| `SwipeSocialInvite` | `userId`, `feature`, `createdAt`, `byId?` | primary key `(userId, feature)` |
| `SwipeSocialDay` | `day`, `key`, `count` (anonymous counters, 6.2.1.12) | primary key `(day, key)` |
| `SwipeModerationNotice` | `id`, `userId`, `kind` (`FLASH_HIDDEN` · `FLASH_REMOVED` · `FLASH_RESTORED` · `NOW_HIDDEN` · `SUSPENDED` · `PHOTO_REMOVED`; there is no separate "restriction": the only restriction the team has is a suspension), `flashRef?`, `blockedHash?` (the image hash blocked by this decision, so an accepted appeal can unblock it), `reason?` (null while an automatic hide awaits review), `ruleText`, `automatic` (true when hidden by the precaution), `facts` (≤ 1000), `createdAt`, `appealUntil` (6 months later) | `(userId, createdAt)` |
| `SwipeAppeal` | `id`, `noticeId` unique, `userId`, `message` (≤ 2000), `status` (`OPEN` · `ACCEPTED` · `REJECTED`), `answer?`, `reviewedById?`, `reviewedAt?`, `createdAt` | `(status, createdAt)` |
| `SwipeHeldCase` (**no foreign key to any user**) | `id`, `kind` (`FLASH` · `NOW`), `flashRef?`, `storageKey?` (a file in `flash/`), `category`, `reports` JSON (every open serious report and takedown: reason, details, date, the Now snapshot; reporters by ref only), `authorNickname`, `openedAt`, `decidedAt?`, `decision?`, `fileKeepUntil?`, `preserve`. Created only under **O1**; team only | `(decidedAt)` |

**Additions to existing models (additive migrations):**
- `SwipeProfile`: `flashAlerts` (the push when a Flash ends with results, default true), `matchFlashAlerts` (a match published a Flash, default **false**), `nowStartedToday?` and `nowCountSince?` (a counter, not a history: both set to null by the daily job once `nowCountSince` is older than 24 hours).
- `SwipeMessage`: `flashId?` (foreign key, `SetNull`) and `flashReply` (stays true after the Flash row is gone, so the chat still says "Reply to a Flash").
- `SwipeMatch`: `safetyUntil?` (set to creation + 48 hours for a match made in Now, nulled by the daily job). No `origin` column: nothing permanent says how people met.
- `SwipeReport`: `about` (`OTHER` · `FLASH` · `NOW`, default `OTHER`; every report made before Flash is `OTHER`, and the mark stays when `flashId` and `nowSnapshot` are cleared later; built in B2a), `flashId?` (`SetNull`), `nowSnapshot` JSON? (`{ line, intention, cityId }` at the moment of the report, because the availability disappears), `authorityNotifiedAt?`, `authorityNotifiedById?` (`SetNull`); **`reporterId` becomes nullable** (**O12**; `admin/swipe/page.tsx` reads `report.reporter.nickname` and `.email`, so the page and the API type are made null-safe first, F0). **In B4 the foreign key stays `Cascade`**, so photo and chat reports behave exactly as today, and the deletion hook sets `reporterId = NULL` on the person's Flash and Now reports before the cascade (6.2.1.11); applying `SetNull` to photo and chat reports is B12, together with the privacy text of 6.2 ("deleting the account deletes everything") and their 12 months. `confirmedAt?` (the team keeps the block of **O7**); `SwipeReportStatus` gains `EXPIRED`.
- `SwipeTakedown`: **`flashId?` (foreign key, `SetNull`)** next to `photoId`; `photoRef` also matches a Flash ref (looked up by length: 8 is a photo, 10 is a Flash).

**Files:** `SWIPE_UPLOADS_DIR/flash/<uuid>.webp`, mode 0600, a sub-folder with its own `FlashStorage` (as `VideochatPhotoStorage` does). Swipe's photo orphan cleanup only lists keys directly in the top folder (`readdir` filtered by key shape), so it never deletes Flash files, and the Flash cleanup never touches photos. The Flash cleanup treats a file as in use when a `SwipeFlash` or a `SwipeHeldCase` points to it.

**Never stored:** any position, coordinates or IP-derived city; who passed on a Flash or a Now card; who looked at a Now card; a per-viewer code of any kind; the time a person opened a Flash **beyond what the rows below need while it lives**: `SwipeFlashView.createdAt`, `tokenExpiresAt` and `servedAt` give it to within a minute, no route returns them, and they are deleted when the Flash ends (when it is reported they stay until the decision); a viewer's identity in any author-facing response; a history of availabilities, intentions or lines (only the snapshot of a reported one); how two people met; the Flash file after it ends unless kept; the date of birth (as before).

**Retention of each field**

| Data | Kept |
|---|---|
| Flash file | Deleted by the job within 5 minutes of the end and in any case within 24 hours; kept only for a report or takedown (until decided and at most 30 days after, never more than 90 days after the end unless the case is serious, see 6.2.1.2), for a serious removal (30 days after the decision), or under preservation (until the team clears it) |
| `SwipeFlash` row | 30 days after it ends once its file is gone and no case is open (reports by reference still find it); its `hash` goes with it |
| `SwipeFlashView` (and tokens) | Until the Flash ends; then deleted, unless reported (until decided) |
| `SwipeFlashReaction` | Until 24 hours after the Flash ends (so the author can read the results), then deleted |
| `SwipeHeldCase` | Until the case is decided and at most 30 days after (plus up to 14 days in the daily backups); under `preserve` until the team clears it |
| `viewCount` | On the row, 30 days (a number, no person) |
| `SwipeAvailability`, `SwipeNowChoice` | Until `expiresAt` or stop, then deleted at once. **Not in backups** (6.2.1.14) |
| Start counter on `SwipeProfile` | 24 hours (it stays in the 14-day dumps) |
| `SwipeMatch.safetyUntil` | 48 hours (it stays in the 14-day dumps) |
| `SwipeReport` about a Flash or Now | Deleted 12 months after the decision *(choice, **O11**)*, also when the reporter is gone; `nowSnapshot` is set to null 30 days after the decision |
| Chat messages with `flashId` | As any chat message: until the match ends or the account is deleted |
| `SwipeModerationNotice`, `SwipeAppeal` | 6 months after the decision, or until the appeal is resolved if that is later *(choice)* |
| `SwipeSocialDay` | 180 days |
| Openings of files (`ActivityLog` entries `swipe.flash_opened`) | 12 months *(choice, **O11**)*; `ActivityLog` has no cleanup today, so `socialCleanup` deletes these entries |
| Web and API access logs of Flash routes | Not written (6.2.1.14); other logs 14 days *(choice, devops)* |

##### 6.2.1.4 Permissions

An "allowed viewer" is defined in 6.2.1.1 (`DECK` rule 2, or "matched with the author and not blocked either way" for `MATCHES`). The author always sees their own Flash while it is `LIVE`.

**Status codes (as the existing Swipe routes answer).** A feature that is off for the caller (their stage, the kill list) answers **404** on every route of it, as if it did not exist, except the routes in 6.2.1.9 that are never off. A person who has not entered Swipe with the current terms gets **409** ("Confirm your age and accept the rules first"), and a suspended person **403**; both are what `allowedProfile` answers today and the feature uses the same function. Anything the caller may not see (not theirs to see, ended, hidden, already opened in `ONCE` mode, blocked, or not existing) is the same **404** with the same body, so a status never confirms that something exists. **403** is also used when the caller is told something about themselves: unverified, no nickname, no LIVE photo, a missing tick, a generic "publishing is not available" while a MINOR report is open. **409** is also a state conflict (limit of live Flashes, availability already on, an ended Flash). **429** is a limit. **503** is a paused feature (**O5**). **507** is the disk guard. **Withdrawal never waits for the gate:** deleting my Flash, reading my results, stopping Now, removing my reaction, reading my notices and appealing skip `allowedProfile`, so they work while suspended or on old terms.

| Action | Not entered (409) / suspended (403) | Entered, unverified | Verified | Allowed viewer | Not allowed or blocked | Matched | Admin |
|---|---|---|---|---|---|---|---|
| See the circles | gate | yes | yes | yes, only what they may see | not listed | yes, matches first | n/a |
| Publish a Flash | gate | 403 | yes | n/a | n/a | n/a | n/a |
| Open a Flash (`POST view`, then the file) | gate | yes | yes (own: not counted) | yes | 404 | yes | the file only, no token, logged and fail closed |
| React | gate | yes, after opening | yes, after opening | yes, after opening | 404 | yes | no |
| Reply in the chat | gate | yes | yes | no: not matched, 404 | 404 | yes, if allowed to see it, they opened it and it is LIVE; otherwise 409 `FLASH_UNAVAILABLE` (one code for ended, hidden, removed, held, never opened or not the partner's) | no |
| See my results (count and reactors, after the end, from 3 opens) | **no gate** | own | own | no | no | no | no |
| Delete a Flash | **no gate** (works while suspended or on old terms) | own | own, in any state; a `HIDDEN` one moves to `HELD` (or `EXPIRED`: non-serious suspension and no open case) | no | 404 | no | remove (6.2.1.8) |
| Report a Flash | gate | yes, after opening a `LIVE` or `HIDDEN` one | same | same | 404 | yes | no |
| Start or stop Now | start: gate; **stop: no gate** | 403 on start; stop always | yes | n/a | n/a | n/a | end any |
| See the Now list | gate | 403 | needs own availability on in that city | the other side must fit both ways | not listed | yes | live lines in the admin |
| Say interested | gate | 403 | yes | the card must be listed for them | 404 | creates the match | no |

**Who may report what, and for how long.** A member reports a Flash only while it is `LIVE` or `HIDDEN` and only if the file was served to them (their `SwipeFlashView`); the report is accepted on a `HIDDEN` Flash (it adds a reporter and gets a receipt) but does not re-hide it again (6.2.1.8). After a Flash has ended, members cannot report it in the app (their view rows are gone); anyone, member or not, can use the **takedown form by reference** for as long as the row exists (30 days after the end). A takedown or complaint about an ended Flash is never closed by a machine: it reaches a person, and a MINOR or NON_CONSENSUAL one emails the team at once, whether or not the file still exists.

A suspended person's Flashes stop being visible at the next read (the owner's suspension is checked on every read). When a suspension starts, their LIVE Flashes are set `HIDDEN` (cause `SUSPENSION`), or `HELD` for the serious categories, and their availability is deleted. Lifting a suspension restores nothing.

##### 6.2.1.5 Concurrency and races

- **One lock order for every change of a Flash.** **Every** report and takedown (not only those that hide: a report is an open case that the expiry must see), the author's delete, the expiry job, team actions (hide, restore, remove, release, preserve, clearing `preserve`), a suspension's hold and a standing end each open a transaction and start with `SELECT ... FROM swipe_flashes WHERE id = $1 FOR UPDATE`, then **re-read** status, `expiresAt`, open cases and `preserve` before deciding. The jobs take batches with `FOR UPDATE SKIP LOCKED`. The file is removed only after the status change, with `storageKey = null`, has committed (6.2.1.2). A concurrent test runs a report, an expiry, an author delete and a restore against the same Flash in parallel and proves two things: a file is never deleted while a case is open, and a `HIDDEN` Flash never becomes `LIVE` while a second case is open.
- **A single view is atomic.** For `ONCE`, `POST /swipe/flashes/:id/view` is one statement: `INSERT INTO swipe_flash_views ... ON CONFLICT (flash_id, viewer_id) DO UPDATE SET token_hash = $, token_expires_at = $ WHERE swipe_flash_views.served_at IS NULL AND swipe_flash_views.token_expires_at < now() RETURNING ...`. So the first call inserts and gets a token; a second call from another tab or device, while the token is still valid or after it was served, updates nothing and answers 404; **a token that expired without ever being served is re-issued** (a lost response does not cost the view). For `WINDOW`, a conflict always updates the row with a fresh token, so a second tab replaces the first's.
- **The file is spent once.** `GET /swipe/flash-files/:token` is one statement that checks and spends together: `UPDATE swipe_flash_views v SET served_at = COALESCE(v.served_at, now()), token_hash = NULL FROM swipe_flashes f WHERE v.token_hash = $1 AND v.token_expires_at > now() AND v.viewer_id = $2 AND f.id = v.flash_id AND f.status = 'LIVE' AND f.expires_at > now() RETURNING v.flash_id, old.served_at IS NULL AS first_serve`. `old.` in `RETURNING` needs PostgreSQL 18, which Neoqlick runs (section 3). **The service runs every other check first** (audience, blocks, both suspensions, good standing, the switch) and only then spends the token, so a refusal never costs a view; the statement re-checks status and expiry because those can change between the checks and the spend. **One completed serve, no repeats** *(choice: simpler and safer than three serves; if a download fails after it started, the view is spent and a `WINDOW` Flash is simply opened again, a `ONCE` one is not)*. The first success adds 1 to `viewCount` in the same transaction. The token is 32 random bytes, stored hashed, lives 60 seconds, and the URL carries only the token, not the Flash id. The route also needs the caller's own session, so a leaked URL is useless to anyone else.
- **Every serve re-checks everything** (status `LIVE` and `expiresAt > now`, audience, blocks, good standing of both, the switch) before reading the file. A block, suspension, report or expiry between the token and the file means 404 and no count. Bytes already delivered cannot be recalled.
- **Simultaneous interest makes one match.** Each side inserts its `SwipeNowChoice` in one statement that also requires **both availabilities to be live** (`INSERT ... SELECT ... WHERE` both rows exist with `expires_at > now` and `hidden_at IS NULL`), commits, then reads the other side's. At least one of the two reads sees the other row. Creating the match is `createMatch`, **changed** (it returns `{ match, created }` and returns the existing match to the loser; it already catches only a unique violation), so both callers answer with the match and only the creator sends the notice.
- **Block and match exclude each other** *(built; section 7 describes the lock)*. `createMatch` runs in a transaction that takes the pair's lock through `lockPair` (`modules/adult/pair-lock.ts`: `pg_advisory_xact_lock(hashtextextended('neoqlick:pair:<lower id>:<higher id>', 0))`, the only way to take it: no other key, no inline SQL), re-reads `isBlockedEitherWay` and creates nothing if blocked; `addMessage` does the same before inserting, and `AdultSafetyService.block` (and `unblock`) take the same lock first. B10 only adds on top of it: `createMatch` returns `{ match, created }` for the paths that need to know, `applyBlock` also deletes the `SwipeNowChoice` rows of the two people's availabilities and **the `SwipeFlashView` and `SwipeFlashReaction` rows between the two** (the viewer's on the other's Flashes and the reverse), so a blocked person's reaction disappears from the author's results. This closes the race for Now and for the deck.
- **Start deletes a stale row.** `PUT /swipe/now` runs in one transaction: `DELETE FROM swipe_availabilities WHERE user_id = $1 AND expires_at <= now()`, then the insert; an existing live one answers 409. The expiry job may be a minute late and never blocks a new start.
- **Limits are counted in the transaction that inserts:** the insert first takes a row lock on the author's `SwipeProfile` (`SELECT ... FOR UPDATE`), so two parallel uploads cannot both pass the limit of 3.
- **Reactions and replies:** a reaction is an upsert; a reply must name a Flash of the match's other person that the replier is allowed to see and has opened (a `SwipeFlashView` with `servedAt`) and that is `LIVE`; every other case, including ended and `HIDDEN`, answers the **same** 409 `FLASH_UNAVAILABLE`, so the answer cannot tell a hidden Flash from an ended one, and the message can be sent without the Flash.

##### 6.2.1.6 Scheduled jobs and failure behaviour

The rule: **expiry is enforced on every read, never only by a job.** A Flash is visible only when `status = LIVE AND expiresAt > now`; an availability only when `expiresAt > now AND hiddenAt IS NULL`. The jobs only tidy, so if a job stops, nothing shows after its time and only the disk is late. The clock is the API's (one instance, 5.6).

| Job (in `SwipeSocialService`, in-process, unref'd, not in tests) | Every | Does |
|---|---|---|
| `expireFlashes` | 5 minutes | For up to 200 Flashes with `expiresAt <= now` and status `LIVE` or `HIDDEN`, **and every `EXPIRED` or `REMOVED` row with `storageKey` not null, not preserved and `fileKeepUntil` null or past** (an author's delete, a `STANDING` end or a `HIDDEN` Flash deleted by its author puts a row there outside the job): under the lock of 6.2.1.5, set `HELD` or `EXPIRED` as the transition table says; then, still under the lock, check that the file may go (`fileKeepUntil` null or past, not preserved, status `EXPIRED` or `REMOVED`), set `storageKey = null` and commit, and only then remove the file. A failed removal leaves a file with no row, which the orphan sweep of `flashCatchUp` deletes |
| `expireAvailabilities` | 1 minute | Deletes availabilities with `expiresAt <= now` (their choices cascade) |
| `flashCatchUp` | hourly | Releases `HELD` Flashes with no open case past their 30-day term and clears due `fileKeepUntil` as above; deletes files in `flash/` that neither a `SwipeFlash` nor a `SwipeHeldCase` points to (older than 1 hour; covers deleted accounts); deletes views of ended, unreported Flashes; applies the 90-day rule to undecided `HELD` rows; the watchdog of 6.2.1.8 |
| `socialCleanup` | twice a day | Deletes reactions 24 hours after the Flash ended, Flash rows after 30 days, held cases past their term, `SwipeSocialDay` after 180 days, notices and appeals past 6 months, reports about Flashes and Now 12 months after the decision, the `swipe.flash_opened` log entries after 12 months, the start counters and `safetyUntil` older than their time |

Failure behaviour: each job catches and logs its error, never throws and runs again at its next tick (5.6). `GET /admin/swipe/social/health` returns how many Flash files are past their end by more than 1 hour and the age of the oldest. A restart loses nothing: all state is in the database and the next run catches up. The promise "within 24 hours of expiry" has a wide margin over a 5-minute job.

##### 6.2.1.7 Limits and why

Every limit says what enforces it. A limit with no enforcement is not a limit and is not in this table.

| Limit | Value | Why | Enforced by |
|---|---|---|---|
| Flash lifetime | 24 hours, fixed | The owner's rule | `expiresAt`, checked on every read |
| Live Flashes per author | 3 | A story, not a gallery | Count inside the author-row lock |
| Flashes per author a day | 5 | Abuse | Count of the author's rows created in the last 24 hours (rows live 30 days) |
| Live Flashes on the server | 10,000 (a constant) | About 4 GB at 400 KB each; beyond it 429 "busy" | Count query on `(status, expiresAt)` |
| Disk | Cruising's guard: under `DISK_MIN_GB` free, uploads answer 507 | The single server's disk must not fill (decision 26) | `common/disk-space.ts`, a new call in the upload route |
| Upload size | 10 MB accepted, the website shrinks to about 1 MB first | One pipeline | Existing |
| Circles returned | 30, no paging | Bounds scraping | The query's `LIMIT` |
| Opens per person † | 60 an hour | Scraping of `ONCE` Flashes by many accounts is bounded per account | An in-memory per-member counter on the single instance (restarts reset it). A daily limit would need stored history and is **dropped** |
| Requests per IP † | Route throttles of section 9 | Abuse | `@Throttle`; the website sets `forwardClientIp: true` on these calls, or every member shares one IP |
| View token | 60 s, one serve | Useless after use | Atomic statement of 6.2.1.5 |
| Reactions | 1 per person per Flash, 6 kinds | Nothing to moderate | Primary key and enum |
| Chat reply | 1000 characters, 20 a minute, contact filter until 5 messages each | Same chat | Existing |
| Now duration | 60 or 120 minutes, no extension | The owner's rule | Schema (`minutes`), `expiresAt` |
| Now starts a day | 3 | No permanent "on" | A counter on `SwipeProfile`, nulled after 24 hours |
| Now line | 80 characters, contact filter always on | Shown to strangers | Schema and `sharesContact` |
| Cards returned | 30 | Bounds scraping | `LIMIT` |
| Now minimum | 5 other people who fit the viewer both ways | Small-city identification | A count over the compatible people on, answered and matched ones included; the list leaves those out |
| Interested per availability | 30 | Mass-liking | Count of the viewer's `interested` rows (they live only as long as the availability) |
| City size | Cities of at least 100,000 people | Small-city identification | **A rule for the team's import, not code** |
| Reports | 20 a day | One counter | Existing `countReportsSince` |

† These limits depend on the roadmap item **"Rate limits per member"** to be per member in the API; until it exists they are as described in their row. Route throttles are in section 9.

##### 6.2.1.8 Moderation, appeals and held content

**Queues (admin, 8):** *New Flashes* (`LIVE`, unreviewed, oldest first; actions: reviewed, hide, remove), *Hidden and held* (`HIDDEN` first, then `HELD`; shows the cause, the target time and days left), *Reports* (the existing queue, now with Flash and Now items; each shows the reported person's history, "also reported in", and **the reporter's record: how many of their reports were dismissed and how many decided**), *Held cases* (kept after an account was deleted, **O1**: list, the file with its logged opening, decide, preserve), *Now (live)* (current lines with city and intention, to review or end one), *Appeals*, *Removal requests* (the existing form).

**Priority and target times.** `HIDDEN` items sort above everything else. Target for a decision: 4 hours for MINOR and NON_CONSENSUAL, 24 hours for the others *(choice)*. A hidden item past its target is marked in the queue.

**Watchdog and digest (existing code changes).** `AdultAdminService.sendDigest` mails only when something is **newer** than the last digest, at most hourly: an old hidden item or an overdue file never triggers it. So: (1) Swipe's `newestPendingAt` and `digestCounts` include new Flashes, hidden and held Flashes, Now lines to review, appeals and overdue files; (2) a `flashWatchdog` (in `flashCatchUp`) emails `TEAM_NOTIFY_TO` when an item is **past its target** or a file is **overdue by more than 1 hour**, again at most every 6 hours while it holds, and **daily for any unresolved MINOR or NON_CONSENSUAL case** (the escalation of 6.2.1.2); (3) a **warning before O5's pause**: an email when the oldest unreviewed LIVE Flash is 8 hours old, 4 hours before publishing pauses at 12 *(choice)*, and another when publishing pauses and when it resumes. MINOR still emails at once when reported.

**Actions:** mark reviewed; hide; restore; **confirm** a MINOR report (`reports/:id/confirm`: keeps the block of **O7** until the report is decided, otherwise the block lifts after 24 hours); remove (with "block the image": the dHash goes to `SwipeBlockedHash`, as for photos; **on by default for MINOR and NON_CONSENSUAL**, off for the other reasons; the admin form and the API default say so); preserve (authority asked, no cap); end a Now availability; mark a Now line reviewed; open a case from a takedown (creates a `SwipeReport` against the author so suspension applies); suspend the person with the existing categories (MINOR, NON_CONSENSUAL and ILLEGAL are shared in the three apps, 7); mark "authorities notified" on a report (`authorityNotifiedAt`: the team notifies the authorities of a suspicion of a crime that threatens life or safety, and this field records that it was done). Every action goes to the `ActivityLog` with target `swipe`.

**Abuse of reports.** Hiding at once by MINOR, NON_CONSENSUAL or STOLEN reports is a precaution that a person reviews. After the team has restored a Flash (`restoredAt`) or dismissed a report on it, **a new report hides it again only if it comes from a reporter who has not already had a report on this Flash dismissed and carries a reason that was not dismissed**; others are queued without hiding. **A MINOR report always hides** and emails the team. A **takedown by reference after a review never re-hides** (it only queues), except one with the reason MINOR; otherwise the takedown form follows **O3**. A takedown with the reason MINOR can still hide a Flash after a review, so it remains the one route by which an anonymous requester can silence a Flash; it stays because MINOR is the most serious reason, and the team's answer within 24 hours ends it. Dismissing a report or closing a takedown does not restore a `HIDDEN` Flash: it stays hidden until a person restores or removes it.

**Takedown form:** `POST /swipe/takedown` (public, 5 a minute, honeypot) accepts a Flash ref. The takedown row points to the Flash by `flashId`. A `LIVE` Flash that has not been reviewed is hidden at once for the reasons of **O3** (after a review only MINOR hides, see above); an ended one is never closed by a machine: it reaches the queue, MINOR and NON_CONSENSUAL also email the team at once, and the team can close it ("already gone"), or open a case against the author. The requester gets the existing receipt email and the answer within 24 hours.

**Held content (30 days, O1; a lawyer's review is recommended, not a blocker):**
- A reported Flash that ends is kept **privately** (`HELD`), only for the moderation team. **Every opening is logged and the log is written first:** the file route calls a new `ActivityService.recordRequired`, which throws instead of swallowing the error as `record` does, and opens no file if the entry was not written (**fail closed**: 503). It covers `LIVE`, `HIDDEN`, `HELD` and `REMOVED` files.
- It is kept until the report is decided and **at most 30 days after the decision** (**reachable**: a serious removal sets `fileKeepUntil = decision + 30 days`; the team may set a later date for an authority, with `preserve` and a note, which has no cap) *(choice)*.
- A report on a **non-serious** reason undecided 90 days after the end closes as `EXPIRED` and the file is deleted; a **MINOR, NON_CONSENSUAL or ILLEGAL** one is never auto-closed *(choice, **O8**)*.
- A `HELD` Flash with no open case is released after 30 days or by the team (`release`); with `preserve` it stays until the team clears it.
- On deletion only this stays: the image's dHash **when the image was blocked**, and what 6.2.1.3 lists with its own retention.
- Account deletion: **O1**.

**Statement of reasons, notices and appeals (DSA articles 14, 16, 17, 18 and 20).**
- The terms and the rules describe moderation: what is not allowed, that reports are reviewed by people, that hiding after a report is automatic and reviewed by a person, and how to appeal.
- **The reporter** gets a receipt at once (in the app, and by email for a removal request) and the **decision** (an email: removed or no action, with the reason in one line) when the report is decided.
- **The author** gets a `SwipeModerationNotice` and an email when a Flash is hidden, restored or removed, when a Now availability is hidden, and when they are suspended or restricted. It states **what** (the Flash's ref and time; never the file), **why** (the reason and the rule it breaks), **whether automatic hiding was used**, **how to appeal** and until when. **While an automatic hide awaits its review, the notice gives no reason**, only "reported for a possible breach of the rules, hidden until a person reviews it" and the rules link: a reason, with the author's few viewers, would point at who reported. The reason comes with the decision. It never names the reporter and carries no image and no text from other people.
- **Decision emails must reach suspended people.** Today `SwipeService.notifyUser` returns without sending when the recipient is suspended, so a suspension notice or an appeal answer would never arrive. A new `notifyDecision` sends decision emails regardless of suspension and of `emailAlerts`; `notifyUser` stays as it is for optional notices.
- **What exists today:** Videochat has appeals (`VideochatAppeal`); Swipe has none. Swipe gets `SwipeAppeal`: one per notice, within 6 months, by a signed-in person (the route works while suspended). A team member other than the one who decided answers when there is more than one admin *(choice)*: accept or reject with an answer, within 7 days *(choice)*; the person is emailed. **What an accepted appeal does, by notice kind:** `FLASH_HIDDEN`, `FLASH_REMOVED`: the Flash is restored if its file still exists, it has not ended and the guards of 6.2.1.2 hold; otherwise nothing can be restored, the notice is marked reversed, the person may publish again and the answer says so; in both cases the image hash named in `blockedHash` is unblocked (`DELETE /admin/swipe/blocked-hashes/:hash`, logged, also usable by hand). `NOW_HIDDEN`: nothing to restore, the notice is marked reversed. `PHOTO_REMOVED`: the photo's file was deleted when it was rejected, so the hash is unblocked and the rejection is marked reversed; the person uploads the photo again. `SUSPENDED`: the suspension is lifted with `SwipeService.unsuspend`; **a shared suspension (MINOR, NON_CONSENSUAL, ILLEGAL) is lifted in the three apps** and the answer says so. Notices and appeals also cover photo removals and Swipe suspensions, **only once Flash first leaves `OFF`** (**O10**): until then photos and suspensions behave exactly as today, with no notice row and no new email text.
- **No double email.** A shared suspension already sends `adultNoticeEmail` from `AdultSafetyService`; for it the `SUSPENDED` notice row is written **without** a second email, and `adultNoticeEmail` is extended with the statement fields and the appeal link. A per-app Swipe suspension and a photo removal (today `notifyUser('photo-rejected')`, which also skips suspended people) use `notifyDecision`.
- **Notifying the authorities** is a manual step of the team (above); the spec adds no automatic reporting.

**Measures for the data protection impact assessment.** An assessment is needed (special category data, records combined across apps, a new use); its draft lives outside this repository. The measures in the design: minimal data (no position, no history, no viewer list, no per-viewer code); deletion by default, views and tokens removed when a Flash ends; sensitive tables left out of backups; no access logs of the routes; explicit consent at Swipe's entry (a new `SWIPE_TERMS_VERSION`, set in the launch pull request, 6.2.1.9) and a tick at each upload; withdrawal by deleting each Flash, turning Now off or deleting the account, with profile fields that can be emptied at any time; access checks on every file; a log, written first, of every moderator opening; launch stage by stage.

##### 6.2.1.9 The switch

- **Flash:** one stage in `SwipeSocialSwitch`: `OFF`, `TEAM` (accounts with role `ADMIN`), `INVITED` (accounts in `SwipeSocialInvite` for `FLASH`, plus the team), `EVERYONE`. No row: `OFF`.
- **Now:** a stage per city (`SwipeNowCity.stage`), same four values, default `OFF`, under the `NOW` row as a ceiling (the lower of the two applies, in the order `OFF < TEAM < INVITED < EVERYONE`). Invitations for Now are by feature, not by city.
- **The switch is read from the database**, with a 5-second in-process cache that every write invalidates, so setting a stage to `OFF` takes effect at once on the single instance and never needs a deploy. `SWIPE_SOCIAL_KILL` (comma list of `flash`, `now`; default empty) is only a boot-level backstop that needs a restart.
- **`SWIPE_SOCIAL_LAUNCH_OK`** (comma list; default empty) is the owner's confirmation that the texts are published and the impact assessment is done: the admin route that sets `INVITED` or `EVERYONE` answers 409 for a feature not listed. A lawyer's review of the texts is recommended before listing a feature.
- **What the admin routes answer** (`PUT /admin/swipe/social/switch` and, with Now's `READY` flag, `PATCH /admin/swipe/social/cities/:id`, checked in this order): `OFF` is always accepted. Above `OFF`: 409 `NOT_READY` while the feature's `READY` flag is false; then 409 `KILLED` while the feature is in `SWIPE_SOCIAL_KILL`; then, for `INVITED` and `EVERYONE`, 409 `LAUNCH_NOT_CONFIRMED` unless the feature is in `SWIPE_SOCIAL_LAUNCH_OK`. A feature that is not ready or is killed is `OFF` whatever the table says, answered without reading the database; while the launch is not confirmed a stored `INVITED` or `EVERYONE` applies as `TEAM`. `social.now` is true when at least one city lets the caller in.
- **The `TEAM` stage is gated too.** A feature cannot leave `OFF` (even for the team) until the pull request that completes its moderation, holding, export and deletion has shipped: the admin route answers 409 `NOT_READY` while the constant `READY.flash` or `READY.now` in code is false. Those flags are set by the last backend pull request of each feature (6.2.1.16), and `READY.flash` only after the devops pull request and the admin and notices screens (D1, F2, F3, F4, F5) have shipped; `READY.now` only after D1 and the Now screens and admin pages (F6, F7).
- **Routes that are never off** (they answer for any caller, whatever the stage, so nobody is trapped by a switch, and they skip the entry gate of 6.2.1.4): `DELETE /swipe/flashes/:id` (delete my own Flash), `GET /swipe/flashes/mine`, `DELETE /swipe/now` (stop), `DELETE` of my own reaction (`PUT` is not: sending a reaction is a use of the feature), `GET /swipe/notices` and `POST /swipe/appeals`, `POST /swipe/takedown`, the export and account deletion, `PUT /swipe/profile` **only when it carries nothing but the alert fields** (`flashAlerts`, `matchFlashAlerts`; any other field keeps the gate and the switch), and every admin route. When a feature is off, Flashes stay invisible to others and the jobs keep deleting what exists.
- `GET /swipe/me` gains `social: { flash: boolean, now: boolean }` for the caller; the website draws the tabs from it (10.8).
- **Terms:** the launch pull request (L1) raises `SWIPE_TERMS_VERSION` and publishes the rules, terms and privacy paragraphs for Flash and Now: screenshots, retention (deleted within 24 hours of expiry, except what was reported or an authority asks to keep), held content, moderation, appeals, the special category data and the explicit consent, withdrawal. Until then the version stays, so nobody is asked about something that does not exist. The texts are written by the team in the languages of the host (English and Spanish).

##### 6.2.1.10 Notifications

Discreet, as everything in Swipe: no nickname, photo, line or message text on a lock screen or in an email.

| Event | Push (`SwipePushService`) | Email | Default |
|---|---|---|---|
| My Flash has ended with reactions or at least 3 opens | One push when it ends: "Your Flash has ended: see how it went", tag `swipe-flash`; **never one per reaction**, so no push tells the author when someone looked | none | on (`flashAlerts`) |
| A match published a Flash | **none by default**; if the person turns on `matchFlashAlerts`: "A match shared a Flash", grouped | none | off |
| A reply in the chat | the existing "new message" (2-minute gap) | the existing unread email | as today |
| A Now match | the existing "new match" | the existing match email (`emailAlerts`) | as today |
| One-sided interest, a view, a pass | **nothing**, ever | none | n/a |
| Moderation notice, appeal answer, report receipt and decision | none | always sent, also to suspended people (`notifyDecision`) | n/a |

New push kinds: `flash-results` (path `/create`) and `flash-new` (path `/deck`). `swipe-sw.js` is unchanged (it shows what the payload says).

##### 6.2.1.11 Export, deletion, consent

- **Export (`GET /auth/me/export`, the `swipe` block):** my Flashes (ref, mode, audience, status, dates; `viewCount` and the reactions received as counts per kind **only for Flashes that have ended and have 3 opens or more**, the same nulls as `GET /swipe/flashes/mine`, so an export never shows a live count), the reactions I gave (Flash ref and kind), my current availability if any, my chat messages with `flashReply`, my notices and appeals, the new profile fields. Never a file, never another person's identity, never a viewer list. **Each table's export is written in the pull request that creates the table.** Built in B1: `swipe.socialInvites`, a list of `{ feature, createdAt }`; a person with invitations and no Swipe profile gets `swipe: { profile: null, socialInvites }`. Built in B2a: `swipe.flashes`, each `{ ref, viewMode, audience, status, createdAt, expiresAt, endedAt, endReason, views }` with `views` null unless the Flash has ended and was opened 3 times or more; never the file, the hash or a viewer.
- **Deletion (`DELETE /auth/me`):** every row that hangs from the account cascades: Flashes, views, reactions, availability, notices, appeals, reports where the person is the reporter or the reported (today both foreign keys cascade) and chat messages. The hourly catch-up job deletes the files within 24 hours. What does **not** disappear with the account: anonymous counters, blocked image hashes, the keyed email hash of a serious shared suspension (7), the `ActivityLog` entries (they name the admin and the Flash ref, with the author's name only as it was written then). The verification photo goes as today (`forgetPhoto`, inside `beforeAccountDeletion`); no held case keeps it. **Notices, appeals and the reports about a person do not outlive them** unless **O1** applies. Whether a Flash's file and its serious report are kept past deletion is **O1**, accepted by the owner; the build implements it behind `READY.flash`, as below.
- **O1 in code (one transaction).** `deleteUserRecomputingRatings` (reached through `AccountRepository.delete` and the admin's `UsersRepository.delete`) opens one transaction for the cascade; it takes an optional `beforeDelete(tx)` callback that runs first inside it. `AdultSafetyService.beforeAccountDeletion` (which `AccountService.delete`, `account.service.ts:217`, and `UsersService.delete`, `users.service.ts:105`, both call, and which keeps doing what it does today: the email hash of an active shared suspension and `forgetPhoto`) hands the callback over. The callback (1) locks the person's Flash rows `FOR UPDATE`, so no job or admin action changes them meanwhile; (2) for each serious case of O1 (whatever the Flash's status, including `LIVE` with an open ILLEGAL report, `EXPIRED` with the file present, an open takedown, `preserve`, and a MINOR report on a Now availability) creates one `SwipeHeldCase` (file key, copies of the reports and takedowns, the Now snapshot, author nickname); (3) sets `reporterId = NULL` on the person's Flash and Now reports where they are the reporter. A failing cascade rolls the cases back with it: a test makes the cascade fail and finds no case and the file still tied to its Flash, and a test covers both callers. `expireFlashes` and the Flash cleanup check for a `SwipeHeldCase` pointing at a key before removing a file, and a held-case file stays in use until its term. A **reporter's** deletion makes no case; it only nulls `reporterId`, and closed reports with no reporter follow the 12 months of retention, not earlier (a case opened from a takedown has no reporter by design). **No ban on entry is written** (O13).
- **Consent:** explicit, specific consent to special category data at Swipe's entry with the new terms version (L1), and the two ticks at every Flash upload (the route answers 400 without them; sending the form with the ticks is the record, as for photos).

##### 6.2.1.12 Admin and anonymous metrics

- **Pages (8):** *Social switch* (stage of Flash; cities with stage, import and invitations), *New Flashes*, *Hidden and held*, *Held cases*, *Now (live)*, *Appeals*, and a health line in the overview (overdue files, oldest unreviewed Flash, queue age).
- **Metrics:** `SwipeSocialDay` counters by `day` and `key`, no person and **no city**: `flash.published`, `flash.once`, `flash.window`, `flash.audience.matches`, `flash.opened`, `flash.reaction`, `flash.reply`, `flash.reported.<reason>`, `flash.removed`, `flash.held`, `flash.expired_by_read` (a read found an expired one the job had not yet changed), `now.started`, `now.minutes_60`, `now.minutes_120`, `now.interest`, `now.match`, `now.reported`. Retention 180 days. The website's Umami gets no event from these features.

##### 6.2.1.13 Screens, states and accessibility

All screens: semantic HTML, labels, keyboard use, visible focus, 44 px touch targets, WCAG AA contrast in both themes, reduced motion respected (nothing advances by itself), every string through next-intl (English and Spanish). Images carry an `alt` ("Flash by <nickname>") and are never the only way to learn something. Nothing here is prefetched.

| Screen | Route | States | Notes |
|---|---|---|---|
| Tab bar and header | all Swipe pages | a tab is absent when its feature is off for the person; the current page has `aria-current="page"` | `<nav aria-label>` of plain links; bottom bar under 64rem, header links from 64rem; Live has no tab; the tabs keep today's labels (Swipe or Deslizar, Matches) with Now and Create added; the chat hides the bar (its composer), and so does a focused text field on a touch screen |
| Home | `/swipe/deck` (it keeps its ad zone; the circles and nothing else of Flash are on it) | loading (skeleton, announced once), no circles (the row is not drawn), deck as today, error (the row hides, the deck stays), not entered (entry step as today) | Circles are plain links (`<a>`) in a `<ul>` with the nickname as text; "new" and "seen" as text, not colour alone |
| Flash viewer | `/swipe/flash/[id]`, reached by a **full page load** (a plain `<a>`, not an overlay and not a client navigation) | closed, ready ("Open"; for `ONCE` the warning "You can open this once"), showing, gone ("This Flash is not available", for any reason), error with a retry (a lost token is re-issued by the server) | Has **no ad zone**: the deck has one and ExoClick's script persists through client navigation, so the viewer is a separate page loaded fresh; opens only after an explicit press (a POST); focus is on the "Open" button and "Back" is a link to Home; Escape and a close button; reaction buttons with names and the sentence "The author will see that it was you"; a reply box only for matches; the image is dropped on `pagehide` and on `pageshow` with `persisted` |
| Create | `/swipe/create` | ticks unchecked, file chosen (preview), uploading (progress, announced), done, limit reached (3 live, 5 a day), unverified (link to verification), paused (503, "try later"), publishing not available (403), disk full (507: "try later") | Mode and audience are radio groups with plain explanations; the screenshot sentence and "the team can open any Flash to review it" sit next to the publish button, not behind a link; no ad zone |
| My Flashes | `/swipe/create`, list below the form | none, live ("results when it ends", no numbers), ended (views and reactors as "fewer than 3 opens" or the numbers and names), hidden or held (status and the notice and "Appeal", no image) | Counts as text |
| Now | `/swipe/now` | tab absent when off, not entered, needs verification or a photo, off (form: city, intention, line with "Do not write a place or an address", 1 or 2 hours), on (time left, "Stop", the list), waiting, list empty, list, error | Intention is a radio group; "Stop" is one button with no confirmation; time left is text updated without moving focus |
| Now card | in the list | interested, not interested, match | Nickname, verified mark, gender, intention, line, photo; no age, no distance |
| Match from Now | `/swipe/matches/[id]` | safety card while `safetyUntil` is in the future | The link to Cruising's timer opens in the same tab |
| Notices and appeals | `/swipe/notices` | list, notice, appeal form (≤ 2000), answered, none (the person has no Swipe profile: 404) | **Gate:** any signed-in person with a Swipe profile, **also when suspended or on an old terms version** (these routes skip `allowedProfile`); a person who never entered Swipe has no notices and gets 404 |

##### 6.2.1.14 Threats considered

| Threat | Answer |
|---|---|
| **Scraping** (many accounts harvesting circles, cards or Flashes) | Per-account opens (60 an hour †), 30 circles and 30 cards with no paging, throttles per IP (with the visitor's IP forwarded), Now needs one's own availability on and 5 matching people; a `ONCE` Flash cannot be fetched again; every file goes through a signed-in route, no public URL; the watermark carries the author's nickname and ref |
| **Screenshot or camera copy** | Cannot be stopped; said plainly before publishing and in the rules. `ONCE` and `MATCHES` shrink the audience. **No per-viewer code or tracing tool**: it would make the app a record of who looked, and a cropped screenshot defeats it. No false protections beyond what Swipe does today (no drag, no long-press menu) |
| **Enumeration of views** (the author working out who looked) | No route returns who opened or when; the count and the reactions appear only after the Flash ends, and the count only from 3; no push per reaction; the only identities are those who chose to react, and they are told first. Residual risk: a tiny audience (one match) can still be inferred from who reacts or from the count reaching 3; the rules say so |
| **Deducing who passed** | Votes are not used for visibility; circles ignore the author's filters and the viewer's votes; interest and its refusal are never told and are deleted when either availability ends |
| **Small-city identification** (who in a small place is on; outing) | Only cities of 100,000 or more (team's import rule); the list stays empty under 5 matching people; one must be on to look; sessions last 1 to 2 hours; no distance, no age, no per-city counters; a fresh random id per activation; the team opens a city only when it can moderate it. Residual risk: in a big city a determined person can still meet and recognise someone; the safety card says what to do |
| **Storage exhaustion** | 3 live and 5 a day per author, a cap of 10,000 live, 507 under `DISK_MIN_GB`, deletion within 24 hours, the held rules, a separate folder, the overdue-files watchdog |
| **Replay of a view token** | 32 random bytes, stored hashed, bound to the caller, valid 60 s and spent by one atomic `UPDATE` that also clears it; a `ONCE` Flash is re-issued only if the token expired never served |
| **Caches, prefetch, back-forward cache** | Opening is a POST, never a link, so a prefetch or a crawler opens nothing; the file route needs the token, so a prefetch without it gets 404; every Flash response (API and website) carries `Cache-Control: no-store, private`, a `Referrer-Policy` (`no-referrer`; `strict-origin` on the viewer page) and `X-Robots-Tag: noindex`; the back-forward cache cannot be switched off reliably, so the viewer drops the image on `pagehide` and, on `pageshow` with `persisted`, shows the closed state and asks the server again; Nginx has no proxy cache on these routes; `Link`s to Flash routes set `prefetch={false}` |
| **Service worker** | `swipe-sw.js` has no `fetch` handler and caches nothing; a test fails if one is added. Notification payloads carry no content |
| **Logs that record who looked** | The one-time URL carries only a token. The Flash routes are out of Nginx's access log and error log (`access_log off` and the site's own error log at level `emerg` in their location on the Swipe host, and `access_log off` in its port 80 block), out of the API's request log (`nestjs-pino` ignores them) and out of the website's error reports (the path is reduced to `/flash-file/[token]`); other logs are kept 14 days. A devops pull request does this |
| **Backups that keep what was deleted** | `pg_dump` in `deploy/backup/backup.sh` dumped every table before D1. The devops pull request adds `--exclude-table-data` for `swipe_availabilities`, `swipe_now_choices`, `swipe_flash_views`, `swipe_flash_reactions`. **`swipe_held_cases` stays in the dump**: after a restore the orphan sweep would otherwise delete the held files, and the table holds only what the team must keep for at most 30 days after the decision (plus up to 14 days in backups). The Flash files stay out (Swipe's media is not mounted in the backup). The start counter and `safetyUntil` stay in the 14-day dumps. Other tables follow the existing rule |
| **A hidden or expired Flash still readable** | Status and expiry are checked on every serve, in the same statement that spends the token, not by a job |
| **Report abuse** (hiding a rival's Flash; flooding the queue) | Hiding is a precaution with a human review and a target time; after a review, re-hiding needs a new reporter or a new reason; the queue shows each reporter's dismissed reports; hidden items come first |
| **A person who lost verification or was deactivated stays visible** | Good standing is checked on every read; their Flashes become invisible and their availability is removed at once, and the jobs end them |
| **Ad scripts running next to a Flash** | The viewer is its own page loaded by a full page load and has no ad zone; a test keeps it so |
| **Probing others' filters through Now** | Own filters cannot change while on; starting is limited to 3 a day |
| **Re-uploading a removed image** | The dHash of `HIDDEN`, `HELD` and `REMOVED` Flashes and of the person's own pending or rejected photos is checked, plus the permanent blocked list |
| **Deleting the account to destroy evidence** | **O1** |
| **Minors or grooming through Now** | Verification before starting, no start while a MINOR report is open, MINOR reports hide the availability at once, the team's live list with lines, shared serious suspensions (7), declared age as everywhere (decision 23) |
| **Unsafe meetings** | The safety card on a Now match and the link to Cruising's timer; the contact filter on the line and in the chat; the line is reviewed afterwards |
| **Losing the moderation trail** | The notice, the appeal and the report outlive the file for the terms in 6.2.1.3, but not the account (**O1**); the log of openings outlives both |

##### 6.2.1.15 Quality gates for this feature

Backend: unit tests for the state transitions (every row of the table), the limits, the stage logic, and the filter both ways; e2e tests for every route with the switch off (404), the 409 and 403 gates, and the concurrency cases of 6.2.1.5 (parallel opens, parallel interest, parallel report, expiry and delete, block and match). Frontend: unit tests of the menu and the viewer's state, a test that no source file calls `geolocation`, a test that `swipe-sw.js` has no `fetch` handler, and Playwright checks of the tab bar at 360 px and of the back button after a view.

##### 6.2.1.16 Build plan

Every pull request is size M or smaller, keeps CI green (lint with `--deny-warnings`, format, typecheck, unit tests; backend e2e) and is **releasable with the switch off**: with every stage `OFF` the app behaves exactly as today (the one exception is B12, which says so). Backend and frontend are separate pull requests, and a frontend one starts after the backend one it needs. The devops pull request, the admin pages and the notices screens come before `READY.flash` (B8 needs D1, F2, F3, F4 and F5 shipped). A feature can leave `OFF` only after its last backend pull request sets `READY` (6.2.1.9). The docs-writer updates this section's status after each. Each pull request that creates a table also writes that table's account export (6.2.1.11).

*Prerequisites on the roadmap (each is its own pull request, not part of this feature; both are built)*: **"Rate limits per member"** (done: 11.1; the per-account counters of 6.2.1.7 use it and this feature does not build it) and **"A match made at the instant of a block must not survive"** (done: the lock of section 7, `lockPair`; B10 uses it and does not implement it). Flash's pull requests B1 to B8 do not wait for the second.

*Backend*

| # | Title | Acceptance criteria |
|---|---|---|
| B1 | Social switch, gates and status (**built, off**) | The new actions (`swipe.social_switch`, `swipe.social_invite`, `swipe.social_city`, `swipe.flash_reviewed`, `swipe.flash_hidden`, `swipe.flash_restored`, `swipe.flash_removed`, `swipe.flash_preserved`, `swipe.flash_opened`, `swipe.now_reviewed`, `swipe.now_ended`, `swipe.appeal_accepted`, `swipe.appeal_rejected`, `swipe.hash_unblocked`, `swipe.report_authorities`, `swipe.takedown_case`, `swipe.report_confirmed`, `swipe.held_case_opened`, `swipe.held_case_decided`, `swipe.held_case_preserved`) are added to the closed list `ACTIVITY_ACTIONS` in `activity.schemas.ts`; migration for the enums, `SwipeSocialSwitch`, `SwipeSocialInvite`, `SwipeNowCity`; the switch read from the database with the 5-second cache invalidated on write; `SWIPE_SOCIAL_KILL`, `SWIPE_SOCIAL_LAUNCH_OK` in the env schema and `.env.example`; the `READY` flags (false) and the 409 `NOT_READY`; the "never off" route list and a test of it; `GET /swipe/me` returns `social`; admin routes for the switch, invites and cities (with import), logged; stage logic tested for every combination; admin and throttle coverage specs pass; export of the invite rows |
| B2a | Flash: schema, publish, limits (**built, off**) | One migration with `SwipeFlash`, `FlashStorage`, **`SwipeReport.flashId` and `SwipeTakedown.flashId`** (every `SetNull` column indexed) and a permanent mark on `SwipeReport` of what it is about (Flash, Now or other), because `flashId` and `nowSnapshot` are cleared later; publish with both ticks, good standing, LIVE-photo and no-open-MINOR checks, the limits of 6.2.1.7, the hash checks of 6.2.1.1 rule 9, 507 and the review-queue pause (O5); export of Flashes |
| B2b | Flash: list, delete, transitions, jobs | Circles, `mine` (results rules), delete; the lock and the transition table for `LIVE`, `EXPIRED`, `HELD`, `HIDDEN` and `STANDING` ends with `fileKeepUntil`, `preserve` and the null-key-then-remove order; jobs `expireFlashes`, `flashCatchUp` and `socialCleanup` (Flash part); expiry enforced on read, proven by a test that stops the job; the concurrency test of 6.2.1.5 |
| B3 | Flash: opening, reactions, replies | `SwipeFlashView`, `SwipeFlashReaction`; `applyBlock` deletes the pair's views and reactions; results (count, reactors) returned only after the end; the push at the end of a Flash; `POST view` and `GET /swipe/flash-files/:token` as in 6.2.1.5; the parallel-open test (one token), re-issue after an unserved expiry, no second serve; serve re-checks; reactions; chat reply with `flashId` and `flashReply`; `no-store` headers; the in-memory opens counter; Flash routes out of the request log; export of reactions and replies |
| B4 | Flash: reports, takedown, hiding | Starts after F0; every report takes the row lock; reports with `flashId`; hide at once; the abuse rule after a review; `confirmedAt` on the report, and the publishing check of B2a (`publishingProblem`) extended so that a report the team confirmed keeps blocking after the 24 hours; `SwipeTakedown.flashId`; takedown by ref, O3; ended-Flash complaints reach the queue and email; reporter's record in the queue; target times and ordering; `SwipeReport.reporterId` nullable with the foreign key left as `Cascade` and the deletion hook of B8 nulling it for Flash and Now reports only (photo and chat reports unchanged until B12); `reporter: null` documented in section 9 and in the API type; concurrency test of report against expiry and restore |
| B5 | Flash: held and removed content | `HELD`, `REMOVED` with `fileKeepUntil`, `preserve`; `blockImage` on by default for MINOR and NON_CONSENSUAL; admin routes (queue, held, reviewed, hide, restore with guards, remove with block-image, preserve); the file route with `ActivityService.recordRequired` and fail closed; the 90-day and never-auto-close rules; admin pages' API; export unchanged |
| B6 | Flash: notices, appeals, decision emails | `SwipeModerationNotice`, `SwipeAppeal`; **with every stage `OFF` no notice row or new email text is made for photos or suspensions** (O10), the same switch decides; the notice withholds the reason until the review; emails to author and reporter; `notifyDecision` reaching suspended people; `adultNoticeEmail` extended and no second email for shared suspensions; appeal routes with the effects of 6.2.1.8 and `DELETE /admin/swipe/blocked-hashes/:hash` (also for photos and suspensions); the notices gate; retention jobs of notices; exports of notices and appeals |
| B7 | Flash: suspension hold, watchdog, digest | A serious suspension holds all of the author's Flashes that still have a file; a non-serious one hides; `newestPendingAt` and `digestCounts` extended; `flashWatchdog` with target times and daily escalation; health route; `SwipeSocialDay` metrics |
| B8 | Flash: deletion and launch gate | O1 in the one transaction of 6.2.1.11 (`beforeDelete(tx)` of `deleteUserRecomputingRatings`, row locks first), tested through both `AccountService.delete` and `UsersService.delete` and with a failing cascade; `SwipeHeldCase` and its admin routes (list, file logged first and fail closed, decide, preserve; the terms are set at the decision); a reporter's deletion only nulls `reporterId`; jobs check held cases before removing a file; `READY.flash = true` only here, and only after D1, F2, F3, F4 and F5 have shipped |
| D1 | Devops: backups and logs (**built, off; the owner's server step is pending**) | **Exactly these changes** (agents never deploy; the owner runs the steps written in the pull request): (1) `deploy/backup/backup.sh`: `pg_dump` gets `--exclude-table-data=` for `swipe_availabilities`, `swipe_now_choices`, `swipe_flash_views` and `swipe_flash_reactions`; `swipe_held_cases` **stays in the dump** (6.2.1.14); (2) a new `deploy/nginx/swipe-flash.conf.inc` holding `location ~ "^(/[a-z]{2})?/(swipe/)?(flash\|flash-file)/" { access_log off; error_log <the site's own error log> emerg; ... }` (the optional language prefix and the optional `swipe/` cover the internal route name; `error_log /dev/null` is not used, because Nginx would chown `/dev/null` to its worker user on every reopen, on a shared server; the pipe is escaped here only for this table) that proxies like `location /`, and a marker line `#@FLASH@` in `deploy/nginx/app.conf.template` that `render` in `deploy/nginx-lib.sh` replaces with the include for the `swipe` app and **removes for every other app**, as `#@UPLOAD@` does for Cruising; (3) **each template gets its own log files**, `/var/log/nginx/neoqlick/<host>.access.log` and `<host>.error.log`, the folder is created **before** any reload (by `deploy/setup-server.sh`, by the README step, and by `ensure_log_dir` in `deploy/nginx-lib.sh`, which `setup-nginx.sh` and `switch-to-neoqlick.sh` call before they write a site), owned by root with the group of Nginx's worker user, mode 750 (the workers reopen the files by path after a rotation), and `deploy/setup-server.sh` installs `/etc/logrotate.d/neoqlick-nginx` for **that folder only**, 14 daily rotations: no server-wide drop-in, which would touch other projects' logs on the shared server; (4) `docker-compose.prod.yml`: `logging` (`json-file`, `max-size`, `max-file`: a size limit, 14 files of 25 MB) for `api` and `web`, and `SWIPE_SOCIAL_KILL` and `SWIPE_SOCIAL_LAUNCH_OK` passed to the `api` service one by one with an empty default (the file lists variables one by one); (5) `deploy/.env.example` lists both variables; (6) `deploy/README.md`: what is and is not logged, what the backups leave out, how to check both, and **the owner's step on the live site**: `setup-nginx.sh` never changes an existing site and `switch-to-neoqlick.sh` leaves a host already routed alone, so the live, certbot-edited `swipe.neoqlick.com` site is changed by hand (add the include and the log lines, also in its port 80 block, after saving a copy and with the way back, `nginx -t`, reload) with the exact lines given in the README; no script rewrites a live site |
| B9 | Now: cities, availability, list | `SwipeAvailability`, `SwipeNowChoice` (cascading both ways); the list leaves out answered cards, matches and blocked people, while the 5-person minimum counts the answered ones; the team's "end" sets `hiddenAt` and blocks a restart; the `ProfileLock` provider (no Auth to Swipe import); filter fields locked while on (409 `NOW_ACTIVE`, also through `AccountProfileService`); a Now report skips the card; start (limits, contact filter, standing, no open MINOR, stale-row delete in the same transaction), stop, list with both-way filters, same city, own availability on and the 5-person rule; `expireAvailabilities`; the start counter cleared after 24 hours; no coordinates accepted (a test posts `lat` and `lng` and gets 400); routes 404 when the city is off; export of availability |
| B10 | Now: interest and match | Interest in one statement requiring both live; `createMatch` returns `{ match, created }`; `safetyUntil`; starts after the block-and-match roadmap pull request has merged and only adds `{ match, created }` and uses its lock; the simultaneous-interest test |
| B11 | Now: reports, moderation, launch gate | Now reports with the snapshot and `hiddenAt`; the live list, "reviewed" and "end"; Now notices; snapshot retention; metrics; deletion; `READY.now = true` only here, and only after D1, F6 and F7 have shipped |
| B12 | Reports outliving their reporter: photo and chat | Applies O12 to photo and chat reports: the foreign key becomes `SetNull`, with the privacy text of 6.2 changed in the same pull request, their 12 months of retention stated and `socialCleanup` extended; needs F0. It is the one pull request that changes today's behaviour of those reports, by the owner's O12, and it is not tied to the switch |

*Frontend*

| # | Title | Acceptance criteria |
|---|---|---|
| F0 | Admin: reports without a reporter | `admin/swipe/page.tsx` reads `report.reporter.nickname` and `.email`; it and the API type become null-safe ("account deleted") **before** B4 makes `reporterId` nullable (O12); a unit test with a null reporter; nothing else changes |
| F1 | Navigation: tabs and bottom bar, robots (**built**) | `app/robots.ts` and its test list the new private paths (10.8); `swipeMenu` builds Swipe (Deslizar), Now, Create, Matches (today's labels, with Now and Create added) from `social` (a tab only when its feature is on; with both off the header equals today's); bottom bar under 64rem with plain links, safe-area padding and no overlap with the footer; no Live tab; the chat hides the bar; unit tests of the menu |
| F2 | Create and My Flashes | `forwardClientIp: true` on the Flash calls; `/swipe/create`: the form with both ticks, mode and audience, preview, limits and error states (including 503 and the generic 403); My Flashes with results (count from 3); the actions; English and Spanish messages; the screenshot sentence; a Playwright check at 360 px of the bottom bar (no overlap with the footer, a focused control not obscured), before any stage leaves `OFF` |
| F3 | Home circles and the Flash viewer | Circles row on the deck page as plain links; the viewer is its own page loaded by a full page load, with no ad zone, and `ad-placement.test.ts` extended as in 10.8; the explicit open (server action), the `ONCE` warning, the file through `/swipe/flash-file/[token]` and `fetchFlashImage` (`no-store`, tested), `pagehide` and `pageshow` handling, reactions with the "the author will see it was you" sentence, reply for matches, report (with "also block" unticked); `prefetch={false}`; a test that the viewer page, the Server Action's response and the image route all carry `Cache-Control: no-store` and a `Referrer-Policy` (`strict-origin` on the viewer page, `no-referrer` on the image route), and a test submits the Open form with JavaScript off and with `Origin: null`; accessibility and e2e tests including the back button |
| F4 | Admin: switch and Flash queues | Admin pages for the switch, cities and invites, New Flashes, Hidden and held (cause, target time, reporter's record), Held cases (list, file, decide, preserve), the health line; keyboard use as the other queues |
| F5 | Admin and members: notices and appeals | `/swipe/notices` with the appeal form; the admin Appeals page |
| F6 | Now screens | `/swipe/now` with every state of 6.2.1.13, cards, interested or not, the match result, the safety card and the link to Cruising's timer; no geolocation call anywhere (a test greps the source) |
| F7 | Admin: Now | Live lines with "reviewed" and "end", the cities page (import, stage), Now reports in the report queue |
| L1 | Launch: texts and terms | Rules, terms and privacy paragraphs in English and Spanish (moderation, human review, automatic hiding, appeals, screenshots, retention, held content, O1 and its 14 days in backups, withdrawal); `SWIPE_TERMS_VERSION` raised; the paragraphs are in the pull request for the owner (a lawyer's review is recommended); merged only on the owner's go, before the first stage above `TEAM` |

### 6.3 Cruising (`modules/cruising`, `cruising.neoqlick.com`)

Worldwide, six languages: a directory of gay cruising spots on a map with members' reviews, and a members' social network around it. Decisions 19 and 23. Built in six phases; all are in the code.

**Entry.** Browsing the map, spot pages, place lists, `/health` and search needs no account. Proposing a spot, reviewing or reporting as a member, and everything social needs a signed-in, complete account (5.5) that has entered: the rules, explicit consent to special category data (sexual orientation and sex life, GDPR art. 9.2.a, a separate checkbox) and `CRUISING_TERMS_VERSION`. Entry creates the `CruisingProfile`. Everything about presence, people or places' activity is only for entered members and respects blocks both ways; suspended members are hidden. Texts members write go through the contact filter (no phone number, email, link, outside app or handle) and can be reported.

**Directory (phase 1).**
- A spot has a `slug` (never changes), `name`, `type` (BEACH · PARK · FOREST · REST_AREA · SAUNA · BAR_CLUB · CINEMA · OTHER), `lat`/`lng` (5 decimals), `countryCode`, `city`, `description` (≤ 1000), `bestTimes`, `tags` (NUDIST · DAY · NIGHT · PARKING · PUBLIC_TRANSPORT · HARD_ACCESS · LIT · SECLUDED · INDOOR · ACCESSIBLE · GLORY_HOLES · DARKROOM), `openingHours`, `tips`, `status` PENDING · LIVE · REJECTED · HIDDEN · REMOVED, `ratingAvg`, `ratingCount`, and a time zone computed from its coordinates. A member proposes up to 5 a day. **Every spot a member proposes starts PENDING and only the team publishes it or rejects it with a reason** (never near schools, playgrounds or places for children; moderators reject when in doubt; the team's own spots skip the queue, see Seeding). The proposer edits or deletes their own PENDING or REJECTED spot; a LIVE spot is corrected through a WRONG_INFO report; a REMOVED spot is final.
- **Map:** Leaflet with OpenStreetMap tiles and the required attribution. `GET /cruising/spots?bbox=` returns up to 500 LIVE spots (public). The device's position only centres the map and is **never sent to the API**. The map asks only for whole cells of a 0.25° grid, so no request reveals where the view is centred. Only Cruising's host allows `geolocation=(self)` and the tile host in `img-src` (section 11).
- **Reviews:** one per member per spot, rating 1 to 5, text ≤ 1000, published at once (post-moderation), 10 a day, visible only to entered members (the public page shows the average and count). Helpful votes sort them; contributor badges (Explorer, Guide, Helpful, Local) come from counters.
- **Reports:** spot, review, profile, conversation, media, meetup, alert, room message. Reasons MINOR · ILLEGAL · DANGER · WRONG_INFO (spots only) · HARASSMENT · SPAM · OTHER (media adds NON_CONSENSUAL · STOLEN), 20 a day. MINOR and ILLEGAL hide a spot, review, meetup or alert at once (a photo or video also on NON_CONSENSUAL and STOLEN, a room message also on HARASSMENT); a report on a person or a conversation hides nothing, the team decides; MINOR emails the team. The team dismisses or acts (remove, suspend 24 h / 7 d / 30 d / permanent). A suspended member can browse but cannot propose, review, report, check in or message.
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
- **A block and a new tie exclude each other.** Whatever creates a tie between two people runs in a transaction that first takes the same transaction-level advisory lock on the ordered pair and then re-reads the block, creating nothing when one exists in either direction: Swipe's match (`createMatch`) and each message in it, Cruising's conversation, each message in it, album grant and wink, Videochat's like. The lock is taken only through `lockPair` (`modules/adult/pair-lock.ts`), key `neoqlick:pair:<lower id>:<higher id>` hashed with `hashtextextended`; `AdultSafetyService.block` and `unblock` take it first, and leaving a match or conversation takes it too (a message sent meanwhile is a 404, not a foreign-key error). Each operation holds one lock, so none can deadlock, and a block costs one extra statement. A match made at the instant of a block either exists before it, and the block deletes it, or never exists, in any order. Reads are the second line: wherever a tie is listed or used (Swipe's matches, chat, read marks, private album, unread emails and pushes; Cruising's conversations, messages, album grants and unread emails; Videochat's contacts and calls by contact) a block in either direction answers 404, or leaves it out of the list, as if the tie did not exist, so a tie that somehow survived is unusable; leaving it, blocking again and reporting it stay possible, so a person can still end it and hand over what the other wrote. Only a unique violation is swallowed when creating a match. **Not covered (their own roadmap items):** Cruising's meetups (joining is checked, but not under the lock) and the video chat gateway's in-memory `blocked` sets, refreshed by the `adult.blocked` event after the commit: a block that lands while a connection is being authenticated is missed for that whole connection (random pairing included), and a ringing call or group invitation can briefly outlive a block.
- **One verification per account** (`AdultVerification`: `status` NONE · PENDING · APPROVED · REJECTED, `sourceApp`, `verifiedName`, `photoKey?`, `note?`, decision fields, `tries`, 5 photos a day). The member sends, from any app, a photo of themselves holding a paper with **their name in the app they send it from, "Neoqlick" and the date** (`POST /adult/verification`, multipart `file`, re-encoded to WebP without metadata). It is stored privately in `SWIPE_UPLOADS_DIR/verification/` (mode 0600). One queue appears in the verification tab of each app's admin; deciding in one decides for all. **APPROVED gives the "Verified" badge in all three apps** and meets Swipe's "verified before uploading". The tooltip says what it means without overstating: the team checked a photo of this person holding their name, the profile is theirs and they are an adult (no ID is checked). The approved photo is **kept privately while the verification stands**; it is deleted when the verification is withdrawn or lost (team withdrawal, shared suspension, or a name on the paper that is no longer one of the account's names), when the account is deleted, or when a new approved photo replaces it. A rejected photo is deleted at once. Optional for Cruising and Videochat (the badge is the incentive), required for uploading in Swipe. The person is emailed the decision. Videochat's `ageVerifiedAt` stays separate.
- **Serious suspensions are shared.** Every suspension the team makes carries a category. **MINOR, NON_CONSENSUAL and ILLEGAL are serious**: stored as an `AdultSuspension` (`category`, `sourceApp`, `reportId?`, `reason`, `until?` (null: permanent), `byId`, lift fields) and applied in all three apps with the same end date; each app's "is suspended" check is its own profile's suspension or an active `AdultSuspension`. Starting one ends what the person is doing live and withdraws their verification; lifting it from any admin lifts it in all three. Other categories (HARASSMENT, HATE, SPAM, STOLEN, DANGER, WRONG_INFO, OTHER) stay per app. **Automatic suspensions stay per app** (Videochat's after one MINOR report or three reports in 24 hours) until a moderator reviews the report; acting on it with a serious category is what shares it. Videochat's appeals work on a shared suspension. Suspensions that predate the shared model and would be serious are listed once in the admin for review (`AdultSuspensionReview`); nothing is shared automatically.
- **No coming back with a new account.** Deleting an account with an active serious shared suspension keeps only `AdultBannedEmail` (`emailHash` = HMAC-SHA256 of the normalised email (trimmed, lower-cased, Gmail dots and `+tags` removed) keyed by `ADULT_BAN_HASH_KEY`, `category`, `expiresAt` = the suspension's end or 2 years for a permanent one). Entering any app with a matching email is refused with a neutral message. The hourly cleanup deletes expired rows; the team can delete one on an accepted appeal (`DELETE /admin/adult/banned-emails`, logged). Legal basis: legitimate interest in members' safety (GDPR art. 6.1.f).
- **Cross-app history for the team:** `GET /admin/adult/users/:userId`: for each app whether and when the person entered, reports received and made, suspensions, how many people blocked them, the verification and its history. Report lists show "also reported in …". Only admins see it. Shared actions go to the activity log with target `adult`.
- **Legal:** each app's terms and privacy policy has a section "Safety across Neoqlick's 18+ apps": a block applies in all three, a serious suspension applies in all three, one verification gives the badge in all three and its photo is kept privately while it stands, a keyed email hash is kept after a serious suspension, the team sees a person's history across the apps. The basis is legitimate interest (art. 6.1.f) plus the explicit consent given at entry (art. 9.2.a), which names it. **A lawyer should confirm** that tying cross-app safety to entry is acceptable for art. 9 data and review the texts.
- **Planned (6.2.1.5):** a block and `createMatch` take one lock on the ordered pair, so a match cannot be made at the instant of a block (a defect that exists today); a block also deletes the people's `SwipeNowChoice` rows, and Flash and Now reads re-check blocks and suspensions every time.
- **Planned, not built (decision 21):** one inbox across the apps; one notification centre across the apps (today `CruisingNotification` is Cruising's only); one push subscription table and routing across hosts; video calls started from a Cruising conversation or a Swipe match (`AdultCall`, running in Videochat's host); optional linked profiles (`AdultLink`: one name, one photo, reciprocal "Also on" links, on their own consent); Swipe and Videochat at Cruising's level (offline page, six languages). Before building any of them, specify it here first.

## 8. Admin and moderation

`admin.neoqlick.com` is Neoqlick's own moderation panel (decision 5), with its own administrators. Only `ADMIN` accounts enter, with two-step verification in production. The panel has its own sign-in; the API's admin routes are under `/admin/*`.

- **Pages built:** overview and queues per app (`/admin/videochat`, `/admin/swipe`, `/admin/cruising`, `/admin/adult`), users (`/admin/users`, list, create, edit, deactivate, delete), the account page, Videochat's statistics, suspicious accounts and users, Cruising's stats, media queue, health centres and "add spots" import, the shared verification queue and cross-app person pages. The activity log and the error log have API routes and no page yet.
- **Reports and takedowns:** each report shows the reported person's history; Videochat has keyboard shortcuts and bulk actions (`j`/`k`, `x`, `d`, `s`, `o`, `?`). Reports are dismissed or acted on; takedown requests are answered within 24 hours.
- **Accounts:** `POST /admin/users` creates an account (`CLIENT` or `ADMIN`) with a password the person changes; the first admin comes from `npm run db:seed` (`SEED_ADMIN_*`). An admin cannot delete their own account through `/auth/me`.
- **Activity log:** every admin action goes to `ActivityLog` (targets `adult`, `cruising`, `swipe`, `videochat`, users, errors). Members' blocks are not logged.
- **Digest and alerts:** one team email "18+ apps: N things waiting" every 30 minutes when something is new, at most hourly; MINOR reports and removal requests email at once.
- **Planned (6.2.1.12):** Swipe's pages for the social switch, new, hidden and held Flashes, live Now lines and appeals.
- **Data protection:** the admin sees members by nickname and `@username`; an account's email appears only where moderation needs it (a person's page, sanctions, appeals).

## 9. API contract (v1)

Base URL: `https://api.neoqlick.com/v1`. JSON in and out. Dates are ISO 8601. Errors are problem details (5.4). Lists are paginated: `{ items, page, pageSize, total, totalPages }` with `page` (default 1) and `pageSize` (default 20, max 100). `Swagger` at `/docs` in development describes every body. This section lists every route group and the rules that matter; limits shown are per IP on public routes and per member on the rest (11.1) unless said. Routes below need a session unless marked **public**; **admin** needs the `ADMIN` role.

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
| POST | `/swipe/takedown` · `/cruising/takedown` | Removal requests (DSA), 5/min, honeypot. **Planned, additive:** Swipe's `photoRef` also takes a Flash ref and the row keeps `flashId` (6.2.1.8); an ended Flash is never closed by a machine |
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
| GET · PATCH | `/auth/me/profile` | Shared profile (**planned, additive:** 409 `NOW_ACTIVE` when a changed `gender`, `country` or `birthDate` is sent while the person's Now is on, 6.2.1.1): `{ username, birthYear, adultConfirmedAt, gender, country, missing: ("birthDate" or "username")[] }`; PATCH `{ gender?, country?, birthDate? }` (null clears gender and country; `birthDate` is checked, 403 under 18, only its year kept) |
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
| GET | `/swipe/me` | Also `social: { flash: boolean, now: boolean }` (6.2.1.9; built in B1, false for everybody until the `READY` flags are set). `PUT /swipe/me` does not return `social` |
| PUT | `/swipe/profile` | **Planned, additive:** `flashAlerts?`, `matchFlashAlerts?` (never off); 409 `NOW_ACTIVE` when a changed filter field is sent while Now is on |
| POST | `/swipe/flashes` | **Built in B2a, off (404 for anyone the switch does not let in).** Multipart `file` + `consent=true`, `ackScreenshots=true`, `viewMode` (`WINDOW` \| `ONCE`), `audience` (`DECK` \| `MATCHES`) → `201 MyFlash`. 400 without the ticks or on a bad image or a hash match (the same answer for every cause); 403 unverified, no nickname or no LIVE photo, or a generic "publishing is not available" while a MINOR report is open; 409 not entered or over 3 live; 429 over 5 a day or the server cap; 503 `FLASH_PAUSED` when the review queue is too old (O5); 507 disk. 5/min |
| GET | `/swipe/flashes` | **Planned.** `{ items: [{ id, nickname, verified, fromMatch, once, seen }] }`, at most 30, no paging, never the file. 60/min |
| GET | `/swipe/flashes/mine` | **Planned (never off, no entry gate).** `{ items: [{ id, ref, status, viewMode, audience, expiresAt, views: number \| null, reactions: [{ kind, nickname }] \| null }] }`: both are null while the Flash is live and **both null under 3 opens**; no times of views; no file |
| DELETE | `/swipe/flashes/:id` | **Planned (never off, no entry gate: works while suspended or on old terms).** The author ends it in any state (204; a `HIDDEN` one moves to `HELD`, or to `EXPIRED` for a non-serious suspension with no open case); 404 otherwise. 20/min |
| POST | `/swipe/flashes/:id/view` | **Planned.** → `{ token, expiresIn: 60, width, height, once, myReaction }`; the one place a view starts. 404 for anything not allowed, ended, hidden, or (for `ONCE`) already opened or with a live token; an unserved expired token is re-issued; 409 gate. 30/min and 60 an hour per member |
| GET | `/swipe/flash-files/:token` | **Planned.** The WebP; the URL has only the token (no Flash id); one serve, 60 s; `Cache-Control: no-store, private`; 404 for any failure; not logged. 120/min. Admins read a file at `GET /admin/swipe/flashes/:id/file` instead (logged first, 503 if the log fails) |
| PUT · DELETE | `/swipe/flashes/:id/reaction` | **Planned (DELETE never off).** `{ kind }` (6 values); only after opening. 60/min |
| POST | `/swipe/matches/:id/messages` | **Planned, additive:** `flashId?` (the other person's Flash, LIVE, opened by the caller; one 409 `FLASH_UNAVAILABLE` for every other case); also re-checks blocks (6.2.1.5) |
| POST | `/swipe/reports` | **Planned, additive:** `flashId` (only a `LIVE` or `HIDDEN` Flash the caller was served) or `nowId` instead of `photoId \| matchId` |
| GET | `/swipe/now/cities` | **Planned.** Cities open to the caller: `{ items: [{ id, name, countryCode }] }` |
| GET | `/swipe/now` | **Planned.** `{ mine: { id, cityId, intention, line, expiresAt } \| null, waiting: boolean, items: [{ id, nickname, verified, gender, intention, line, photoId }] }`, at most 30; `items` is empty (`waiting: true`) unless the caller is on and 5 other people who fit both ways are on (people already answered count; the listing leaves them out). No age, no distance. 30/min |
| PUT · DELETE | `/swipe/now` | **Planned (DELETE never off).** Start `{ cityId, intention, line?, minutes: 60 \| 120 }` → 200 `mine`; any position field → 400; 400 on contact details in `line`; 403 not verified, no LIVE photo or an open MINOR report; 409 already on or not entered; 429 over 3 a day. Stop: 204, no entry gate (on a row with `hiddenAt` it blanks the line and keeps the row). 409 on start while a row with `hiddenAt` exists. 10/min |
| POST | `/swipe/now/:id/interest` | **Planned.** `{ interested: boolean }` → `{ match: { id, nickname } \| null }` (idempotent; both availabilities must be live); 404 if the card is not listed for the caller; 429 over 30 an availability. 20/min |
| GET · POST | `/swipe/notices` · `/swipe/appeals` | **Planned (never off).** My moderation notices as `{ items }`; `{ noticeId, message }` → 201 (one per notice, within 6 months, allowed while suspended). 5/min |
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
| Swipe social switch (built in B1, off) | `/admin/swipe/social/`, ADMIN, 60 a minute, logged as `swipe.social_switch`, `swipe.social_invite` and `swipe.social_city`: `switch` (GET `{ items: [{ feature, stage, effectiveStage, ready, launchConfirmed, killed, updatedAt, updatedById }] }` read from the database; PUT `{ feature: 'FLASH' \| 'NOW', stage }` returns one item; 409 `NOT_READY`, `KILLED` or `LAUNCH_NOT_CONFIRMED`, see 6.2.1.9), `invites` (GET `?feature=` `{ items: [{ userId, email, name, feature, createdAt, byId }] }`; POST `{ feature, userId }` or `{ feature, email }` returns 201 `{ userId, feature, created }`, 404 for an unknown account; `DELETE invites/:feature/:userId` 204, or 404), `cities` (GET `{ items: [{ id, countryCode, name, stage, createdAt }] }`; POST `{ countryCode, name }` returns 201 the city with id `<countryCode>-<slug>`, 409 for a repeat, 400 for a name with no letters or digits; `POST cities/import` `{ items: [{ countryCode, name }] }`, 500 at most, returns `{ created, skipped, invalid }`; `PATCH cities/:id` `{ stage }`, the same 409 codes with Now's flag) |
| Swipe social (**planned**, 6.2.1) | `/admin/swipe/social/`: `stats`, `health`; `/admin/swipe/flashes` (GET `?status=new\|hidden\|held`), `flashes/:id/file` (logged first, fail closed), `flashes/:id/reviewed`, `…/hide`, `…/restore` (guards of 6.2.1.2), `…/remove` (`{ reason, blockImage }`), `…/release` (HELD to EXPIRED), `…/preserve` (`{ on, note }`); `DELETE /admin/swipe/blocked-hashes/:hash`; `/admin/swipe/now` (GET live), `now/:id/reviewed`, `now/:id/end`; `/admin/swipe/appeals` (GET), `appeals/:id/accept`, `…/reject`; `/admin/swipe/held-cases` (GET), `held-cases/:id/file` (logged first, fail closed), `held-cases/:id/decide` (`{ decision: 'NO_ACTION' \| 'REMOVE', blockImage }`: the terms are set here; no action deletes the file at once, a serious removal keeps it 30 days), `held-cases/:id/preserve` (`{ on, note }`); `reports/:id/confirm` (keeps the block of O7); `reports/:id/authorities` (POST, records the notification); `takedowns/:id/open-case`. Reports, takedowns and suspensions reuse the Swipe routes above; `GET /admin/swipe/reports` items carry **`reporter: null`** when the reporter's account is gone (Flash and Now reports from B4, photo and chat reports from B12) |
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

### 10.8 Swipe social screens (planned, 6.2.1)

Under `swipe.neoqlick.com`; the route folder is `app/[locale]/swipe/…`. The website draws a tab only when `GET /swipe/me` says its feature is on (`social`); nothing here is built yet. Server calls to these routes set `forwardClientIp: true` so the API can limit per visitor.

| Route | Rendering | Notes |
|---|---|---|
| `/swipe/deck` (Home) | Server Component, `no-store` | The deck as today, with the Flash circles above it. Circles are plain links to the viewer page (a full page load) |
| `/swipe/flash/[id]` | Server Component, `no-store`, `noindex` | The viewer. Opens only after a press (POST). The image comes from `/swipe/flash-file/<token>`, a route handler that calls `GET /swipe/flash-files/:token` through **its own function `fetchFlashImage`** in `src/lib/api/swipe-social.ts` (the existing `fetchSwipeImage` sends `private, max-age=300`, which would let a browser keep the image): it sends `Cache-Control: no-store, private`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`; it answers 404 without a valid token. The URL has the token, not the Flash id. Not in Nginx's access log |
| `/swipe/create` | Server Component with a client upload form | The Flash form (shrinks the photo like Swipe's `compress.ts`), the two ticks, mode and audience, and My Flashes |
| `/swipe/now` | Server Component, `no-store`, refreshed every 60 s while open | Start form, my availability, the list, the empty and waiting states. No geolocation call |
| `/swipe/notices` | Server Component, `noindex` | Notices and the appeal form; works while suspended |
| `/swipe/matches/[id]` | existing | Adds the Now safety card and the "Reply to a Flash" label |
| Tab bar | `components/swipe` | Plain links in a `<nav>`; bottom bar under 64rem, header links from 64rem (`swipeMenu` in `lib/app-menus.ts`); Swipe (Deslizar) `/swipe/deck`, Now `/swipe/now`, Create `/swipe/create`, Matches `/swipe/matches` (today's labels, with Now and Create added); the chat hides the bar; "My photos" stays in the drawer, and in the header while Create is hidden |
| Admin | `admin.neoqlick.com/{locale}/swipe` | New tabs for the switch, Flashes, hidden and held, Now and appeals (6.2.1.12) |

Rules: **a test checks `Cache-Control: no-store` and a `Referrer-Policy` on the viewer page (`strict-origin`, so the browser still sends a real `Origin` when the Open form is posted: with `no-referrer` a browser may send `Origin: null`, which Next.js's Server Action check can refuse), on the Server Action's response and on the image route (`no-referrer`); a test submits the Open form with JavaScript off, and checks that a post with `Origin: null` is refused cleanly and not with a 500**; **no ad zone on any Flash or Now page**: `lib/ad-placement.test.ts` keeps its list of allowed files and gains a second test that fails if any file under `app/[locale]/swipe/{flash,flash-file,create,now,notices}` or `components/swipe/Flash*` and `Now*` mentions `AdZone` or the ad script; **`app/robots.ts`** adds `/*/flash/`, `/*/flash-file/`, `/*/create`, `/*/now` and `/*/notices` to `APP_PRIVATE_PAGES.swipe` (with its test), and the pages are `noindex`; no `prefetch` on any Flash route; the viewer drops the image on `pagehide` and on `pageshow` with `persisted`; the service worker `swipe-sw.js` stays free of a `fetch` handler; the CSP and Permissions-Policy of Swipe do not change (images are same-origin, geolocation stays off); the new API client module is `src/lib/api/swipe-social.ts`.

## 11. Security headers and Content Security Policy

`src/lib/security-headers.ts` builds every host's headers; `src/proxy.ts` sends the per-response CSP with a nonce; `next.config.ts` sends the static headers.

- **CSP:** `default-src 'self'`; `script-src 'self' 'nonce-…' 'strict-dynamic'` plus Turnstile; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `font-src 'self'`; `media-src 'self' blob:`; `connect-src 'self'` plus Turnstile and, on Videochat, the WebSocket origin; `frame-src 'self'` plus Turnstile; `worker-src`, `manifest-src` `'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action` the site's origins (no payment processor: there are none); `frame-ancestors 'none'`; `upgrade-insecure-requests` over HTTPS; `report-uri /api/csp-report` and `report-to`. The strict policy ships report-only first, behind `CSP_ENFORCE`, with the previous looser policy enforced until it is switched on. Next.js takes its scripts' nonce from the response's enforced policy, so the looser one carries it in `script-src-nonce`, a directive browsers do not know and ignore (in its `script-src` it would turn `'unsafe-inline'` off): otherwise every script is reported and the reports say nothing. Violations are forwarded to the API and grouped in the error log (5.8).
- **Per-host widening:** only the hosts that show ads (Videochat and Swipe) add ExoClick's hosts (`*.magsrv.com`, `*.exoclick.com`, `*.exosrv.com`, `*.exdynsrv.com`, `*.realsrv.com`) to `script-src`, `connect-src` and `frame-src`, allow `https:` images and `script-src-attr 'unsafe-inline'` (ExoClick's tag uses inline handlers; `<script>` elements still need the nonce). Cruising's host adds `https://tile.openstreetmap.org` to `img-src`. No other host loads anything third-party.
- **Permissions-Policy:** everything off except passkeys; `camera`, `microphone` and `display-capture` `(self)` only on Videochat; `geolocation=(self)` only on Cruising; `payment=()` everywhere.
- **Other headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains` (production, no `preload`). `/.well-known/security.txt` is served (`lib/security-txt.ts`).
- **Cookies:** `cq_at`, `cq_rt`, `cq_2fa` and `cq_sso_*` are httpOnly, `Secure` in production, `SameSite=Lax`, host-only. `neoqlick_theme` (`light` or `dark`, 1 year; absent: the system's) is httpOnly, host-only, `SameSite=Lax`, `Secure` in production: each host keeps its own choice.
- **API:** CORS limited to `CORS_ORIGINS`; the global and per-route throttles (3, 11.1); the WebSocket's `Origin` allowlist, per-IP socket cap and message size cap (6.1); private files never served by name.

### 11.1 Rate limits: who is counted

The throttler runs before authentication, so it identifies the caller itself (`common/guards/member-throttler.guard.ts`). On a route that needs a session, a request with a valid, unexpired access token (signature and expiry checked with the access secret, no database query) is counted under the account id (`user:<id>`): every session and every refresh of one person share one allowance, and a member never shares it with another. Everything else is counted under the client IP (`req.ip`, one trusted proxy hop): anonymous requests, a missing, malformed, forged or expired token (an invented token never buys a fresh allowance), and **every `@Public()` route whatever the headers** (sign-in, sign-up, password reset, email confirmation, two-step verification, refresh, public forms, error and CSP reports). The website is a BFF, so many calls reach the API from the web container's address; this is why member routes are not counted per IP. The same per-route limits apply to the member as applied to the IP (the default is 100 a minute); the image file routes keep their 600 a minute, now per member. No extra per-IP ceiling is applied to members, because the web container's address carries everybody and would cap the whole site; the accounts behind one address are bounded by the sign-up limit (5 a minute per IP), the confirmed email and the captcha when it is configured. The public reads the website makes without forwarding the visitor's address (the cached places pages) still share the web container's allowance. The video chat's WebSocket is not in the throttler: it keeps its own caps per IP (6.1), and its ticket route (`POST /videochat/ticket`, 30 a minute, plus 10 a minute per account in the service) needs a session and is counted per member. `common/throttle-coverage.spec.ts` fails if a route sets its own tracker or key generator, or if the guard order changes.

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
| 19 | Cruising: directory plus social network; every spot proposed by a member reviewed before going live (the team's own imports skip the queue); nicknames changeable with a 14-day hold; favourites and alerts that never say who; photos and videos published at once and reviewed afterwards; meetups, busiest hours, traveller mode, safety alerts, sexual health opt-in, "check on me" timer, winks, notification centre, private albums, city rooms, six languages | Owner's requests, 2026-11-15 to 17; each reuses Swipe's patterns and the members-only rule |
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
| 35 | **Swipe social: Flash and Now** (6.2.1): photos that end after 24 hours (once per person or for the window; the whole deck or only matches; verified authors; reactions; replies only between matches; files deleted within 24 hours unless reported or an authority asks) and a 1 or 2 hour availability in a city from a team-curated list (no position, no history, interest from both sides makes a match, safety advice and a link to Cruising's timer). Both are off behind a switch in the database (Flash: off, team, invited, everyone; Now: per city) that cannot leave off until moderation, holding, export and deletion exist. Built in thirteen backend pull requests, one for devops and eight frontend ones (the first makes the admin report page safe for a missing reporter), with the texts last. No per-viewer tracing, no stored history, nothing logged about who looked. Live is out of scope. The owner accepted decisions O1 to O12, with 12 hours in O5, and no to O13 (6.2.1) | Owner's decision (2026-11-30). Both live in Swipe because they reuse its pipeline, moderation, matches and push; the design keeps data minimal and builds the DSA duties (notices, appeals, receipts) in from the start. A review on 2026-11-30 separated visibility from file retention and added locking, so a reported file is never deleted and a restored Flash is never shown while another case is open |
| 36 | **Rate limits per member, not per web server** (11.1): on routes that need a session the allowance is counted per account, taken from a verified access token; public routes and anonymous or invalid tokens stay per IP | The website is a BFF, so the API sees the web container's address for most signed-in calls and every member shared one allowance (e.g. 300 votes an hour for everybody) |
