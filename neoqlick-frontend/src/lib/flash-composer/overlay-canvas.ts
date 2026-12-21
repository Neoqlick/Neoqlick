import {
  blockOf,
  facesOf,
  type Block,
  type FontRole,
  type FontSpec,
  type Measurer,
} from './blocks';
import { coveredPixels } from './coverage';
import type { FlashElement } from './elements';
import { FONT_WAIT_MS, OVERLAY_HEIGHT, OVERLAY_WIDTH } from './limits';
import type { OverlayEnv } from './overlay';
import { paintStrokes } from './stroke-paint';
import type { Stroke } from './strokes';

/** The CSS font stacks of the three brand fonts, as the page defines them (`tokens.css`). */
export type Families = Record<FontRole, string>;

const FALLBACK: Families = {
  display: 'sans-serif',
  body: 'sans-serif',
  mono: 'monospace',
};

/** Reads the stacks from an element: the same ones the stylesheet gives the preview. */
export function readFamilies(element: Element): Families {
  const style = getComputedStyle(element);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    display: read('--font-family-display', FALLBACK.display),
    body: read('--font-family-body', FALLBACK.body),
    mono: read('--font-family-mono', FALLBACK.mono),
  };
}

export const fontString = (font: FontSpec, families: Families): string =>
  `${font.weight} ${font.px}px ${families[font.role]}`;

function context2d(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  try {
    return document.createElement('canvas').getContext('2d');
  } catch {
    return null;
  }
}

/** Whether this browser can draw an overlay at all (a 2D canvas). */
export const canDrawOverlay = (): boolean => context2d() !== null;

/** A measurer that asks a canvas; null where there is none. */
export function createMeasurer(families: Families): Measurer | null {
  const context = context2d();
  if (!context) return null;
  return {
    width(text, font) {
      context.font = fontString(font, families);
      return context.measureText(text).width;
    },
    vertical(font) {
      context.font = fontString(font, families);
      const metrics = context.measureText('Mg');
      return {
        ascent: metrics.fontBoundingBoxAscent ?? metrics.actualBoundingBoxAscent ?? font.px * 0.95,
        descent:
          metrics.fontBoundingBoxDescent ?? metrics.actualBoundingBoxDescent ?? font.px * 0.25,
      };
    },
  };
}

/** A rough measurer for where there is no canvas (tests of the screens): it never draws. */
export const roughMeasurer: Measurer = {
  width: (text, font) => Array.from(text).length * font.px * 0.55,
  vertical: (font) => ({ ascent: font.px * 0.95, descent: font.px * 0.25 }),
};

/**
 * Asks for every face the elements draw, with the text it will draw, and waits for them (at most
 * `wait` ms). A face that does not load is left to the stack's fallback, in the preview and in the
 * overlay alike. Resolves true when all loaded.
 */
export async function loadFaces(
  elements: readonly FlashElement[],
  families: Families,
  measure: Measurer,
  wait = FONT_WAIT_MS,
): Promise<boolean> {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  if (!fonts?.load) return true;
  const asks = [...facesOf(elements, measure)].map(([key, sample]) => {
    const [role, weight] = key.split(':') as [FontRole, string];
    return fonts.load(`${weight} 64px ${families[role]}`, sample).then(() => true);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), wait);
  });
  try {
    return await Promise.race([Promise.all(asks).then(() => true), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + w, y, x + w, y + h, r);
  context.arcTo(x + w, y + h, x, y + h, r);
  context.arcTo(x, y + h, x, y, r);
  context.arcTo(x, y, x + w, y, r);
  context.closePath();
}

/** Where a line starts, measured from the box's centre, for the box's alignment. */
export function lineStart(block: Block, lineWidth: number): number {
  if (block.align === 'left') return -block.width / 2 + block.padX;
  if (block.align === 'right') return block.width / 2 - block.padX - lineWidth;
  return -lineWidth / 2;
}

function drawBlock(
  context: CanvasRenderingContext2D,
  block: Block,
  element: FlashElement,
  families: Families,
): void {
  context.save();
  context.translate(element.x * OVERLAY_WIDTH, element.y * OVERLAY_HEIGHT);
  context.rotate(element.rotation * Math.PI * 2);
  context.scale(element.scale, element.scale);
  if (block.background) {
    context.globalAlpha = block.background.alpha;
    context.fillStyle = block.background.color;
    roundRect(
      context,
      -block.width / 2,
      -block.height / 2,
      block.width,
      block.height,
      block.background.radius,
    );
    context.fill();
    context.globalAlpha = 1;
  }
  context.font = fontString(block.font, families);
  context.fillStyle = block.color;
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  block.lines.forEach((line, at) => {
    if (line.text === '') return;
    context.fillText(
      line.text,
      lineStart(block, line.width),
      -block.height / 2 + block.padY + at * block.lineHeight + block.baseline,
    );
  });
  context.restore();
}

/**
 * Draws the overlay on a transparent canvas whose width is `width` and height 16/9 of it: the
 * strokes first, then the elements in the order they were added. Returns false when the browser
 * gave no 2D context.
 */
export function drawOverlay(
  canvas: HTMLCanvasElement,
  elements: readonly FlashElement[],
  families: Families,
  measure: Measurer,
  strokes: readonly Stroke[] = [],
): boolean {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return false;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.scale(canvas.width / OVERLAY_WIDTH, canvas.height / OVERLAY_HEIGHT);
  paintStrokes(context, strokes);
  for (const element of elements) drawBlock(context, blockOf(element, measure), element, families);
  context.restore();
  return true;
}

/** The covered and total pixels of a drawn overlay, or null when the browser will not give them. */
export function readCoverage(canvas: HTMLCanvasElement): { covered: number; total: number } | null {
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    return { covered: coveredPixels(pixels.data), total: canvas.width * canvas.height };
  } catch {
    return null;
  }
}

export const makeCanvas = (width: number): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round((width * OVERLAY_HEIGHT) / OVERLAY_WIDTH);
  return canvas;
};

export const toPng = (canvas: HTMLCanvasElement): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));

/** How wide the device draws a string in the body font: for telling an emoji it cannot draw. */
export function emojiMeasure(families: Families): ((text: string) => number) | null {
  const context = context2d();
  if (!context) return null;
  context.font = `400 64px ${families.body}`;
  return (text) => context.measureText(text).width;
}

/** The browser's drawing for `renderOverlay` and the live meter. */
export function browserEnv(families: Families, measure: Measurer): OverlayEnv {
  return {
    load: (elements) => loadFaces(elements, families, measure),
    draw(elements, width, strokes = []) {
      const canvas = makeCanvas(width);
      if (!drawOverlay(canvas, elements, families, measure, strokes)) return null;
      const read = readCoverage(canvas);
      if (!read) return null;
      return { ...read, png: () => toPng(canvas) };
    },
  };
}
