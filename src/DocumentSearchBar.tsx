import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import './document-search.css';

interface Props {
  query: string;
  onQueryChange: (value: string) => void;
  caseSensitive: boolean;
  onCaseSensitiveChange: (value: boolean) => void;
  ignoreWhitespace: boolean;
  onIgnoreWhitespaceChange: (value: boolean) => void;
  total: number;
  activeIndex: number;
  truncated: boolean;
  searching: boolean;
  focusKey: number;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
  onSearchCode: () => void;
}

/** Search controls stay mounted while results navigate between reading windows. */
export function DocumentSearchBar({ query, onQueryChange, caseSensitive, onCaseSensitiveChange,
  ignoreWhitespace, onIgnoreWhitespaceChange, total, activeIndex, truncated, searching, focusKey,
  onNext, onPrevious, onClose, onSearchCode }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const hasQuery = ignoreWhitespace ? /\S/u.test(query) : query.length > 0;
  const canNavigate = hasQuery && total > 0 && !searching;
  const count = truncated ? `${total}+` : String(total);
  const current = activeIndex >= 0 ? Math.min(activeIndex + 1, total) : 0;
  const status = !hasQuery ? '输入关键词' : searching ? '查找中…' : total ? `${current} / ${count}` : '无结果';

  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusKey]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // F8 remains a workspace shortcut even while the query field has focus.
    if (event.key === 'F8' && !event.nativeEvent.isComposing) return;
    // Typing Z/E and pressing Escape here must never move or park the reader.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    } else if (event.key === 'Enter' && event.target === input.current) {
      event.preventDefault();
      if (canNavigate) (event.shiftKey ? onPrevious : onNext)();
    }
  };

  return <div className="document-search" role="search" aria-label="当前文件全文查找" onKeyDown={handleKeyDown}>
    <span className="document-search-scope"><Search size={13} aria-hidden="true" />全文</span>
    <div className="document-search-field">
      <input ref={input} aria-label="查找全文" placeholder="查找" value={query}
        autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
        onChange={event => onQueryChange(event.target.value)} />
      <button type="button" className="document-search-toggle" aria-label="区分大小写" title="区分大小写"
        aria-pressed={caseSensitive} onClick={() => onCaseSensitiveChange(!caseSensitive)}>Aa</button>
      <button type="button" className="document-search-toggle document-search-whitespace" aria-label="忽略空格和换行"
        title="忽略空格和换行" aria-pressed={ignoreWhitespace} onClick={() => onIgnoreWhitespaceChange(!ignoreWhitespace)}>空白</button>
    </div>
    <span className={'document-search-status' + (hasQuery && !searching && !total ? ' is-empty' : '')}
      role="status" aria-live="polite" aria-atomic="true" title={truncated ? `仅列出前 ${total} 个匹配` : undefined}>{status}</span>
    <div className="document-search-actions">
      <button type="button" className="document-search-button" aria-label="上一个匹配" title="上一个匹配（Shift + Enter）"
        disabled={!canNavigate} onClick={onPrevious}><ArrowUp size={15} aria-hidden="true" /></button>
      <button type="button" className="document-search-button" aria-label="下一个匹配" title="下一个匹配（Enter）"
        disabled={!canNavigate} onClick={onNext}><ArrowDown size={15} aria-hidden="true" /></button>
      <button type="button" className="document-search-code" title="搜索当前显示的代码" onClick={onSearchCode}>当前代码</button>
      <button type="button" className="document-search-button" aria-label="关闭全文查找" title="关闭（Esc）"
        onClick={onClose}><X size={15} aria-hidden="true" /></button>
    </div>
  </div>;
}
