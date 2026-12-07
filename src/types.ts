export type BookFormat = 'txt' | 'epub' | 'pdf';
export type ReadingDirection = -1 | 1;
export type ColorTheme = 'cursor-dark' | 'cursor-light';
export type DisplayFormat = 'json' | 'markdown' | 'log' | 'python' | 'sql' | 'yaml' | 'xml' | 'html' | 'dataset' | 'notebook' | 'tests' | 'http';
export type ReadingEncoding = 'json' | 'raw' | 'sql' | 'xml' | 'csv';

export interface Chapter {
  id: string;
  title: string;
  offset: number;
  level: number;
}

/** A non-overlapping chapter view; chunk indices remain relative to the whole book. */
export interface ReadingSection extends Chapter {
  startChunk: number;
  endChunk: number;
  endOffset: number;
}

export interface Book {
  id: string;
  name: string;
  alias: string;
  format: BookFormat;
  text: string;
  chapters: Chapter[];
  importedAt: number;
  size: number;
  warnings: string[];
}

interface WorkspaceNodeBase {
  id: string;
  name: string;
  parentId: string | null;
}

export interface WorkspaceFolderNode extends WorkspaceNodeBase {
  kind: 'folder';
}

export interface WorkspaceFileNode extends WorkspaceNodeBase {
  kind: 'file';
  displayFormat: DisplayFormat;
  bookId?: string;
  /** Initial work content before a document is imported into this file. */
  template?: 'schema' | 'settings';
}

export type WorkspaceNode = WorkspaceFolderNode | WorkspaceFileNode;

export interface WorkspaceTrashEntry {
  id: string;
  nodes: WorkspaceNode[];
  deletedAt: number;
}

export interface WorkspaceState {
  version: 1;
  nodes: WorkspaceNode[];
  activeFileId: string | null;
  openFileIds: string[];
  expandedFolderIds: string[];
  trash: WorkspaceTrashEntry[];
}

export interface ReadingProgress {
  bookId: string;
  sourceOffset: number;
  /** Last source position in each visited chapter; absent in older records. */
  chapterOffsets?: Record<string, number>;
  updatedAt: number;
}

export interface ReaderSettings {
  colorTheme: ColorTheme;
  displayFormat: DisplayFormat;
  fontSize: number;
  readingKey: string;
  previousReadingKey: string;
  bodyLength: number;
  workInterval: number;
  hideMetadata: boolean;
  showChapterTitles: boolean;
  showOutput: boolean;
  showSidebar: boolean;
}

export interface TextChunk {
  index: number;
  start: number;
  end: number;
  text: string;
  chapterId?: string;
}

export interface ReadingSlot {
  chunkIndex: number;
  line: number;
  from: number;
  to: number;
  sourceStart: number;
  sourceEnd: number;
  /** The literal representation in the display document; omitted means JSON. */
  encoding?: ReadingEncoding;
  /** Inclusive physical end line; original newlines may span several lines. */
  endLine?: number;
}

export interface ParkingZone {
  startLine: number;
  endLine: number;
}

export interface DocumentModel {
  format?: DisplayFormat;
  text: string;
  slots: ReadingSlot[];
  parkingZones: ParkingZone[];
  windowStart: number;
  windowEnd: number;
  totalChunks: number;
  rangeStart?: number;
  rangeEnd?: number;
  /** Structural chrome applies equally to work records and source records. */
  lineStyles?: { line: number; kind: string }[];
}
