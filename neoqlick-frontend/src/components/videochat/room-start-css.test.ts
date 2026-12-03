import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/components/videochat/VideochatRoom.module.css', 'utf8');

/** The stylesheet without its `@media` blocks: what applies at every width. */
function outsideMedia(source: string): string {
  let out = '';
  let depth = 0;
  let inMedia = false;
  for (const line of source.split('\n')) {
    if (!inMedia && line.startsWith('@media')) {
      inMedia = true;
      depth = 0;
    }
    if (!inMedia) out += `${line}\n`;
    else {
      depth += (line.match(/{/g) ?? []).length - (line.match(/}/g) ?? []).length;
      if (depth <= 0) inMedia = false;
    }
  }
  return out;
}

describe('the video chat room before the camera', () => {
  const always = outsideMedia(css);

  it('puts the notice after the start card at every width, not only on a wide screen', () => {
    expect(always).toMatch(
      /\.room\.roomStart\s*{[^}]*grid-template-areas:\s*'stage' 'notice' 'invite';/,
    );
    expect(always).toMatch(
      /\.roomStart \.notice,\s*\.roomStart \.noticeError\s*{[^}]*grid-area: notice/,
    );
    expect(always).toMatch(/\.roomStart \.stage\s*{[^}]*grid-area: stage/);
  });
});
