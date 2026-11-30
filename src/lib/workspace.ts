import { demoBook } from '../data/demo';
import type { Book, DisplayFormat, WorkspaceFileNode, WorkspaceNode, WorkspaceState, WorkspaceTrashEntry } from '../types';
import { displayFileName, isDisplayFormat } from './display-formats';
import { readActiveBook } from './storage';

const MAX_NAME_LENGTH = 120;
const invalidName = /[\\/:*?"<>|\u0000-\u001f\u007f]/u;
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();

function validName(value: string): string {
  const name = value.trim().normalize('NFC');
  if (!name || name === '.' || name === '..') throw new Error('请输入有效的文件或文件夹名称。');
  if (name.length > MAX_NAME_LENGTH) throw new Error('名称最多为 120 个字符。');
  if (invalidName.test(name)) throw new Error('名称不能包含 / \\ : * ? " < > | 或控制字符。');
  return name;
}

function repairedName(value: unknown, kind: WorkspaceNode['kind']): string {
  const fallback = kind === 'folder' ? 'new-folder' : 'untitled.json';
  if (typeof value !== 'string') return fallback;
  const name = value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, '_').trim().normalize('NFC').slice(0, MAX_NAME_LENGTH);
  return !name || name === '.' || name === '..' ? fallback : name;
}

function uniqueName(nodes: WorkspaceNode[], name: string, parentId: string | null, kind: WorkspaceNode['kind']): string {
  const used = new Set(nodes.filter(node => node.parentId === parentId).map(node => nameKey(node.name)));
  if (!used.has(nameKey(name))) return name;
  const lastDot = kind === 'file' ? name.lastIndexOf('.') : -1;
  const dot = lastDot > 0 && name.length - lastDot <= 20 ? lastDot : -1;
  const extension = dot > 0 ? name.slice(dot) : '';
  const stem = dot > 0 ? name.slice(0, dot) : name;
  for (let number = 2; ; number++) {
    const suffix = ` (${number})`;
    const candidate = stem.slice(0, Math.max(1, MAX_NAME_LENGTH - extension.length - suffix.length)) + suffix + extension;
    if (!used.has(nameKey(candidate))) return candidate;
  }
}

function assertAvailableName(state: WorkspaceState, name: string, parentId: string | null, exceptId?: string) {
  if (state.nodes.some(node => node.id !== exceptId && node.parentId === parentId && nameKey(node.name) === nameKey(name))) {
    throw new Error('此文件夹中已存在同名文件或文件夹。');
  }
}

function newId(prefix: string) { return `${prefix}-${crypto.randomUUID()}`; }

export function inferDisplayFormat(name: string, fallback: DisplayFormat = 'json'): DisplayFormat {
  const extension = name.split('.').at(-1)?.toLowerCase();
  const formats: Record<string, DisplayFormat> = {
    json: 'json', md: 'markdown', markdown: 'markdown', log: 'log', py: 'python', sql: 'sql',
    yml: 'yaml', yaml: 'yaml', xml: 'xml', html: 'html', htm: 'html', csv: 'dataset',
    ipynb: 'notebook', test: 'tests', http: 'http',
  };
  return name.includes('.') && extension && Object.hasOwn(formats, extension) ? formats[extension] : fallback;
}

export function getWorkspaceFile(state: WorkspaceState, id: string | null | undefined): WorkspaceFileNode | undefined {
  return state.nodes.find((node): node is WorkspaceFileNode => node.kind === 'file' && node.id === id);
}

export function workspaceFileForBook(state: WorkspaceState, bookId: string): WorkspaceFileNode | undefined {
  return state.nodes.find((node): node is WorkspaceFileNode => node.kind === 'file' && node.bookId === bookId);
}

function ancestors(nodes: WorkspaceNode[], id: string | null): string[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const result: string[] = [];
  const seen = new Set<string>();
  let parent = id;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const node = byId.get(parent);
    if (!node || node.kind !== 'folder') break;
    result.push(parent);
    parent = node.parentId;
  }
  return result;
}

export function workspacePath(state: WorkspaceState, id: string | null | undefined): string[] {
  const byId = new Map(state.nodes.map(node => [node.id, node]));
  const result: string[] = [];
  const seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const node = byId.get(current);
    if (!node) break;
    result.unshift(node.name);
    current = node.parentId;
  }
  return result;
}

export function createInitialWorkspace(books: Book[], format: DisplayFormat = 'json', activeBookId = readActiveBook()): WorkspaceState {
  const nodes: WorkspaceNode[] = [
    { id: 'folder:config', kind: 'folder', name: 'config', parentId: null },
    { id: 'file:schema', kind: 'file', name: 'schema.json', parentId: 'folder:config', displayFormat: 'json', template: 'schema' },
    { id: 'file:settings', kind: 'file', name: 'settings.json', parentId: 'folder:config', displayFormat: 'json', template: 'settings' },
    { id: 'folder:responses', kind: 'folder', name: 'responses', parentId: null },
  ];
  const seen = new Set<string>();
  for (const book of [demoBook, ...books]) {
    if (seen.has(book.id)) continue;
    seen.add(book.id);
    const name = uniqueName(nodes, repairedName(displayFileName(book.alias, format), 'file'), 'folder:responses', 'file');
    nodes.push({ id: `file:book:${book.id}`, kind: 'file', name, parentId: 'folder:responses', displayFormat: format, bookId: book.id });
  }
  const active = nodes.find((node): node is WorkspaceFileNode => node.kind === 'file' && node.bookId === activeBookId)
    ?? nodes.find((node): node is WorkspaceFileNode => node.kind === 'file' && node.bookId === demoBook.id)!;
  return {
    version: 1, nodes, activeFileId: active.id,
    openFileIds: [active.id, 'file:schema', 'file:settings'],
    expandedFolderIds: ['folder:responses'], trash: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNodes(value: unknown, bookIds: Set<string>, usedIds: Set<string>): WorkspaceNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: WorkspaceNode[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || usedIds.has(item.id)
      || (item.kind !== 'file' && item.kind !== 'folder')) continue;
    usedIds.add(item.id);
    const base = { id: item.id, parentId: typeof item.parentId === 'string' ? item.parentId : null, name: repairedName(item.name, item.kind) };
    if (item.kind === 'folder') nodes.push({ ...base, kind: 'folder' });
    else nodes.push({
      ...base, kind: 'file', displayFormat: isDisplayFormat(item.displayFormat) ? item.displayFormat : inferDisplayFormat(base.name),
      ...(typeof item.bookId === 'string' && bookIds.has(item.bookId) ? { bookId: item.bookId } : {}),
      ...(item.template === 'schema' || item.template === 'settings' ? { template: item.template } : {}),
    });
  }
  return nodes;
}

/** Detach invalid parents/cycles rather than dropping a recoverable file. */
function repairNodes(input: WorkspaceNode[], external: WorkspaceNode[] = [], keepMissingParents = false): WorkspaceNode[] {
  const nodes = input.map(node => ({ ...node }));
  const byId = new Map([...external, ...nodes].map(node => [node.id, node]));
  for (const node of nodes) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (node.parentId === node.id || (node.parentId && (parent ? parent.kind !== 'folder' : !keepMissingParents))) node.parentId = null;
  }
  const done = new Set(external.map(node => node.id));
  for (const node of nodes) {
    const chain = new Set<string>();
    let current: WorkspaceNode | undefined = node;
    while (current && !done.has(current.id)) {
      chain.add(current.id);
      if (current.parentId && chain.has(current.parentId)) { current.parentId = null; break; }
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    for (const id of chain) done.add(id);
  }
  const named: WorkspaceNode[] = [...external];
  for (const node of nodes) {
    node.name = uniqueName(named, node.name, node.parentId, node.kind);
    named.push(node);
  }
  return nodes;
}

function validIds(value: unknown, allowed: Set<string>): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && allowed.has(id)))] : [];
}

export function normalizeWorkspace(value: unknown, books: Book[], format: DisplayFormat = 'json', activeBookId = readActiveBook()): WorkspaceState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.nodes)) return createInitialWorkspace(books, format, activeBookId);
  const bookIds = new Set([demoBook.id, ...books.map(book => book.id)]);
  const usedIds = new Set<string>();
  const nodes = repairNodes(readNodes(value.nodes, bookIds, usedIds));
  const files = new Set(nodes.filter(node => node.kind === 'file').map(node => node.id));
  const folders = new Set(nodes.filter(node => node.kind === 'folder').map(node => node.id));
  const openFileIds = validIds(value.openFileIds, files);
  const activeFileId = value.activeFileId === null ? null
    : typeof value.activeFileId === 'string' && files.has(value.activeFileId) ? value.activeFileId
      : openFileIds.at(-1) ?? nodes.find(node => node.kind === 'file')?.id ?? null;
  if (activeFileId && !openFileIds.includes(activeFileId)) openFileIds.push(activeFileId);
  const trash: WorkspaceTrashEntry[] = [];
  const entryIds = new Set<string>();
  if (Array.isArray(value.trash)) for (const item of value.trash) {
    if (!isRecord(item)) continue;
    // A parent can live in another trash entry and be restored first. Preserve
    // that original link until restoration can resolve it against the live tree.
    const removed = repairNodes(readNodes(item.nodes, bookIds, usedIds), [], true);
    if (!removed.length) continue;
    let id = typeof item.id === 'string' && item.id ? item.id : newId('trash');
    if (entryIds.has(id)) id = newId('trash');
    entryIds.add(id);
    trash.push({ id, nodes: removed, deletedAt: typeof item.deletedAt === 'number' && Number.isFinite(item.deletedAt) && item.deletedAt >= 0 ? item.deletedAt : 0 });
  }
  return { version: 1, nodes, activeFileId, openFileIds, expandedFolderIds: validIds(value.expandedFolderIds, folders), trash };
}

export function createWorkspaceNode(state: WorkspaceState, kind: WorkspaceNode['kind'], parentId: string | null, value: string, format: DisplayFormat = 'json'): WorkspaceState {
  const name = validName(value);
  if (parentId && !state.nodes.some(node => node.id === parentId && node.kind === 'folder')) throw new Error('目标文件夹不存在。');
  assertAvailableName(state, name, parentId);
  const id = newId(kind);
  const node: WorkspaceNode = kind === 'folder' ? { id, kind, name, parentId }
    : { id, kind, name, parentId, displayFormat: inferDisplayFormat(name, format) };
  const nodes = [...state.nodes, node];
  const next = { ...state, nodes, expandedFolderIds: [...new Set([...state.expandedFolderIds, ...ancestors(nodes, kind === 'folder' ? id : parentId)])] };
  return kind === 'file' ? openWorkspaceFile(next, id) : next;
}

export function renameWorkspaceNode(state: WorkspaceState, id: string, value: string): WorkspaceState {
  const node = state.nodes.find(item => item.id === id);
  if (!node) throw new Error('文件或文件夹不存在。');
  const name = validName(value);
  assertAvailableName(state, name, node.parentId, id);
  return { ...state, nodes: state.nodes.map(item => item.id !== id ? item : item.kind === 'folder'
    ? { ...item, name } : { ...item, name, displayFormat: inferDisplayFormat(name, item.displayFormat) }) };
}

export function removeWorkspaceNode(state: WorkspaceState, id: string): WorkspaceState {
  if (!state.nodes.some(node => node.id === id)) return state;
  const children = new Map<string, string[]>();
  for (const node of state.nodes) if (node.parentId) children.set(node.parentId, [...children.get(node.parentId) ?? [], node.id]);
  const removed = new Set<string>();
  const pending = [id];
  while (pending.length) {
    const next = pending.pop()!;
    if (removed.has(next)) continue;
    removed.add(next);
    pending.push(...children.get(next) ?? []);
  }
  const nodes = state.nodes.filter(node => !removed.has(node.id));
  const openFileIds = state.openFileIds.filter(file => !removed.has(file));
  return {
    ...state, nodes, openFileIds,
    activeFileId: state.activeFileId && removed.has(state.activeFileId) ? openFileIds.at(-1) ?? null : state.activeFileId,
    expandedFolderIds: state.expandedFolderIds.filter(folder => !removed.has(folder)),
    trash: [...state.trash, { id: newId('trash'), nodes: state.nodes.filter(node => removed.has(node.id)), deletedAt: Date.now() }],
  };
}

export function restoreLastWorkspaceDelete(state: WorkspaceState): WorkspaceState {
  const entry = state.trash.at(-1);
  if (!entry) return state;
  const used = new Set(state.nodes.map(node => node.id));
  const ids = new Map(entry.nodes.map(node => [node.id, used.has(node.id) ? newId(node.kind) : node.id]));
  const restored = repairNodes(entry.nodes.map(node => ({
    ...node, id: ids.get(node.id)!, parentId: node.parentId ? ids.get(node.parentId) ?? node.parentId : null,
  })), state.nodes);
  const nodes = [...state.nodes, ...restored];
  const next: WorkspaceState = {
    ...state, nodes, trash: state.trash.slice(0, -1),
    expandedFolderIds: [...new Set([...state.expandedFolderIds, ...restored.flatMap(node => ancestors(nodes, node.kind === 'folder' ? node.id : node.parentId))])],
  };
  const file = restored.find(node => node.kind === 'file');
  return file ? openWorkspaceFile(next, file.id) : next;
}

export function openWorkspaceFile(state: WorkspaceState, id: string): WorkspaceState {
  const file = getWorkspaceFile(state, id);
  if (!file) return state;
  return {
    ...state, activeFileId: id,
    openFileIds: state.openFileIds.includes(id) ? state.openFileIds : [...state.openFileIds, id],
    expandedFolderIds: [...new Set([...state.expandedFolderIds, ...ancestors(state.nodes, file.parentId)])],
  };
}

export function closeWorkspaceFile(state: WorkspaceState, id: string): WorkspaceState {
  const index = state.openFileIds.indexOf(id);
  if (index < 0) return state;
  const openFileIds = state.openFileIds.filter(file => file !== id);
  return {
    ...state, openFileIds,
    activeFileId: state.activeFileId === id ? openFileIds[Math.min(index, openFileIds.length - 1)] ?? null : state.activeFileId,
  };
}
