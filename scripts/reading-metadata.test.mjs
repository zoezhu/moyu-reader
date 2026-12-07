import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
after(() => server.close());
const { findReadingMetadataRanges } = await server.ssrLoadModule('/src/lib/reading-metadata.ts');
const { chunkBook, buildDocument, findChunkAtOffset, getReadingSections } = await server.ssrLoadModule('/src/lib/document.ts');
const { prepareBookSearch, searchBook } = await server.ssrLoadModule('/src/lib/book-search.ts');
const { encodedReadingCharacters } = await server.ssrLoadModule('/src/lib/reading-encoding.ts');
const { DISPLAY_FORMATS } = await server.ssrLoadModule('/src/lib/display-formats.ts');
const { detectTextChapters } = await server.ssrLoadModule('/src/lib/importers.ts');
const metadata = '作者:老夜 日期:2008-12-26 18:52';
const makeBook = text => ({ id: 'metadata-regression', name: 'test', alias: 'test.json', format: 'txt', text,
  chapters: detectTextChapters(text), importedAt: 0, size: text.length, warnings: [] });

test('recognizes combinations of field order, line breaks, labels, punctuation and date formats', () => {
  const authors = ['作者:老夜', '【发帖人】老夜', 'Author = Old Night'];
  const dates = ['日期:2008-12-26 18:52', '【更新于】２００８年１２月２６日１８：５２：０９', 'Published = 2008/12/26T18:52:09Z'];
  for (const author of authors) for (const date of dates) {
    for (const separator of [' ', ' | ', '；', '\n', '\n\n', '\r\n', '\r']) {
      for (const fields of [[author, date], [date, author]]) {
        const source = '\uFEFF' + fields.join(separator) + '\n';
        assert.deepEqual(findReadingMetadataRanges(source), [{ from: 0, to: source.length }], source);
      }
    }
  }
  for (const source of [
    '老夜 发表于 2008-12-26 18:52', '老夜 发表于2008.12.26 18:52',
    '作者: 老夜 2008-12-26 18:52', '作者:老夜日期:2008-12-26 18:52',
    '作者：老夜\n来源：天涯论坛\n更新日期：2008-12-26',
    '阅读=1,234次 | 发表时间=2008-12-26 18:52+08:00 | 发布者=老夜',
    '2008-12-26 | 作者:老夜', '作者:老夜\n2008-12-26',
    '作者：老夜\n发表时间：\n2008-12-26 18:52',
    '作者：\n老夜\n日期：\n2008-12-26\n18:52',
    '作者：老夜\n发表于：2008-12-26\n18:52',
    '最后更新于：\n2008-12-26\n18:52\n作者：老夜',
  ]) assert.deepEqual(findReadingMetadataRanges(source), [{ from: 0, to: source.length }], source);
});

test('preserves prose, quotes, unpaired fields, distant fields and invalid dates', () => {
  for (const source of [
    '作者简介：老夜生于北京。', '他说：作者是老夜，日期是2008-12-26。',
    '“' + metadata + '”', metadata + '，故事由此开始。',
    '2008-12-26\n我今天读了这本书。', '作者：老夜', '日期：2008-12-26 18:52',
    '作者：老夜\n这是正文。\n日期：2008-12-26 18:52',
    '作者：老夜\n\n\n\n日期：2008-12-26 18:52',
    '作者已经回来。\n'.repeat(10), '作者:老夜 日期:2008-02-30 18:52',
    '作者:老夜 日期:2008-12-26 28:52', '作者: 日期:2008-12-26 18:52',
    '作者:老夜\n日期:2008-12-26 18:52，下面是正文。',
    '这篇文章发表于2008-12-26', '文章更新于2008-12-26', '这篇文章 发表于 2008-12-26',
    '作者：老夜\n18:52', '作者：老夜\n日期：\n这里开始讲述故事。',
    '作者：老夜\n日期：',
  ]) {
    assert.deepEqual(findReadingMetadataRanges(source), [], source);
    assert.equal(chunkBook(makeBook(source)).map(chunk => chunk.text).join(''), source);
  }
});

test('all display formats retain exact body slices, chapters and bookmarks', () => {
  const first = '第一章 开始\n' + '老夜说：“正文😀，作者和日期都可以写。”\n'.repeat(20);
  const second = '第二章 继续\n' + '正文有引号 "、反斜杠 \\、& 和 <tag>。\n'.repeat(20);
  const header = '【作者】老夜\n【更新时间】２００８年１２月２６日１８：５２\n';
  const source = '\n' + header + '\n' + first + '\n' + header + '\n' + second + header;
  const book = makeBook(source);
  for (const length of [40, 120, 300]) {
    const chunks = chunkBook(book, length);
    assert.equal(chunks.map(chunk => chunk.text).join(''), first + second);
    for (const chunk of chunks) assert.equal(chunk.text, source.slice(chunk.start, chunk.end));
    const sections = getReadingSections(book, chunks);
    assert.equal(sections.length, 2);
    assert.equal(sections[0].startChunk, 0);
    assert.equal(sections[0].endChunk, sections[1].startChunk);
    assert.equal(sections[1].endChunk, chunks.length);
    assert.equal(findChunkAtOffset(chunks, 1), 0);
    assert.equal(chunks[findChunkAtOffset(chunks, source.indexOf(header, 2))].start, source.indexOf(second));
    assert.equal(findChunkAtOffset(chunks, source.lastIndexOf(header)), chunks.length - 1);
    for (const { id: format } of DISPLAY_FORMATS) {
      const model = buildDocument(book, chunks, { count: 120, minGapLines: 0, format });
      const decoded = model.slots.map(slot => encodedReadingCharacters(model.text.slice(slot.from, slot.to), slot.encoding)
        .map(unit => unit.character).join('')).join('');
      assert.equal(decoded, first + second, format);
    }
  }
  assert.equal(book.text, source);
  assert.deepEqual(chunkBook(makeBook(header)), []);
});

test('search omits hidden hits before limiting results and preserves Unicode offsets', () => {
  const source = (metadata + '\n正文\n').repeat(10001) + '老夜在正文中';
  const result = searchBook(prepareBookSearch(source), '老夜', 1);
  assert.deepEqual(result, { matches: [{ from: source.lastIndexOf('老夜'), to: source.lastIndexOf('老夜') + 2 }], truncated: false });
  const unicode = metadata + '\r\n\r\nİ 😀 Ａ　B ﬁ\n';
  const match = searchBook(prepareBookSearch(unicode, { ignoreWhitespace: true, normalizeCompatibility: true }), 'a b fi').matches[0];
  assert.equal(unicode.slice(match.from, match.to), 'Ａ　B ﬁ');
});

test('turning filtering off restores all original text and searchable metadata', () => {
  const source = metadata + '\n第一章 开始\n正文😀\n' + metadata;
  const book = makeBook(source);
  for (const enabled of [false, true, false]) {
    const text = chunkBook(book, 120, enabled).map(chunk => chunk.text).join('');
    assert.equal(text, enabled ? '第一章 开始\n正文😀\n' : source);
    assert.equal(searchBook(prepareBookSearch(source, { hideMetadata: enabled }), '老夜').matches.length, enabled ? 0 : 2);
    assert.equal(book.text, source);
  }
});
