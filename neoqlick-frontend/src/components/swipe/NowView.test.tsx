import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { isSafetyActive, minutesLeft } from '@/lib/swipe-now';
import { NowView } from './NowView';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const noop = vi.fn();
const cities = [
  { id: 'ES-madrid', name: 'Madrid', countryCode: 'ES' },
  { id: 'ES-barcelona', name: 'Barcelona', countryCode: 'ES' },
];

describe('NowView', () => {
  it('shows the live-photo requirement when the member has no live public photo', () => {
    const out = renderToStaticMarkup(
      <NowView
        locale="es"
        cities={cities}
        initial={{ mine: null, waiting: false, items: [] }}
        hasLivePhoto={false}
        blur={false}
        startAction={noop}
        stopAction={noop}
        refreshAction={noop}
        interestAction={noop}
        reportAction={noop}
      />,
    );
    expect(out).toContain('Swipe.now.needsPhoto');
    expect(out).toContain('href="/swipe/me"');
  });

  it('renders the OFF start form with city, intention, line hint and duration options', () => {
    const out = renderToStaticMarkup(
      <NowView
        locale="en"
        cities={cities}
        initial={{ mine: null, waiting: false, items: [] }}
        hasLivePhoto
        blur={false}
        startAction={noop}
        stopAction={noop}
        refreshAction={noop}
        interestAction={noop}
        reportAction={noop}
      />,
    );
    expect(out).toContain('Madrid (ES)');
    expect(out).toContain('Barcelona (ES)');
    expect(out).toContain('Swipe.now.intentions.CHAT');
    expect(out).toContain('Swipe.now.intentions.DRINK');
    expect(out).toContain('Swipe.now.form.lineHint');
    expect(out).toContain('Swipe.now.form.start');
  });

  it('renders the ON waiting state with a single-tap Stop button', () => {
    const future = new Date(Date.now() + 45 * 60_000).toISOString();
    const out = renderToStaticMarkup(
      <NowView
        locale="en"
        cities={cities}
        initial={{
          mine: {
            id: 'a1',
            cityId: 'ES-madrid',
            intention: 'DRINK',
            line: 'Coffee near Sol',
            expiresAt: future,
          },
          waiting: true,
          items: [],
        }}
        hasLivePhoto
        blur={false}
        startAction={noop}
        stopAction={noop}
        refreshAction={noop}
        interestAction={noop}
        reportAction={noop}
      />,
    );
    expect(out).toContain('Madrid (ES)');
    expect(out).toContain('Coffee near Sol');
    expect(out).toContain('Swipe.now.active.stop');
    expect(out).toContain('Swipe.now.waiting');
  });

  it('says there is no one new, and that no city is open, each as an empty state with a title', () => {
    const view = (cityList: typeof cities, active: boolean) =>
      renderToStaticMarkup(
        <NowView
          locale="es"
          cities={cityList}
          initial={{
            mine: active
              ? {
                  id: 'a1',
                  cityId: 'ES-madrid',
                  intention: 'CHAT',
                  line: null,
                  expiresAt: new Date(Date.now() + 45 * 60_000).toISOString(),
                }
              : null,
            waiting: false,
            items: [],
          }}
          hasLivePhoto
          blur={false}
          startAction={noop}
          stopAction={noop}
          refreshAction={noop}
          interestAction={noop}
          reportAction={noop}
        />,
      );
    const seen = view(cities, true);
    expect(seen).toMatch(/<h2 class="[^"]*">Swipe\.now\.emptyTitle<\/h2>/);
    expect(seen).toContain('Swipe.now.empty<');
    const closed = view([], false);
    expect(closed).toMatch(/<h2 class="[^"]*">Swipe\.now\.noCitiesTitle<\/h2>/);
    expect(closed).toContain('Swipe.now.noCities<');
  });

  it('renders active Now cards with photo, profile link, verified badge and actions', () => {
    const future = new Date(Date.now() + 45 * 60_000).toISOString();
    const out = renderToStaticMarkup(
      <NowView
        locale="es"
        cities={cities}
        initial={{
          mine: {
            id: 'a1',
            cityId: 'ES-madrid',
            intention: 'CHAT',
            line: null,
            expiresAt: future,
          },
          waiting: false,
          items: [
            {
              id: 'b1',
              nickname: 'Alex_99',
              verified: true,
              gender: 'MAN',
              intention: 'WALK',
              line: 'Out for a walk',
              photoId: 'p1',
            },
          ],
        }}
        hasLivePhoto
        blur
        startAction={noop}
        stopAction={noop}
        refreshAction={noop}
        interestAction={noop}
        reportAction={noop}
      />,
    );
    expect(out).toContain('/es/swipe/img/p1');
    expect(out).toContain('Alex_99');
    expect(out).toContain('Out for a walk');
    expect(out).toContain('Swipe.now.card.interested');
    expect(out).toContain('Swipe.now.card.pass');
    expect(out).toContain('Swipe.now.card.report');
  });

  it('computes minutesLeft and isSafetyActive accurately', () => {
    const now = Date.parse('2026-12-02T12:00:00.000Z');
    expect(minutesLeft('2026-12-02T12:45:10.000Z', now)).toBe(46);
    expect(minutesLeft('2026-12-02T11:59:00.000Z', now)).toBe(0);
    expect(isSafetyActive('2026-12-02T13:00:00.000Z', now)).toBe(true);
    expect(isSafetyActive('2026-12-02T11:00:00.000Z', now)).toBe(false);
    expect(isSafetyActive(null, now)).toBe(false);
  });

  it("calls navigator.geolocation only in the Location sticker's one hook, on a tap", () => {
    const roots = [
      resolve(process.cwd(), 'src/components/swipe'),
      resolve(process.cwd(), 'src/app/[locale]/swipe'),
      resolve(process.cwd(), 'src/lib'),
    ];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          walk(full);
          continue;
        }
        if (!full.endsWith('.ts') && !full.endsWith('.tsx')) continue;
        if (full.endsWith('.test.ts') || full.endsWith('.test.tsx')) continue;
        if (dir.endsWith('lib') && !entry.includes('swipe')) continue;
        const source = readFileSync(full, 'utf8');
        if (/\bnavigator\.geolocation\b|\bgetCurrentPosition\b|\bwatchPosition\b/.test(source)) {
          hits.push(full);
        }
      }
    };
    for (const root of roots) walk(root);
    expect(hits.map((hit) => hit.replaceAll('\\', '/').split('/src/')[1])).toEqual([
      'components/swipe/composer/usePlacePosition.ts',
    ]);
  });
});
