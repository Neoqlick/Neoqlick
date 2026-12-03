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
    expect(always).toMatch(/\.roomStart \.noticeBox\s*{[^}]*grid-area: notice/);
    expect(always).toMatch(/\.roomStart \.stage\s*{[^}]*grid-area: stage/);
  });

  it('places ONE wrapper in the notice cell, so several notices stack instead of overlapping', () => {
    // A single notice class in the cell would put every notice and the retry buttons in the same cell.
    expect(always).not.toMatch(/\.roomStart \.notice(Error)?\s*[,{][^}]*grid-area/);
    expect(always).toMatch(/\.noticeBox\s*{[^}]*display: grid/);
  });

  it('wraps the notices in that box in the component', () => {
    const tsx = readFileSync('src/components/videochat/VideochatRoom.tsx', 'utf8');
    expect(tsx).toMatch(/<div className={styles\.noticeBox}>/);
  });
});

describe('the notice of a lost camera or microphone', () => {
  it('keeps a gap between its text and the Retry button, in the room and in the group call', () => {
    expect(css).toMatch(/\.noticeLost\s*{[^}]*display: flex;[^}]*gap: var\(--space-3\)/);
    for (const file of ['VideochatRoom', 'GroupCall']) {
      const tsx = readFileSync(`src/components/videochat/${file}.tsx`, 'utf8');
      expect(tsx).toMatch(/noticeError} \$\{\w+\.noticeLost}/);
    }
  });
});
