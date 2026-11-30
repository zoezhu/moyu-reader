import { useCallback, useEffect, useRef, useState } from 'react';
import type { Book, DisplayFormat, WorkspaceState } from './types';
import { getBooks, getWorkspace, saveWorkspace, saveWorkspaceImport } from './lib/storage';
import { createInitialWorkspace, normalizeWorkspace } from './lib/workspace';

interface Options {
  initialFormat: DisplayFormat;
  notify: (message: string) => void;
  log: (message: string, warning?: boolean) => void;
}

/** Serialize tree writes so a slow earlier save cannot undo a later action. */
export function useWorkspace({ initialFormat, notify, log }: Options) {
  const [books, setBooks] = useState<Book[]>([]);
  const [workspace, setWorkspace] = useState(() => createInitialWorkspace([], initialFormat));
  const [hydrated, setHydrated] = useState(false);
  const workspaceRef = useRef(workspace);
  const initial = useRef(initialFormat);
  const saves = useRef<Promise<void>>(Promise.resolve());
  const ready = useRef(false);
  const storageReady = useRef(false);
  const warned = useRef(false);

  const saveFailed = useCallback(() => {
    // A failed import may exist only in memory. Persisting a later tree alone
    // would overwrite the old binding with a book that was never saved.
    storageReady.current = false;
    if (!warned.current) {
      warned.current = true;
      notify('本地保存不可用，当前更改仅在本次页面中保留。');
      log('Workspace changes are available for this session only', true);
    }
  }, [log, notify]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      let savedBooks: Book[] = [];
      let stored: unknown;
      try {
        savedBooks = await getBooks();
        stored = await getWorkspace();
        storageReady.current = true;
      } catch { if (alive) saveFailed(); }
      if (!alive) return;
      const restored = normalizeWorkspace(stored, savedBooks, initial.current);
      setBooks(savedBooks);
      workspaceRef.current = restored;
      setWorkspace(restored);
      ready.current = true;
      setHydrated(true);
      // A failed read is not an empty workspace. Never overwrite unknown saved
      // data with the session fallback; a reload can retry the original state.
      if (storageReady.current) saves.current = saveWorkspace(restored).catch(saveFailed);
      log(savedBooks.length ? `${savedBooks.length} local document(s) restored` : 'Local workspace ready');
    })();
    return () => { alive = false; ready.current = false; };
  }, [log, saveFailed]);

  const updateWorkspace = useCallback((transform: (previous: WorkspaceState) => WorkspaceState, importedBook?: Book) => {
    if (!ready.current) throw new Error('工作区正在载入，请稍后重试。');
    const next = transform(workspaceRef.current);
    workspaceRef.current = next;
    setWorkspace(next);
    if (importedBook) setBooks(previous => [importedBook, ...previous.filter(book => book.id !== importedBook.id)]);
    if (storageReady.current) saves.current = saves.current.then(() => {
      // Earlier queued writes can fail after this action was enqueued.
      if (!storageReady.current) return;
      return importedBook ? saveWorkspaceImport(next, importedBook) : saveWorkspace(next);
    }).catch(saveFailed);
    return next;
  }, [saveFailed]);

  return { books, workspace, workspaceRef, hydrated, updateWorkspace };
}
