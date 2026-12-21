# neoqlick-frontend

Neoqlick's website, apps and moderation panel: one Next.js 16 app (App Router, React 19,
next-intl, CSS Modules and the brand tokens) that serves every host of `neoqlick.com` by the host
a request arrives on. It follows the BFF pattern: the browser never calls the API; Server
Components, Server Actions and `src/proxy.ts` do, and the tokens live in the httpOnly cookies
`cq_at` / `cq_rt`. Next.js 16 differs from older versions: read [`AGENTS.md`](AGENTS.md) first.

## Hosts

| Host                                              | What it is                                                                                                                              | Languages |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `neoqlick.com` (`www.` redirects to it)           | Portal: home, company, legal pages, safety contact. Tagline "Closer than you think"                                                     | 6         |
| `account.neoqlick.com`                            | Sign up and in, confirm email, password recovery, settings, passkeys, SSO                                                               | 6         |
| `cruising.` / `swipe.` / `videochat.neoqlick.com` | The three 18+ apps (SEO, sitemaps, manifests, service workers, ExoClick ads)                                                            | 6 / 2 / 2 |
| `app.neoqlick.com`                                | The signed-in screens of the three apps under their folders (`/es/swipe/deck`), with one bar, Chats (`/es/chats`) and Create; `noindex` | 7         |
| `admin.neoqlick.com`                              | Moderation panel and its own sign-in: only users with the ADMIN role enter                                                              | 2         |

An app's host drops the app's name from its addresses (`videochat.neoqlick.com/es/room` is the
route `/es/videochat/room`), the admin host drops `admin` (`/es/users` is `/es/admin/users`) and
the account host drops `account`. `src/lib/hosts.ts`, `webapps.ts`, `account-host.ts`,
`admin-host.ts`, `shell-host.ts` and `sso.ts` hold the rules; the unit tests in
`src/lib/routing.test.ts` and `src/proxy.test.ts` pin them, and `src/shell-host.test.ts` those of
the app host. Any other subdomain of the main host answers 404.

## Quick start

`docker compose up --build -d` from the repository root runs the website with the API (`web`,
hot reload, http://neoqlick.localhost:3000/en). To run it on the host instead, with the API running
(see `../neoqlick-backend`):

```bash
cd neoqlick-frontend
cp .env.example .env.local        # SITE_URL=http://neoqlick.localhost:3000 for local hosts
npm ci
npm run dev                       # http://neoqlick.localhost:3000/en
```

Browsers resolve `*.localhost`: `cruising.neoqlick.localhost:3000`, `account.neoqlick.localhost:3000`,
`admin.neoqlick.localhost:3000`. Run production builds on the host, not inside a dev container
that sets `NODE_ENV=development` (it breaks `next build`).

## Environment

See `.env.example`. All server-side except `NEXT_PUBLIC_SITE_URL`.

| Variable                                                | Meaning                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| `SITE_URL`                                              | The portal's URL (`https://neoqlick.com`); the other hosts are subdomains |
| `ACCOUNT_URL`                                           | Account host's URL; default `account.` next to `SITE_URL`                 |
| `API_URL` / `PUBLIC_API_URL`                            | The API server-side (internal) / as people reach it                       |
| `ACCOUNT_SSO`                                           | `false` only where there is no account host (staging)                     |
| `TURNSTILE_SITE_KEY`                                    | Cloudflare Turnstile widget on sign-in and sign-up                        |
| `UMAMI_URL` / `UMAMI_WEBSITE_ID`                        | Self-hosted analytics, proxied at `/api/stats`                            |
| `LEGAL_OWNER_NAME`, `_TAX_ID`, `_ADDRESS`, `TRADE_NAME` | The operator of the legal pages (hidden without a name)                   |
| `VIDEOCHAT_WS_URL`                                      | The video chat's signalling WebSocket, when not on the page's host        |
| `CSP_ENFORCE`                                           | `true` enforces the strict Content Security Policy (else report-only)     |
| `NEXT_PUBLIC_SITE_URL`                                  | The only variable that reaches the browser                                |

The VAPID public key for push notifications comes from the API, not from the environment.

## Scripts

| Script                            | What it does                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| `npm run dev`                     | Next.js dev server                                                                            |
| `npm run build` / `npm start`     | Production build / serve it                                                                   |
| `npm run lint`                    | oxlint; warnings fail it too                                                                  |
| `npm run format` / `format:check` | Prettier write / check                                                                        |
| `npm run typecheck`               | `tsc --noEmit`                                                                                |
| `npm test` / `test:watch`         | Vitest unit tests (`src/**/*.test.ts(x)`)                                                     |
| `npm run test:e2e`                | Playwright against a running stack (`E2E_BASE_URL`, default `http://neoqlick.localhost:3001`) |

## Rules of thumb

- Every piece of copy is in `src/messages/{en,es,fr,de,it,pt,pt-br}.json`; English and Spanish are
  complete, the other five translate what the portal, the account site and Cruising show.
- Styles: CSS Modules and the tokens in `src/styles/tokens.css`; no Tailwind, no UI kits.
- Neoqlick's brand only: `src/no-codeqlick.test.ts` fails if the word "codeqlick" is in the source,
  the messages, the public files or (after `next build`) the built output.
- `proxy.ts` is the Next.js 16 middleware; `params`, `searchParams` and `cookies()` are async; use
  `revalidatePath`; lint with oxlint, format with Prettier.
