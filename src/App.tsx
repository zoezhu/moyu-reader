import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, ArrowRight, Braces, Check, ChevronDown, ChevronRight, CircleHelp, FileJson, Files, Info, ListTree, Loader2, MoreHorizontal, PanelBottom, Pencil, Redo2, RotateCcw, Search, Settings, ShieldCheck, Trash2, Undo2, Upload, X } from 'lucide-react';
import { JsonEditor, type EditorStatus, type JsonEditorHandle, type NavigationTarget } from './JsonEditor';
import { PositionIndicator, type PositionIndicatorHandle } from './PositionIndicator';
import { ChapterOutline, ChapterQuickList } from './ChapterLists';
import { Modal } from './Modal';
import { ReaderSettingsPanel } from './ReaderSettingsPanel';
import { FormatContextBar, FormatIcon, FormatSelect } from './DisplayFormatControls';
import { WorkspaceExplorer } from './WorkspaceExplorer';
import { useWorkspace } from './useWorkspace';
import { DocumentSearchBar } from './DocumentSearchBar';
import { useDocumentSearch } from './useDocumentSearch';
import { closeWorkspaceFile, createWorkspaceNode, openWorkspaceFile, removeWorkspaceNode, renameWorkspaceNode, restoreLastWorkspaceDelete, workspacePath } from './lib/workspace';
import { displayFileName, getDisplayFormat } from './lib/display-formats';
import { chunkBook, buildDocument, findChunkAtOffset, getReadingSections } from './lib/document';
import { importBook } from './lib/importers';
import { getProgress, readSettings, saveProgress, writeActiveBook, writeSettings } from './lib/storage';
import { READING_SHORTCUTS, getReadingDirection, readingKeyLabel } from './lib/reading-shortcut';
import { applyColorTheme } from './lib/color-theme';
import { normalizeBodyLength, normalizeWorkInterval } from './lib/reading-rhythm';
import { getReadingProgress, prepareReadingProgress } from './lib/reading-progress';
import { mergeReadingProgress, resolveChapterOffset } from './lib/chapter-bookmarks';
import { demoBook } from './data/demo';
import templateData from './data/config-template.json';
import type { Book, DocumentModel, ReaderSettings, ReadingDirection, ReadingProgress, ReadingSection, TextChunk, WorkspaceFileNode } from './types';

type ModalName = 'import' | 'settings' | 'quick' | 'help' | null;
interface LogEntry { time: string; message: string; warning?: boolean }
interface MoveOptions {
  remember?: boolean;
  alignTop?: boolean;
  readingDirection?: ReadingDirection;
  restoreTop?: boolean;
}
const WINDOW_SIZE = 24;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? '⌘' : 'Ctrl';
const formatSize = (size: number) => size < 1024 * 1024 ? Math.max(1, Math.round(size / 1024)) + ' KB' : (size / 1024 / 1024).toFixed(1) + ' MB';

export default function App() {
  const [settings, setSettings] = useState<ReaderSettings>(readSettings);
  const [editorStatus, setEditorStatus] = useState<EditorStatus>({ editing: false, modified: false, canUndo: false, canRedo: false });
  const [modal, setModal] = useState<ModalName>(null);
  const [busy, setBusy] = useState(false);
  const [importMessage, setImportMessage] = useState('');
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [importTargetId, setImportTargetId] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [dragging, setDragging] = useState(false);
  const [windowStart, setWindowStart] = useState(0);
  const [sourceOffset, setSourceOffset] = useState(0);
  const [parked, setParked] = useState(false);
  const [query, setQuery] = useState('');
  const [quickSelection, setQuickSelection] = useState(0);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(254);
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [navigation, setNavigation] = useState<NavigationTarget>({ key: 0, chunkIndex: 0, mode: 'read' });
  const [history, setHistory] = useState<number[]>([0]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [panelTab, setPanelTab] = useState<'output' | 'problems'>('output');
  const [logs, setLogs] = useState<LogEntry[]>([{ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), message: 'Local workspace ready' }]);
  const editor = useRef<JsonEditorHandle>(null);
  const positionIndicator = useRef<PositionIndicatorHandle>(null);
  const keyboardHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const sourceOffsetRef = useRef(0);
  const progressCache = useRef(new Map<string, ReadingProgress>());
  const progressLoads = useRef(new Map<string, Promise<void>>());
  const readyBook = useRef('');
  const restoreVersion = useRef(0);
  const sequence = useRef(1);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveFailureShown = useRef(false);
  const parkedRef = useRef(false);
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);
  const log = useCallback((message: string, warning = false) => {
    setLogs(previous => [...previous.slice(-39), { time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), message, warning }]);
  }, []);
  const { books, workspace, workspaceRef, hydrated, updateWorkspace } = useWorkspace({ initialFormat: settings.displayFormat, notify, log });
  const workspaceFiles = useMemo(() => workspace.nodes.filter((node): node is WorkspaceFileNode => node.kind === 'file'), [workspace.nodes]);
  const activeFile = workspaceFiles.find(file => file.id === workspace.activeFileId);
  const activeFormat = activeFile?.displayFormat ?? settings.displayFormat;
  const importTarget = workspaceFiles.find(file => file.id === importTargetId);
  const openFiles = workspace.openFileIds.map(id => workspaceFiles.find(file => file.id === id)).filter((file): file is WorkspaceFileNode => !!file);
  const chunkCache = useRef<{ book: Book; bodyLength: number; hideMetadata: boolean; chunks: TextChunk[] } | null>(null);
  const chunksFor = useCallback((source: Book, bodyLength: number, hideMetadata: boolean) => {
    const cached = chunkCache.current;
    if (cached && cached.book.id === source.id && cached.book.text === source.text
      && cached.book.chapters === source.chapters && cached.bodyLength === bodyLength
      && cached.hideMetadata === hideMetadata) return cached.chunks;
    const result = chunkBook(source, bodyLength, hideMetadata);
    chunkCache.current = { book: source, bodyLength, hideMetadata, chunks: result };
    return result;
  }, []);
  parkedRef.current = parked;
  const allBooks = useMemo(() => [demoBook, ...books], [books]);
  const boundBook = allBooks.find(item => item.id === activeFile?.bookId);
  const emptyBook = useMemo<Book>(() => ({ id: `empty:${activeFile?.id ?? 'workspace'}`, name: '', alias: '', format: 'txt', text: '', chapters: [], importedAt: 0, size: 0, warnings: [] }), [activeFile?.id]);
  const book = boundBook ?? emptyBook;
  const activeBookId = useRef(book.id);
  activeBookId.current = book.id;
  const activeTab = boundBook ? 'reader' : activeFile?.template ?? 'reader';
  const displayFormat = getDisplayFormat(activeFormat);
  const readerFileName = activeFile?.name ?? 'Workspace';
  const readerFolder = activeFile ? workspacePath(workspace, activeFile.id).slice(0, -1).join(' / ') || 'workspace' : 'workspace';
  const libraryFiles = workspaceFiles.flatMap(file => {
    const source = allBooks.find(item => item.id === file.bookId);
    return source ? [{ file, source }] : [];
  });
  const chunks = useMemo(() => chunksFor(book, settings.bodyLength, settings.hideMetadata), [book.id, book.text, book.chapters, settings.bodyLength, settings.hideMetadata, chunksFor]);
  const chunksRef = useRef(chunks);
  chunksRef.current = chunks;
  const sections = useMemo(() => getReadingSections(book, chunks), [book, chunks]);
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  // Only explicit navigation chooses a section. Scroll reports update the
  // bookmark, never the chapter that is allowed into this document.
  const currentSection = useMemo(() => sections.find(section => navigation.chunkIndex >= section.startChunk && navigation.chunkIndex < section.endChunk) ?? sections[0], [sections, navigation.chunkIndex]);
  const rangeStart = currentSection?.startChunk ?? 0;
  const rangeEnd = currentSection?.endChunk ?? chunks.length;
  const sourceStart = currentSection?.offset ?? 0;
  const sourceEnd = currentSection?.endOffset ?? book.text.length;
  const progressIndex = useMemo(() => prepareReadingProgress(chunks, rangeStart, rangeEnd), [chunks, rangeStart, rangeEnd]);
  const progress = getReadingProgress(progressIndex, sourceOffset);
  // Keep 100% reserved for the end, even when a long section is almost done.
  const progressLabel = `${Math.floor(progress * 10) / 10}%`;
  const progressDescription = `${currentSection ? '当前章节' : '全文'}进度：${progressLabel}`;
  const desiredGap = Math.max(
    40,
    Math.ceil(Math.max(300, windowHeight - 150) / (settings.fontSize * 1.65) * 1.15) + 6,
  );
  const gapRef = useRef(desiredGap);
  if (!parked && !editorStatus.editing && !editorStatus.modified) gapRef.current = desiredGap;
  const minimumGap = gapRef.current;
  const readingModel = useMemo(() => buildDocument(book, chunks, { start: windowStart, count: WINDOW_SIZE, rangeStart, rangeEnd, minGapLines: minimumGap, workInterval: settings.workInterval, format: activeFormat }), [book.id, chunks, windowStart, rangeStart, rangeEnd, minimumGap, settings.workInterval, activeFormat]);
  const auxiliaryModel = useMemo<DocumentModel>(() => ({
    text: JSON.stringify(activeTab === 'settings' ? { editor: { fontSize: settings.fontSize, wordWrap: 'on', displayFormat: activeFormat, hideMetadata: settings.hideMetadata }, workspace: { storage: 'local', sampleLength: settings.bodyLength, recordSpacing: settings.workInterval, outlineLabels: settings.showChapterTitles ? 'title' : 'symbol' } } : templateData.data.list.find(item => item.id === '114761')?.input_schema, null, 2),
    format: 'json',
    slots: [], parkingZones: [], windowStart: 0, windowEnd: 0, totalChunks: 0,
  }), [activeTab, settings.fontSize, activeFormat, settings.bodyLength, settings.workInterval, settings.hideMetadata, settings.showChapterTitles]);
  const emptyModel = useMemo<DocumentModel>(() => ({ text: '', format: activeFormat, slots: [], parkingZones: [], windowStart: 0, windowEnd: 0, totalChunks: 0 }), [activeFormat]);
  const model = boundBook ? readingModel : activeFile?.template ? auxiliaryModel : emptyModel;
  const documentKey = JSON.stringify(activeTab === 'reader'
    ? [activeFile?.id, book.id, activeTab, activeFormat, model.windowStart, model.windowEnd, rangeStart, rangeEnd, settings.bodyLength, settings.workInterval, settings.hideMetadata, minimumGap]
    : [activeFile?.id, book.id, activeTab]);
  const currentChunk = Math.max(rangeStart, Math.min(rangeEnd - 1, findChunkAtOffset(chunks, sourceOffset)));
  const chapterItems = useMemo(() => sections.map((chapter, index) => ({ chapter, index, alias: 'section_' + String(index + 1).padStart(3, '0'), searchTitle: chapter.title.toLocaleLowerCase() })), [sections]);
  const filteredChapters = useMemo(() => {
    const search = query.trim().toLocaleLowerCase().replace(/^@/, '');
    return search ? chapterItems.filter(item => item.alias.includes(search) || String(item.index + 1) === search || item.searchTitle.includes(search)) : chapterItems;
  }, [chapterItems, query]);
  const sidebarVisible = settings.showSidebar && (windowWidth > 680 || mobileSidebarOpen);

  const rememberProgress = useCallback((bookId: string, offset: number, section?: ReadingSection) => {
    if (bookId.startsWith('empty:')) return;
    const progress = progressCache.current.get(bookId) ?? {
      bookId, sourceOffset: offset, updatedAt: Date.now(), chapterOffsets: {},
    };
    progress.sourceOffset = offset;
    progress.updatedAt = Date.now();
    if (section && offset >= section.offset && offset < section.endOffset) {
      // Update synchronously: a second chapter click may precede the save timer.
      Object.defineProperty(progress.chapterOffsets ??= {}, section.id, {
        value: offset, enumerable: true, configurable: true, writable: true,
      });
    }
    progressCache.current.set(bookId, progress);
  }, []);
  const loadBookProgress = useCallback((bookId: string, bookSections: readonly ReadingSection[]) => {
    let pending = progressLoads.current.get(bookId);
    if (!pending) {
      pending = getProgress(bookId).then(saved => {
        // Migrate the last global bookmark, including when navigation wins the
        // race with the initial read. New in-session positions always win.
        const progress = mergeReadingProgress(saved, progressCache.current.get(bookId), bookSections);
        if (progress) progressCache.current.set(bookId, progress);
      }).catch(error => {
        progressLoads.current.delete(bookId);
        throw error;
      });
      progressLoads.current.set(bookId, pending);
    }
    return pending;
  }, []);
  const persistProgress = useCallback(async (bookId: string, bookSections: readonly ReadingSection[]) => {
    if (bookId.startsWith('empty:')) return;
    await loadBookProgress(bookId, bookSections);
    const progress = progressCache.current.get(bookId);
    // Snapshot after loading; a delayed save must never overwrite a newer
    // navigation or borrow another book's current position.
    if (progress) await saveProgress({ ...progress, chapterOffsets: { ...progress.chapterOffsets } });
  }, [loadBookProgress]);

  useLayoutEffect(() => {
    editor.current?.cancelReadingSteps();
  }, [activeFile?.id, boundBook?.id]);

  useEffect(() => {
    if (!hydrated) return;
    let alive = true;
    const version = ++restoreVersion.current;
    const alreadyPositioned = readyBook.current === book.id;
    const currentOffset = sourceOffsetRef.current;
    const bookSections = sectionsRef.current;
    readyBook.current = '';
    setParked(false);
    const restore = (offset: number) => {
      if (!alive || restoreVersion.current !== version) return;
      const bounded = Math.max(0, Math.min(offset, Math.max(0, book.text.length - 1)));
      const index = Math.max(0, findChunkAtOffset(chunksRef.current, bounded));
      rememberProgress(book.id, bounded, sectionsRef.current.find(section => index >= section.startChunk && index < section.endChunk));
      sourceOffsetRef.current = bounded;
      setSourceOffset(bounded);
      setWindowStart(Math.max(0, index - 5));
      setNavigation({ key: sequence.current++, chunkIndex: index, sourceOffset: bounded, mode: 'read' });
      setHistory([bounded]);
      setHistoryIndex(0);
      readyBook.current = book.id;
      if (boundBook) writeActiveBook(book.id);
    };
    if (!boundBook) restore(0);
    else if (alreadyPositioned) restore(currentOffset);
    else loadBookProgress(book.id, bookSections)
      .then(() => restore(progressCache.current.get(book.id)?.sourceOffset ?? 0))
      .catch(() => restore(progressCache.current.get(book.id)?.sourceOffset ?? 0));
    return () => {
      alive = false;
      if (readyBook.current === book.id) {
        void persistProgress(book.id, bookSections).catch(() => {});
      }
    };
  }, [book.id, book.text, book.chapters, hydrated, persistProgress, loadBookProgress, rememberProgress]);

  useEffect(() => {
    if (readyBook.current !== book.id) return;
    const pending = setTimeout(() => {
      persistProgress(book.id, sections).catch(() => {
        if (!saveFailureShown.current) { saveFailureShown.current = true; log('Position could not be saved locally', true); }
      });
    }, 450);
    return () => clearTimeout(pending);
  }, [book.id, sourceOffset, sections, log, persistProgress]);

  useEffect(() => {
    // Also applies the layout migration when the development page hot-reloads.
    const restored = readSettings();
    setSettings(previous => JSON.stringify(previous) === JSON.stringify(restored) ? previous : restored);
  }, []);

  useEffect(() => {
    if (!writeSettings(settings)) log('Settings are available for this session only', true);
  }, [settings, log]);
  useLayoutEffect(() => { applyColorTheme(settings.colorTheme); }, [settings.colorTheme]);
  useEffect(() => {
    const flush = () => {
      if (readyBook.current === book.id) void persistProgress(book.id, sections).catch(() => {});
    };
    const visibility = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [book.id, sections, persistProgress]);
  useEffect(() => {
    const resize = () => {
      const anchor = parkedRef.current ? null : editor.current?.anchor();
      if (anchor) setNavigation({ key: sequence.current++, chunkIndex: anchor.chunkIndex, mode: 'anchor', delta: anchor.delta });
      setWindowHeight(window.innerHeight);
      setWindowWidth(window.innerWidth);
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const moveTo = useCallback((offset: number, { remember = true, alignTop = false, readingDirection = 1, restoreTop = false }: MoveOptions = {}) => {
    if (readyBook.current === book.id) rememberProgress(book.id, sourceOffsetRef.current, currentSection);
    if (boundBook) void loadBookProgress(book.id, sections).catch(() => {});
    // Explicit navigation wins over any earlier asynchronous bookmark read.
    restoreVersion.current++;
    readyBook.current = book.id;
    writeActiveBook(book.id);
    const index = Math.max(0, findChunkAtOffset(chunks, offset));
    rememberProgress(book.id, offset, sections.find(section => index >= section.startChunk && index < section.endChunk));
    if (remember) {
      const previous = history.slice(0, historyIndex + 1);
      if (previous.at(-1) !== sourceOffsetRef.current) previous.push(sourceOffsetRef.current);
      if (previous.at(-1) !== offset) previous.push(offset);
      setHistory(previous);
      setHistoryIndex(previous.length - 1);
    }
    setParked(false);
    if (index < readingModel.windowStart || index >= readingModel.windowEnd) setWindowStart(Math.max(0, index - (readingDirection < 0 ? 18 : 5)));
    sourceOffsetRef.current = offset;
    setSourceOffset(offset);
    setNavigation({ key: sequence.current++, chunkIndex: index, sourceOffset: offset, mode: 'read', alignTop, readingDirection, restoreTop });
  }, [book.id, boundBook, chunks, currentSection, sections, history, historyIndex, readingModel.windowStart, readingModel.windowEnd, loadBookProgress, rememberProgress]);
  const moveToRef = useRef(moveTo);
  moveToRef.current = moveTo;
  const documentSearch = useDocumentSearch({
    documentId: `${activeFile?.id}:${book.id}`, text: book.text, pdf: book.format === 'pdf',
    hideMetadata: settings.hideMetadata,
    enabled: !!boundBook && !editorStatus.editing && !parked, position: sourceOffset,
    onNavigate: match => {
      editor.current?.cancelReadingSteps();
      moveTo(match.from, { remember: false, restoreTop: true });
    },
  });
  const openFind = () => {
    if (!boundBook || editorStatus.editing) { editor.current?.find(); return; }
    editor.current?.cancelReadingSteps();
    editor.current?.closeFind();
    if (parked) { editor.current?.resume(); setParked(false); }
    setMobileSidebarOpen(false);
    documentSearch.open();
  };
  const closeFind = () => { documentSearch.close(); editor.current?.focus(); };
  const searchCode = () => { documentSearch.close(); editor.current?.find(); };
  const goHistory = (direction: ReadingDirection) => {
    const next = historyIndex + direction;
    if (next < 0 || next >= history.length) return;
    setHistoryIndex(next);
    moveTo(history[next], { remember: false });
  };
  const jumpChapter = useCallback(async (chapter: ReadingSection) => {
    setModal(null);
    setMobileSidebarOpen(false);
    editor.current?.cancelReadingSteps();
    if (readyBook.current === book.id) rememberProgress(book.id, sourceOffsetRef.current, currentSection);
    const version = ++restoreVersion.current;
    try { await loadBookProgress(book.id, sections); } catch { /* Session bookmarks still work without storage. */ }
    if (restoreVersion.current !== version || activeBookId.current !== book.id) return;
    const section = sectionsRef.current.find(item => item.id === chapter.id);
    // Settings may repartition the book while the initial bookmark read awaits.
    if (section) moveToRef.current(resolveChapterOffset(section, chunksRef.current, progressCache.current.get(book.id)?.chapterOffsets ?? {}), { restoreTop: true });
  }, [book.id, currentSection, sections, loadBookProgress, rememberProgress]);
  const nextContent = (direction: ReadingDirection) => {
    if (!chunks.length) return;
    const next = Math.max(rangeStart, Math.min(rangeEnd - 1, currentChunk + direction));
    if (next !== currentChunk) moveTo(chunks[next].start);
    else notify(currentSection
      ? (direction > 0 ? '已到当前章节末尾' : '已到当前章节开头') + '，可从大纲选择其他章节'
      : direction > 0 ? '已到文件末尾' : '已到文件开头');
  };
  const changeSettings = (update: Partial<ReaderSettings>) => {
    const normalized = {
      ...update,
      ...(update.bodyLength !== undefined ? { bodyLength: normalizeBodyLength(update.bodyLength) } : {}),
      ...(update.workInterval !== undefined ? { workInterval: normalizeWorkInterval(update.workInterval) } : {}),
    };
    const nextLength = normalized.bodyLength ?? settings.bodyLength;
    const nextHideMetadata = normalized.hideMetadata ?? settings.hideMetadata;
    const repartition = nextLength !== settings.bodyLength || nextHideMetadata !== settings.hideMetadata;
    // Compute new indices before rendering the new segments, so even a later
    // chapter never renders against the previous partition's chapter bounds.
    const nextChunks = repartition ? chunksFor(book, nextLength, nextHideMetadata) : chunks;
    editor.current?.cancelReadingSteps();
    if (parked) editor.current?.resume();
    // Changes in padding or wrapped line height invalidate pixel anchors.
    // A format switch also uses source positions, never another view's line or pixel offset.
    const offset = Math.max(sourceStart, Math.min(sourceOffsetRef.current, Math.max(sourceStart, sourceEnd - 1)));
    const index = Math.max(0, findChunkAtOffset(nextChunks, offset));
    if (repartition || index < readingModel.windowStart || index >= readingModel.windowEnd) {
      setWindowStart(Math.max(0, index - 5));
    }
    const rhythmChanged = normalized.bodyLength !== undefined || normalized.workInterval !== undefined;
    setNavigation({ key: sequence.current++, chunkIndex: index, sourceOffset: offset, mode: 'read', restoreTop: normalized.displayFormat !== undefined || rhythmChanged || normalized.hideMetadata !== undefined });
    if (normalized.displayFormat !== undefined && activeFile) {
      updateWorkspace(previous => ({ ...previous, nodes: previous.nodes.map(node => node.id === activeFile.id && node.kind === 'file' ? { ...node, displayFormat: normalized.displayFormat! } : node) }));
    }
    setParked(false);
    setSettings(previous => ({ ...previous, ...normalized }));
  };
  const toggleParking = () => {
    documentSearch.close();
    editor.current?.stopEditing();
    if (!boundBook) return;
    if (parked) {
      editor.current?.resume();
      if (gapRef.current !== desiredGap) setNavigation({ key: sequence.current++, chunkIndex: currentChunk, sourceOffset: sourceOffsetRef.current, mode: 'read' });
      setParked(false);
    }
    else if (editor.current?.park()) setParked(true);
    editor.current?.focus();
  };
  const toggleSidebar = () => {
    if (windowWidth <= 680) {
      if (!settings.showSidebar) changeSettings({ showSidebar: true });
      setMobileSidebarOpen(previous => !previous);
    } else changeSettings({ showSidebar: !settings.showSidebar });
  };
  const openQuick = () => {
    if (!sections.length) { openFind(); return; }
    setQuery(''); setQuickSelection(0); setModal('quick');
  };
  const openImport = (fileId: string | null = null) => {
    if (!hydrated || busy) return;
    setImportTargetId(fileId); setImportError(''); setImportNotice(''); setModal('import');
  };
  const moveReading = (direction: ReadingDirection) => {
    if (!boundBook) return;
    if (parked) { toggleParking(); return; }
    editor.current?.moveReading(direction);
  };
  const onReadingEnd = (direction: ReadingDirection, confirmed: boolean) => {
    if (!boundBook || editorStatus.editing) return false;
    if (direction < 0) {
      notify(currentSection ? '已到当前章节开头，可从大纲选择上一章' : '已到文件开头');
      return false;
    }
    const lastChunk = chunks[rangeEnd - 1];
    if (lastChunk) {
      // A forward press beyond the last paragraph reaches the section's end.
      // Keep the saved offset inside the section so reopening stays here.
      sourceOffsetRef.current = lastChunk.end - 1;
      rememberProgress(book.id, lastChunk.end - 1, currentSection);
      setSourceOffset(lastChunk.end - 1);
    }
    const nextSection = currentSection ? sections[sections.indexOf(currentSection) + 1] : undefined;
    if (!nextSection) {
      notify(currentSection ? '已到全书末尾' : '已到文件末尾');
      return false;
    }
    if (!confirmed) {
      notify('已到当前章节末尾，再按一次 ' + readingKeyLabel(settings.readingKey) + ' 进入下一章');
      return false;
    }
    setToast('');
    moveTo(nextSection.offset, { alignTop: true });
    return true;
  };

  keyboardHandler.current = (event: KeyboardEvent) => {
    if (modal || event.defaultPrevented || event.isComposing) return;
    const target = event.target;
    // Parking also hides the full-text query and works from search inputs.
    if (event.key === 'F8') {
      event.preventDefault();
      if (!event.repeat) toggleParking();
      return;
    }
    // Search and settings inputs keep their own keyboard behavior. The document
    // editor handles typing/history, while Escape and F8 can leave its draft.
    if (target instanceof Element && target.closest('input, textarea, select')) return;
    if (editorStatus.editing && event.key === 'Escape') {
      event.preventDefault();
      editor.current?.stopEditing();
      return;
    }
    if (target instanceof Element && target.closest('[contenteditable="true"]')) return;

    const readingDirection = getReadingDirection(event, settings);
    if (!editorStatus.editing && activeTab === 'reader' && readingDirection !== null) {
      // A configured Space key must still activate focused buttons normally.
      if (event.key === ' ' && target instanceof Element && target.closest('button, a[href], [role="button"]')) return;
      event.preventDefault();
      if (!event.repeat) moveReading(readingDirection);
      return;
    }

    const command = event.metaKey || event.ctrlKey;
    if (command && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) editor.current?.redo(); else editor.current?.undo();
    } else if (command && !event.altKey && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      editor.current?.redo();
    } else if (command && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      if (event.shiftKey) openQuick(); else openImport();
    } else if (command && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      openFind();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      toggleParking();
    } else if (event.altKey && event.key === 'ArrowDown') {
      event.preventDefault();
      nextContent(1);
    } else if (event.altKey && event.key === 'ArrowUp') {
      event.preventDefault();
      nextContent(-1);
    } else if (command && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      toggleSidebar();
    }
  };
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => keyboardHandler.current(event);
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, []);
  useEffect(() => {
    if (modal || activeTab !== 'reader') editor.current?.cancelReadingSteps();
  }, [modal, activeTab]);

  const handleFiles = async (files: FileList | File[], targetId: string | null = importTargetId) => {
    if (busy || !hydrated || !files.length) return;
    if (targetId && files.length !== 1) {
      setImportError('每个工作区文件一次导入一份文档，请选择一个文件。'); setModal('import'); return;
    }
    const initialTarget = workspaceRef.current.nodes.find(node => node.id === targetId && node.kind === 'file');
    if (targetId && !initialTarget) { notify('目标文件已不存在，请重新选择。'); return; }
    const parentId = initialTarget?.parentId ?? activeFile?.parentId ?? null;
    setImportTargetId(targetId);
    setModal('import'); setBusy(true); setImportError(''); setImportNotice('');
    let importedCount = 0;
    const failures: string[] = [];
    const notices: string[] = [];
    try {
      for (const file of Array.from(files)) {
        setImportMessage('正在读取 ' + file.name);
        try {
          const imported = await importBook(file, message => setImportMessage(message));
          updateWorkspace(previous => {
            let next = previous;
            let fileId = targetId;
            if (fileId && !next.nodes.some(node => node.id === fileId && node.kind === 'file')) throw new Error('目标文件已不存在。');
            if (!fileId) {
              const destination = next.nodes.some(node => node.id === parentId && node.kind === 'folder') ? parentId : null;
              const name = displayFileName(imported.alias, activeFormat);
              next = createWorkspaceNode(next, 'file', destination, name, activeFormat);
              fileId = next.activeFileId;
            }
            next = { ...next, nodes: next.nodes.map(node => node.id === fileId && node.kind === 'file' ? { ...node, bookId: imported.id } : node) };
            return openWorkspaceFile(next, fileId!);
          }, imported);
          importedCount++;
          log('Local document imported · ' + imported.chapters.length + ' symbols');
          for (const warning of imported.warnings) {
            log(warning, true);
            notices.push(file.name + '：' + warning);
          }
        } catch (error) {
          failures.push(file.name + '：' + (error instanceof Error ? error.message : '无法读取此文件'));
          log('Document import failed (' + file.name.split('.').at(-1) + ')', true);
        }
      }
      if (importedCount) notify(targetId ? '文档已导入当前文件' : `已新增 ${importedCount} 个文件`);
      setImportNotice(notices.join('\n'));
      if (failures.length) setImportError(failures.join('\n'));
      else if (!notices.length) setModal(null);
    } finally {
      setBusy(false); setImportMessage('');
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const createNode = (kind: 'file' | 'folder', parentId: string | null, name: string) => {
    updateWorkspace(previous => createWorkspaceNode(previous, kind, parentId, name, activeFormat));
  };
  const renameNode = (id: string, name: string) => {
    const next = updateWorkspace(previous => renameWorkspaceNode(previous, id, name));
    const renamed = next.nodes.find(node => node.id === id);
    if (id === activeFile?.id && renamed?.kind === 'file' && renamed.displayFormat !== activeFormat) changeSettings({ displayFormat: renamed.displayFormat });
  };
  const deleteNode = (id: string) => {
    updateWorkspace(previous => removeWorkspaceNode(previous, id));
    notify('已移除，可在资源管理器中撤销删除');
  };
  const restoreNode = () => {
    updateWorkspace(restoreLastWorkspaceDelete);
    notify('已恢复删除的文件');
  };
  const openFile = (id: string) => {
    if (busy || !hydrated) return;
    editor.current?.cancelReadingSteps();
    updateWorkspace(previous => openWorkspaceFile(previous, id));
    setParked(false); setMobileSidebarOpen(false); setModal(null);
    requestAnimationFrame(() => editor.current?.focus());
  };
  const closeFile = (id: string) => {
    if (busy) return;
    updateWorkspace(previous => closeWorkspaceFile(previous, id));
  };
  const onPosition = useCallback((nextLine: number, offset: number | null, column = 1) => {
    positionIndicator.current?.update(nextLine, column);
    if (offset !== null && readyBook.current === book.id) {
      // A final string's closing quote can map to its exclusive source end.
      // Keep the bookmark inside this section so reopening cannot enter the next.
      const bounded = Math.max(sourceStart, Math.min(offset, Math.max(sourceStart, sourceEnd - 1)));
      sourceOffsetRef.current = bounded;
      rememberProgress(book.id, bounded, currentSection);
      setSourceOffset(previous => previous === bounded ? previous : bounded);
    }
  }, [book.id, sourceStart, sourceEnd, currentSection, rememberProgress]);
  const onBoundary = (direction: ReadingDirection) => {
    if (activeTab !== 'reader') return;
    const nextChunk = direction > 0 ? readingModel.windowEnd : readingModel.windowStart - 1;
    if (nextChunk < rangeStart || nextChunk >= rangeEnd) return;
    // Boundary padding is window-specific. Resume at the first new text slice
    // rather than carrying a pixel offset across differently sized padding.
    setWindowStart(Math.max(rangeStart, nextChunk - (direction > 0 ? 5 : 18)));
    setNavigation({ key: sequence.current++, chunkIndex: nextChunk, mode: 'read' });
  };
  const onReadingWindow = (index: number, direction: ReadingDirection) => {
    if (activeTab !== 'reader' || index < rangeStart || index >= rangeEnd) return;
    moveTo(chunks[index].start, { remember: false, alignTop: true, readingDirection: direction });
  };
  const startSidebarResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = event.clientX;
    const width = sidebarWidth;
    event.currentTarget.setPointerCapture(event.pointerId);
    const element = event.currentTarget;
    const move = (next: PointerEvent) => setSidebarWidth(Math.max(200, Math.min(420, width + next.clientX - start)));
    const up = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', up); };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', up);
  };
  const problems = logs.filter(entry => entry.warning);

  return <div className={'workbench' + (sidebarVisible ? '' : ' sidebar-hidden') + (windowWidth <= 680 ? ' mobile-layout' : '')} style={{ '--sidebar-width': sidebarWidth + 'px' } as CSSProperties}
    onDragEnter={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dragDepth.current++; setDragging(true); } }}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }}
    onDragLeave={event => { if (event.dataTransfer.types.includes('Files')) { dragDepth.current--; if (dragDepth.current <= 0) setDragging(false); } }}
    onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); if (event.dataTransfer.files.length) void handleFiles(event.dataTransfer.files, modal === 'import' ? importTargetId : null); }}>
    <input className="sr-only" tabIndex={-1} type="file" multiple={importTargetId === null} accept=".txt,.epub,.pdf" ref={fileInput} onChange={event => { if (event.target.files) void handleFiles(event.target.files); }} aria-label="选择本地文件" />
    <header className="titlebar">
      <span className="brand-mark"><Braces size={20} /></span><span className="workspace-title">CODE WORKBENCH</span>
      <div className="titlebar-history"><button className="icon-button" onClick={() => goHistory(-1)} disabled={historyIndex === 0} title="后退" aria-label="后退"><ArrowLeft size={17} /></button><button className="icon-button" onClick={() => goHistory(1)} disabled={historyIndex >= history.length - 1} title="前进" aria-label="前进"><ArrowRight size={17} /></button></div>
      <button className="command-button" onClick={openQuick} aria-label="搜索章节或符号"><Search size={14} /><span>搜索文件中的符号</span><span className="kbd">{mod} ⇧ O</span></button>
      <div className="titlebar-actions"><button className="import-button" onClick={() => openImport()} disabled={!hydrated || busy}><Upload size={14} />导入</button><button className="icon-button" onClick={() => setModal('settings')} title="设置" aria-label="打开设置"><MoreHorizontal size={18} /></button></div>
    </header>
    <nav className="activitybar" aria-label="工作区导航">
      <button className={'activity-button' + (sidebarVisible ? ' active' : '')} title="资源管理器" aria-label="切换资源管理器" onClick={toggleSidebar}><Files size={22} /></button>
      <button className="activity-button" title={'查找 ' + mod + ' F'} aria-label="查找文本" onClick={openFind}><Search size={22} /></button>
      {sections.length > 0 && <button className="activity-button" title="转到符号" aria-label="定位章节" onClick={openQuick}><ListTree size={22} /></button>}
      <div className="activity-spacer" />
      <button className="activity-button" title="使用说明" aria-label="使用说明" onClick={() => setModal('help')}><CircleHelp size={21} /></button>
      <button className="activity-button" title="设置" aria-label="设置" onClick={() => setModal('settings')}><Settings size={21} /></button>
    </nav>
    <aside className="sidebar" aria-label="资源管理器">
      <WorkspaceExplorer workspace={workspace} disabled={busy || !hydrated}
        onOpen={openFile} onCreate={createNode} onRename={renameNode} onDelete={deleteNode}
        onImport={openImport} onRestore={restoreNode}
        onToggleFolder={id => updateWorkspace(previous => ({ ...previous, expandedFolderIds: previous.expandedFolderIds.includes(id) ? previous.expandedFolderIds.filter(item => item !== id) : [...previous.expandedFolderIds, id] }))} />
      {sections.length > 0 && <section className="outline-panel">
        <div className="panel-heading"><button className="outline-heading-button" onClick={() => setOutlineOpen(!outlineOpen)}>{outlineOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<span>大纲</span><span className="outline-count">{sections.length}</span></button><div><button className="icon-button" title="搜索章节" aria-label="搜索章节" onClick={openQuick}><Search size={15} /></button><button className="icon-button" title={settings.showChapterTitles ? '切换为编号显示' : '切换为原始标题'} aria-label="切换章节标题显示" onClick={() => changeSettings({ showChapterTitles: !settings.showChapterTitles })}><MoreHorizontal size={17} /></button></div></div>
        {outlineOpen && <ChapterOutline sections={sections} slots={readingModel.slots} activeId={currentSection?.id} showTitles={settings.showChapterTitles} onSelect={jumpChapter} />}
      </section>}
      <div className="sidebar-bottom"><ShieldCheck size={13} /><span>本地文件 · 浏览器存储</span></div>
      <div className="sidebar-resizer" onPointerDown={startSidebarResize} role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" />
    </aside>
    {windowWidth <= 680 && sidebarVisible && <button className="sidebar-dismiss" aria-label="收起资源管理器" onClick={() => setMobileSidebarOpen(false)} />}
    <main className="editor-column" style={{ '--editor-font-size': settings.fontSize + 'px' } as CSSProperties}>
      <div className="file-tabs" role="tablist" aria-label="打开的文件">
        {openFiles.map(file => <div key={file.id} className={'workspace-tab' + (file.id === activeFile?.id ? ' active' : '')}>
          <button className={'file-tab' + (file.id === activeFile?.id ? ' active' : '')} role="tab" aria-selected={file.id === activeFile?.id} disabled={busy || !hydrated} title={workspacePath(workspace, file.id).join('/')} onClick={() => openFile(file.id)}><FormatIcon format={file.displayFormat} /><span className="tab-label">{file.name}</span>{file.id === activeFile?.id && editorStatus.modified && <span className="tab-dot" title="草稿已修改" />}</button>
          <button className="workspace-tab-close" disabled={busy} aria-label={'关闭 ' + file.name} title="关闭文件" onClick={() => closeFile(file.id)}><X size={13} /></button>
        </div>)}
        <div className="spacer" /><button className="icon-button tabs-action" aria-label="切换输出面板" title="切换输出面板" onClick={() => changeSettings({ showOutput: !settings.showOutput })}><PanelBottom size={16} /></button>
      </div>
      <div className="breadcrumbs">
        <div className="breadcrumb-path"><span>{readerFolder}</span>{activeFile && <><ChevronRight size={13} /><FormatIcon format={activeFormat} /><span className="breadcrumb-file">{readerFileName}</span>{boundBook && <><ChevronRight size={13} /><span className="breadcrumb-symbol">{currentSection ? 'section_' + String(sections.indexOf(currentSection) + 1).padStart(3, '0') : 'document'}</span></>}</>}</div>
        <span className="spacer" />
        {activeFile && <FormatSelect compact value={activeFormat} onChange={displayFormat => changeSettings({ displayFormat })} />}
      </div>
      {activeFile && <div className="editor-actions" role="group" aria-label="文档编辑操作">
        <span className="editor-mode-hint">{editorStatus.editing ? '编辑草稿 · Esc 返回阅读' : '双击正文可编辑'}</span>
        {editorStatus.modified && <span className="editor-modified" title="本次页面中的草稿已修改，原书不变">已修改</span>}
        <span className="spacer" />
        <button className="icon-button" aria-label="导入文档到当前文件" title={boundBook ? '更换当前文件的文档' : '导入文档到当前文件'} disabled={busy || !hydrated} onClick={() => openImport(activeFile.id)}><Upload size={15} /></button>
        <button className="icon-button" aria-label="撤销" title={'撤销 (' + mod + ' Z)'} disabled={!editorStatus.canUndo} onClick={() => editor.current?.undo()}><Undo2 size={15} /></button>
        <button className="icon-button" aria-label="重做" title={'重做 (' + mod + ' ⇧ Z)'} disabled={!editorStatus.canRedo} onClick={() => editor.current?.redo()}><Redo2 size={15} /></button>
        <button className="editor-action-button" title="将当前草稿恢复为原始展示内容；此操作可以撤销" disabled={!editorStatus.modified} onClick={() => editor.current?.restoreOriginal()}><RotateCcw size={14} /><span>恢复原文</span></button>
        <button className={'editor-action-button editor-mode-button' + (editorStatus.editing ? ' active' : '')} title={editorStatus.editing ? '保留草稿并返回阅读 (Esc)' : '编辑当前展示文档的临时草稿'} onClick={() => editorStatus.editing ? editor.current?.stopEditing() : editor.current?.startEditing()}><Pencil size={14} /><span>{editorStatus.editing ? '返回阅读' : '编辑'}</span></button>
      </div>}
      {boundBook && !editorStatus.editing && <FormatContextBar format={activeFormat} />}
      {documentSearch.isOpen && <DocumentSearchBar query={documentSearch.query} onQueryChange={documentSearch.setQuery}
        caseSensitive={documentSearch.caseSensitive} onCaseSensitiveChange={documentSearch.setCaseSensitive}
        ignoreWhitespace={documentSearch.ignoreWhitespace} onIgnoreWhitespaceChange={documentSearch.setIgnoreWhitespace}
        total={documentSearch.total} activeIndex={documentSearch.activeIndex} truncated={documentSearch.truncated}
        searching={documentSearch.searching} focusKey={documentSearch.focusKey}
        onNext={documentSearch.next} onPrevious={documentSearch.previous} onClose={closeFind} onSearchCode={searchCode} />}
      <div className={'workspace-editor-area' + (activeFile ? '' : ' workspace-no-file')}>
      <JsonEditor ref={editor} model={model} documentKey={documentKey} onEditorStatus={setEditorStatus} fontSize={settings.fontSize} colorTheme={settings.colorTheme} target={navigation} searchMatch={documentSearch.match} onFind={boundBook ? openFind : undefined} onPosition={onPosition} onBoundary={onBoundary} onReadingWindow={onReadingWindow} onReadingEnd={onReadingEnd} />
      {!boundBook && !activeFile?.template && !editorStatus.editing && <div className="workspace-empty">
        <FileJson size={36} /><strong>{activeFile ? activeFile.name : '工作区'}</strong>
        <span>{activeFile ? '为这个文件导入一份文档，或双击编辑区开始编辑。' : '在左侧新建或打开文件，也可以直接导入文档。'}</span>
        <button className="button primary" disabled={!hydrated || busy} onClick={() => openImport(activeFile?.id ?? null)}><Upload size={15} />导入文档</button>
      </div>}
      </div>
      {settings.showOutput && <section className="bottom-panel">
        <div className="panel-tabs"><button className={'panel-tab' + (panelTab === 'problems' ? ' active' : '')} onClick={() => setPanelTab('problems')}>问题{problems.length > 0 && <span className="problem-count">{problems.length}</span>}</button><button className={'panel-tab' + (panelTab === 'output' ? ' active' : '')} onClick={() => setPanelTab('output')}>输出</button><span className="spacer" /><span className="panel-source">Workbench</span><button className="icon-button" aria-label="清空输出" title="清空输出" onClick={() => setLogs([])}><Trash2 size={13} /></button><button className="icon-button" aria-label="关闭输出面板" onClick={() => changeSettings({ showOutput: false })}><X size={15} /></button></div>
        <div className="panel-body" role="log">{(panelTab === 'output' ? logs.slice(-4) : problems).map((entry, index) => <div className="log-line" key={index}><span className="log-time">{entry.time}</span><span className={'log-level' + (entry.warning ? ' log-warning' : '')}>{entry.warning ? '[warn]' : '[info]'}</span><span>{entry.message}</span></div>)}{panelTab === 'problems' && !problems.length && <div className="log-line muted">未检测到问题。</div>}</div>
      </section>}
    </main>
    <footer className="statusbar">
      <div className="status-group"><span className="status-local"><Braces size={13} /></span><span className="status-item">本地工作区</span><span className="status-item status-ready"><Check size={12} />就绪</span></div>
      <div className="status-group">
        <button className="status-item status-parking" title={parked ? '返回原定位 (F8)' : '定位到纯工作区域 (F8)'} aria-label={parked ? '返回阅读位置' : '定位纯工作区域'} onClick={toggleParking}><ShieldCheck size={13} /></button>
        <PositionIndicator ref={positionIndicator} onLocate={openQuick} />
        {boundBook && !parked && !editorStatus.editing && <span className="status-item status-progress" role="meter" aria-label={currentSection ? '当前章节进度' : '全文进度'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress * 10) / 10} aria-valuetext={progressDescription} title={progressDescription}>{progressLabel}</span>}
        <button className="status-item" onClick={() => setModal('settings')}>空格: 2</button><span className="status-item">UTF-8</span><span className="status-item">LF</span><span className="status-item status-language">{activeTab === 'reader' ? displayFormat.language : 'JSON'}</span><span className="status-item">{editorStatus.editing ? '编辑' : '阅读'}</span>
      </div>
    </footer>

    {modal === 'import' && <Modal title={importTarget ? '导入到 ' + importTarget.name : '导入本地文件'} onClose={() => { if (!busy) setModal(null); }} footer={<><span className="muted import-footer-note"><ShieldCheck size={14} /> 文件仅在当前浏览器处理</span><span className="spacer" /><button className="button subtle" onClick={() => setModal(null)} disabled={busy}>完成</button></>}>
      <div className="modal-content">
        <button className="import-zone" onClick={() => fileInput.current?.click()} disabled={busy} data-autofocus>
          {busy ? <Loader2 size={29} className="spin" /> : <Upload size={29} />}
          <strong>{busy ? '正在解析文件' : '选择文件，或拖放到这里'}</strong>
          <span>{busy ? importMessage : importTarget ? '文档将绑定到 ' + importTarget.name : '每份文档创建一个工作区文件，自动识别章节'}</span>
          {!busy && <div className="format-chips"><span className="format-chip">TXT</span><span className="format-chip">EPUB</span><span className="format-chip">PDF</span><span className="format-note">最大 100 MB / 文件</span></div>}
        </button>
        {busy && <div className="import-progress" aria-live="polite"><div className="progress-track"><div className="progress-bar" /></div><span>{importMessage}</span></div>}
        {importError && <div className="error-message" role="alert"><Info size={16} /><span style={{ whiteSpace: 'pre-line' }}>{importError}</span></div>}
        {importNotice && <div className="info-message" role="status"><Info size={16} /><span style={{ whiteSpace: 'pre-line' }}>{importNotice}</span></div>}
        {importTarget?.bookId && <p className="field-hint">导入成功后替换此文件的阅读内容，从新文档开头开始；其他文件不受影响。</p>}
        <p className="field-hint">PDF 支持提取已有文字；扫描版需先完成 OCR。真实书名只在此窗口显示，左侧使用你设置的文件名。</p>
        <div className="library-heading"><span>已绑定文档</span><span className="muted">{libraryFiles.length} 个</span></div>
        {libraryFiles.length ? <div className="library-list">{libraryFiles.map(({ file, source }) => <div className="library-row" key={file.id}>
          <FileJson size={22} className="muted" /><div className="library-detail"><div className="library-name">{source.name}</div><div className="library-meta">{source.format.toUpperCase()} · {formatSize(source.size)} · {source.chapters.length ? source.chapters.length + ' 个章节' : '无章节目录'}</div><div className="library-path">{workspacePath(workspace, file.id).join(' / ')}</div></div>
          <div className="library-actions"><button className="button subtle" disabled={busy} onClick={() => openFile(file.id)}>打开</button><button className="button subtle" disabled={busy} onClick={() => openImport(file.id)}>更换文档</button><button className="icon-button" disabled={busy} aria-label={'移除文件 ' + file.name} title="移除文件（可撤销）" onClick={() => deleteNode(file.id)}><Trash2 size={15} /></button></div>
        </div>)}</div> : <div className="library-empty"><Files size={21} /><span>在左侧新建文件后，可以为每个文件导入文档。</span></div>}

      </div>
    </Modal>}

    {modal === 'quick' && <Modal title="转到符号" className="quick-picker" onClose={() => setModal(null)} footer={<div className="quick-footer"><span><span className="kbd">↑ ↓</span> 选择</span><span><span className="kbd">Enter</span> 定位</span><span><span className="kbd">Esc</span> 关闭</span></div>}>
      <div className="quick-search"><Search size={18} /><input data-autofocus aria-label="搜索章节名称或编号" placeholder="输入章节编号或原始标题…" value={query} onChange={event => { setQuery(event.target.value); setQuickSelection(0); }} onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setQuickSelection(previous => Math.min(Math.max(0, filteredChapters.length - 1), previous + 1)); }
        if (event.key === 'ArrowUp') { event.preventDefault(); setQuickSelection(previous => Math.max(0, previous - 1)); }
        if (!query && event.key === 'Home') { event.preventDefault(); setQuickSelection(0); }
        if (!query && event.key === 'End') { event.preventDefault(); setQuickSelection(Math.max(0, filteredChapters.length - 1)); }
        if (event.key === 'Enter' && filteredChapters[quickSelection]) { event.preventDefault(); jumpChapter(filteredChapters[quickSelection].chapter); }
      }} /></div>
      <ChapterQuickList items={filteredChapters} selectedIndex={quickSelection} total={sections.length} onSelect={jumpChapter} onSelectionChange={setQuickSelection} />
    </Modal>}

    {modal === 'settings' && (
      <Modal
        title="工作区设置"
        className="settings-modal"
        onClose={() => setModal(null)}
        footer={<>
          <span className="muted">设置自动保存在此浏览器</span>
          <span className="spacer" />
          <button className="button primary" onClick={() => setModal(null)}>完成</button>
        </>}
      >
        <ReaderSettingsPanel
          settings={{ ...settings, displayFormat: activeFormat }}
          onChange={changeSettings}
          onShortcutChange={update => setSettings(previous => ({ ...previous, ...update }))}
          onColorThemeChange={colorTheme => setSettings(previous => ({ ...previous, colorTheme }))}
          notify={notify}
          onHelp={() => setModal('help')}
        />
      </Modal>
    )}

    {modal === 'help' && <Modal title="工作区使用说明" onClose={() => setModal(null)}>
      <div className="modal-content"><p className="modal-description">左侧资源管理器可新建文件和文件夹，支持嵌套目录。右键可重命名、删除或为文件导入文档；删除后可点资源管理器顶部「撤销删除」。关闭标签只关闭视图，不删除文件。文件树、导入文档与各自阅读进度会自动保存在当前浏览器。</p>
        <p className="modal-description">导入本地文本后，可在编辑区右上角切换 JSON、Markdown、日志、Python、SQL、YAML、XML、HTML、数据集、Notebook、测试报告和接口调试视图。各格式共用原文片段与穿插节奏，全文不作改写；切换格式会保留章节和阅读位置。</p>
        <p className="modal-description">双击正文或点「编辑」即可输入、删除、粘贴。编辑时显示真实源码，Z / E 正常输入字母；按 Esc 返回原文阅读，再点「编辑」可继续草稿。工具栏支持撤销、重做和「恢复原文」，恢复也可撤销。草稿仅保留在本次页面中，不修改导入的书籍；刷新后清除。</p>
        <div className="shortcuts-grid help-shortcuts">
          {READING_SHORTCUTS.map(shortcut => (
            <Fragment key={shortcut.key}>
              <span>{shortcut.target}正文，第一行贴齐顶部</span>
              <span className="kbd">{readingKeyLabel(settings[shortcut.key])}</span>
            </Fragment>
          ))}
          <span>导入文件</span><span className="kbd">{mod} O</span>
          <span>搜索章节 / 转到符号</span><span className="kbd">{mod} ⇧ O</span>
          <span>查找当前文档全文（编辑时查找代码）</span><span className="kbd">{mod} F</span>
          <span>退出编辑，返回阅读</span><span className="kbd">Esc</span>
          <span>撤销 / 重做编辑</span><span className="kbd">{mod} Z / {mod} ⇧ Z</span>
          <span>纯工作区域 / 返回原位置</span><span className="kbd">F8</span>
          <span>章内下一个原文片段</span><span className="kbd">Alt ↓</span>
          <span>章内上一个原文片段</span><span className="kbd">Alt ↑</span>
          <span>切换侧栏</span><span className="kbd">{mod} B</span>
        </div>
        <div className="info-message"><Info size={16} /><span>每个章节独立显示，鼠标滚动不会切章。使用向下跳转键到达章末后会先提示，再按一次进入下一章；也可通过大纲或章节搜索切换。长章节会在本章内随滚动加载；无目录的文件保持连续浏览。正文、进度和显示名称保存在此浏览器中，清除网站数据会移除这些本地副本。浏览器占用某些快捷键时，可使用界面按钮。</span></div>
      </div>
    </Modal>}
    {dragging && <div className="drop-overlay"><Upload size={42} /><h2>松开以导入本地文件</h2><p>TXT · EPUB · PDF</p></div>}
    {toast && <div className="toast" role="status"><Check size={16} /><span>{toast}</span><button className="icon-button" aria-label="关闭提示" onClick={() => setToast('')}><X size={14} /></button></div>}
  </div>;
}
