'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { PhotoCropper } from '@/components/swipe/PhotoCropper';
import { cropOf, FLASH_CROP, maxZoomFor, type CropView } from '@/lib/photo-crop';
import type { Meter } from '@/lib/flash-composer/coverage';
import { actOnElement } from '@/lib/flash-composer/element-actions';
import {
  addBlock,
  bakedOf,
  isAsking,
  emojiPlace,
  newId,
  NEW_PLACE_PLACE,
  NEW_TEXT_PLACE,
  placeOf,
  type FlashElement,
  type TextElement,
  type TextStyle,
  type TimeStyle,
} from '@/lib/flash-composer/elements';
import { CSS_APPROXIMATION, FLASH_FILTERS, type FlashFilter } from '@/lib/flash-composer/filters';
import { MAX_ELEMENTS, MAX_TEXT_BOXES, METER_WIDTH } from '@/lib/flash-composer/limits';
import { liveMeter } from '@/lib/flash-composer/overlay';
import { browserEnv, roughMeasurer } from '@/lib/flash-composer/overlay-canvas';
import type { OverlayNote } from '@/lib/flash-composer/overlay-note';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';
import { drawFrame, workingWidth } from '@/lib/flash-composer/preview';
import type { Brush, Stroke } from '@/lib/flash-composer/strokes';
import type { KeyAction } from '@/lib/flash-composer/transform';
import { AdjustPanel } from './AdjustPanel';
import styles from './Composer.module.css';
import { DrawingCanvas, type DrawingHandle } from './DrawingCanvas';
import { DrawPanel } from './DrawPanel';
import { ElementsLayer } from './ElementsLayer';
import { MentionPicker } from './MentionPicker';
import { PlacePicker, type PlaceLookups } from './PlacePicker';
import { StickerLayer } from './StickerLayer';
import { StickerTray } from './StickerTray';
import { useStickerEditing, type EditorPanel } from './useStickerEditing';
import { TextLayer } from './TextLayer';
import { useDrawingTools } from './useDrawingTools';
import { useElementGestures } from './useElementGestures';
import type { ElementsApi } from './useElementHistory';
import { usePlacePosition } from './usePlacePosition';
import { useStrokeCapture, type Refusal } from './useStrokeCapture';
import type { PlaceChoice } from '@/lib/swipe-places';

/** How far a finger must travel sideways to change the filter. */
const SWIPE_PX = 48;
/** The live meter waits this long after the last change before it draws. */
const METER_DELAY_MS = 150;

type EditorStepProps = {
  photo: PreparedPhoto;
  view: CropView;
  onView: (view: CropView) => void;
  filter: FlashFilter;
  onFilter: (filter: FlashFilter) => void;
  readable: boolean;
  onRetake: () => void;
  onClose: () => void;
  onNext: () => void;
  /** Something the person must hear (a live region). */
  announce: (text: string) => void;
  /** The text, emoji, time and strokes on the frame, with their undo steps. */
  elements: ElementsApi;
  /** What the next stroke is made with: the last tool, colour and size used. */
  brush: Brush;
  onBrush: (brush: Brush) => void;
  /** The style the next text box starts with: the last one used. */
  textStyle: TextStyle;
  onTextStyle: (style: TextStyle) => void;
  /** Why Share could not draw the overlay, until an element changes. */
  note: OverlayNote | null;
  /** The composer's Escape asks this first: true when the editor used it to close a layer. */
  escapeRef: RefObject<(() => boolean) | null>;
  /** The people the author has a match with, by name, for a mention (null: could not be read). */
  listMatches: () => Promise<string[] | null>;
  /** The Location sticker's two lookups (Server Actions: the browser never calls the API). */
  places: PlaceLookups;
};

type Panel = EditorPanel;

/** The editor: the frame with its filter, text, emoji and time, Crop, the filter strip and Next. */
export function EditorStep({
  photo,
  view,
  onView,
  filter,
  onFilter,
  readable,
  onRetake,
  onClose,
  onNext,
  announce,
  elements: api,
  brush,
  onBrush,
  textStyle,
  onTextStyle,
  note,
  escapeRef,
  listMatches,
  places,
}: EditorStepProps) {
  const t = useTranslations('FlashComposer');
  const [cropping, setCropping] = useState(false);
  const [panel, setPanel] = useState<Panel>('none');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; text: string; style: TextStyle }>({
    id: null,
    text: '',
    style: textStyle,
  });
  const [meter, setMeter] = useState<Meter | null>(null);
  // The drawing tools: the font stacks of the page and a canvas to measure with. Without a 2D
  // canvas the text and sticker tools are off (the rest of the composer works).
  const { drawing, fontsVersion } = useDrawingTools();
  const focusAfter = useRef<{ id: string | null } | null>(null);
  const section = useRef<HTMLElement>(null);
  const textButton = useRef<HTMLButtonElement>(null);
  const drawButton = useRef<HTMLButtonElement>(null);
  const endText = useRef<(() => void) | null>(null);
  const endSticker = useRef<(() => void) | null>(null);
  const elements = api.elements;
  const strokes = api.strokes;
  const drawingHandle = useRef<DrawingHandle | null>(null);
  const maxZoom = maxZoomFor(photo.size, photo.size, FLASH_CROP);
  const crop = cropOf(view, photo.size, maxZoom, FLASH_CROP);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const strip = useRef<HTMLFieldSetElement>(null);
  const [filtered, setFiltered] = useState(true);
  const name = t(`filters.${filter}`);
  const measure = drawing.measure ?? roughMeasurer;
  const canDraw = drawing.measure !== null;

  // The meter: the overlay drawn at half size, a moment after the last change.
  useEffect(() => {
    const { families, measure: measurer } = drawing;
    if (!families || !measurer) return;
    const env = browserEnv(families, measurer);
    let stale = false;
    const timer = window.setTimeout(() => {
      void env.load(bakedOf(elements)).then(() => {
        if (!stale) setMeter(liveMeter(elements, env, METER_WIDTH, strokes));
      });
    }, METER_DELAY_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [elements, strokes, drawing, fontsVersion]);

  // Redraws the frame when the crop or the filter changes, at the size it is shown (at most 1080 wide).
  useEffect(() => {
    const element = canvas.current;
    const box = frame.current;
    if (!element || !box || cropping) return;
    const width = workingWidth(box.clientWidth || 360, window.devicePixelRatio || 1);
    element.width = width;
    element.height = Math.round((width * 16) / 9);
    setFiltered(drawFrame(element, photo.image, crop, filter, readable));
  }, [photo, crop.x, crop.y, crop.w, crop.h, filter, readable, cropping]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which end of the filter row has more filters: that end fades out (as the account tabs do).
  useEffect(() => {
    const row = strip.current;
    if (!row) return;
    const mark = () => {
      row.dataset.fadeStart = String(row.scrollLeft > 1);
      row.dataset.fadeEnd = String(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    mark();
    // A filter reached by keyboard is brought fully in, clear of the fade.
    const reveal = (event: FocusEvent) =>
      (event.target as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    row.addEventListener('scroll', mark, { passive: true });
    row.addEventListener('focusin', reveal);
    const sizes = new ResizeObserver(mark);
    sizes.observe(row);
    return () => {
      row.removeEventListener('scroll', mark);
      row.removeEventListener('focusin', reveal);
      sizes.disconnect();
    };
  }, [cropping, panel]);

  // The focus goes where the last action says: the new element, the next one, or the Text button.
  useEffect(() => {
    const wanted = focusAfter.current;
    if (!wanted || panel !== 'none') return;
    focusAfter.current = null;
    const target =
      wanted.id === null
        ? null
        : section.current?.querySelector<HTMLElement>(`[data-element-id="${wanted.id}"]`);
    (target ?? textButton.current)?.focus({ preventScroll: true });
  }, [panel, elements]);

  function change(next: FlashFilter) {
    onFilter(next);
    announce(t('editor.filterAnnounce', { filter: t(`filters.${next}`) }));
  }

  /** One filter along the strip (never past its ends), from an arrow key or a sideways swipe. */
  function step(by: 1 | -1) {
    const at = FLASH_FILTERS.indexOf(filter) + by;
    const next = FLASH_FILTERS[at];
    if (next) change(next);
  }
  const swipe = useRef<{ x: number; y: number } | null>(null);

  // ---- Text, emoji and time -----------------------------------------------------------------

  const over = meter?.over === true || (note !== null && note.edit === api.picture);
  const full = meter?.full === true;
  const limit = addBlock(elements, 'text');
  const addingStopped = full || !canDraw;
  const stickers = useStickerEditing({
    elements,
    commit: api.commit,
    setPanel,
    setSelectedId,
    wantFocus: (id) => {
      focusAfter.current = { id };
    },
    announce,
  });

  function openText(id: string | null) {
    const found = id ? elements.find((element) => element.id === id) : undefined;
    const existing = found?.kind === 'text' ? found : undefined;
    setEditing(
      existing
        ? {
            id: existing.id,
            text: existing.text,
            style: {
              font: existing.font,
              color: existing.color,
              background: existing.background,
              align: existing.align,
            },
          }
        : { id: null, text: '', style: textStyle },
    );
    setPanel('text');
  }

  function addText() {
    if (!canDraw) return;
    if (limit === 'textBoxes') return announce(t('editor.textLimit', { max: MAX_TEXT_BOXES }));
    if (limit === 'elements') return announce(t('editor.elementsLimit', { max: MAX_ELEMENTS }));
    if (full) return announce(t('editor.meterFull'));
    openText(null);
  }

  function finishText(result: { text: string; style: TextStyle }) {
    const { id } = editing;
    const text = result.text.trim() === '' ? '' : result.text;
    onTextStyle(result.style);
    setPanel('none');
    if (id === null) {
      if (text === '') {
        focusAfter.current = { id: null };
        return announce(t('editor.announce.nothingAdded'));
      }
      const added: TextElement = {
        id: newId(),
        kind: 'text',
        text,
        ...result.style,
        ...NEW_TEXT_PLACE,
        scale: 1,
        rotation: 0,
      };
      api.commit([...elements, added]);
      setSelectedId(added.id);
      focusAfter.current = { id: added.id };
      return announce(t('editor.announce.textAdded'));
    }
    if (text === '') {
      const act = actOnElement(elements, id, { kind: 'remove' });
      if (act.kind === 'removed') {
        api.commit(act.next);
        focusAfter.current = { id: act.focus };
      }
      return announce(t('editor.announce.deleted'));
    }
    api.commit(
      elements.map((element) =>
        element.id === id && element.kind === 'text'
          ? { ...element, text, ...result.style }
          : element,
      ),
    );
    focusAfter.current = { id };
    announce(t('editor.announce.textChanged'));
  }

  function addEmoji(glyph: string) {
    if (addBlock(elements, 'emoji') || full) return;
    const added: FlashElement = {
      id: newId(),
      kind: 'emoji',
      glyph,
      ...emojiPlace(elements),
      scale: 1,
      rotation: 0,
    };
    api.commit([...elements, added]);
    setPanel('none');
    setSelectedId(added.id);
    focusAfter.current = { id: added.id };
    announce(t('editor.announce.emojiAdded'));
  }

  function addTime(style: TimeStyle, text: string) {
    if (addBlock(elements, 'time') || full) return;
    const added: FlashElement = {
      id: newId(),
      kind: 'time',
      text,
      style,
      x: 0.5,
      y: 0.3,
      scale: 1,
      rotation: 0,
    };
    api.commit([...elements, added]);
    setPanel('none');
    setSelectedId(added.id);
    focusAfter.current = { id: added.id };
    announce(t('editor.announce.timeAdded'));
  }

  const position = usePlacePosition();
  const placeBlocked: 'room' | null = !placeOf(elements) && addingStopped ? 'room' : null;

  /** The tap on Location: the one place the position is asked, and the sheet opens at once. */
  function openPlace() {
    // A full picture still lets the place on it be replaced: it is one element for one.
    if (elements.length >= MAX_ELEMENTS && !placeOf(elements)) {
      return announce(t('editor.elementsLimit', { max: MAX_ELEMENTS }));
    }
    if (placeBlocked === 'room') return announce(t('stickers.noRoom'));
    position.ask();
    setPanel('place');
  }

  /** A place chosen: it replaces the one already on the photo, in the same spot. */
  function addPlace(choice: PlaceChoice, name: string) {
    const before = placeOf(elements);
    const added: FlashElement = {
      id: newId(),
      kind: 'place',
      choice,
      name,
      x: before?.x ?? NEW_PLACE_PLACE.x,
      y: before?.y ?? NEW_PLACE_PLACE.y,
      scale: before?.scale ?? 1,
      rotation: before?.rotation ?? 0,
    };
    api.commit([...elements.filter((element) => element.kind !== 'place'), added]);
    position.reset();
    setPanel('none');
    setSelectedId(added.id);
    focusAfter.current = { id: added.id };
    announce(t('editor.announce.placeAdded'));
  }

  /** A key or a button of the Adjust panel on one element. */
  function act(id: string, action: KeyAction, key: string | null) {
    const result = actOnElement(elements, id, action);
    if (result.kind === 'changed') {
      api.commit(result.next, key);
      if (action.kind === 'scale') {
        announce(t('editor.announce.scale', { percent: Math.round(result.element.scale * 100) }));
      } else if (action.kind === 'rotate') {
        announce(
          t('editor.announce.rotate', { degrees: Math.round(result.element.rotation * 360) }),
        );
      }
    } else if (result.kind === 'removed') {
      api.commit(result.next);
      setSelectedId(null);
      setPanel('none');
      focusAfter.current = { id: result.focus };
      announce(t('editor.announce.deleted'));
    } else if (result.kind === 'edit') {
      if (elements.find((element) => element.id === id)?.kind === 'text') openText(id);
      else stickers.edit(id);
    } else if (result.limit) {
      announce(t(`editor.announce.${result.limit}`));
    }
  }

  const gestures = useElementGestures({
    stage: frame,
    elements,
    onSelect: setSelectedId,
    onLive: api.live,
    onSettle: api.settle,
    onTrash: (id, before) => {
      // The move is undone first, so the deletion is one step and Undo puts it back where it was.
      api.live(before);
      const result = actOnElement(before, id, { kind: 'remove' });
      if (result.kind === 'removed') {
        api.commit(result.next);
        focusAfter.current = { id: result.focus };
      }
      setSelectedId(null);
      announce(t('editor.announce.deleted'));
    },
    onTap: (id) => {
      const tapped = elements.find((element) => element.id === id);
      if (tapped?.kind === 'text') openText(id);
      else if (tapped && isAsking(tapped)) stickers.edit(id);
    },
  });

  const drawingMode = panel === 'draw';
  const inkBlocked = full || over;
  const capture = useStrokeCapture({
    stage: frame,
    enabled: drawingMode,
    brush,
    strokes,
    inkBlocked,
    onLive: (stroke: Stroke | null) => drawingHandle.current?.live(stroke),
    onStroke: (stroke) => {
      api.addStroke(stroke);
      announce(t(stroke.tool === 'eraser' ? 'editor.announce.erased' : 'editor.announce.stroke'));
    },
    onRefuse: (why: Refusal) =>
      announce(t(why === 'full' ? 'editor.announce.noRoom' : 'editor.announce.strokesLimit')),
  });

  function undo() {
    if (!api.canUndo) return;
    api.undo();
    announce(t('editor.announce.undone'));
  }

  // Ctrl or Cmd with Z undoes one step, except while a text field has the keys.
  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z') {
        return;
      }
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) {
        return;
      }
      event.preventDefault();
      undoRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // The tray and the panel hand the focus back to the button that opened them.
  const returnTo = useRef<HTMLElement | null>(null);
  function openPanel(next: 'stickers' | 'adjust' | 'draw' | 'mention') {
    returnTo.current = document.activeElement as HTMLElement | null;
    setPanel(next);
  }
  function closePanel() {
    // Drawing mode swaps the dock, so the button that opened it is a new one by the time it closes.
    const fromDrawing = panel === 'draw';
    // The position lives only while the sheet does.
    if (panel === 'place') position.reset();
    setPanel('none');
    const back = returnTo.current;
    returnTo.current = null;
    window.setTimeout(
      () => (fromDrawing ? drawButton.current : back)?.focus({ preventScroll: true }),
      0,
    );
  }

  // The composer's Escape closes a layer or tray first; the text layer keeps what was typed.
  useEffect(() => {
    escapeRef.current = () => {
      if (panel === 'text') {
        endText.current?.();
        return true;
      }
      if (panel === 'sticker') {
        endSticker.current?.();
        return true;
      }
      if (
        panel === 'stickers' ||
        panel === 'adjust' ||
        panel === 'draw' ||
        panel === 'mention' ||
        panel === 'place'
      ) {
        closePanel();
        return true;
      }
      return false;
    };
    return () => {
      escapeRef.current = null;
    };
  });

  const selected = elements.find((element) => element.id === selectedId);
  // A layer or tray over the editor makes the rest inert; drawing mode keeps the frame live.
  const blocked =
    panel === 'text' ||
    panel === 'sticker' ||
    panel === 'mention' ||
    panel === 'place' ||
    panel === 'stickers' ||
    panel === 'adjust';
  const stageNote =
    note && note.edit === api.picture ? note.kind : over ? 'over' : full ? 'full' : null;
  const noteId = useId();

  // Reaching full or over is said aloud once, as the note appears (the visible note is for the eyes).
  const noteText = stageNote ? t(`editor.overlay.${stageNote}`) : null;
  const announceRef = useRef(announce);
  useEffect(() => {
    announceRef.current = announce;
  });
  useEffect(() => {
    if (noteText) announceRef.current(noteText);
  }, [noteText]);

  return (
    <section ref={section} className={styles.editor} aria-label={t('editor.region')}>
      <div className={styles.bar} inert={blocked || drawingMode}>
        <Button variant="ghost" onDark iconOnly onClick={onClose} aria-label={t('close')}>
          <span aria-hidden="true">×</span>
        </Button>
        <span className={styles.spacer} />
        <Button variant="secondary" size="sm" onDark onClick={onRetake}>
          {t('editor.retake')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onDark
          onClick={() => {
            if (cropping) announce(t('editor.cropChanged'));
            setCropping(!cropping);
          }}
        >
          {cropping ? t('editor.cropDone') : t('editor.crop')}
        </Button>
      </div>

      {cropping ? (
        <div className={styles.cropper} inert={blocked}>
          <PhotoCropper
            src={photo.url}
            shown={photo.size}
            maxZoom={maxZoom}
            view={view}
            onChange={onView}
            spec={FLASH_CROP}
            label={t('editor.cropArea')}
          />
        </div>
      ) : (
        <div
          ref={frame}
          className={styles.stage}
          inert={blocked}
          data-drawing={drawingMode ? 'true' : undefined}
          onContextMenu={drawingMode ? (event) => event.preventDefault() : undefined}
          onPointerDown={(event) => {
            if (drawingMode) {
              capture.handlers.down(event);
              return;
            }
            if (gestures.handlers.down(event)) {
              swipe.current = null;
              return;
            }
            setSelectedId(null);
            swipe.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerMove={(event) => {
            if (drawingMode) capture.handlers.move(event);
            else gestures.handlers.move(event);
          }}
          onLostPointerCapture={(event) => {
            if (drawingMode) capture.handlers.cancel(event);
          }}
          onPointerCancel={(event) => {
            if (drawingMode) {
              capture.handlers.cancel(event);
              return;
            }
            if (!gestures.handlers.cancel(event)) swipe.current = null;
          }}
          onPointerUp={(event) => {
            if (drawingMode) {
              capture.handlers.up(event);
              return;
            }
            if (gestures.handlers.up(event)) return;
            const from = swipe.current;
            swipe.current = null;
            if (!from) return;
            const dx = event.clientX - from.x;
            const dy = event.clientY - from.y;
            // A clear sideways stroke: left goes to the next filter, right to the one before.
            if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > 1.5 * Math.abs(dy)) {
              step(dx < 0 ? 1 : -1);
            }
          }}
        >
          {/* The keyboard's and the screen reader's way to the same change: arrows on a slider. */}
          <input
            type="range"
            inert={drawingMode}
            className={`visually-hidden ${styles.filterSlider}`}
            aria-label={t('editor.stage')}
            min={0}
            max={FLASH_FILTERS.length - 1}
            step={1}
            value={FLASH_FILTERS.indexOf(filter)}
            aria-valuetext={name}
            onChange={(event) => {
              const next = FLASH_FILTERS[Number(event.target.value)];
              if (next) change(next);
            }}
          />
          <canvas
            ref={canvas}
            className={styles.canvas}
            aria-hidden="true"
            style={!filtered ? { filter: CSS_APPROXIMATION[filter] } : undefined}
          />
          {canDraw && (strokes.length > 0 || drawingMode) ? (
            <DrawingCanvas strokes={strokes} handle={drawingHandle} />
          ) : null}
          <ElementsLayer
            inert={drawingMode}
            elements={elements}
            measure={measure}
            selectedId={selectedId}
            fontsVersion={fontsVersion}
            onSelect={setSelectedId}
            onKey={(id, action, key) => act(id, action, key)}
            trash={gestures.trash}
          />
          {bakedOf(elements).length > 0 || strokes.length > 0 ? (
            <div className={styles.meter} data-state={over ? 'over' : full ? 'full' : 'ok'}>
              <meter
                className="visually-hidden"
                aria-label={t('editor.meter')}
                aria-valuetext={t('editor.meterValue', { percent: meter?.percent ?? 0 })}
                min={0}
                max={100}
                value={Math.min(100, meter?.percent ?? 0)}
              />
              <span className={styles.meterTrack} aria-hidden="true">
                <span
                  className={styles.meterFill}
                  style={{ width: `${Math.min(100, meter?.percent ?? 0)}%` }}
                />
              </span>
            </div>
          ) : null}
          {stageNote ? (
            <output id={noteId} className={styles.stageNote} data-kind={stageNote}>
              {noteText}
            </output>
          ) : null}
        </div>
      )}

      <p className="visually-hidden">{t('editor.preview', { filter: name })}</p>
      {!readable || !filtered ? (
        <output className={styles.note} inert={blocked}>
          {t('editor.limited')}
        </output>
      ) : null}
      {!canDraw ? (
        <output className={styles.note} inert={blocked}>
          {t('editor.noCanvas')}
        </output>
      ) : null}

      {!cropping && drawingMode ? (
        <div className={styles.dock}>
          <DrawPanel
            brush={brush}
            onBrush={onBrush}
            canUndo={api.canUndo}
            onUndo={undo}
            onDone={closePanel}
          />
        </div>
      ) : null}

      {!cropping && !drawingMode ? (
        <div className={styles.dock} inert={blocked}>
          <fieldset ref={strip} className={styles.filters}>
            <legend className="visually-hidden">{t('editor.filters')}</legend>
            {FLASH_FILTERS.map((one) => (
              <FilterButton
                key={one}
                filter={one}
                label={t(`filters.${one}`)}
                active={filter === one}
                photo={photo}
                crop={crop}
                readable={readable}
                onPick={() => change(one)}
              />
            ))}
          </fieldset>
          <div className={styles.toolsBar}>
            <Button
              ref={textButton}
              variant="ghost"
              onDark
              iconOnly
              aria-label={t('editor.addText')}
              aria-disabled={addingStopped || limit !== null || undefined}
              onClick={addText}
            >
              <Icon name="text" />
            </Button>
            <Button
              variant="ghost"
              onDark
              iconOnly
              aria-label={t('editor.addSticker')}
              aria-disabled={(elements.length >= MAX_ELEMENTS && !placeOf(elements)) || undefined}
              onClick={() => {
                // The tray opens whenever one more element fits: a poll, a question, a slider and a
                // mention draw nothing into the overlay, so they do not need its room or a canvas.
                if (elements.length >= MAX_ELEMENTS) {
                  // Full, but with a place on the photo: the one thing that still fits is another
                  // place in its spot, so the button goes straight to Location.
                  if (placeOf(elements)) {
                    // No tray in between: Location's sheet gives the focus back to this button.
                    returnTo.current = document.activeElement as HTMLElement | null;
                    return openPlace();
                  }
                  return announce(t('editor.elementsLimit', { max: MAX_ELEMENTS }));
                }
                openPanel('stickers');
              }}
            >
              <Icon name="sticker" />
            </Button>
            <Button
              variant="ghost"
              onDark
              iconOnly
              aria-label={t('editor.adjust')}
              disabled={!selected}
              onClick={() => openPanel('adjust')}
            >
              <Icon name="adjust" />
            </Button>
            <Button
              ref={drawButton}
              variant="ghost"
              onDark
              iconOnly
              aria-label={t('editor.draw')}
              aria-disabled={!canDraw || undefined}
              onClick={() => {
                if (canDraw) openPanel('draw');
              }}
            >
              <Icon name="pen" />
            </Button>
            <Button
              variant="ghost"
              onDark
              iconOnly
              onClick={undo}
              disabled={!api.canUndo}
              aria-label={t('editor.undo')}
            >
              <Icon name="undo" />
            </Button>
            <span className={styles.spacer} />
            <Button
              size="sm"
              onDark
              onClick={() => {
                if (over) return announce(t('editor.overlay.over'));
                onNext();
              }}
              aria-disabled={over || undefined}
              aria-describedby={over && stageNote ? noteId : undefined}
            >
              {t('editor.next')}
            </Button>
          </div>
        </div>
      ) : null}

      {panel === 'stickers' ? (
        <StickerTray
          measure={drawing.emoji}
          onEmoji={addEmoji}
          onTime={addTime}
          onPlace={openPlace}
          onAsk={(kind) => {
            if (kind === 'mention') setPanel('mention');
            else stickers.begin(kind);
          }}
          askBlocked={{
            poll: addBlock(elements, 'poll') === 'asking' ? 'asking' : undefined,
            question: addBlock(elements, 'question') === 'asking' ? 'asking' : undefined,
            slider: addBlock(elements, 'slider') === 'asking' ? 'asking' : undefined,
            mention: addBlock(elements, 'mention') === 'mentions' ? 'mentions' : undefined,
          }}
          bakedStopped={addingStopped}
          placeBlocked={placeBlocked}
          onClose={closePanel}
        />
      ) : null}
      {panel === 'adjust' && selected ? (
        <AdjustPanel
          canEdit={selected.kind === 'text' || isAsking(selected)}
          onAction={(action) => act(selected.id, action, null)}
          onClose={closePanel}
        />
      ) : null}
      {panel === 'mention' ? (
        <MentionPicker
          load={listMatches}
          taken={elements.flatMap((element) =>
            element.kind === 'mention' ? [element.nickname] : [],
          )}
          onPick={stickers.addMention}
          onClose={closePanel}
        />
      ) : null}
      {panel === 'place' ? (
        <PlacePicker
          position={position.state}
          lookups={places}
          onPick={(item, issuedAt) =>
            addPlace({ kind: 'token', token: item.token, issuedAt }, item.name)
          }
          onLabel={(text) => addPlace({ kind: 'label', text }, text)}
          onClose={closePanel}
        />
      ) : null}
      {panel === 'sticker' && stickers.editing ? (
        <StickerLayer
          initial={stickers.editing.draft}
          onDone={stickers.finish}
          onCancel={stickers.cancel}
          registerEscape={(end) => {
            endSticker.current = end;
          }}
        />
      ) : null}
      {panel === 'text' ? (
        <TextLayer
          initial={{ text: editing.text, style: editing.style }}
          onDone={finishText}
          registerEscape={(end) => {
            endText.current = end;
          }}
        />
      ) : null}
    </section>
  );
}

/** One filter of the strip, with a small thumbnail drawn once (a name only where pixels can't be read). */
function FilterButton({
  filter,
  label,
  active,
  photo,
  crop,
  readable,
  onPick,
}: {
  filter: FlashFilter;
  label: string;
  active: boolean;
  photo: PreparedPhoto;
  crop: { x: number; y: number; w: number; h: number };
  readable: boolean;
  onPick: () => void;
}) {
  const thumb = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = thumb.current;
    if (!element || !readable) return;
    element.width = 54;
    element.height = 96;
    drawFrame(element, photo.image, crop, filter, true);
  }, [photo, crop.x, crop.y, crop.w, crop.h, filter, readable]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Chip onDark pressed={active} onClick={onPick}>
      {readable ? <canvas ref={thumb} className={styles.thumb} aria-hidden="true" /> : null}
      <span>{label}</span>
    </Chip>
  );
}
