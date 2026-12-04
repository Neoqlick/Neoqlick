import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');

/** The only files that may place an ad zone: landing and feed pages, and the videochat room. */
const ALLOWED = [
  'app/[locale]/swipe/deck/page.tsx',
  'app/[locale]/swipe/matches/(list)/page.tsx',
  'app/[locale]/swipe/page.tsx',
  'app/[locale]/videochat/page.tsx',
  'components/videochat/VideochatRoom.tsx',
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

/** A person's profile, whole page or dialog: no ad, ever (a profile is not a feed). */
const PROFILE_FILES = [
  'app/[locale]/swipe/people/[nickname]/page.tsx',
  'components/swipe/PersonPage.tsx',
  'components/swipe/ProfileDialog.tsx',
  'components/swipe/ProfileSafety.tsx',
  'components/swipe/ProfileView.tsx',
  'components/swipe/SwipeDeck.tsx',
  'components/videochat/PublicCard.tsx',
  'app/[locale]/videochat/me/shell.tsx',
  'app/[locale]/videochat/me/page.tsx',
  'app/[locale]/videochat/me/profile/page.tsx',
  'app/[locale]/videochat/me/search/page.tsx',
  'app/[locale]/videochat/me/privacy/page.tsx',
  'app/[locale]/videochat/me/notifications/page.tsx',
  'app/[locale]/videochat/me/verification/page.tsx',
  'app/[locale]/videochat/me/blocked/page.tsx',
];

describe('ad placement', () => {
  it('places ad zones only on landing and feed pages, never on settings or profile pages', () => {
    const placing = sources(SRC)
      .filter((file) => /<AdZone\b/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file).split('\\').join('/'))
      .sort();
    expect(placing).toEqual(ALLOWED);
  });

  it('keeps every ad out of a person’s profile, the page of the address and the dialog on the deck', () => {
    for (const file of PROFILE_FILES) {
      const source = readFileSync(join(SRC, file), 'utf8');
      expect(source, file).not.toMatch(/AdZone|exoclick/i);
    }
    // The deck's page keeps its zone, below the deck and outside the dialog.
    expect(readFileSync(join(SRC, 'app/[locale]/swipe/deck/page.tsx'), 'utf8')).toContain(
      '<AdZone',
    );
  });

  it('keeps every ad off the Flash, Now, Live and notices pages and their pieces', () => {
    const socialFiles = sources(SRC)
      .map((file) => relative(SRC, file).split('\\').join('/'))
      .filter(
        (file) =>
          /^app\/\[locale\]\/swipe\/(create|flash|flash-file|archive|archive-file|highlight|highlight-file|highlight-cover|now|live|notices)\//.test(
            file,
          ) ||
          /^components\/swipe\/(Flash|MyFlashes|Now|Live|SwipeNotices|Highlight|Archive)/.test(
            file,
          ),
      );
    expect(socialFiles.length).toBeGreaterThanOrEqual(8);
    for (const file of socialFiles) {
      expect(readFileSync(join(SRC, file), 'utf8'), file).not.toMatch(/AdZone|exoclick/i);
    }
  });
});
