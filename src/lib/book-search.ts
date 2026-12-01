export interface BookSearchOptions {
  caseSensitive: boolean;
  ignoreWhitespace: boolean;
}

export interface BookSearchMatch { from: number; to: number }
export interface BookSearchResult { matches: BookSearchMatch[]; truncated: boolean }

export interface BookSearchIndex {
  readonly source: string;
  readonly normalized: string;
  readonly options: Readonly<BookSearchOptions>;
  /** Present only when normalization changes character positions. */
  readonly offsets: Uint32Array | null;
}

export const MAX_SEARCH_MATCHES = 10_000;

// Treat the two lowercase forms of Greek sigma equally, including when a query
// is only part of a word. Default Unicode lowercasing otherwise preserves text.
function foldCase(text: string): string {
  return text.toLowerCase().replace(/\u03c2/gu, '\u03c3');
}

function normalizeQuery(text: string, options: Readonly<BookSearchOptions>): string {
  const folded = options.caseSensitive ? text : foldCase(text);
  return options.ignoreWhitespace ? folded.replace(/\s+/gu, '') : folded;
}

/** Build once per document/options; searching never depends on rendered chunks. */
export function prepareBookSearch(source: string, options: Partial<BookSearchOptions> = {}): BookSearchIndex {
  const resolved: BookSearchOptions = {
    caseSensitive: options.caseSensitive ?? false,
    ignoreWhitespace: options.ignoreWhitespace ?? false,
  };
  const folded = resolved.caseSensitive ? source : foldCase(source);
  const normalized = resolved.ignoreWhitespace ? folded.replace(/\s+/gu, '') : folded;
  if (folded.length === source.length && normalized.length === folded.length) {
    return { source, normalized, options: resolved, offsets: null };
  }

  // One four-byte source offset per normalized UTF-16 unit. No per-character
  // objects, and ordinary case-insensitive searches need no mapping at all.
  const offsets = new Uint32Array(normalized.length);
  let output = 0;
  if (folded.length === source.length) {
    // The common PDF path: remove whitespace runs, copying positions in tight
    // loops instead of invoking Unicode case conversion for every character.
    let sourceStart = 0;
    const whitespace = /\s+/gu;
    for (let match = whitespace.exec(source); match; match = whitespace.exec(source)) {
      for (let position = sourceStart; position < match.index; position++) offsets[output++] = position;
      sourceStart = match.index + match[0].length;
    }
    for (let position = sourceStart; position < source.length; position++) offsets[output++] = position;
  } else {
    // Some case mappings expand, e.g. U+0130 becomes i + combining dot. All
    // units of an expansion still point to the single original source glyph.
    const whitespace = /\s/u;
    for (let position = 0; position < source.length;) {
      const point = String.fromCodePoint(source.codePointAt(position)!);
      const lowered = foldCase(point);
      if (!resolved.ignoreWhitespace || !whitespace.test(point)) {
        for (let unit = 0; unit < lowered.length; unit++) {
          offsets[output++] = position + (lowered.length === point.length ? unit : 0);
        }
      }
      position += point.length;
    }
  }
  return { source, normalized, options: resolved, offsets };
}

function isCharacterBoundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

/** Literal, non-overlapping matches, mapped back to untouched source offsets. */
export function searchBook(index: BookSearchIndex, query: string, limit = MAX_SEARCH_MATCHES): BookSearchResult {
  const needle = normalizeQuery(query, index.options);
  const matches: BookSearchMatch[] = [];
  if (!needle) return { matches, truncated: false };
  const maximum = Number.isFinite(limit) ? Math.max(0, Math.min(MAX_SEARCH_MATCHES, Math.floor(limit))) : MAX_SEARCH_MATCHES;
  let cursor = 0;
  while (cursor <= index.normalized.length - needle.length) {
    const found = index.normalized.indexOf(needle, cursor);
    if (found < 0) break;
    const end = found + needle.length;
    if (!isCharacterBoundary(index.normalized, found) || !isCharacterBoundary(index.normalized, end)) {
      cursor = found + 1;
      continue;
    }
    const from = index.offsets?.[found] ?? found;
    const last = index.offsets?.[end - 1];
    const to = last === undefined ? end : last + (index.source.codePointAt(last)! > 0xffff ? 2 : 1);
    const previous = matches.at(-1);
    if (!previous || previous.from !== from || previous.to !== to) {
      if (matches.length >= maximum) return { matches, truncated: true };
      matches.push({ from, to });
    }
    cursor = end;
  }
  return { matches, truncated: false };
}
