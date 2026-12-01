import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./actions', () => ({ photoAction: Object.assign(vi.fn(), { bind: () => vi.fn() }) }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormInput: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <button value={value}>{children}</button>
  ),
}));

import { CaseCopies, CaseImages, PhotoDecision, PhotoMarks } from './parts';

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

describe('PhotoDecision', () => {
  const photo = { id: 'p1', status: 'HIDDEN' as const };
  it('offers publish and remove on a hidden photo', () => {
    const out = html(<PhotoDecision locale="en" photo={photo} withReason={false} />);
    expect(out).toContain('value="approve"');
    expect(out).toContain('value="reject"');
  });
  it('offers no publish where the API would refuse (deleted by its owner), but still removing', () => {
    const out = html(
      <PhotoDecision
        locale="en"
        photo={{ ...photo, deletedAt: '2026-12-01T00:00:00Z' }}
        withReason={false}
      />,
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
