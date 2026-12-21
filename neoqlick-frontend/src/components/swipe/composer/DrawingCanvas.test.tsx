// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawingCanvas, type DrawingHandle } from './DrawingCanvas';
import type { Stroke } from '@/lib/flash-composer/strokes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = { op: string; mode: string };
let contexts: { calls: Call[]; owner: unknown }[] = [];
let frames: (() => void)[] = [];

function recorder(owner: unknown) {
  const record = { calls: [] as Call[], owner };
  contexts.push(record);
  const state = { globalCompositeOperation: 'source-over' };
  const note = (op: string) => () =>
    void record.calls.push({ op, mode: state.globalCompositeOperation });
  return new Proxy(state, {
    get: (target, key: string) => (key in target ? target[key as keyof typeof target] : note(key)),
    set: (target, key: string, value) => {
      (target as Record<string, unknown>)[key] = value;
      return true;
    },
  });
}

const line = (id: string, tool: Stroke['tool']): Stroke => ({
  id,
  tool,
  color: 'white',
  size: 'medium',
  points: [
    [0.1, 0.1],
    [0.5, 0.5],
  ],
});

let root: Root;
let container: HTMLElement;
const handle = createRef<DrawingHandle>();

beforeEach(() => {
  contexts = [];
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const cache = new WeakMap<object, unknown>();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: object) {
    if (!cache.has(this)) cache.set(this, recorder(this));
    return cache.get(this) as never;
  } as never);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () =>
  act(async () => {
    const run = frames.splice(0);
    for (const frame of run) frame();
  });
const render = (strokes: readonly Stroke[]) =>
  act(async () => root.render(<DrawingCanvas strokes={strokes} handle={handle} />));
const strokeCalls = () => contexts.flatMap((c) => c.calls).filter((c) => c.op === 'stroke').length;

describe('the drawing preview', () => {
  it('paints the kept strokes once, not again on each frame of a stroke in progress', async () => {
    const kept = [line('a', 'pen'), line('b', 'marker'), line('c', 'pen')];
    await render(kept);
    await flush();
    expect(strokeCalls()).toBe(3);
    for (let n = 0; n < 5; n += 1) {
      act(() => handle.current!.live(line('live', 'pen')));
      await flush();
    }
    // Three kept strokes once, and the live one on each of the five frames.
    expect(strokeCalls()).toBe(3 + 5);
  });

  it('paints them again when the strokes change', async () => {
    await render([line('a', 'pen')]);
    await flush();
    await render([line('a', 'pen'), line('b', 'pen')]);
    await flush();
    expect(strokeCalls()).toBe(1 + 2);
  });

  it('lays a live eraser over the bitmap of the kept strokes, with destination-out', async () => {
    await render([line('a', 'pen')]);
    await flush();
    const shown = contexts.find((c) => c.calls.some((call) => call.op === 'drawImage'))!;
    const before = shown.calls.length;
    act(() => handle.current!.live(line('live', 'eraser')));
    await flush();
    const after = shown.calls.slice(before);
    const draw = after.findIndex((c) => c.op === 'drawImage');
    const erase = after.findIndex((c) => c.op === 'stroke');
    expect(draw).toBeGreaterThanOrEqual(0);
    expect(erase).toBeGreaterThan(draw);
    expect(after[erase]!.mode).toBe('destination-out');
  });
});
