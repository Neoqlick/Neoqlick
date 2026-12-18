import type { LinkApp } from '../../generated/prisma/client.js';

/** The apps a person may link from: the two with a profile page of others (never Videochat). */
export const LINK_APPS = ['CRUISING', 'SWIPE'] as const satisfies readonly LinkApp[];

/**
 * The version of the sentence the switch shows beside it. A changed text makes the next turn-on
 * need the new version and turns nothing on or off by itself.
 */
export const LINKS_TEXT_VERSION = '2026-12-18.1';

/**
 * The viewer of a stranger's view: an id no account has. A person's own page and `shown` ask
 * `profileOpenableBy` with it, so they say what everybody else would get, with no shortcut for
 * "my own page".
 */
export const NO_VIEWER = '00000000-0000-0000-0000-000000000000';

export interface AlsoOn {
  app: LinkApp;
  nickname: string;
}

/** The other app of the pair. */
export function otherLinkApp(app: LinkApp): LinkApp {
  return app === 'CRUISING' ? 'SWIPE' : 'CRUISING';
}

/** A link between two profiles shows only when both switches are on. */
export function bothOn(enabled: ReadonlySet<LinkApp>): boolean {
  return LINK_APPS.every((app) => enabled.has(app));
}
