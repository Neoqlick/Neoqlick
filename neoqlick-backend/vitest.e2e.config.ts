import { tmpdir } from 'node:os';
import { join } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { requireTestDatabaseUrl } from './vitest.e2e-database.js';

// End-to-end tests boot the real AppModule against a PostgreSQL database that already has
// the migrations applied (`npx prisma migrate deploy`). CI provides one as a service. The database
// has no default: DATABASE_URL must be set and name a database containing "test" (see
// vitest.e2e-database.ts), checked here before anything connects.
const env = (name: string, fallback: string): string => process.env[name] ?? fallback;

// The upload folders belong to this run alone. A fixed folder in tmpdir is shared by every e2e run on
// the machine (two branches tested at once), and specs that count the files in it (the "published at
// once" races) then count the other run's uploads.
const run = `${process.pid}`;

export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globals: false,
    environment: 'node',
    include: ['test/**/*.e2e-spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: requireTestDatabaseUrl(process.env.DATABASE_URL),
      JWT_ACCESS_SECRET: env(
        'JWT_ACCESS_SECRET',
        'e2e-secret-e2e-secret-e2e-secret-e2e-secret-e2e-secret-e2e-secret',
      ),
      JWT_ACCESS_TTL: env('JWT_ACCESS_TTL', '900'),
      REFRESH_TOKEN_TTL_DAYS: env('REFRESH_TOKEN_TTL_DAYS', '30'),
      CORS_ORIGINS: env('CORS_ORIGINS', 'http://localhost:3000'),
      SITE_URL: env('SITE_URL', 'http://localhost:3000'),
      // The passkey specs expect the relying party of SITE_URL above; a developer's .env (copied from
      // .env.example, which sets neoqlick.localhost for the Docker website) must not leak into them.
      WEBAUTHN_RP_ID: env('WEBAUTHN_RP_ID', 'localhost'),
      // Tests use the JSON transport (no network); the default is a closed port so another project's
      // Mailpit on 1025 can never be reached by accident.
      SMTP_HOST: env('SMTP_HOST', '127.0.0.1'),
      SMTP_PORT: env('SMTP_PORT', '1'),
      SMTP_SECURE: env('SMTP_SECURE', 'false'),
      MAIL_FROM: env('MAIL_FROM', 'Neoqlick <hello@neoqlick.com>'),
      TEAM_NOTIFY_TO: env('LEADS_NOTIFY_TO', 'hello@neoqlick.com'),
      UPLOADS_DIR: env('UPLOADS_DIR', join(tmpdir(), `neoqlick-e2e-uploads-${run}`)),
      SWIPE_UPLOADS_DIR: env('SWIPE_UPLOADS_DIR', join(tmpdir(), `neoqlick-e2e-swipe-${run}`)),
      LIVE_RECORDINGS_DIR: env(
        'LIVE_RECORDINGS_DIR',
        join(tmpdir(), `neoqlick-e2e-recordings-${run}`),
      ),
      SAFETY_UPLOADS_DIR: env('SAFETY_UPLOADS_DIR', join(tmpdir(), `neoqlick-e2e-safety-${run}`)),
      CRUISING_UPLOADS_DIR: env(
        'CRUISING_UPLOADS_DIR',
        join(tmpdir(), `neoqlick-e2e-cruising-${run}`),
      ),
      // The place search and the map tiles go to a closed port unless a spec starts its own fake
      // upstream: no test reaches the real services.
      PLACES_SEARCH_URL: env('PLACES_SEARCH_URL', 'http://127.0.0.1:1'),
      TILES_URL: env('TILES_URL', 'http://127.0.0.1:1'),
      SWIPE_TILES_DIR: env('SWIPE_TILES_DIR', join(tmpdir(), `neoqlick-e2e-tiles-${run}`)),
      // The OpenStreetMap import: a work folder of this run, and an address that never resolves (the
      // downloader is replaced in the specs, and no test reaches the real server).
      OSM_WORK_DIR: env('OSM_WORK_DIR', join(tmpdir(), `neoqlick-e2e-osm-${run}`)),
      OSM_EXTRACT_BASE_URL: env('OSM_EXTRACT_BASE_URL', 'https://osm-extracts.invalid'),
      LOG_LEVEL: env('LOG_LEVEL', 'silent'),
    },
  },
});
