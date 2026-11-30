import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OnlineNow } from './OnlineNow';

describe('OnlineNow', () => {
  it('shows the count when somebody is online', () => {
    expect(renderToStaticMarkup(<OnlineNow count={3} label="3 people online now" />)).toContain(
      '3 people online now',
    );
  });

  it('shows nothing for zero, or when the count is unknown', () => {
    expect(renderToStaticMarkup(<OnlineNow count={0} label="Nobody online" />)).toBe('');
    expect(renderToStaticMarkup(<OnlineNow count={null} label="Nobody online" />)).toBe('');
  });
});
