import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

type Tree = { [key: string]: string | Tree };

/** Swipe speaks the languages of its host (English and Spanish): never one of them incomplete. */
const LANGUAGES = { en: en.Swipe, es: es.Swipe } as unknown as Record<string, Tree>;

const at = (tree: Tree, path: string): unknown =>
  path.split('.').reduce<unknown>((node, key) => (node as Tree | undefined)?.[key], tree);

describe('the upload declaration', () => {
  it.each(Object.entries(LANGUAGES))(
    '%s has the declaration and the line under the button',
    (_code, swipe) => {
      for (const path of ['rules.declarationTitle', 'rules.declaration', 'upload.declaration']) {
        expect(at(swipe, path), path).toBeTypeOf('string');
      }
      // The line under the file button links the terms.
      expect(at(swipe, 'upload.declaration')).toMatch(/<link>.+<\/link>/);
    },
  );

  it('says the same things in English and Spanish', () => {
    expect(at(LANGUAGES.en!, 'rules.declaration')).toMatch(
      /photo, video or Flash.*18.*Flash.*capture/s,
    );
    expect(at(LANGUAGES.es!, 'rules.declaration')).toMatch(
      /foto, un vídeo o un Flash.*18.*Flash.*captur/s,
    );
  });

  it.each(Object.entries(LANGUAGES))('%s keeps no key of the deleted ticks', (_code, swipe) => {
    for (const path of [
      'me.photos.consent',
      'flash.form.ticks',
      'flash.form.consent',
      'flash.form.screenshots',
      'flash.errors.mustConsent',
      'flash.errors.mustAcknowledge',
    ]) {
      expect(at(swipe, path), path).toBeUndefined();
    }
  });

  it.each(Object.entries(LANGUAGES))(
    '%s has no tick text of the verification photo (it is the shared Verification text)',
    (_code, swipe) => {
      expect(at(swipe, 'verification')).toBeUndefined();
      expect(at(swipe, 'upload.mustConsent')).toBeUndefined();
    },
  );
});
