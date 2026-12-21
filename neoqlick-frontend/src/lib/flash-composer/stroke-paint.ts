import { colorValue } from './elements';
import { HIGHLIGHTER_ALPHA, OVERLAY_HEIGHT, OVERLAY_WIDTH } from './limits';
import { STROKE_WIDTH, type Stroke } from './strokes';

/** The part of a 2D context the strokes need, so painting is tested with a recording stand-in. */
export type PaintContext = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'beginPath'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
  | 'lineWidth'
  | 'lineCap'
  | 'lineJoin'
  | 'strokeStyle'
  | 'globalAlpha'
  | 'globalCompositeOperation'
>;

/**
 * Paints the strokes in the order they were drawn, in the coordinates of the 1080 by 1920 frame
 * (the caller scales the context for a smaller canvas). Each stroke is one path painted once, so a
 * stroke does not darken where it crosses itself. The highlighter is plain source-over at 40 %
 * (the server lays the overlay over the photo that way) with a square cap; the eraser takes away
 * what the strokes before it painted, and only that: the elements are drawn after the strokes.
 */
export function paintStrokes(context: PaintContext, strokes: readonly Stroke[]): void {
  for (const stroke of strokes) {
    const [first, ...rest] = stroke.points;
    if (!first) continue;
    context.save();
    context.lineWidth = STROKE_WIDTH[stroke.tool][stroke.size];
    context.lineJoin = 'round';
    context.lineCap = stroke.tool === 'highlighter' ? 'square' : 'round';
    if (stroke.tool === 'eraser') {
      context.globalCompositeOperation = 'destination-out';
      // Only the alpha of an erasing stroke matters; any token will do.
      context.strokeStyle = colorValue('ink');
      context.globalAlpha = 1;
    } else {
      context.globalCompositeOperation = 'source-over';
      context.strokeStyle = colorValue(stroke.color);
      context.globalAlpha = stroke.tool === 'highlighter' ? HIGHLIGHTER_ALPHA : 1;
    }
    context.beginPath();
    context.moveTo(first[0] * OVERLAY_WIDTH, first[1] * OVERLAY_HEIGHT);
    // One point alone is drawn as a line of no length, which a cap turns into a dot.
    if (rest.length === 0) context.lineTo(first[0] * OVERLAY_WIDTH, first[1] * OVERLAY_HEIGHT);
    for (const point of rest) context.lineTo(point[0] * OVERLAY_WIDTH, point[1] * OVERLAY_HEIGHT);
    context.stroke();
    context.restore();
  }
}
