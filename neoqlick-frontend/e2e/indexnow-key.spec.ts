import { expect, test } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/*
 * The IndexNow key file: `/<key>.txt` on Cruising's host, read from INDEXNOW_KEY by the website. CI
 * starts the website with a test key (E2E_INDEXNOW_KEY, the same value) and the API without any key,
 * so nothing here or elsewhere in the run can send a ping to the real endpoint.
 */
const KEY = process.env.E2E_INDEXNOW_KEY;

test.describe('IndexNow key file', () => {
  test.skip(!KEY, 'E2E_INDEXNOW_KEY is not set: the website under test has no key (CI sets one)');

  test('Cruising serves the key as plain text', async ({ request, baseURL }) => {
    const response = await request.get(`${neoqlickUrl('cruising', baseURL)}/${KEY}.txt`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/plain');
    expect(await response.text()).toBe(KEY);
  });

  test('another host answers 404 for the same file', async ({ request, baseURL }) => {
    for (const host of ['', 'swipe', 'videochat', 'account']) {
      const response = await request.get(`${neoqlickUrl(host, baseURL)}/${KEY}.txt`);
      expect(response.status(), host || 'portal').toBe(404);
    }
  });

  test('another key-shaped name on Cruising answers 404', async ({ request, baseURL }) => {
    const other = `${KEY!.slice(0, -1)}${KEY!.endsWith('0') ? '1' : '0'}`;
    const response = await request.get(`${neoqlickUrl('cruising', baseURL)}/${other}.txt`);
    expect(response.status()).toBe(404);
  });
});
