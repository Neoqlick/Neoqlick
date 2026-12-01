import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: Record<string, string>) =>
    values?.app ? `${key}:${values.app}` : key,
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappOrigin: (app: string) => `https://${app}.neoqlick.test`,
  webappUrl: (app: string, locale: string, path = '') =>
    `https://${app}.neoqlick.test/${locale}${path}`,
}));

import { YourProfilesSection } from './YourProfiles';

async function render(props: Parameters<typeof YourProfilesSection>[0]): Promise<string> {
  return renderToStaticMarkup(await YourProfilesSection(props));
}

describe('the “Your profiles” block', () => {
  it('has a card with Edit and See it for each app entered, and the rest apart', async () => {
    const html = await render({
      locale: 'fr',
      username: 'ana_88',
      apps: [{ app: 'swipe' }, { app: 'videochat' }],
    });
    expect(html).toContain('href="https://swipe.neoqlick.test/en/photos"');
    expect(html).toContain('href="https://videochat.neoqlick.test/en/settings"');
    expect(html).toContain('edit:apps.swipe.name');
    expect(html).toContain('href="https://swipe.neoqlick.test/ana_88"');
    // Videochat has no profile page; Cruising is offered apart, in the person's language.
    expect(html.match(/>see</g)).toHaveLength(1);
    expect(html).toContain('otherTitle');
    expect(html).toContain('href="https://cruising.neoqlick.test/fr"');
    expect(html).not.toContain('href="https://cruising.neoqlick.test/fr/me"');
  });

  it('says there is none, and offers all three, when no app was entered', async () => {
    const html = await render({ locale: 'es', username: 'ana_88', apps: [] });
    expect(html).toContain('profilesNone');
    expect(html.match(/<li/g)).toHaveLength(3);
  });

  it('has no See it link for a username with a dot', async () => {
    const html = await render({ locale: 'es', username: 'ana.88', apps: [{ app: 'cruising' }] });
    expect(html).toContain('href="https://cruising.neoqlick.test/es/me"');
    expect(html).not.toContain('>see<');
    expect(html).not.toContain('ana.88');
  });

  it('names the app in the See it link for people who hear the page link by link', async () => {
    const html = await render({ locale: 'es', username: 'ana_88', apps: [{ app: 'cruising' }] });
    expect(html).toMatch(/see<span[^>]*> \(apps\.cruising\.name\)<\/span>/);
  });
});
