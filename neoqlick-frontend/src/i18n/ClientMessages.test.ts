import { describe, expect, it } from 'vitest';
import { pickMessages } from './ClientMessages';

const all = {
  Swipe: { upload: { title: 'Upload' }, deck: { next: 'Next' }, flash: { form: { a: 'A' } } },
  Videochat: { interests: { music: 'Music' }, room: { hang: 'Hang up' } },
  Common: { save: 'Save' },
};

describe('pickMessages', () => {
  it('keeps a namespace whole', () => {
    expect(pickMessages(all, ['Common'])).toEqual({ Common: { save: 'Save' } });
  });

  it('keeps only the part of a dotted path, nested where it was', () => {
    expect(pickMessages(all, ['Videochat.interests', 'Swipe.flash.form'])).toEqual({
      Videochat: { interests: { music: 'Music' } },
      Swipe: { flash: { form: { a: 'A' } } },
    });
  });

  it('merges parts of one namespace and lets a whole namespace win in either order', () => {
    expect(pickMessages(all, ['Swipe.upload', 'Swipe.deck'])).toEqual({
      Swipe: { upload: { title: 'Upload' }, deck: { next: 'Next' } },
    });
    expect(pickMessages(all, ['Swipe.upload', 'Swipe'])).toEqual({ Swipe: all.Swipe });
    expect(pickMessages(all, ['Swipe', 'Swipe.upload'])).toEqual({ Swipe: all.Swipe });
  });

  it('leaves out a path the catalogue lacks and never changes the catalogue', () => {
    const before = structuredClone(all);
    const picked = pickMessages(all, ['Nope', 'Swipe.nope', 'Swipe.upload.title.x']);
    expect(picked).toEqual({});
    picked.X = {};
    pickMessages(all, ['Swipe', 'Swipe.upload']);
    expect(all).toEqual(before);
  });
});
