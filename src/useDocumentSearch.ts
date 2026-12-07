import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { prepareBookSearch, searchBook, type BookSearchMatch, type BookSearchResult } from './lib/book-search';

interface Options {
  documentId: string;
  text: string;
  pdf: boolean;
  hideMetadata: boolean;
  enabled: boolean;
  position: number;
  onNavigate: (match: BookSearchMatch) => void;
}
interface SearchState {
  documentId: string;
  open: boolean;
  query: string;
  caseSensitive: boolean;
  ignoreWhitespace: boolean;
  focusKey: number;
}
const EMPTY_RESULTS: BookSearchResult = { matches: [], truncated: false };

/** Search original text, independent of chapters, display formats and windowing. */
export function useDocumentSearch({ documentId, text, pdf, hideMetadata, enabled, position, onNavigate }: Options) {
  const defaults = useMemo<SearchState>(() => ({ documentId, open: false, query: '',
    caseSensitive: false, ignoreWhitespace: pdf, focusKey: 0 }), [documentId, pdf]);
  const [stored, setStored] = useState(defaults);
  const state = stored.documentId === documentId ? stored : defaults;
  const update = (patch: Partial<SearchState>) => setStored(previous => ({
    ...(previous.documentId === documentId ? previous : defaults), ...patch,
  }));
  const isOpen = enabled && state.open;
  const deferredQuery = useDeferredValue(state.query);
  const searching = state.query !== deferredQuery;
  // A closed or empty search must not scan the book. Keep one lazy index so
  // reopening search reuses it; changing documents/options releases the cache.
  const getIndex = useMemo(() => {
    let index: ReturnType<typeof prepareBookSearch> | undefined;
    return () => index ??= prepareBookSearch(text, {
      caseSensitive: state.caseSensitive, ignoreWhitespace: state.ignoreWhitespace,
      normalizeCompatibility: pdf, hideMetadata,
    });
  }, [documentId, text, pdf, hideMetadata, state.caseSensitive, state.ignoreWhitespace]);
  const result = useMemo(() => {
    const hasQuery = state.ignoreWhitespace ? /\S/u.test(deferredQuery) : deferredQuery.length > 0;
    return isOpen && hasQuery ? searchBook(getIndex(), deferredQuery) : EMPTY_RESULTS;
  }, [isOpen, getIndex, deferredQuery, state.ignoreWhitespace]);
  const [selection, setSelection] = useState<{ result: BookSearchResult; index: number }>({ result: EMPTY_RESULTS, index: -1 });
  const activeIndex = !searching && selection.result === result ? selection.index : -1;
  const current = useRef({ position, onNavigate });
  current.current = { position, onNavigate };

  useEffect(() => {
    // Commit the reset when switching files. Merely rendering defaults would
    // resurrect the previous file's query on return and override its bookmark.
    setStored(previous => previous.documentId !== documentId ? defaults
      : !enabled && previous.open ? { ...previous, open: false } : previous);
  }, [documentId, defaults, enabled]);

  useEffect(() => {
    if (!isOpen || searching) return;
    let selected = result.matches.findIndex(match => match.to > current.current.position);
    if (selected < 0 && result.matches.length) selected = 0;
    setSelection({ result, index: selected });
    if (selected >= 0) current.current.onNavigate(result.matches[selected]);
    // Navigation updates reading progress and history. Those updates must not
    // choose another match or take focus away from the search field.
  }, [isOpen, result, searching]);

  const move = (direction: 1 | -1) => {
    if (!isOpen || searching || !result.matches.length) return;
    const selected = (activeIndex + direction + result.matches.length) % result.matches.length;
    setSelection({ result, index: selected });
    current.current.onNavigate(result.matches[selected]);
  };

  return {
    isOpen, query: state.query, caseSensitive: state.caseSensitive,
    ignoreWhitespace: state.ignoreWhitespace, focusKey: state.focusKey,
    total: searching ? 0 : result.matches.length, activeIndex,
    truncated: result.truncated, searching,
    match: isOpen && activeIndex >= 0 ? result.matches[activeIndex] : null,
    open: () => setStored(previous => {
      const value = previous.documentId === documentId ? previous : defaults;
      return { ...value, open: true, focusKey: value.focusKey + 1 };
    }),
    close: () => update({ open: false }),
    setQuery: (query: string) => update({ query }),
    setCaseSensitive: (caseSensitive: boolean) => update({ caseSensitive }),
    setIgnoreWhitespace: (ignoreWhitespace: boolean) => update({ ignoreWhitespace }),
    next: () => move(1), previous: () => move(-1),
  };
}
