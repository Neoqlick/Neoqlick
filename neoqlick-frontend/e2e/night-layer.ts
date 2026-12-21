import type { Page } from '@playwright/test';

/** What `behindTheLayer` answers when only night shows where a full-screen layer does not reach. */
export const ONLY_NIGHT = { canvas: 'rgb(26, 16, 51)', painted: [], announcerSilenced: false };

/**
 * What the screen would show where a full-screen layer does not reach (Safari on iOS floats its bar
 * over that part): the page's own background and every element outside the layer that is painted.
 * And whether Next's route announcer, which paints nothing, was hidden with the page.
 */
export async function behindTheLayer(page: Page) {
  return page.evaluate(() => {
    const layer = document.querySelector('[data-night-layer], [data-live-layer]')!;
    const painted = [...document.body.querySelectorAll<HTMLElement>('*')].filter(
      (element) =>
        !layer.contains(element) &&
        element.checkVisibility({ visibilityProperty: true }) &&
        element.getBoundingClientRect().height > 0,
    );
    const announcer = document.querySelector<HTMLElement>('next-route-announcer');
    return {
      canvas: getComputedStyle(document.documentElement).backgroundColor,
      painted: painted.map((one) => one.tagName),
      announcerSilenced:
        !announcer ||
        announcer.inert ||
        announcer.getAttribute('aria-hidden') === 'true' ||
        getComputedStyle(announcer).visibility !== 'visible',
    };
  });
}
