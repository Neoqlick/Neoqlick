import { defineConfig, devices } from '@playwright/test';

/*
 * The real-browser realtime tests (.github/workflows/realtime.yml): real WebRTC through a real
 * coturn, against the running stack (web + API + database) of the workflow. Separate from
 * e2e/, whose browsers use fake media and no TURN.
 *
 *   E2E_BASE_URL=http://neoqlick.localhost:3100 E2E_API_URL=http://localhost:4000/v1 \
 *     E2E_MAIL_OUTBOX=/tmp/nq-e2e/mail-outbox npm run test:e2e-rt
 */
export default defineConfig({
  testDir: './e2e-rt',
  testMatch: '**/*.rt.spec.ts',
  // One call at a time: the people share the video chat's queue and the API's limits.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // No retries: a call that fails once is a finding, not noise to hide.
  retries: 0,
  // ICE through a relay and a fake camera are slow on a shared runner: be generous.
  timeout: 150_000,
  expect: { timeout: 30_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-rt' }]]
    : 'list',
  outputDir: 'test-results-rt',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://neoqlick.localhost:3100',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      // Locally, the installed Chrome; CI installs Playwright's Chromium.
      use: { ...devices['Desktop Chrome'], channel: process.env.CI ? undefined : 'chrome' },
    },
  ],
});
