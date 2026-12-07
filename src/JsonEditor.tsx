import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { Decoration, EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { bracketMatching, foldEffect, foldedRanges, foldGutter, unfoldAll } from '@codemirror/language';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { closeSearchPanel, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { editorTheme } from './editor-theme';
import { sourceOffsetToEncodedOffset } from './lib/text-position';
import { editorLanguage, formatPresentation } from './lib/editor-language';
import { readingWhitespace } from './lib/reading-whitespace';
import { readingCharacters, type ReadingCharacter } from './lib/reading-characters';
import type { ColorTheme, DocumentModel, ReadingDirection, ReadingSlot } from './types';
import type { BookSearchMatch } from './lib/book-search';

export interface EditorAnchor { chunkIndex: number; delta: number }
export interface NavigationTarget {
  key: number;
  chunkIndex: number;
  mode: 'read' | 'anchor';
  delta?: number;
  /** Original UTF-16 position; maps to a visual row in any display format. */
  sourceOffset?: number;
  alignTop?: boolean;
  /** Keep an exact in-slot bookmark against the top when changing display modes. */
  restoreTop?: boolean;
  readingDirection?: ReadingDirection;
}
export interface JsonEditorHandle {
  focus: () => void;
  find: () => void;
  closeFind: () => void;
  park: () => boolean;
  resume: () => void;
  anchor: () => EditorAnchor | null;
  moveReading: (direction: ReadingDirection) => ReadingMoveResult;
  cancelReadingSteps: () => void;
  startEditing: () => void;
  stopEditing: () => void;
  undo: () => void;
  redo: () => void;
  restoreOriginal: () => void;
}
export interface EditorStatus { editing: boolean; modified: boolean; canUndo: boolean; canRedo: boolean }
interface Props {
  documentKey: string;
  model: DocumentModel;
  fontSize: number;
  colorTheme: ColorTheme;
  target: NavigationTarget;
  searchMatch?: BookSearchMatch | null;
  onFind?: () => void;
  onPosition: (line: number, sourceOffset: number | null, column?: number) => void;
  onBoundary: (direction: ReadingDirection) => void;
  onReadingWindow: (chunkIndex: number, direction: ReadingDirection) => void;
  /** Returns true when a confirmed boundary press opens the next chapter. */
  onReadingEnd: (direction: ReadingDirection, confirmed: boolean) => boolean;
  onEditorStatus: (status: EditorStatus) => void;
}

interface Draft {
  original: string;
  state: EditorState;
  scrollTop: number;
}

type ReadingMoveResult = 'moved' | 'end' | 'busy';

interface AnchorScrollOptions {
  /** Distance to keep between the target and the viewport's top edge. */
  delta?: number;
  selection?: number;
  /** Glyph alignment handles soft wraps; block alignment restores scroll anchors. */
  alignment?: 'glyph' | 'block';
  rememberReadingAnchor?: boolean;
}

const READING_TOP_INSET = 5;

function readingSearchHighlight(model: DocumentModel, match?: BookSearchMatch | null) {
  const ranges = match ? model.slots.flatMap(slot => {
    const from = Math.max(match.from, slot.sourceStart);
    const to = Math.min(match.to, slot.sourceEnd);
    if (from >= to) return [];
    const literal = model.text.slice(slot.from, slot.to);
    const start = slot.from + sourceOffsetToEncodedOffset(literal, from - slot.sourceStart, slot.encoding);
    const end = slot.from + sourceOffsetToEncodedOffset(literal, to - slot.sourceStart, slot.encoding);
    return start < end ? [Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected cm-reading-search-match' }).range(start, end)] : [];
  }) : [];
  return EditorView.decorations.of(Decoration.set(ranges, true));
}

/** Adjacent response windows must stay inside the active chapter. */
function adjacentWindowChunk(model: DocumentModel, direction: ReadingDirection): number | null {
  const index = direction > 0 ? model.windowEnd : model.windowStart - 1;
  return index >= (model.rangeStart ?? 0) && index < (model.rangeEnd ?? model.totalChunks) ? index : null;
}

export const JsonEditor = forwardRef<JsonEditorHandle, Props>(function JsonEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const current = useRef(props);
  const compartment = useRef(new Compartment());
  const searchHighlight = useRef(new Compartment());
  const suppressUntil = useRef(0);
  const parked = useRef(false);
  const parkingReturn = useRef<{
    model: DocumentModel;
    position: number;
    delta: number;
    selection: number;
    folds: { from: number; to: number }[];
  } | null>(null);
  const parkingZone = useRef<{ startLine: number; endLine: number } | null>(null);
  const latestModel = useRef<DocumentModel | null>(null);
  const frame = useRef(0);
  const navigationFrame = useRef(0);
  const afterMeasureFrame = useRef(0);
  const boundaryTimer = useRef(0);
  const movement = useRef(0);
  const navigationPending = useRef(false);
  const queuedReadingSteps = useRef<ReadingDirection[]>([]);
  const readingQueueFrame = useRef(0);
  const parkingMeasureKey = useRef({});
  const gutterMeasureKey = useRef({});
  const readingAlignment = useRef<{ model: DocumentModel; position: number; scrollTop: number } | null>(null);
  const chapterEndPrompt = useRef<{ model: DocumentModel; scrollTop: number } | null>(null);
  const characterCache = useRef<{ model: DocumentModel; slots: Map<ReadingSlot, ReadingCharacter[]> } | null>(null);
  const editing = useRef(false);
  const documentKey = useRef(props.documentKey);
  // Drafts belong to this open workspace only. Imported book text and its
  // character offsets never change when the generated document is edited.
  const drafts = useRef(new Map<string, Draft>());
  const readingReturn = useRef<{ state: EditorState; position: number; delta: number; alignedPosition?: number } | null>(null);
  const lastStatus = useRef<EditorStatus | null>(null);
  current.current = props;

  const reportEditorStatus = () => {
    const editor = view.current;
    const saved = drafts.current.get(documentKey.current);
    const draft = editing.current ? editor?.state : saved && saved.original === latestModel.current?.text ? saved.state : undefined;
    const status: EditorStatus = {
      editing: editing.current,
      modified: !!draft && draft.doc.toString() !== latestModel.current?.text,
      canUndo: !!draft && undoDepth(draft) > 0,
      canRedo: !!draft && redoDepth(draft) > 0,
    };
    const previous = lastStatus.current;
    if (previous && Object.keys(status).every(key => status[key as keyof EditorStatus] === previous[key as keyof EditorStatus])) return;
    lastStatus.current = status;
    current.current.onEditorStatus(status);
  };

  const saveDraft = () => {
    const editor = view.current;
    if (editor && editing.current && latestModel.current) drafts.current.set(documentKey.current, {
      original: latestModel.current.text,
      state: editor.state,
      scrollTop: editor.scrollDOM.scrollTop,
    });
  };

  const charactersIn = (model: DocumentModel, slot: ReadingSlot) => {
    if (characterCache.current?.model !== model) characterCache.current = { model, slots: new Map() };
    const cache = characterCache.current.slots;
    let characters = cache.get(slot);
    if (!characters) {
      characters = readingCharacters(model.text.slice(slot.from, slot.to), slot.from, slot.sourceStart, slot.encoding);
      cache.set(slot, characters);
    }
    return characters;
  };

  // CodeMirror block heights start at the first text line, whereas scrollTop
  // includes the document's top padding. Keep these coordinate systems separate.
  const viewport = (editor: EditorView) => {
    const padding = editor.documentPadding.top;
    const top = editor.scrollDOM.scrollTop - padding;
    const height = editor.scrollDOM.clientHeight;
    return { top, height, bottom: top + height, padding };
  };

  const validView = (editor: EditorView, token: number) =>
    view.current === editor && movement.current === token && latestModel.current === current.current.model;

  const syncDatasetGutter = (editor: EditorView) => {
    if (current.current.model.format !== 'dataset') return;
    const model = current.current.model;
    editor.requestMeasure({
      key: gutterMeasureKey.current,
      read: () => {
        if (view.current !== editor || latestModel.current !== model || current.current.model !== model) return null;
        const column = host.current?.closest<HTMLElement>('.editor-column');
        const gutters = editor.dom.querySelector<HTMLElement>('.cm-gutters');
        return column && gutters ? { column, width: `${gutters.getBoundingClientRect().width / editor.scaleX}px` } : null;
      },
      write: result => {
        if (!result || view.current !== editor || latestModel.current !== model || current.current.model !== model) return;
        if (result.column.style.getPropertyValue('--dataset-gutter') !== result.width) result.column.style.setProperty('--dataset-gutter', result.width);
      },
    });
  };

  const clearReadingQueue = () => {
    queuedReadingSteps.current = [];
    cancelAnimationFrame(readingQueueFrame.current);
    readingQueueFrame.current = 0;
  };

  const beginMovement = () => {
    chapterEndPrompt.current = null;
    readingAlignment.current = null;
    movement.current++;
    cancelAnimationFrame(navigationFrame.current);
    cancelAnimationFrame(afterMeasureFrame.current);
    cancelAnimationFrame(readingQueueFrame.current);
    readingQueueFrame.current = 0;
    window.clearTimeout(boundaryTimer.current);
    boundaryTimer.current = 0;
    return movement.current;
  };

  const scheduleReport = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      report();
    });
  };

  const handleScroll = () => {
    const prompt = chapterEndPrompt.current;
    if (prompt && view.current && Math.abs(view.current.scrollDOM.scrollTop - prompt.scrollTop) > 1) chapterEndPrompt.current = null;
    scheduleReport();
  };

  const cancelReadingSteps = () => {
    chapterEndPrompt.current = null;
    clearReadingQueue();
  };

  const scheduleQueuedReading = () => {
    if (!queuedReadingSteps.current.length || readingQueueFrame.current || navigationPending.current) return;
    readingQueueFrame.current = requestAnimationFrame(() => {
      readingQueueFrame.current = 0;
      if (!queuedReadingSteps.current.length || navigationPending.current) return;
      if (parked.current || latestModel.current !== current.current.model) { clearReadingQueue(); return; }
      const direction = queuedReadingSteps.current.shift()!;
      const result = advanceReading(direction);
      // Reaching an edge must not discard a later press in the other direction.
      if (result === 'end') scheduleQueuedReading();
      // The next movement's measure completion schedules the next queued step.
    });
  };

  const isSlotVisible = (editor: EditorView, from: number, to: number) =>
    editor.visibleRanges.some(range => from < range.to && to > range.from);

  const slotBounds = (editor: EditorView, slot: ReadingSlot) => ({
    top: editor.lineBlockAt(slot.from).top,
    bottom: editor.lineBlockAt(Math.max(slot.from, slot.to - 1)).bottom,
  });

  const getAnchor = (): EditorAnchor | null => {
    if (editing.current) return null;
    const editor = view.current;
    const model = latestModel.current;
    if (!editor || !model?.slots.length || model !== current.current.model) return null;
    const { top } = viewport(editor);
    const topLine = editor.state.doc.lineAt(editor.lineBlockAtHeight(Math.max(0, top)).from).number;
    const slots = model.slots;
    const slot = [...slots].reverse().find(item => item.line <= topLine) ?? slots[0];
    const block = editor.lineBlockAt(editor.state.doc.line(Math.min(slot.line, editor.state.doc.lines)).from);
    return { chunkIndex: slot.chunkIndex, delta: block.top - top };
  };

  // Re-check parking after CodeMirror has measured wrapped/offscreen lines. A
  // resize, font change, or scroll can invalidate an earlier pixel estimate.
  const maintainParking = () => {
    const editor = view.current;
    const model = latestModel.current;
    const token = movement.current;
    if (!editor || !model || !parked.current || model !== current.current.model) return;
    editor.requestMeasure({
      key: parkingMeasureKey.current,
      read: () => {
        if (!validView(editor, token) || !parked.current) return null;
        const { top, bottom, height, padding } = viewport(editor);
        const margin = Math.max(32, editor.defaultLineHeight);
        const zones = model.parkingZones.map(zone => {
          const start = editor.lineBlockAt(editor.state.doc.line(zone.startLine).from).top;
          const end = editor.lineBlockAt(editor.state.doc.line(zone.endLine).from).bottom;
          return { ...zone, start, end, minTop: start + margin, maxTop: end - height - margin };
        }).filter(zone => zone.maxTop >= zone.minTop);
        if (!zones.length) return null;
        const previous = parkingZone.current;
        const selected = zones.find(zone => previous?.startLine === zone.startLine && previous.endLine === zone.endLine)
          ?? zones.sort((a, b) => Math.abs((a.start + a.end) / 2 - top - height / 2) - Math.abs((b.start + b.end) / 2 - top - height / 2))[0];
        const storyVisible = model.slots.some(slot => {
          if (!isSlotVisible(editor, slot.from, slot.to)) return false;
          const block = slotBounds(editor, slot);
          return block.bottom > top && block.top < bottom;
        });
        const inside = top >= selected.minTop && top <= selected.maxTop && !storyVisible;
        const targetTop = inside ? top : (selected.minTop + selected.maxTop) / 2;
        const center = editor.lineBlockAtHeight(Math.max(0, targetTop + height / 2));
        // The cursor is moved in a later frame, never during the measure write.
        const position = Math.max(editor.state.doc.line(selected.startLine).from,
          Math.min(editor.state.doc.line(selected.endLine).to, center.from));
        return { selected, scrollTop: targetTop + padding, position };
      },
      write: result => {
        if (!result || !validView(editor, token) || !parked.current) return;
        parkingZone.current = { startLine: result.selected.startLine, endLine: result.selected.endLine };
        const moved = Math.abs(editor.scrollDOM.scrollTop - result.scrollTop) > 1;
        if (moved) editor.scrollDOM.scrollTop = result.scrollTop;
        if (moved || editor.state.selection.main.head !== result.position) {
          cancelAnimationFrame(afterMeasureFrame.current);
          afterMeasureFrame.current = requestAnimationFrame(() => {
            if (!validView(editor, token) || !parked.current) return;
            if (editor.state.selection.main.head !== result.position) {
              editor.dispatch({ selection: { anchor: result.position } });
            }
            scheduleReport();
          });
        }
      },
    });
  };

  const report = () => {
    // A draft can have arbitrary syntax, deleted chapters, or no text at all.
    // It must never load a reading window or update the original book bookmark.
    if (editing.current) return;
    const editor = view.current;
    if (!editor || latestModel.current !== current.current.model) return;
    const { model, onPosition, onBoundary } = current.current;
    const scroll = editor.scrollDOM;
    const { top, bottom } = viewport(editor);
    const lastSlot = model.slots.at(-1);
    const passedLastReadingSlot = !lastSlot || slotBounds(editor, lastSlot).bottom <= top;
    const topLine = editor.state.doc.lineAt(editor.lineBlockAtHeight(Math.max(0, top)).from).number;
    let visibleOffset: number | null = null;
    if (!parked.current && !navigationPending.current) {
      for (const slot of model.slots) {
        // Folded text shares a visible block with its placeholder, but must not
        // count as a visible reading paragraph or advance the saved position.
        if (!isSlotVisible(editor, slot.from, slot.to)) continue;
        const block = slotBounds(editor, slot);
        if (block.bottom >= top + 6 && block.top < bottom - 10) {
          // Read the first visible source character rather than the logical
          // slot's beginning. This also handles soft wraps and inline br
          // widgets whose second visual row is exactly against the top edge.
          const screenTop = editor.scrollDOM.getBoundingClientRect().top + editor.scrollDOM.clientTop;
          const screenBottom = screenTop + editor.scrollDOM.clientHeight * editor.scaleY;
          for (const character of charactersIn(model, slot)) {
            const coordinates = editor.coordsForChar(character.position);
            if (coordinates && coordinates.bottom > screenTop + 6 * editor.scaleY && coordinates.top < screenBottom - 10 * editor.scaleY) {
              visibleOffset = character.sourceOffset;
              break;
            }
          }
          if (visibleOffset !== null) break;
        }
      }
      // Passing the final visible paragraph completes this section, even when
      // its last visual row starts before the final character of the source.
      if (visibleOffset === null && lastSlot && passedLastReadingSlot
        && model.windowEnd === (model.rangeEnd ?? model.totalChunks)) {
        let folded = false;
        foldedRanges(editor.state).between(lastSlot.from, lastSlot.to, () => { folded = true; });
        if (!folded) visibleOffset = lastSlot.sourceEnd;
      }
      const endPrompt = chapterEndPrompt.current;
      if (lastSlot && endPrompt?.model === model && Math.abs(scroll.scrollTop - endPrompt.scrollTop) <= 1) {
        visibleOffset = lastSlot.sourceEnd;
      }
    }
    onPosition(topLine, visibleOffset);
    if (parked.current) { maintainParking(); return; }
    if (navigationPending.current) return;
    if (scroll.scrollHeight <= scroll.clientHeight + 8) return;
    // Chapter-scoped documents may only load another window within that chapter.
    const forward = passedLastReadingSlot && scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - 650
      && model.windowEnd < (model.rangeEnd ?? model.totalChunks);
    const firstSlot = model.slots[0];
    const beforeFirstReadingSlot = !firstSlot || editor.lineBlockAt(firstSlot.from).top > top + READING_TOP_INSET;
    const backward = beforeFirstReadingSlot && scroll.scrollTop < 180 && model.windowStart > (model.rangeStart ?? 0);
    const remaining = suppressUntil.current - performance.now();
    if (remaining > 0) {
      // A fast scrollbar drag may already be at the end when the cooldown
      // expires, producing no further scroll event. Retry once after it ends.
      if ((forward || backward) && !boundaryTimer.current) {
        boundaryTimer.current = window.setTimeout(() => {
          boundaryTimer.current = 0;
          scheduleReport();
        }, remaining + 20);
      }
      return;
    }
    if (!model.slots.length) return;
    if (forward) {
      suppressUntil.current = performance.now() + 650;
      onBoundary(1);
    } else if (backward) {
      suppressUntil.current = performance.now() + 650;
      onBoundary(-1);
    }
  };

  const scrollToAnchor = (editor: EditorView, position: number, token: number, options: AnchorScrollOptions = {}) => {
    const { delta = 0, selection = position, alignment = 'block', rememberReadingAnchor = false } = options;
    const alignGlyph = alignment === 'glyph';
    navigationPending.current = true;
    editor.dispatch({
      selection: { anchor: Math.min(selection, editor.state.doc.length) },
      effects: EditorView.scrollIntoView(position, { y: 'start', yMargin: delta }),
    });
    const align = (attempt: number, stableFrames = 0) => {
      navigationFrame.current = requestAnimationFrame(() => {
        if (!validView(editor, token) || parked.current) return;
        // These APIs flush CodeMirror's pending height measurements first.
        // Do not scroll in requestMeasure.write: CodeMirror applies its own
        // scroll-anchor compensation afterwards, which can hide a PDF's first
        // visual row when inline newline widgets change the measured height.
        const glyph = alignGlyph ? editor.coordsForChar(position) : null;
        const coordinates = alignGlyph ? glyph ?? editor.coordsAtPos(position, 1) : null;
        const blockTop = coordinates ? null : editor.lineBlockAt(position).top + editor.documentPadding.top;
        const previousTop = editor.scrollDOM.scrollTop;
        const visibleTop = editor.scrollDOM.getBoundingClientRect().top + editor.scrollDOM.clientTop * editor.scaleY;
        const targetTop = coordinates
          ? previousTop + (coordinates.top - visibleTop) / editor.scaleY - delta - READING_TOP_INSET
          : blockTop! - delta;
        const scrollTop = Math.max(0, Math.min(targetTop, editor.scrollDOM.scrollHeight - editor.scrollDOM.clientHeight));
        const measured = !alignGlyph || !!glyph;
        const stable = measured && Math.abs(scrollTop - previousTop) <= 0.75;
        const nextStableFrames = stable ? stableFrames + 1 : 0;
        editor.scrollDOM.scrollTop = scrollTop;
        // Confirm across two frames before consuming another queued press.
        // The limit prevents a continuously resizing view from trapping input.
        if (attempt < 11 && nextStableFrames < 2) {
          align(attempt + 1, nextStableFrames);
          return;
        }
        if (rememberReadingAnchor && latestModel.current) {
          readingAlignment.current = { model: latestModel.current, position, scrollTop: editor.scrollDOM.scrollTop };
        }
        navigationPending.current = false;
        cancelAnimationFrame(afterMeasureFrame.current);
        afterMeasureFrame.current = requestAnimationFrame(() => {
          if (validView(editor, token) && !parked.current) {
            scheduleReport();
            scheduleQueuedReading();
          }
        });
      });
    };
    align(0);
  };

  const finishReadingBoundary = (editor: EditorView, model: DocumentModel, direction: ReadingDirection): ReadingMoveResult => {
    const prompt = chapterEndPrompt.current;
    const confirmed = direction > 0 && prompt?.model === model
      && Math.abs(editor.scrollDOM.scrollTop - prompt.scrollTop) <= 1;
    chapterEndPrompt.current = direction > 0 ? { model, scrollTop: editor.scrollDOM.scrollTop } : null;
    if (direction > 0 && !confirmed) {
      // Only a new press after the notice may confirm. Keep queued upward
      // navigation, but don't let an earlier burst of Z presses cross chapters.
      queuedReadingSteps.current = queuedReadingSteps.current.filter(step => step < 0);
    }
    if (current.current.onReadingEnd(direction, confirmed)) {
      cancelReadingSteps();
      navigationPending.current = true;
      return 'moved';
    }
    return 'end';
  };

  const advanceReading = (direction: ReadingDirection): ReadingMoveResult => {
    const editor = view.current;
    const model = latestModel.current;
    if (!editor || !model || model !== current.current.model || parked.current || navigationPending.current) return 'busy';
    if (!model.slots.length) return finishReadingBoundary(editor, model, direction);
    // Reading navigation reveals folded content instead of silently skipping it.
    if (foldedRanges(editor.state).size) { readingAlignment.current = null; unfoldAll(editor); }
    const screenTop = editor.scrollDOM.getBoundingClientRect().top + editor.scrollDOM.clientTop * editor.scaleY;
    const alignment = readingAlignment.current;
    const alignedGlyph = alignment?.model === model && Math.abs(editor.scrollDOM.scrollTop - alignment.scrollTop) <= 1
      ? editor.coordsForChar(alignment.position) : null;
    const alignedSlot = alignment && alignedGlyph && Math.abs(alignedGlyph.top - screenTop - READING_TOP_INSET * editor.scaleY) <= 2 * editor.scaleY
      ? model.slots.find(slot => alignment.position >= slot.from && alignment.position < slot.to) : undefined;
    let position: number | undefined;
    const slots = direction > 0 ? model.slots : [...model.slots].reverse();
    for (const slot of slots) {
      if (alignedSlot) {
        // One key press advances one source slot, never a soft-wrapped row
        // inside the value that is already aligned at the top.
        if ((slot.chunkIndex - alignedSlot.chunkIndex) * direction <= 0) continue;
      } else {
        const block = slotBounds(editor, slot);
        // After a manual scroll, include a partially visible value so its
        // first line is restored before subsequent presses advance onward.
        const top = viewport(editor).top;
        if (direction > 0 ? block.bottom <= top : block.top > top + READING_TOP_INSET) continue;
      }
      const firstCharacter = charactersIn(model, slot)[0];
      if (!firstCharacter) continue;
      position = firstCharacter.position;
      break;
    }
    if (position !== undefined) {
      const token = beginMovement();
      suppressUntil.current = performance.now() + 650;
      scrollToAnchor(editor, position, token, { alignment: 'glyph', rememberReadingAnchor: true });
      return 'moved';
    }
    const nextWindowIndex = adjacentWindowChunk(model, direction);
    if (nextWindowIndex !== null) {
      readingAlignment.current = null;
      navigationPending.current = true;
      current.current.onReadingWindow(nextWindowIndex, direction);
      return 'moved';
    }
    return finishReadingBoundary(editor, model, direction);
  };

  const moveReading = (direction: ReadingDirection): ReadingMoveResult => {
    if (direction < 0) chapterEndPrompt.current = null;
    if (editing.current) stopEditing();
    if (!view.current || !latestModel.current || latestModel.current !== current.current.model || parked.current) return 'busy';
    if (navigationPending.current || queuedReadingSteps.current.length || readingQueueFrame.current) {
      // Keep every distinct press while the previous value is being measured.
      // Bound the queue so a stuck key cannot keep the reader moving forever.
      if (queuedReadingSteps.current.length < 100) queuedReadingSteps.current.push(direction);
      scheduleQueuedReading();
      return 'moved';
    }
    return advanceReading(direction);
  };

  const createState = (model: DocumentModel, editable: boolean) => EditorState.create({
    doc: model.text,
    extensions: [
      lineNumbers(), highlightActiveLineGutter(), foldGutter(), drawSelection(), highlightActiveLine(),
      bracketMatching(), editorLanguage(model.format),
      EditorState.readOnly.of(!editable), EditorView.editable.of(editable), EditorView.lineWrapping,
      EditorView.editorAttributes.of({ class: editable ? 'cm-editing' : 'cm-reading' }),
      // Splitting on LF alone keeps CRLF source offsets identical to the model.
      EditorState.lineSeparator.of('\n'),
      search({ top: true }),
      Prec.highest(keymap.of([{ key: 'Mod-f', run: () => {
        if (editing.current || !current.current.onFind) return false;
        current.current.onFind();
        return true;
      } }])),
      ...(editable ? [history()] : []),
      keymap.of([...(editable ? [...historyKeymap, indentWithTab] : []), ...searchKeymap, ...defaultKeymap]),
      compartment.current.of(editorTheme(current.current.fontSize, current.current.colorTheme)),
      searchHighlight.current.of(editable ? [] : readingSearchHighlight(model, current.current.searchMatch)),
      // Editable source must expose real escapes and CSV delimiters. Reading
      // decorations keep their offsets in the separate, untouched state.
      ...(editable ? [] : [readingWhitespace(model), formatPresentation(model)]),
      Prec.high(EditorView.domEventHandlers({
        dblclick: event => {
          if (editing.current || event.button !== 0 || !(event.target instanceof Element)
            || !event.target.closest('.cm-content') || event.target.closest('.cm-foldPlaceholder')) return false;
          startEditing();
          return true;
        },
        keydown: (event, editor) => {
          if (!editing.current || event.key !== 'Escape' || event.isComposing) return false;
          event.preventDefault();
          event.stopPropagation();
          if (!closeSearchPanel(editor)) stopEditing();
          return true;
        },
      })),
      EditorView.updateListener.of(update => {
        if (editing.current) {
          if (update.docChanged) { saveDraft(); reportEditorStatus(); }
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            current.current.onPosition(line.number, null, head - line.from + 1);
          }
          return;
        }
        // Header alignment depends on geometry, never ordinary scrolling.
        if (update.geometryChanged) syncDatasetGutter(update.view);
        if (update.viewportChanged || update.geometryChanged || update.selectionSet) scheduleReport();
      }),
    ],
  });

  const startEditing = (focus = true) => {
    const editor = view.current;
    const model = latestModel.current;
    if (!editor || !model || model !== current.current.model) return;
    if (editing.current) { if (focus) editor.focus(); return; }
    clearReadingQueue();
    const alignment = readingAlignment.current;
    const alignedPosition = alignment?.model === model && Math.abs(alignment.scrollTop - editor.scrollDOM.scrollTop) <= 1
      ? alignment.position : undefined;
    beginMovement();
    navigationPending.current = false;
    const { top } = viewport(editor);
    const block = editor.lineBlockAtHeight(Math.max(0, top));
    readingReturn.current = { state: editor.state, position: block.from, delta: block.top - top, alignedPosition };
    const previous = drafts.current.get(documentKey.current);
    const saved = previous?.original === model.text ? previous : undefined;
    const scrollTop = saved?.scrollTop ?? editor.scrollDOM.scrollTop;
    const selection = editor.state.selection;
    const coordinates = editor.coordsAtPos(selection.main.head);
    const bounds = editor.scrollDOM.getBoundingClientRect();
    const initialSelection = coordinates && coordinates.bottom > bounds.top && coordinates.top < bounds.bottom
      ? selection : { anchor: block.from };
    editing.current = true;
    editor.setState(saved?.state ?? createState(model, true).update({ selection: initialSelection }).state);
    editor.dispatch({ effects: compartment.current.reconfigure(editorTheme(current.current.fontSize, current.current.colorTheme)) });
    editor.scrollDOM.scrollTop = scrollTop;
    if (focus) editor.focus();
    reportEditorStatus();
  };

  const stopEditing = () => {
    const editor = view.current;
    const previous = readingReturn.current;
    if (!editor || !editing.current || !previous) return;
    saveDraft();
    editing.current = false;
    readingReturn.current = null;
    editor.setState(previous.state);
    editor.dispatch({ effects: [
      compartment.current.reconfigure(editorTheme(current.current.fontSize, current.current.colorTheme)),
      searchHighlight.current.reconfigure(readingSearchHighlight(current.current.model, current.current.searchMatch)),
    ] });
    const token = beginMovement();
    navigationPending.current = false;
    if (parked.current) maintainParking();
    else if (previous.alignedPosition !== undefined) scrollToAnchor(editor, previous.alignedPosition, token, {
      alignment: 'glyph', rememberReadingAnchor: true, selection: previous.state.selection.main.head,
    });
    else scrollToAnchor(editor, previous.position, token, { delta: previous.delta, selection: previous.state.selection.main.head });
    syncDatasetGutter(editor);
    reportEditorStatus();
  };

  const editCommand = (command: typeof undo) => {
    startEditing();
    if (editing.current && view.current) { command(view.current); reportEditorStatus(); }
  };

  useLayoutEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: createState(current.current.model, false),
    });
    view.current = editor;
    latestModel.current = current.current.model;
    reportEditorStatus();
    syncDatasetGutter(editor);
    editor.scrollDOM.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      movement.current++;
      clearReadingQueue();
      cancelAnimationFrame(frame.current);
      cancelAnimationFrame(navigationFrame.current);
      cancelAnimationFrame(afterMeasureFrame.current);
      window.clearTimeout(boundaryTimer.current);
      editor.scrollDOM.removeEventListener('scroll', handleScroll);
      editor.destroy();
      view.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (editing.current) stopEditing();
    // Only an explicitly top-aligned continuation carries queued presses into
    // another response window. Other navigation starts a new reading position.
    if (!props.target.alignTop) clearReadingQueue();
    const token = beginMovement();
    suppressUntil.current = performance.now() + 650;
    parked.current = false;
    parkingReturn.current = null;
    parkingZone.current = null;
    if (latestModel.current !== props.model || documentKey.current !== props.documentKey) {
      editor.setState(createState(props.model, false));
      latestModel.current = props.model;
      documentKey.current = props.documentKey;
      syncDatasetGutter(editor);
    }
    reportEditorStatus();
    const direction = props.target.readingDirection ?? 1;
    const slots = direction > 0 ? props.model.slots : [...props.model.slots].reverse();
    const slot = props.target.alignTop
      ? slots.find(item => (item.chunkIndex - props.target.chunkIndex) * direction >= 0 && charactersIn(props.model, item).length)
      : props.model.slots.find(item => item.chunkIndex === props.target.chunkIndex) ?? props.model.slots[0];
    if (!slot) {
      const nextWindowIndex = adjacentWindowChunk(props.model, direction);
      if (props.target.alignTop && nextWindowIndex !== null) {
        navigationPending.current = true;
        current.current.onReadingWindow(nextWindowIndex, direction);
      } else {
        navigationPending.current = false;
        if (props.target.alignTop) scheduleQueuedReading();
        else { clearReadingQueue(); editor.scrollDOM.scrollTop = 0; }
      }
      return;
    }
    const line = editor.state.doc.line(slot.line);
    if (props.target.mode === 'anchor') {
      scrollToAnchor(editor, line.from, token, { delta: props.target.delta });
    } else {
      const sourceOffset = props.target.alignTop ? slot.sourceStart
        : Math.max(slot.sourceStart, Math.min(slot.sourceEnd, props.target.sourceOffset ?? slot.sourceStart));
      const literal = editor.state.doc.sliceString(slot.from, slot.to);
      const position = props.target.alignTop
        ? charactersIn(props.model, slot)[0]?.position ?? slot.from
        : slot.from + sourceOffsetToEncodedOffset(literal, sourceOffset - slot.sourceStart, slot.encoding);
      // For a bookmark inside a long block, align its visual row at the top.
      // Adding the usual context margin would reveal earlier prose and cause
      // the next progress report to repeatedly move the bookmark backwards.
      const margin = props.target.alignTop || props.target.restoreTop || sourceOffset > slot.sourceStart ? 0 : editor.scrollDOM.clientHeight * 0.26;
      scrollToAnchor(editor, position, token, {
        delta: margin,
        alignment: 'glyph',
        rememberReadingAnchor: props.target.alignTop || props.target.restoreTop,
      });
    }
    return () => {
      if (movement.current === token) beginMovement();
    };
  }, [props.model, props.target.key, props.documentKey]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (editor) {
      editor.dispatch({ effects: compartment.current.reconfigure(editorTheme(props.fontSize, props.colorTheme)) });
      syncDatasetGutter(editor);
    }
  }, [props.fontSize, props.colorTheme]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (editor && !editing.current) editor.dispatch({
      effects: searchHighlight.current.reconfigure(readingSearchHighlight(props.model, props.searchMatch)),
    });
  }, [props.model, props.searchMatch?.from, props.searchMatch?.to]);

  useImperativeHandle(ref, () => ({
    focus: () => view.current?.focus(),
    find: () => { cancelReadingSteps(); if (view.current) openSearchPanel(view.current); },
    closeFind: () => { if (view.current) closeSearchPanel(view.current); },
    anchor: getAnchor,
    moveReading,
    cancelReadingSteps,
    startEditing,
    stopEditing,
    undo: () => editCommand(undo),
    redo: () => editCommand(redo),
    restoreOriginal: () => {
      startEditing();
      const editor = view.current;
      const model = latestModel.current;
      if (!editor || !editing.current || !model || editor.state.doc.toString() === model.text) return;
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: model.text },
        selection: { anchor: 0 },
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      });
    },
    park: () => {
      if (editing.current) stopEditing();
      clearReadingQueue();
      const editor = view.current;
      const model = latestModel.current;
      if (!editor || !model || model !== current.current.model || !model.parkingZones.length) return false;
      if (parked.current) return true;
      // Use an unfolded lower bound for the synchronous result. Wrapped lines
      // can only add room; exact parking is checked in the measure phase.
      if (!model.parkingZones.some(zone => (zone.endLine - zone.startLine + 1) * editor.defaultLineHeight > editor.scrollDOM.clientHeight + 70)) return false;
      const { top } = viewport(editor);
      const block = editor.lineBlockAtHeight(Math.max(0, top));
      const folds: { from: number; to: number }[] = [];
      foldedRanges(editor.state).between(0, editor.state.doc.length, (from, to) => { folds.push({ from, to }); });
      parkingReturn.current = {
        model,
        position: block.from,
        delta: block.top - top,
        selection: editor.state.selection.main.head,
        folds,
      };
      beginMovement();
      navigationPending.current = false;
      parked.current = true;
      parkingZone.current = null;
      closeSearchPanel(editor);
      unfoldAll(editor);
      maintainParking();
      return true;
    },
    resume: () => {
      if (editing.current) stopEditing();
      clearReadingQueue();
      const editor = view.current;
      const previous = parkingReturn.current;
      const token = beginMovement();
      parked.current = false;
      parkingZone.current = null;
      if (editor && previous && previous.model === latestModel.current && latestModel.current === current.current.model) {
        suppressUntil.current = performance.now() + 600;
        if (previous.folds.length) editor.dispatch({ effects: previous.folds.map(range => foldEffect.of(range)) });
        scrollToAnchor(editor, previous.position, token, {
          delta: previous.delta,
          selection: previous.selection,
        });
      } else {
        navigationPending.current = false;
        scheduleReport();
      }
      parkingReturn.current = null;
    },
  }));

  return <div ref={host} className="editor-container" data-testid="json-editor" />;
});
