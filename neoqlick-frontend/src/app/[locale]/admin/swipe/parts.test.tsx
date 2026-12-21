import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}:${JSON.stringify(values)}` : `${namespace}.${key}`,
  useLocale: () => 'en',
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./actions', () => ({
  photoAction: Object.assign(vi.fn(), { bind: () => vi.fn() }),
  highlightModAction: Object.assign(vi.fn(), { bind: () => vi.fn() }),
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormInput: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({
    value,
    confirm,
    children,
  }: {
    value: string;
    confirm?: string;
    children: React.ReactNode;
  }) => (
    <button value={value} data-confirm={confirm}>
      {children}
    </button>
  ),
}));

import type { AdminSticker } from '@/lib/api/swipe-social';
import {
  ArchiveBanner,
  CaseCopies,
  CaseImages,
  HighlightMarks,
  PhotoDecision,
  PhotoMarks,
  StickerMarks,
} from './parts';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('PhotoMarks', () => {
  it('marks a photo its owner deleted and the team keeps', () => {
    expect(html(<PhotoMarks photo={{ deletedAt: '2026-12-01T00:00:00Z' }} />)).toContain(
      'AdminSwipe.marks.deleted',
    );
  });
  it('marks a photo the team hid', () => {
    const out = html(<PhotoMarks photo={{ hiddenByTeam: true }} />);
    expect(out).toContain('AdminSwipe.marks.team');
    expect(out).not.toContain('marks.deleted');
  });
  it('marks nothing for a photo with neither, or from an old API', () => {
    expect(html(<PhotoMarks photo={{ deletedAt: null, hiddenByTeam: false }} />)).toBe('');
    expect(html(<PhotoMarks photo={{}} />)).toBe('');
  });
});

describe('HighlightMarks', () => {
  const shown = { id: 'h1', title: 'Summer', hiddenByTeam: false };
  const hidden = { id: 'h2', title: 'Trips', hiddenByTeam: true };

  it('marks a Flash that is in a Destacado, with the count and the names', () => {
    const out = html(<HighlightMarks locale="en" highlights={[shown, hidden]} />);
    expect(out).toContain('AdminSwipe.highlights.mark:{&quot;count&quot;:2}');
    expect(out).toContain('Summer');
    expect(out).toContain('Trips');
  });

  it('offers Hide on a shown Destacado and Unhide on a hidden one, each with its confirm', () => {
    const out = html(<HighlightMarks locale="en" highlights={[shown, hidden]} />);
    expect(out).toMatch(
      /value="hide" data-confirm="AdminSwipe\.highlights\.confirmHide[^"]*Summer/,
    );
    expect(out).toMatch(
      /value="unhide" data-confirm="AdminSwipe\.highlights\.confirmUnhide[^"]*Trips/,
    );
    expect(out.match(/value="hide"/g)).toHaveLength(1);
    expect(out.match(/value="unhide"/g)).toHaveLength(1);
    expect(out).toContain('AdminSwipe.highlights.hiddenNow');
  });

  it('shows nothing for a Flash in no Destacado, or from an old API', () => {
    expect(html(<HighlightMarks locale="en" highlights={[]} />)).toBe('');
    expect(html(<HighlightMarks locale="en" highlights={undefined} />)).toBe('');
  });
});

const GIB = 1024 ** 3;
const usage = (gb: number, paused = false) => ({
  usedBytes: gb * GIB,
  maxBytes: 15 * GIB,
  paused,
});

describe('ArchiveBanner', () => {
  it('says normal use with a bar and the GB used of the maximum', () => {
    const out = html(<ArchiveBanner archive={usage(3)} />);
    expect(out).toContain('data-level="normal"');
    expect(out).toContain('role="note"');
    expect(out).toContain('value="20"');
    expect(out).toContain('{&quot;used&quot;:&quot;3&quot;,&quot;max&quot;:&quot;15&quot;}');
    expect(out).not.toContain('archive.near');
    expect(out).not.toContain('archive.paused');
  });

  it('warns when it is near the cap', () => {
    const out = html(<ArchiveBanner archive={usage(14)} />);
    expect(out).toContain('data-level="near"');
    expect(out).toContain('role="alert"');
    expect(out).toContain('AdminSwipe.archive.near');
    expect(out).not.toContain('archive.paused');
  });

  it('warns that saving is paused, whatever the bar says', () => {
    const out = html(<ArchiveBanner archive={usage(15, true)} />);
    expect(out).toContain('data-level="paused"');
    expect(out).toContain('role="alert"');
    expect(out).toContain('value="100"');
    expect(out).toContain('AdminSwipe.archive.paused');
  });

  it('shows nothing from an old API', () => {
    expect(html(<ArchiveBanner archive={undefined} />)).toBe('');
  });
});

describe('PhotoDecision', () => {
  const photo = { id: 'p1', status: 'HIDDEN' as const };
  it('offers publish and remove on a hidden photo', () => {
    const out = html(<PhotoDecision locale="en" photo={photo} />);
    expect(out).toContain('value="approve"');
    expect(out).toContain('value="reject"');
  });
  it('offers no publish where the API would refuse (deleted by its owner), but still removing', () => {
    const out = html(
      <PhotoDecision locale="en" photo={{ ...photo, deletedAt: '2026-12-01T00:00:00Z' }} />,
    );
    expect(out).not.toContain('value="approve"');
    expect(out).toContain('value="reject"');
  });
});

describe('CaseImages', () => {
  const photo = { id: 'p1', ref: 'ABC' };
  it('shows the verification photo of the owner beside the photo when there is one', () => {
    const out = html(<CaseImages locale="es" photo={photo} ownerId="u9" hasVerificationPhoto />);
    expect(out).toContain('src="/es/admin/swipe/img/photo/p1"');
    expect(out).toContain('src="/es/admin/swipe/img/verification/u9"');
  });
  it('shows only the photo when there is none (or an old API says nothing)', () => {
    for (const has of [false, undefined]) {
      const out = html(
        <CaseImages locale="es" photo={photo} ownerId="u9" hasVerificationPhoto={has} />,
      );
      expect(out).toContain('img/photo/p1');
      expect(out).not.toContain('verification/u9');
    }
  });
});

describe('CaseCopies', () => {
  const copies = [
    { id: 'c1', ref: 'REF1', status: 'LIVE' as const, owner: { id: 'u2', nickname: 'ana' } },
    { id: 'c2', ref: 'REF2', status: 'HIDDEN' as const, owner: { id: 'u3', nickname: null } },
  ];
  it('lists each copy with a link to its image and to its owner', () => {
    const out = html(<CaseCopies locale="en" copies={copies} />);
    expect(out).toContain('href="/en/admin/swipe/img/photo/c1"');
    expect(out).toContain('href="/admin/adult/users/u2"');
    expect(out).toContain('ana');
    expect(out).toContain('REF2');
    expect(out).toContain('AdminSwipe.copies.noNickname');
  });
  it('marks a copy its owner deleted, and does not link to one that has no file', () => {
    const out = html(
      <CaseCopies
        locale="en"
        copies={[
          { ...copies[0]!, deletedAt: '2026-12-01T00:00:00Z' },
          { ...copies[1]!, status: 'REJECTED' },
        ]}
      />,
    );
    expect(out).toContain('AdminSwipe.marks.deleted');
    expect(out).toContain('img/photo/c1');
    expect(out).not.toContain('img/photo/c2');
    expect(out).toContain('REF2');
  });
  it('shows nothing without copies or from an old API', () => {
    expect(html(<CaseCopies locale="en" copies={[]} />)).toBe('');
    expect(html(<CaseCopies locale="en" copies={undefined} />)).toBe('');
  });
});

describe('StickerMarks: what the team reads of a Flash', () => {
  const id = (n: number) => `${n}`.repeat(8) + '-1111-4111-8111-111111111111';
  const poll: AdminSticker = {
    id: id(1),
    type: 'POLL',
    prompt: 'Tea or coffee?',
    options: ['Tea', 'Coffee'],
  };
  const question: AdminSticker = { id: id(2), type: 'QUESTION', prompt: 'Ask me anything' };
  const slider: AdminSticker = { id: id(3), type: 'SLIDER', prompt: 'How much', emoji: '😍' };
  const mention = { id: id(4), type: 'MENTION', nickname: 'ben_x' } as const;

  it('a poll: the prompt and both options, in order', () => {
    const out = html(<StickerMarks stickers={[poll]} />);
    expect(out).toContain('AdminSwipe.stickers.poll');
    expect(out).toContain('Tea or coffee?');
    expect(out.indexOf('<li>Tea</li>')).toBeGreaterThan(-1);
    expect(out.indexOf('<li>Tea</li>')).toBeLessThan(out.indexOf('<li>Coffee</li>'));
  });

  it('a question: the prompt only', () => {
    const out = html(<StickerMarks stickers={[question]} />);
    expect(out).toContain('AdminSwipe.stickers.question');
    expect(out).toContain('Ask me anything');
  });

  it('a slider: the emoji and the prompt', () => {
    const out = html(<StickerMarks stickers={[slider]} />);
    expect(out).toContain('AdminSwipe.stickers.slider');
    expect(out).toContain('😍 How much');
  });

  it('a mention: the nickname, and a fixed line when the person has none', () => {
    expect(html(<StickerMarks stickers={[mention]} />)).toContain('ben_x');
    const none = html(<StickerMarks stickers={[{ ...mention, nickname: null }]} />);
    expect(none).toContain('AdminSwipe.stickers.mentionNoNickname');
    expect(none).not.toContain('null');
  });

  it('never prints an account id, an answer or a count', () => {
    const out = html(
      <StickerMarks
        stickers={[
          poll,
          { ...mention, userId: '99999999-9999-4999-8999-999999999999' } as never,
          { ...question, answers: [{ text: 'secret' }], tally: { count: 3 } } as never,
        ]}
      />,
    );
    expect(out).not.toContain('99999999');
    expect(out).not.toContain('secret');
    expect(out).not.toContain('tally');
    expect(out).not.toContain(id(4));
  });

  it('a place: the name and the kind; a label has no kind', () => {
    expect(
      html(<StickerMarks stickers={[]} place={{ name: 'Café Luna', kind: 'cafe' }} />),
    ).toContain('Café Luna (cafe)');
    const label = html(<StickerMarks stickers={[]} place={{ name: 'My corner', kind: null }} />);
    expect(label).toContain('My corner');
    expect(label).not.toContain('(');
  });

  it('a place that was cleared draws no line', () => {
    expect(html(<StickerMarks stickers={[poll]} place={null} />)).not.toContain(
      'AdminSwipe.stickers.place',
    );
  });

  it('the alt text', () => {
    expect(html(<StickerMarks stickers={[]} altText="A quiet street" />)).toContain(
      'A quiet street',
    );
  });

  it.each([
    ['undefined stickers (an old API)', undefined, undefined, undefined],
    ['an empty list, no place, no alt text', [], null, null],
  ])('draws nothing for %s', (_name, stickers, place, altText) => {
    expect(html(<StickerMarks stickers={stickers} place={place} altText={altText} />)).toBe('');
  });

  it('skips a kind it does not know and draws the rest', () => {
    const out = html(
      <StickerMarks stickers={[{ id: id(5), type: 'QUIZ', prompt: 'x' } as never, question]} />,
    );
    expect(out).toContain('Ask me anything');
    expect(out).not.toContain('QUIZ');
  });

  it('a held case has no mention even if one is sent', () => {
    const out = html(<StickerMarks stickers={[poll, mention]} mentions={false} />);
    expect(out).toContain('Tea or coffee?');
    expect(out).not.toContain('ben_x');
    expect(out).not.toContain('AdminSwipe.stickers.mention');
  });

  it('a held case with only a mention draws nothing', () => {
    expect(html(<StickerMarks stickers={[mention]} mentions={false} />)).toBe('');
  });
});
