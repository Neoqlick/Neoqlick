import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AD_FRAME_SANDBOX, VIDEOCHAT_AD_ZONES } from '@/lib/videochat-ads';
import { AdZone } from './AdZone';

const messages = { Videochat: { adLabel: 'Advertisement' } };

const html = (ui: ReactElement) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {ui}
    </NextIntlClientProvider>,
  );

/** The one attribute's value of a tag in the markup. */
const attr = (markup: string, name: string) =>
  markup.match(new RegExp(`<iframe[^>]*\\s${name}="([^"]*)"`, 'i'))?.[1];

describe('AdZone', () => {
  it('renders ExoClick in a sandboxed cross-origin frame with no permissions', () => {
    const markup = html(<AdZone zone="waiting" />);
    expect(attr(markup, 'src')).toBe(
      `https://a.magsrv.com/iframe.php?idzone=${VIDEOCHAT_AD_ZONES.waiting}&amp;size=300x250`,
    );
    expect(attr(markup, 'sandbox')).toBe(
      'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox',
    );
    // No way to navigate our page, and no camera, microphone or screen for the frame.
    expect(AD_FRAME_SANDBOX).not.toMatch(/top-navigation/);
    expect(markup).not.toMatch(/<iframe[^>]*\sallow="/);
    expect(attr(markup, 'referrerpolicy')).toBe('strict-origin');
    expect(attr(markup, 'title')).toBe('Advertisement');
    expect(attr(markup, 'width')).toBe('300');
    expect(attr(markup, 'height')).toBe('250');
  });

  it('never puts an ad script or tag in the page', () => {
    for (const zone of ['waiting', 'between', 'pages'] as const) {
      const markup = html(<AdZone zone={zone} />);
      expect(markup).not.toMatch(/<script|<ins\b/);
    }
  });

  it('renders nothing for a Swipe zone without an ID', () => {
    expect(html(<AdZone app="swipe" zone="deck" />)).toBe('');
  });
});
