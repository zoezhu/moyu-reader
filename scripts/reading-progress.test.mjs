import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
after(() => server.close());
const { prepareReadingProgress, getReadingProgress } = await server.ssrLoadModule('/src/lib/reading-progress.ts');
const { chunkBook, getReadingSections } = await server.ssrLoadModule('/src/lib/document.ts');
const makeBook = (text, chapters = []) => ({ id: 'progress-regression', name: 'test', alias: 'test.json',
  format: 'txt', text, chapters, importedAt: 0, size: text.length, warnings: [] });

test('uses whole-document readable positions when no chapters exist, including Unicode and whitespace', () => {
  const book = makeBook('\n 甲 😀\n乙\t丙 丁 \r\n');
  const chunks = chunkBook(book);
  assert.deepEqual(getReadingSections(book, chunks), []);
  const progress = prepareReadingProgress(chunks);
  assert.equal(progress.totalCharacters, 5);
  for (const [character, percent] of [['甲', 0], ['😀', 25], ['乙', 50], ['丙', 75], ['丁', 100]]) {
    assert.equal(getReadingProgress(progress, book.text.indexOf(character)), percent);
  }
  assert.equal(getReadingProgress(progress, book.text.length - 1), 100);
  assert.equal(getReadingProgress(progress, -100), 0);
  assert.equal(getReadingProgress(progress, book.text.length + 100), 100);
});

test('switching sections resets progress and only measures the current section', () => {
  const text = '甲乙丙\n丁戊己庚辛\n';
  const book = makeBook(text, [
    { id: 'one', title: '第一章', offset: 0, level: 0 },
    { id: 'two', title: '第二章', offset: text.indexOf('丁'), level: 0 },
  ]);
  const chunks = chunkBook(book);
  const sections = getReadingSections(book, chunks);
  assert.equal(sections.length, 2);
  const [first, second] = sections.map(section => prepareReadingProgress(chunks, section.startChunk, section.endChunk));
  assert.equal(getReadingProgress(first, text.indexOf('甲')), 0);
  assert.equal(getReadingProgress(first, text.indexOf('乙')), 50);
  assert.equal(getReadingProgress(first, text.indexOf('丙')), 100);
  assert.equal(getReadingProgress(second, text.indexOf('丁')), 0);
  assert.equal(getReadingProgress(second, text.indexOf('己')), 50);
  assert.equal(getReadingProgress(second, text.indexOf('辛')), 100);
  assert.equal(getReadingProgress(first, text.indexOf('辛')), 100);
  assert.equal(getReadingProgress(second, 0), 0);
});

test('hidden metadata never contributes and toggling it back on includes its text', () => {
  const header = '作者：老夜 日期：2008-12-26 18:52\n';
  const text = header + '甲乙\n' + header + '丙丁戊\n' + header;
  const book = makeBook(text);
  const hidden = prepareReadingProgress(chunkBook(book, 120, true));
  assert.equal(hidden.totalCharacters, 5);
  assert.equal(getReadingProgress(hidden, text.indexOf('甲')), 0);
  assert.equal(getReadingProgress(hidden, text.indexOf('丙')), 50);
  assert.equal(getReadingProgress(hidden, text.indexOf('戊')), 100);
  const shown = prepareReadingProgress(chunkBook(book, 120, false));
  assert.equal(shown.totalCharacters, [...text].filter(character => !/\s/u.test(character)).length);
  assert.ok(getReadingProgress(shown, text.indexOf('甲')) > 0);
  assert.ok(getReadingProgress(shown, text.indexOf('戊')) < 100);
  const hiddenAgain = prepareReadingProgress(chunkBook(book, 120, true));
  assert.equal(getReadingProgress(hiddenAgain, text.indexOf('丙')), 50);
});

test('progress remains stable across different paragraph lengths and distant rendering windows', () => {
  const text = '第一章\n' + '正文😀 文字。\n'.repeat(200);
  const book = makeBook(text);
  const partitions = [40, 120, 300].map(length => prepareReadingProgress(chunkBook(book, length)));
  assert.ok(partitions[0].chunks.length > 24);
  for (const offset of [0, 500, 900, text.length - 3]) {
    const values = partitions.map(index => getReadingProgress(index, offset));
    assert.equal(values[0], values[1]);
    assert.equal(values[1], values[2]);
  }
});

test('empty, hidden-only and one-character documents have defined progress', () => {
  for (const text of ['', ' \n\t', '作者：老夜 日期：2008-12-26 18:52\n']) {
    const index = prepareReadingProgress(chunkBook(makeBook(text)));
    assert.equal(getReadingProgress(index, 0), 0);
    assert.equal(getReadingProgress(index, text.length), 0);
  }
  const index = prepareReadingProgress(chunkBook(makeBook(' 😀 \n')));
  assert.equal(getReadingProgress(index, 0), 0);
  assert.equal(getReadingProgress(index, 1), 100);
  assert.equal(getReadingProgress(index, 2), 100);
  assert.equal(getReadingProgress(index, 3), 100);
  assert.equal(getReadingProgress(prepareReadingProgress(chunkBook(makeBook('甲'))), 0), 100);
  assert.equal(getReadingProgress(prepareReadingProgress([], 0, 0), 100), 0);
});
