import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adultDigestEmail } from '../adult/adult-emails.js';
import { cruisingAlertEmail, cruisingDigestEmail } from '../cruising/cruising-emails.js';
import {
  swipeAlertEmail,
  swipeRecordingsDiskEmail,
  swipeWatchdogEmail,
} from '../swipe/swipe-emails.js';
import { minorReportEmail } from '../videochat/videochat-emails.js';

const urls = { siteUrl: 'https://neoqlick.com', adminUrl: 'https://admin.neoqlick.com' };
const TO = 'team@neoqlick.test';
const none = { spots: 0, reports: 0, takedowns: 0, media: 0, verifications: 0 };

// The panel is served by the admin host only: the portal answers 404 to /es/admin/….
describe('emails to the team', () => {
  it.each([
    ['Swipe, report', swipeAlertEmail(TO, 'minor-report', 'id', urls), '/es/swipe?tab=reports'],
    ['Swipe, removal', swipeAlertEmail(TO, 'takedown', 'id', urls), '/es/swipe?tab=takedowns'],
    ['Swipe, watchdog', swipeWatchdogEmail(TO, ['line'], urls), '/es/swipe'],
    [
      'Swipe, recordings disk',
      swipeRecordingsDiskEmail(TO, { freeGb: 40, folderGb: 12, recording: 1, held: 0 }, urls),
      '/es/swipe',
    ],
    [
      'Cruising, report',
      cruisingAlertEmail(TO, 'minor-report', 'id', urls),
      '/es/cruising?tab=reports',
    ],
    [
      'Cruising, removal',
      cruisingAlertEmail(TO, 'takedown', 'id', urls),
      '/es/cruising?tab=takedowns',
    ],
    ['Cruising, digest', cruisingDigestEmail(TO, none, urls), '/es/cruising'],
    ['Videochat, report', minorReportEmail(TO, 'id', urls), '/es/videochat'],
    ['the digest of the three apps', adultDigestEmail(TO, [], 0, urls), '/es'],
  ])('%s: the button leads to the panel on the admin host', (_name, mail, path) => {
    const link = `https://admin.neoqlick.com${path}`;
    expect(mail.text.split('\n')).toContain(link);
    expect(mail.html).toContain(`href="${link}"`);
    expect(`${mail.text}${mail.html}`).not.toContain('/es/admin');
  });

  it('no code builds an address of the panel under the /admin folder', () => {
    const src = join(import.meta.dirname, '../..');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.spec.ts') && !file.startsWith('generated'),
    );
    expect(files.length).toBeGreaterThan(100);
    const wrong = files.filter((file) =>
      /\}\/[a-z]{2}\/admin/.test(readFileSync(join(src, file), 'utf8')),
    );
    expect(wrong).toEqual([]);
  });
});
