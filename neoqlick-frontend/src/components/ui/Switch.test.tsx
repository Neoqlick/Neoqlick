import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Switch } from './Switch';

const render = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(element).replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1');

describe('Switch', () => {
  it('is a checkbox whose label is the whole 44 px square, named for assistive technology', () => {
    const html = render(
      <Switch name="push:MESSAGE" id="p" label="Messages: Push" defaultChecked />,
    );
    expect(html).toMatch(/<label class="toggle"><input[^>]*type="checkbox"[^>]*id="p"/);
    expect(html).toContain('<span class="visually-hidden">Messages: Push</span>');
    expect(html).toContain('checked=""');
    const css = readFileSync('src/components/ui/Switch.module.css', 'utf8');
    expect(css).toMatch(/\.toggle \{[^}]*min-width: 44px;[^}]*min-height: 44px;/);
  });

  it('shows why a disabled one is off, and describes it by that and by the longer note', () => {
    const html = render(
      <Switch id="c" label="x" caption="Required" describedBy="note" disabled defaultChecked />,
    );
    expect(html).toContain('<span id="c-reason" class="caption">Required</span>');
    expect(html).toContain('aria-describedby="c-reason note"');
    expect(html).toContain('disabled=""');
  });

  it('shows its label on a row that is all the target', () => {
    const html = render(<Switch row id="o" label="View once" />);
    expect(html).toMatch(/<label class="toggle row"><input/);
    expect(html).toContain('<span class="text">View once</span>');
    expect(html).not.toContain('visually-hidden');
  });

  it('has no caption element when it has no reason', () => {
    expect(render(<Switch id="c" label="x" />)).not.toContain('caption');
  });
});
