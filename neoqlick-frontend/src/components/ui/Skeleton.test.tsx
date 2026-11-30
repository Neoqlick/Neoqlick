import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { LoadingRegion, Skeleton } from './Skeleton';

type Messages = Record<string, Record<string, unknown>>;

const state = vi.hoisted(() => ({ messages: {} as Record<string, Record<string, unknown>> }));

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) => (key: string) => state.messages[namespace]![key],
}));

async function render(messages: Messages) {
  state.messages = messages;
  return renderToStaticMarkup(
    await LoadingRegion({ children: <Skeleton width="4rem" height="1rem" /> }),
  );
}

describe('LoadingRegion', () => {
  it('announces "Loading" once, politely, and hides the shapes from screen readers', async () => {
    const html = await render(en as Messages);
    expect(html.match(/<output/g)).toHaveLength(1);
    expect(html).toContain('>Loading</output>');
    expect(html).toContain('class="visually-hidden"');
    expect(html).toMatch(/<div aria-hidden="true"><span class="[^"]*"/);
  });

  it('speaks the language of the page', async () => {
    expect(await render(es as Messages)).toContain('>Cargando</output>');
  });
});

describe('Skeleton', () => {
  it('holds the size of what it stands for', () => {
    const html = renderToStaticMarkup(<Skeleton width="4rem" height="2rem" shape="pill" />);
    expect(html).toContain('width:4rem');
    expect(html).toContain('height:2rem');
  });
});
