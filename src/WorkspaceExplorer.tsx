import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronDown, ChevronRight, FilePlus2, Folder, FolderOpen, FolderPlus, MoreHorizontal, Pencil, RotateCcw, Trash2, Upload } from 'lucide-react';
import { createPortal } from 'react-dom';
import { FormatIcon } from './DisplayFormatControls';
import type { WorkspaceNode, WorkspaceState } from './types';
import './workspace-explorer.css';

interface Props {
  workspace: WorkspaceState;
  disabled?: boolean;
  onOpen: (id: string) => void;
  onCreate: (kind: 'file' | 'folder', parentId: string | null, name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onImport: (id: string) => void;
  onToggleFolder: (id: string) => void;
  onRestore: () => void;
}

type NameEditor = { kind: 'file' | 'folder'; parentId: string | null; id?: string; value: string; error: string };
type Menu = { id: string | null; x: number; y: number };
interface VisibleNode { node: WorkspaceNode; depth: number }
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function validateName(nodes: WorkspaceNode[], editor: NameEditor): string {
  const name = editor.value.trim().normalize('NFC');
  if (!name || name === '.' || name === '..') return '请输入有效名称';
  if (name.length > 120) return '名称最多 120 个字符';
  if (/[\\/:*?"<>|\u0000-\u001f]/u.test(name)) return '名称不能包含 / \\ : * ? " < > |';
  if (nodes.some(node => node.id !== editor.id && node.parentId === editor.parentId
    && node.name.normalize('NFC').toLocaleLowerCase() === name.toLocaleLowerCase())) return '此文件夹中已存在同名项目';
  return '';
}

export function WorkspaceExplorer({ workspace, disabled = false, onOpen, onCreate, onRename, onDelete, onImport, onToggleFolder, onRestore }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(workspace.activeFileId);
  const [nameEditor, setNameEditor] = useState<NameEditor | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const input = useRef<HTMLInputElement>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  const pendingSelection = useRef<{ parentId: string | null; name: string; kind: 'file' | 'folder' } | null>(null);
  const pendingFocus = useRef<{ id: string | null } | null>(null);
  const focusAfterDelete = useRef(false);
  const expanded = useMemo(() => new Set(workspace.expandedFolderIds), [workspace.expandedFolderIds]);
  const nodesById = useMemo(() => new Map(workspace.nodes.map(node => [node.id, node])), [workspace.nodes]);
  const children = useMemo(() => {
    const result = new Map<string | null, WorkspaceNode[]>();
    for (const node of workspace.nodes) {
      const siblings = result.get(node.parentId) ?? [];
      siblings.push(node);
      result.set(node.parentId, siblings);
    }
    for (const siblings of result.values()) siblings.sort((a, b) =>
      a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1);
    return result;
  }, [workspace.nodes]);
  const visible = useMemo(() => {
    const result: VisibleNode[] = [];
    const visited = new Set<string>();
    const visit = (parentId: string | null, depth: number) => {
      for (const node of children.get(parentId) ?? []) {
        if (visited.has(node.id)) continue;
        visited.add(node.id);
        result.push({ node, depth });
        if (node.kind === 'folder' && expanded.has(node.id)) visit(node.id, depth + 1);
      }
    };
    visit(null, 0);
    return result;
  }, [children, expanded]);
  const selected = selectedId ? nodesById.get(selectedId) : undefined;
  const selectedParent = selected?.kind === 'folder' ? selected.id : selected?.parentId ?? null;

  useEffect(() => { setSelectedId(workspace.activeFileId); }, [workspace.activeFileId]);
  useLayoutEffect(() => {
    const pending = pendingSelection.current;
    if (pending) {
      const created = workspace.nodes.find(node => node.parentId === pending.parentId && node.name === pending.name && node.kind === pending.kind);
      if (created) {
        pendingSelection.current = null;
        setSelectedId(created.id);
        rows.current.get(created.id)?.focus();
      }
    }
    if (selectedId && !nodesById.has(selectedId)) {
      const next = workspace.activeFileId ?? visible[0]?.node.id ?? null;
      setSelectedId(next);
      if (focusAfterDelete.current) {
        if (next) rows.current.get(next)?.focus(); else root.current?.focus();
      }
    }
    focusAfterDelete.current = false;
    if (nameEditor && (nameEditor.id ? !nodesById.has(nameEditor.id) : nameEditor.parentId && !nodesById.has(nameEditor.parentId))) setNameEditor(null);
    if (menu?.id && !nodesById.has(menu.id)) setMenu(null);
  }, [workspace.nodes, workspace.activeFileId, nodesById, visible, selectedId, nameEditor, menu]);

  useLayoutEffect(() => {
    if (!nameEditor) return;
    input.current?.focus();
    if (nameEditor.id) {
      const value = nameEditor.value;
      const extension = nameEditor.kind === 'file' ? value.lastIndexOf('.') : -1;
      input.current?.setSelectionRange(0, extension > 0 ? extension : value.length);
    }
  }, [nameEditor?.id, nameEditor?.parentId, nameEditor?.kind]);

  useLayoutEffect(() => {
    // Renaming temporarily replaces the tree row with an input. Wait until the
    // row is mounted again before restoring keyboard navigation to it.
    if (nameEditor || !pendingFocus.current) return;
    const requested = pendingFocus.current.id;
    pendingFocus.current = null;
    const id = requested && nodesById.has(requested) ? requested : null;
    setSelectedId(id);
    if (id) rows.current.get(id)?.focus(); else root.current?.focus();
  }, [nameEditor, nodesById]);

  useLayoutEffect(() => {
    if (!menu || !menuElement.current) return;
    const element = menuElement.current;
    const bounds = element.getBoundingClientRect();
    element.style.left = Math.max(6, Math.min(menu.x, window.innerWidth - bounds.width - 6)) + 'px';
    element.style.top = Math.max(6, Math.min(menu.y, window.innerHeight - bounds.height - 6)) + 'px';
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuElement.current?.contains(event.target)) setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  const focusRow = (id: string | null) => {
    setSelectedId(id);
    if (id) rows.current.get(id)?.focus(); else root.current?.focus();
  };
  const run = (action: () => void) => {
    setMenu(null);
    setError('');
    try { action(); } catch (reason) { setError(reason instanceof Error ? reason.message : '操作未完成，请重试'); }
  };
  const beginCreate = (kind: 'file' | 'folder', parentId: string | null) => {
    if (disabled) return;
    setError('');
    setMenu(null);
    if (parentId && !expanded.has(parentId)) onToggleFolder(parentId);
    setNameEditor({ kind, parentId, value: '', error: '' });
  };
  const beginRename = (node: WorkspaceNode) => {
    if (disabled) return;
    setMenu(null);
    setError('');
    setSelectedId(node.id);
    setNameEditor({ id: node.id, kind: node.kind, parentId: node.parentId, value: node.name, error: '' });
  };
  const commitName = () => {
    if (!nameEditor || disabled) return;
    const issue = validateName(workspace.nodes, nameEditor);
    if (issue) { setNameEditor({ ...nameEditor, error: issue }); input.current?.focus(); return; }
    const name = nameEditor.value.trim().normalize('NFC');
    try {
      if (nameEditor.id) {
        pendingFocus.current = { id: nameEditor.id };
        onRename(nameEditor.id, name);
      } else {
        pendingSelection.current = { parentId: nameEditor.parentId, name, kind: nameEditor.kind };
        onCreate(nameEditor.kind, nameEditor.parentId, name);
      }
      setNameEditor(null);
    } catch (reason) {
      pendingSelection.current = null;
      pendingFocus.current = null;
      setNameEditor({ ...nameEditor, error: reason instanceof Error ? reason.message : '名称保存失败' });
    }
  };
  const cancelName = () => {
    pendingFocus.current = { id: nameEditor?.id ?? selectedId };
    setNameEditor(null);
  };
  const remove = (id: string) => {
    if (disabled) return;
    focusAfterDelete.current = true;
    run(() => onDelete(id));
  };
  const showMenu = (event: MouseEvent, id: string | null, anchor = false) => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || nameEditor) return;
    setSelectedId(id);
    const bounds = event.currentTarget.getBoundingClientRect();
    setMenu({ id, x: anchor ? bounds.left : event.clientX, y: anchor ? bounds.bottom + 2 : event.clientY });
  };
  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>, node: WorkspaceNode) => {
    if (event.target !== event.currentTarget) return;
    event.stopPropagation();
    if (disabled) return;
    const index = visible.findIndex(item => item.node.id === node.id);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusRow(visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.node.id ?? null);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      focusRow((event.key === 'Home' ? visible[0] : visible.at(-1))?.node.id ?? null);
    } else if (event.key === 'ArrowRight' && node.kind === 'folder') {
      event.preventDefault();
      if (!expanded.has(node.id)) onToggleFolder(node.id);
      else if (children.get(node.id)?.[0]) focusRow(children.get(node.id)![0].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (node.kind === 'folder' && expanded.has(node.id)) onToggleFolder(node.id);
      else if (node.parentId) focusRow(node.parentId);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      run(() => node.kind === 'folder' ? onToggleFolder(node.id) : onOpen(node.id));
    } else if (event.key === 'F2') {
      event.preventDefault();
      beginRename(node);
    } else if (event.key === 'Delete' || (event.key === 'Backspace' && event.metaKey)) {
      event.preventDefault();
      remove(node.id);
    } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      setMenu({ id: node.id, x: bounds.left + 28, y: bounds.bottom });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setMenu(null);
    }
  };

  const renderNameEditor = (depth: number) => nameEditor && <div className="wx-name-editor" style={{ '--wx-depth': depth } as CSSProperties} key="name-editor">
    <div className="wx-name-row">
      <span className="wx-chevron-space" />
      {nameEditor.kind === 'folder' ? <Folder size={16} /> : <FilePlus2 size={16} />}
      <input ref={input} aria-label={nameEditor.id ? '重命名' : nameEditor.kind === 'folder' ? '新文件夹名称' : '新文件名称'}
        value={nameEditor.value} disabled={disabled} maxLength={121} spellCheck={false} autoComplete="off"
        placeholder={nameEditor.kind === 'folder' ? '文件夹名称' : '例如 api_config.json'}
        aria-invalid={!!nameEditor.error} aria-describedby={nameEditor.error ? 'workspace-name-error' : undefined}
        onChange={event => setNameEditor({ ...nameEditor, value: event.target.value, error: '' })}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); commitName(); }
          if (event.key === 'Escape') { event.preventDefault(); cancelName(); }
        }} />
    </div>
    {nameEditor.error ? <div className="wx-name-error" id="workspace-name-error" role="alert">{nameEditor.error}</div>
      : <div className="wx-name-help">Enter 确认 · Esc 取消</div>}
  </div>;

  const menuNode = menu?.id ? nodesById.get(menu.id) : undefined;
  return <section className="wx-explorer" aria-label="资源管理器">
    <div className="wx-heading">
      <span>资源管理器</span>
      <div className="wx-tools" onKeyDown={event => event.stopPropagation()}>
        <button className="wx-icon-button" aria-label="新建文件" title="新建文件" disabled={disabled} onClick={() => beginCreate('file', selectedParent)}><FilePlus2 size={15} /></button>
        <button className="wx-icon-button" aria-label="新建文件夹" title="新建文件夹" disabled={disabled} onClick={() => beginCreate('folder', selectedParent)}><FolderPlus size={15} /></button>
        <button className="wx-icon-button" aria-label="撤销删除" title="撤销上一次删除" disabled={disabled || !workspace.trash.length} onClick={() => run(onRestore)}><RotateCcw size={14} /></button>
      </div>
    </div>
    <div className="wx-root" ref={root} role="button" tabIndex={0} aria-label="工作区根目录"
      onClick={() => { setSelectedId(null); setMenu(null); }} onContextMenu={event => showMenu(event, null)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(null); }
        if (event.key === 'ArrowDown' && visible[0]) { event.preventDefault(); focusRow(visible[0].node.id); }
        if (event.key === 'Escape') { event.preventDefault(); setMenu(null); }
      }}>
      <ChevronDown size={14} /><span>WORKSPACE</span><span className="wx-local">LOCAL</span>
      <button className="wx-icon-button" tabIndex={-1} aria-label="根目录操作" title="根目录操作" disabled={disabled} onClick={event => showMenu(event, null, true)}><MoreHorizontal size={15} /></button>
    </div>
    <div className="wx-scroll" onContextMenu={event => { if (event.target === event.currentTarget) showMenu(event, null); }}
      onClick={event => { if (event.target === event.currentTarget) setSelectedId(null); }}>
      <div className="wx-tree" role="tree" aria-label="工作区文件" onKeyDown={event => event.stopPropagation()}
        onContextMenu={event => { if (event.target === event.currentTarget) showMenu(event, null); }}>
        {nameEditor && !nameEditor.id && nameEditor.parentId === null && renderNameEditor(0)}
        {visible.map(({ node, depth }) => <div className="wx-entry" key={node.id}>
          {nameEditor?.id === node.id ? renderNameEditor(depth) : <div
            ref={element => { if (element) rows.current.set(node.id, element); else rows.current.delete(node.id); }}
            className={'wx-row' + (selectedId === node.id ? ' is-selected' : '') + (workspace.activeFileId === node.id ? ' is-active' : '')}
            style={{ '--wx-depth': depth } as CSSProperties}
            role="treeitem" aria-label={node.name} aria-level={depth + 1} aria-selected={selectedId === node.id}
            aria-expanded={node.kind === 'folder' ? expanded.has(node.id) : undefined} aria-disabled={disabled || undefined}
            tabIndex={selectedId === node.id || (!selectedId && visible[0]?.node.id === node.id) ? 0 : -1}
            title={node.name} onKeyDown={event => onTreeKey(event, node)}
            onClick={() => { if (disabled) return; setSelectedId(node.id); run(() => node.kind === 'folder' ? onToggleFolder(node.id) : onOpen(node.id)); }}
            onContextMenu={event => showMenu(event, node.id)}>
            <span className="wx-guides" aria-hidden="true">{Array.from({ length: depth }, (_, index) => <i key={index} />)}</span>
            {node.kind === 'folder' ? <>{expanded.has(node.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{expanded.has(node.id) ? <FolderOpen size={16} /> : <Folder size={16} />}</>
              : <><span className="wx-chevron-space" /><FormatIcon format={node.displayFormat} /></>}
            <span className="wx-label">{node.name}</span>
            {node.kind === 'folder' && !!children.get(node.id)?.length && <span className="wx-count">{children.get(node.id)?.length}</span>}
            <span className="wx-row-actions">
              {node.kind === 'file' && <button className="wx-icon-button" tabIndex={-1} disabled={disabled} aria-label={'导入文档到 ' + node.name} title={node.bookId ? '更换文档' : '导入文档'} onClick={event => { event.stopPropagation(); run(() => onImport(node.id)); }}><Upload size={13} /></button>}
              <button className="wx-icon-button" tabIndex={-1} disabled={disabled} aria-label={node.name + ' 的操作'} title="更多操作" onClick={event => showMenu(event, node.id, true)}><MoreHorizontal size={15} /></button>
            </span>
          </div>}
          {node.kind === 'folder' && expanded.has(node.id) && nameEditor && !nameEditor.id && nameEditor.parentId === node.id && renderNameEditor(depth + 1)}
        </div>)}
      </div>
      {!workspace.nodes.length && !nameEditor && <div className="wx-empty">点击上方按钮新建文件或文件夹</div>}
      {error && <div className="wx-error" role="alert">{error}</div>}
    </div>
    {menu && createPortal(<div ref={menuElement} className="wx-context-menu" role="menu" aria-label={menuNode ? menuNode.name + ' 的操作菜单' : '根目录操作菜单'} style={{ left: menu.x, top: menu.y }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); setMenu(null); focusRow(menu.id); return; }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const items = Array.from(menuElement.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }
      }}>
      {(!menuNode || menuNode.kind === 'folder') && <>
        <button role="menuitem" disabled={disabled} onClick={() => beginCreate('file', menuNode?.id ?? null)}><FilePlus2 size={14} /><span>新建文件</span></button>
        <button role="menuitem" disabled={disabled} onClick={() => beginCreate('folder', menuNode?.id ?? null)}><FolderPlus size={14} /><span>新建文件夹</span></button>
      </>}
      {menuNode?.kind === 'file' && <button role="menuitem" disabled={disabled} onClick={() => run(() => onImport(menuNode.id))}><Upload size={14} /><span>{menuNode.bookId ? '更换文档' : '导入文档'}</span></button>}
      {menuNode && <>
        <div className="wx-menu-divider" role="separator" />
        <button role="menuitem" disabled={disabled} onClick={() => beginRename(menuNode)}><Pencil size={14} /><span>重命名</span><kbd>F2</kbd></button>
        <button role="menuitem" disabled={disabled} onClick={() => remove(menuNode.id)}><Trash2 size={14} /><span>删除</span><kbd>Del</kbd></button>
      </>}
      {!menuNode && <><div className="wx-menu-divider" role="separator" /><button role="menuitem" disabled={disabled || !workspace.trash.length} onClick={() => run(onRestore)}><RotateCcw size={14} /><span>撤销删除</span></button></>}
    </div>, document.body)}
  </section>;
}
