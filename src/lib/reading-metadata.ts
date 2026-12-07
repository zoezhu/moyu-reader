export interface SourceRange { from: number; to: number }

type FieldKind = 'author' | 'time' | 'source' | 'count';
const AUTHOR = 1;
const TIME = 2;

// Labels identify fields, not a particular line layout. Values are checked
// separately, then neighbouring fields supply evidence for a metadata block.
const fieldNames: Record<FieldKind, string[]> = {
  author: ['作者', '发帖人', '发布者', '楼主', 'author', 'posted by'],
  time: ['日期', '时间', '发布时间', '发布日期', '发表时间', '发表日期', '更新时间', '更新日期', '最后更新', '最后更新于',
    '发表于', '发布于', '更新于', 'date', 'time', 'published', 'posted', 'updated'],
  source: ['来源', '出处', 'source'],
  count: ['字数', '阅读量', '阅读', '浏览量', '浏览', '点击量', '点击', '楼层', 'views'],
};
const kinds = new Map(Object.entries(fieldNames).flatMap(([kind, names]) =>
  names.map(name => [name, kind as FieldKind] as const)));
const labels = [...kinds.keys()].sort((a, b) => b.length - a.length).join('|');
// Bracketed labels, explicit key/value separators, and spaced labels share the
// same parser. Chinese posting verbs also allow the date to follow immediately.
const fieldPattern = new RegExp(
  `(?:[\\[【(]\\s*(${labels})\\s*[\\]】)]\\s*[:=]?\\s*|(${labels})(?:\\s*[:=]\\s*|\\s+)|(发表于|发布于|更新于)(?:\\s*[:=]?\\s*))`, 'giu');
const separators = /^[\s|│┃,;、·•—–\-[\]【】()]+|[\s|│┃,;、·•—–\-[\]【】()]+$/gu;
const trimSeparators = (value: string) => value.replace(separators, '').trim();

function isName(value: string): boolean {
  return value.length > 0 && value.length <= 64 && /[\p{L}\p{N}]/u.test(value)
    && /^[\p{L}\p{M}\p{N}_@ .·•\-]+$/u.test(value);
}

function isClock(value: string): boolean {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:\s*(?:Z|(?:UTC|GMT)?([+-])(\d{2}):?(\d{2})))?$/iu.exec(value);
  return !!match && Number(match[1]) < 24 && Number(match[2]) < 60 && Number(match[3] ?? 0) < 60
    && Number(match[5] ?? 0) < 24 && Number(match[6] ?? 0) < 60;
}

function isTimestamp(value: string, requireClock = false): boolean {
  const match = /^(\d{4})\s*([-/.年])\s*(\d{1,2})\s*([-/.月])\s*(\d{1,2})(日)?/u.exec(value);
  if (!match) return false;
  const chinese = match[2] === '年' && match[4] === '月';
  if (!chinese && (match[2] !== match[4] || match[6])) return false;
  const year = Number(match[1]);
  const month = Number(match[3]);
  const day = Number(match[5]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return false;
  const rest = value.slice(match[0].length);
  if (!rest.trim()) return !requireClock;
  if (!chinese && !/^[T\s]/iu.test(rest)) return false;
  return isClock(rest.trim().replace(/^T\s*/iu, ''));
}

function authorEvidence(value: string): number | null {
  // A timestamp can be unlabelled: “作者: 老夜 2008-12-26 18:52”.
  const date = /\d{4}\s*[-/.年]/u.exec(value);
  if (date && isName(trimSeparators(value.slice(0, date.index))) && isTimestamp(value.slice(date.index))) return AUTHOR | TIME;
  return isName(value) ? AUTHOR : null;
}

function fieldEvidence(kind: FieldKind, value: string): number | null {
  if (kind === 'author') return authorEvidence(value);
  if (kind === 'time') return isTimestamp(value) ? TIME : null;
  if (kind === 'count') return /^(?:第\s*)?\d[\d,.]*(?:万|亿|[kKmM])?\s*(?:次|字|人|楼)?$/u.test(value) ? 0 : null;
  return isName(value) || /^https?:\/\/[^\s<>"“”]+$/iu.test(value) ? 0 : null;
}

interface LineEvidence { evidence: number; pending?: FieldKind }

/** Return evidence only if the entire line can be explained as metadata. */
function parseLine(raw: string, pending?: FieldKind): LineEvidence | null {
  // Recognition may normalize presentation glyphs, but source offsets never do.
  const line = raw.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (line.length > 400) return null;
  if (pending) {
    const evidence = fieldEvidence(pending, trimSeparators(line));
    return evidence === null ? null : { evidence };
  }
  const fields = [...line.matchAll(fieldPattern)];
  if (!fields.length) {
    const value = trimSeparators(line);
    // A wrapped clock can extend a confirmed block, but supplies no date
    // evidence by itself, so an author plus a bare time never hides prose.
    return isTimestamp(value) ? { evidence: TIME } : isClock(value) ? { evidence: 0 } : null;
  }
  let evidence = 0;
  const rawPrefix = line.slice(0, fields[0].index);
  const prefix = trimSeparators(rawPrefix);
  if (prefix) {
    const firstLabel = (fields[0][1] ?? fields[0][2] ?? fields[0][3]).toLowerCase();
    if (isTimestamp(prefix)) evidence |= TIME;
    // An unlabelled name needs a visible boundary and a full clock. Otherwise
    // phrases such as “这篇文章发表于2008-12-26” could be mistaken for a byline.
    else if (['发表于', '发布于', '更新于', 'posted', 'published', 'updated'].includes(firstLabel)
      && /[\s|│┃]$/u.test(rawPrefix) && isName(prefix)
      && isTimestamp(trimSeparators(line.slice(fields[0].index + fields[0][0].length, fields[1]?.index ?? line.length)), true)) evidence |= AUTHOR;
    else return null;
  }
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];
    const label = (field[1] ?? field[2] ?? field[3]).toLowerCase();
    const kind = kinds.get(label)!;
    const value = trimSeparators(line.slice(field.index + field[0].length, fields[index + 1]?.index ?? line.length));
    if (!value && index === fields.length - 1) return { evidence, pending: kind };
    const found = fieldEvidence(kind, value);
    if (found === null) return null;
    evidence |= found;
  }
  return { evidence };
}

/** Infer short metadata blocks; solitary dates, bylines and prose stay visible. */
export function findReadingMetadataRanges(text: string): SourceRange[] {
  const ranges: SourceRange[] = [];
  let block: (SourceRange & { evidence: number; lines: number; blanks: number; pending?: FieldKind }) | undefined;
  let blankStart: number | undefined;
  const flush = () => {
    if (block && !block.pending && (block.evidence & (AUTHOR | TIME)) === (AUTHOR | TIME)) {
      const previous = ranges.at(-1);
      if (previous && previous.to >= block.from) previous.to = block.to;
      else ranges.push({ from: block.from, to: block.to });
    }
    block = undefined;
  };
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)) {
    if (!match[0].length) continue;
    const end = match.index + match[0].length;
    if (!match[1].trim()) {
      blankStart ??= match.index;
      if (block) {
        block.to = end;
        // Several empty lines separate unrelated blocks. Two accommodate the
        // double-spaced exports common in TXT books without scanning ahead.
        if (++block.blanks > 2) flush();
      } else {
        const previous = ranges.at(-1);
        if (previous?.to === match.index) previous.to = end;
      }
      continue;
    }
    let parsed = parseLine(match[1], block?.pending);
    if (!parsed && block?.pending) {
      flush();
      parsed = parseLine(match[1]);
    }
    if (parsed === null) flush();
    else {
      if (block && block.lines >= 8) flush();
      block ??= { from: blankStart ?? match.index, to: end, evidence: 0, lines: 0, blanks: 0 };
      block.to = end;
      block.evidence |= parsed.evidence;
      block.pending = parsed.pending;
      block.lines++;
      block.blanks = 0;
    }
    blankStart = undefined;
  }
  flush();
  return ranges;
}
