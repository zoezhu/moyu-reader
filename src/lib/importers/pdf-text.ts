/** Only the PDF.js fields used here; its public marked-content type omits `tag`. */
type PdfTextItem = {
  str: string;
  transform: readonly number[];
  width: number;
  height: number;
  hasEOL: boolean;
};
type PdfMarkedContent = { type: string; tag?: string };
interface PdfViewport { transform: readonly number[]; width: number; height: number }

export interface PdfTextLine {
  text: string;
  /** Bounds in viewport coordinates (origin at the top left). */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfTextPage {
  lines: PdfTextLine[];
  width: number;
  height: number;
  artifactChars: number;
}

function itemBounds(item: PdfTextItem, viewport: PdfViewport): Omit<PdfTextLine, 'text'> {
  const [a, b, c, d, x, y] = item.transform;
  const horizontalScale = Math.hypot(a, b) || 1;
  const verticalScale = Math.hypot(c, d) || 1;
  const height = Math.abs(item.height || verticalScale);
  const rightX = a / horizontalScale * item.width;
  const rightY = b / horizontalScale * item.width;
  const topX = c / verticalScale * height;
  const topY = d / verticalScale * height;
  const [va, vb, vc, vd, ve, vf] = viewport.transform;
  const corners = [[x, y], [x + rightX, y + rightY], [x + topX, y + topY], [x + rightX + topX, y + rightY + topY]]
    .map(([px, py]) => [va * px + vc * py + ve, vb * px + vd * py + vf]);
  const xs = corners.map(point => point[0]);
  const ys = corners.map(point => point[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** Keep PDF content-stream order: sorting all glyphs by position would mix columns. */
export function extractPdfPage(items: readonly (PdfTextItem | PdfMarkedContent)[], viewport: PdfViewport): PdfTextPage {
  const lines: PdfTextLine[] = [];
  const marked: boolean[] = [];
  let artifactDepth = 0;
  let artifactChars = 0;
  let lineText = '';
  let bounds: Omit<PdfTextLine, 'text'> | undefined;
  let previous: { right: number; baseline: number; height: number } | undefined;
  const finishLine = () => {
    if (lineText) lines.push({ text: lineText, ...(bounds ?? { x: 0, y: 0, width: 0, height: 0 }) });
    lineText = '';
    bounds = undefined;
  };

  for (const item of items) {
    if (!('str' in item)) {
      if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') {
        const artifact = item.tag === 'Artifact';
        marked.push(artifact);
        if (artifact) artifactDepth++;
      } else if (item.type === 'endMarkedContent' && marked.pop()) artifactDepth--;
      continue;
    }
    if (artifactDepth) {
      artifactChars += item.str.length;
      continue;
    }
    const x = item.transform[4];
    const baseline = item.transform[5];
    const height = Math.abs(item.height || item.transform[3] || 12);
    if (previous && lineText && !lineText.endsWith('\n')) {
      if (Math.abs(baseline - previous.baseline) > Math.max(height, previous.height) * 0.5) finishLine();
      else if (x - previous.right > Math.max(height, previous.height) * 0.2 && !/\s$/u.test(lineText) && !/^\s/u.test(item.str)) lineText += ' ';
    }
    lineText += item.str;
    // PDF.js spacing-only items can have exaggerated widths. Use only actual
    // glyphs to decide whether the whole line lies in a page margin.
    if (item.str.trim()) {
      const next = itemBounds(item, viewport);
      if (!bounds) bounds = next;
      else {
        const left = Math.min(bounds.x, next.x);
        const top = Math.min(bounds.y, next.y);
        bounds = {
          x: left, y: top,
          width: Math.max(bounds.x + bounds.width, next.x + next.width) - left,
          height: Math.max(bounds.y + bounds.height, next.y + next.height) - top,
        };
      }
    }
    if (item.hasEOL) finishLine();
    previous = { right: x + item.width, baseline, height };
  }
  finishLine();
  return { lines, width: viewport.width, height: viewport.height, artifactChars };
}

function marginKey(line: PdfTextLine, page: PdfTextPage, pageIndex: number): string | null {
  if (![line.x, line.y, line.width, line.height, page.width, page.height].every(Number.isFinite)
    || line.height <= 0 || page.height <= 0 || page.width <= 0
    || line.x < 0 || line.x + line.width > page.width + 1
    || line.y < 0 || line.y + line.height > page.height + 1) return null;
  const side = line.y + line.height <= page.height * 0.09 ? 'top'
    : line.y >= page.height * 0.91 ? 'bottom' : null;
  const text = line.text.trim().replace(/\s+/gu, ' ');
  if (!side || !text || text.length > 160) return null;
  const pageNumber = /^(?:[-–—]\s*)?(\d{1,5})(?:\s*[-–—])?$/u.exec(text)
    ?? /^(?:page|p\.)\s*(\d{1,5})(?:\s*(?:of|\/)\s*\d{1,5})?$/iu.exec(text)
    ?? /^(\d{1,5})\s*\/\s*\d{1,5}$/u.exec(text)
    ?? /^第\s*(\d{1,5})\s*页(?:\s*[/／]\s*(?:共\s*)?\d{1,5}\s*页?)?$/u.exec(text);
  if (pageNumber) {
    // A number is a page label only if it advances with physical pages. Do not
    // collapse unrelated numbers (years, totals, table values) into one key.
    const position = text.indexOf(pageNumber[1]);
    const label = text.slice(0, position) + '#' + text.slice(position + pageNumber[1].length);
    return `${side}:page:${label}:${Number(pageNumber[1]) - pageIndex}`;
  }
  return `${side}:text:${text}`;
}

/** Remove only recurring outer-margin lines; never deduplicate body paragraphs. */
export function cleanPdfPages(pages: readonly PdfTextPage[]): { pageTexts: string[]; removedMarginLines: number; artifactChars: number } {
  const requiredPages = Math.max(3, Math.ceil(pages.length * 0.5));
  const occurrences = new Map<string, Set<number>>();
  const keys = pages.map((page, pageIndex) => page.lines.map(line => {
    const key = marginKey(line, page, pageIndex);
    if (key) {
      const seen = occurrences.get(key) ?? new Set<number>();
      seen.add(pageIndex);
      occurrences.set(key, seen);
    }
    return key;
  }));
  let removedMarginLines = 0;
  const pageTexts = pages.map((page, pageIndex) => page.lines.filter((_, lineIndex) => {
    const key = keys[pageIndex][lineIndex];
    const remove = !!key && (occurrences.get(key)?.size ?? 0) >= requiredPages;
    if (remove) removedMarginLines++;
    return !remove;
  }).map(line => line.text).join('\n').trim());
  return { pageTexts, removedMarginLines, artifactChars: pages.reduce((sum, page) => sum + page.artifactChars, 0) };
}
