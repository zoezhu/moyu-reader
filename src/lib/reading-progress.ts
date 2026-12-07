import type { TextChunk } from '../types';

interface ProgressChunk {
  chunk: TextChunk;
  precedingCharacters: number;
}

export interface ReadingProgressIndex {
  readonly chunks: readonly ProgressChunk[];
  readonly totalCharacters: number;
}

function countCharacters(text: string, end = text.length): number {
  let count = 0;
  let offset = 0;
  for (const character of text) {
    offset += character.length;
    if (offset > end) break;
    if (!/\s/u.test(character)) count++;
  }
  return count;
}

/** Cache once per visible chapter/document, independently of rendered windows. */
export function prepareReadingProgress(
  chunks: readonly TextChunk[], rangeStart = 0, rangeEnd = chunks.length,
): ReadingProgressIndex {
  const entries: ProgressChunk[] = [];
  let totalCharacters = 0;
  for (const chunk of chunks.slice(rangeStart, rangeEnd)) {
    entries.push({ chunk, precedingCharacters: totalCharacters });
    // Chunks already omit hidden metadata. Count code points, not UTF-16 units,
    // and ignore whitespace just as the editor's reading-position reports do.
    totalCharacters += countCharacters(chunk.text);
  }
  return { chunks: entries, totalCharacters };
}

/** First readable character is 0%; last is 100%, even with trailing whitespace. */
export function getReadingProgress(index: ReadingProgressIndex, sourceOffset: number): number {
  if (!index.totalCharacters || Number.isNaN(sourceOffset)) return 0;
  let low = 0;
  let high = index.chunks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (index.chunks[middle].chunk.end <= sourceOffset) low = middle + 1;
    else high = middle;
  }
  if (low === index.chunks.length) return 100;
  const { chunk, precedingCharacters } = index.chunks[low];
  const preceding = precedingCharacters + countCharacters(chunk.text, sourceOffset - chunk.start);
  // Progress describes the current character's position, not an assertion that
  // the paragraph has been read. The only character in a range is also its end.
  if (index.totalCharacters === 1 && /\S/u.test(chunk.text.charAt(sourceOffset - chunk.start))) return 100;
  const distance = Math.max(1, index.totalCharacters - 1);
  return Math.min(100, preceding / distance * 100);
}
