import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
after(() => server.close());
const { normalizeChapterOffsets, resolveChapterOffset, mergeReadingProgress } = await server.ssrLoadModule('/src/lib/chapter-bookmarks.ts');
const { chunkBook, getReadingSections } = await server.ssrLoadModule('/src/lib/document.ts');
const makeBook = (text, chapters) => ({ id: 'chapter-bookmarks-regression', name: 'test', alias: 'test.json',
  format: 'txt', text, chapters, importedAt: 0, size: text.length, warnings: [] });

test('reading chapter two, revisiting chapter one and returning resumes chapter two', () => {
  const first = '第一章\n' + '甲乙丙丁。\n'.repeat(20);
  const text = first + '第二章\n' + '一二三四。\n'.repeat(30);
  const book = makeBook(text, [
    { id: 'first', title: '第一章', offset: 0, level: 1 },
    { id: 'second', title: '第二章', offset: first.length, level: 1 },
  ]);
  const chunks = chunkBook(book);
  const [one, two] = getReadingSections(book, chunks);
  const savedSecond = first.length + 75;
  const chapterOffsets = { second: savedSecond };
  assert.equal(resolveChapterOffset(one, chunks, chapterOffsets), 0);
  chapterOffsets.first = 0;
  assert.equal(resolveChapterOffset(two, chunks, chapterOffsets), savedSecond);
  // Local persistence must retain both chapters, including a valid zero offset.
  const restored = normalizeChapterOffsets(JSON.parse(JSON.stringify(chapterOffsets)));
  assert.equal(resolveChapterOffset(one, chunks, restored), 0);
  assert.equal(resolveChapterOffset(two, chunks, restored), savedSecond);
});

test('bookmarks remain source positions across paragraph lengths', () => {
  const first = '第一章\n' + '正文😀，分段长度可以改变。\n'.repeat(120);
  const text = first + '第二章\n' + '另一章正文。\n'.repeat(40);
  const book = makeBook(text, [
    { id: 'first', title: '第一章', offset: 0, level: 1 },
    { id: 'second', title: '第二章', offset: first.length, level: 1 },
  ]);
  const offset = text.indexOf('正文', 500);
  for (const length of [40, 120, 300]) {
    const chunks = chunkBook(book, length);
    assert.equal(resolveChapterOffset(getReadingSections(book, chunks)[0], chunks, { first: offset }), offset);
  }
});

test('hidden metadata gaps and tails cannot restore into the next chapter', () => {
  const metadata = '作者：老夜 日期：2008-12-26 18:52\n';
  const prefix = '第一章\n甲乙\n';
  const middle = prefix + metadata;
  const first = middle + '丙丁😀\n' + metadata;
  const text = first + '第二章\n后续正文。\n';
  const book = makeBook(text, [
    { id: 'first', title: '第一章', offset: 0, level: 1 },
    { id: 'second', title: '第二章', offset: first.length, level: 1 },
  ]);
  const chunks = chunkBook(book, 40);
  const [one, two] = getReadingSections(book, chunks);
  assert.equal(resolveChapterOffset(one, chunks, { first: prefix.length + 5 }), middle.length);
  const last = chunks[one.endChunk - 1];
  assert.equal(resolveChapterOffset(one, chunks, { first: first.length - 1 }), last.end - 1);
  assert.ok(resolveChapterOffset(one, chunks, { first: text.length + 100 }) < two.offset);
  assert.equal(resolveChapterOffset(two, chunks, { second: 0 }), chunks[two.startChunk].start);
  assert.equal(resolveChapterOffset(one, chunks, { first: text.indexOf('😀') + 1 }), text.indexOf('😀'));
});

test('legacy and malformed records preserve only valid own chapter offsets', () => {
  for (const value of [undefined, null, [], 5, 'bad']) assert.deepEqual(normalizeChapterOffsets(value), {});
  const value = Object.assign(Object.create({ inherited: 90 }), {
    zero: 0, read: 123, negative: -1, fractional: 1.5, infinite: Infinity, nan: NaN,
    unsafe: Number.MAX_SAFE_INTEGER + 1, string: '12', null: null,
  });
  assert.deepEqual(normalizeChapterOffsets(value), { zero: 0, read: 123 });
  const special = normalizeChapterOffsets(JSON.parse('{"__proto__":12,"constructor":34}'));
  assert.equal(Object.hasOwn(special, '__proto__'), true);
  assert.equal(special.__proto__, 12);
  assert.equal(special.constructor, 34);
});

test('unread chapters and stale invalid offsets start at the chapter heading', () => {
  const chunks = [{ index: 0, start: 20, end: 24, text: '正文😀' }];
  const section = { id: 'constructor', title: 'chapter', offset: 10, endOffset: 30, level: 0, startChunk: 0, endChunk: 1 };
  assert.equal(resolveChapterOffset(section, chunks, {}), 10);
  assert.equal(resolveChapterOffset(section, chunks, { constructor: NaN }), 10);
  assert.equal(resolveChapterOffset(section, chunks, { constructor: 1 }), 20);
  assert.equal(resolveChapterOffset(section, chunks, { constructor: 30 }), 22);
  assert.equal(resolveChapterOffset({ ...section, endChunk: 0 }, [], { constructor: 20 }), 10);
});

const mergeSections = [
  { id: 'first', title: '第一章', offset: 0, endOffset: 100, level: 1, startChunk: 0, endChunk: 1 },
  { id: 'second', title: '第二章', offset: 100, endOffset: 200, level: 1, startChunk: 1, endChunk: 2 },
];

test('migrates a legacy global bookmark into its chapter without changing the record', () => {
  const saved = Object.freeze({ bookId: 'book', sourceOffset: 135, updatedAt: 10 });
  assert.deepEqual(mergeReadingProgress(saved, undefined, mergeSections), {
    ...saved, chapterOffsets: { second: 135 },
  });
  assert.equal(Object.hasOwn(saved, 'chapterOffsets'), false);
  assert.deepEqual(mergeReadingProgress({ ...saved, sourceOffset: 100 }, undefined, mergeSections).chapterOffsets, { second: 100 });
  assert.deepEqual(mergeReadingProgress({ ...saved, sourceOffset: 200 }, undefined, mergeSections).chapterOffsets, {});
});

test('a delayed load preserves in-session navigation and independently remembered chapters', () => {
  const saved = Object.freeze({ bookId: 'book', sourceOffset: 140, updatedAt: 20,
    chapterOffsets: Object.freeze({ first: 60, second: 125, preface: 5 }) });
  const local = Object.freeze({ bookId: 'book', sourceOffset: 0, updatedAt: 30,
    chapterOffsets: Object.freeze({ first: 0, second: 175 }) });
  const result = mergeReadingProgress(saved, local, mergeSections);
  assert.deepEqual(result, { bookId: 'book', sourceOffset: 0, updatedAt: 30,
    chapterOffsets: { first: 0, second: 175, preface: 5 } });
  assert.notEqual(result.chapterOffsets, saved.chapterOffsets);
  assert.notEqual(result.chapterOffsets, local.chapterOffsets);
  assert.deepEqual(saved.chapterOffsets, { first: 60, second: 125, preface: 5 });
  assert.deepEqual(local.chapterOffsets, { first: 0, second: 175 });
});

test('a local bookmark in one chapter keeps the saved last position of another chapter', () => {
  const saved = { bookId: 'book', sourceOffset: 165, updatedAt: 100, chapterOffsets: { first: 50, second: 130 } };
  const local = { bookId: 'book', sourceOffset: 0, updatedAt: 90, chapterOffsets: { first: 0 } };
  // Session writes win even when the clock has moved backwards.
  assert.deepEqual(mergeReadingProgress(saved, local, mergeSections), {
    ...local, chapterOffsets: { first: 0, second: 165 },
  });
});

test('missing records, empty chapter maps and documents without chapters merge safely', () => {
  assert.equal(mergeReadingProgress(undefined, undefined, mergeSections), undefined);
  const local = { bookId: 'book', sourceOffset: 0, updatedAt: 20, chapterOffsets: {} };
  const result = mergeReadingProgress(undefined, local, mergeSections);
  assert.deepEqual(result, local);
  assert.notEqual(result, local);
  assert.notEqual(result.chapterOffsets, local.chapterOffsets);
  const saved = { bookId: 'book', sourceOffset: 120, updatedAt: 10, chapterOffsets: {} };
  assert.deepEqual(mergeReadingProgress(saved, local, mergeSections), {
    ...local, chapterOffsets: { second: 120 },
  });
  assert.deepEqual(mergeReadingProgress(saved, undefined, []), saved);
});
