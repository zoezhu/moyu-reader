import type { ReadingProgress, ReadingSection, TextChunk } from '../types';

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Old progress records have no chapter map; malformed entries are discarded. */
export function normalizeChapterOffsets(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => isOffset(entry[1])));
}

/** Seed legacy bookmarks without letting a delayed disk read undo navigation. */
export function mergeReadingProgress(
  saved: ReadingProgress | undefined, local: ReadingProgress | undefined, sections: readonly ReadingSection[],
): ReadingProgress | undefined {
  const previous = saved ?? local;
  if (!previous) return undefined;
  const savedSection = saved && sections.find(section =>
    saved.sourceOffset >= section.offset && saved.sourceOffset < section.endOffset);
  return {
    ...previous, ...local,
    chapterOffsets: {
      ...saved?.chapterOffsets,
      ...(savedSection ? { [savedSection.id]: saved!.sourceOffset } : {}),
      ...local?.chapterOffsets,
    },
  };
}

/** Resume inside this chapter's visible text, independently of its partition. */
export function resolveChapterOffset(
  section: ReadingSection, chunks: readonly TextChunk[], chapterOffsets: Readonly<Record<string, number>>,
): number {
  const saved = Object.hasOwn(chapterOffsets, section.id) ? chapterOffsets[section.id] : undefined;
  if (!isOffset(saved)) return section.offset;
  const first = chunks[section.startChunk];
  const last = chunks[section.endChunk - 1];
  if (!first || !last || section.startChunk >= section.endChunk) return section.offset;
  const bounded = Math.max(first.start, Math.min(saved, last.end - 1));
  let low = section.startChunk;
  let high = section.endChunk - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (chunks[middle].end <= bounded) low = middle + 1;
    else high = middle;
  }
  const chunk = chunks[low];
  // A hidden metadata gap resumes at the next visible slice in the same chapter.
  let offset = Math.max(chunk.start, bounded);
  const local = offset - chunk.start;
  const before = chunk.text.charCodeAt(local - 1);
  const after = chunk.text.charCodeAt(local);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) offset--;
  return offset;
}
