import { findReadingMetadataRanges, type SourceRange } from './reading-metadata';

export interface BookSearchOptions {
  hideMetadata: boolean;
  caseSensitive: boolean;
  ignoreWhitespace: boolean;
  /** Match PDF presentation glyphs without changing the original book text. */
  normalizeCompatibility: boolean;
}

export interface BookSearchMatch { from: number; to: number }
export interface BookSearchResult { matches: BookSearchMatch[]; truncated: boolean }

export interface BookSearchIndex {
  readonly source: string;
  readonly normalized: string;
  readonly options: Readonly<BookSearchOptions>;
  /** Present only when normalization changes character positions. */
  readonly offsets: Uint32Array | null;
  /** Source metadata is retained in storage but omitted from reading and search. */
  readonly ignoredRanges: readonly SourceRange[];
}

export const MAX_SEARCH_MATCHES = 10_000;

// Treat the two lowercase forms of Greek sigma equally, including when a query
// is only part of a word. Default Unicode lowercasing otherwise preserves text.
function foldCase(text: string): string {
  return text.toLowerCase().replace(/\u03c2/gu, '\u03c3');
}

// PDF fonts can encode ordinary text as radicals, compatibility ideographs,
// Latin ligatures or fullwidth ASCII. Fold only these presentation characters,
// not whole strings: NFKC across adjacent code points could compose/contract
// combining sequences and make source offsets ambiguous.
const compatibilityGlyphs = /[\u2e80-\u2fdf\uf900-\ufaff\ufb00-\ufb06\uff01-\uff5e\u{2f800}-\u{2fa1f}]/gu;

function foldCompatibility(text: string, onLengthChange?: () => void): string {
  return text.replace(compatibilityGlyphs, point => {
    const folded = point.normalize('NFKC');
    if (folded.length !== point.length) onLengthChange?.();
    return folded;
  });
}

function normalizeQuery(text: string, options: Readonly<BookSearchOptions>): string {
  const compatible = options.normalizeCompatibility ? foldCompatibility(text) : text;
  const folded = options.caseSensitive ? compatible : foldCase(compatible);
  return options.ignoreWhitespace ? folded.replace(/\s+/gu, '') : folded;
}

/** Build once per document/options; searching never depends on rendered chunks. */
export function prepareBookSearch(source: string, options: Partial<BookSearchOptions> = {}): BookSearchIndex {
  const resolved: BookSearchOptions = {
    hideMetadata: options.hideMetadata ?? true,
    caseSensitive: options.caseSensitive ?? false,
    ignoreWhitespace: options.ignoreWhitespace ?? false,
    normalizeCompatibility: options.normalizeCompatibility ?? false,
  };
  let compatibilityChangesLength = false;
  const compatible = resolved.normalizeCompatibility
    ? foldCompatibility(source, () => { compatibilityChangesLength = true; }) : source;
  const folded = resolved.caseSensitive ? compatible : foldCase(compatible);
  const normalized = resolved.ignoreWhitespace ? folded.replace(/\s+/gu, '') : folded;
  const ignoredRanges = resolved.hideMetadata ? findReadingMetadataRanges(source) : [];
  const samePositions = !compatibilityChangesLength && folded.length === source.length;
  if (samePositions && normalized.length === folded.length) {
    return { source, normalized, options: resolved, offsets: null, ignoredRanges };
  }

  // One four-byte source offset per normalized UTF-16 unit. No per-character
  // objects, and ordinary case-insensitive searches need no mapping at all.
  const offsets = new Uint32Array(normalized.length);
  let output = 0;
  if (samePositions) {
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
    // Expansions (İ, ﬁ) and contractions (supplementary compatibility glyphs)
    // point back to the whole original glyph, even if total lengths cancel out.
    for (let position = 0; position < source.length;) {
      const point = String.fromCodePoint(source.codePointAt(position)!);
      const transformed = normalizeQuery(point, resolved);
      for (let unit = 0; unit < transformed.length; unit++) {
        offsets[output++] = position + (transformed.length === point.length ? unit : 0);
      }
      position += point.length;
    }
  }
  return { source, normalized, options: resolved, offsets, ignoredRanges };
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
  let ignoredCursor = 0;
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
    // Matches and ignored ranges are ordered in original-source coordinates.
    // Skip hidden hits before applying the cap so boilerplate cannot consume it.
    while (ignoredCursor < index.ignoredRanges.length && index.ignoredRanges[ignoredCursor].to <= from) ignoredCursor++;
    const ignored = index.ignoredRanges[ignoredCursor];
    if (ignored && ignored.from < to) {
      cursor = found + 1;
      continue;
    }
    const previous = matches.at(-1);
    if (!previous || previous.from !== from || previous.to !== to) {
      if (matches.length >= maximum) return { matches, truncated: true };
      matches.push({ from, to });
    }
    cursor = end;
  }
  return { matches, truncated: false };
}
