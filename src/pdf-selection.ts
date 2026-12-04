import type { PdfSelection, PdfVersion } from './core';

const contextLimit = 600;

function textLayer(node: Node): Element | null | undefined {
  return (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.textLayer');
}

export function isPdfTextRange(range: Range): boolean {
  return !range.collapsed && !!textLayer(range.startContainer) && !!textLayer(range.endContainer);
}

/** PDF.js places explicit line breaks between positioned spans. Large gaps or a jump
 * back up the page end a prose block, so context does not continue into another column. */
function pageText(layer: Element, range: Range): {text: string; start: number; end: number} | undefined {
  const filter = layer.ownerDocument.defaultView?.NodeFilter;
  if (!filter) return;
  const walker = layer.ownerDocument.createTreeWalker(layer, filter.SHOW_ELEMENT | filter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === 3) return node.parentElement?.closest('.endOfContent') ? filter.FILTER_REJECT : filter.FILTER_ACCEPT;
      return (node as Element).localName === 'br' ? filter.FILTER_ACCEPT : filter.FILTER_SKIP;
    },
  });
  let text = '';
  let start: number | undefined;
  let end: number | undefined;
  let previous: DOMRect | undefined;
  let lineBreak = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) { lineBreak = true; continue; }
    const value = node.textContent ?? '';
    if (!value) continue;
    const rect = value.trim() ? node.parentElement?.getBoundingClientRect() : undefined;
    if (previous?.height && rect?.height) {
      const height = Math.max(rect.height, previous.height);
      const step = rect.top - previous.top;
      if (lineBreak || Math.abs(step) > height * 0.45 || rect.left - previous.right > height * 4) {
        text += step <= height * 0.45 || step > height * 2.4 ? '\n\n' : '\n';
      }
    } else if (lineBreak) text += '\n';
    if (rect?.height) previous = rect;
    lineBreak = false;
    const from = range.startContainer === node ? range.startOffset : 0;
    const to = range.endContainer === node ? range.endOffset : value.length;
    if (to > from && range.comparePoint(node, to - 1) >= 0 && range.comparePoint(node, from + 1) <= 0) {
      start ??= text.length + from;
      end = text.length + to;
    }
    text += value;
  }
  if (start !== undefined && end !== undefined) return {text, start, end};
}

function normalizePdfRange(raw: NonNullable<ReturnType<typeof pageText>>) {
  // Fold layout whitespace while projecting selection endpoints through the same edits.
  const changes = /\u00ad(?:[^\S\n]*\n(?!\n)[^\S\n]*)?|\u2011[^\S\n]*\n(?!\n)[^\S\n]*(?=\p{Ll})|-[^\S\n]*\n(?!\n)[^\S\n]*(?=\p{Ll})|\s+|[\uFB00-\uFB06\u2011]/gu;
  let text = '';
  let cursor = 0;
  let start: number | undefined;
  let end: number | undefined;
  for (const match of raw.text.matchAll(changes)) {
    const value = match[0];
    const left = match.index;
    const right = left + value.length;
    text += raw.text.slice(cursor, left);
    const replacement = value.startsWith('\u00ad') || (value.startsWith('\u2011') && value.includes('\n')) ? '' :
      value.startsWith('-') || value === '\u2011' ? '-' : /^\s/.test(value) ?
        (value.includes('\n\n') ? '\n\n' : ' ') : value.normalize('NFKC');
    if (start === undefined && raw.start <= right) start = text.length +
      (raw.start < left ? raw.start - left : raw.start === right ? replacement.length : 0);
    if (end === undefined && raw.end <= right) end = text.length +
      (raw.end <= left ? raw.end - left : replacement.length);
    text += replacement;
    cursor = right;
  }
  return {text:text + raw.text.slice(cursor), start:start ?? text.length + raw.start - cursor,
    end:end ?? text.length + raw.end - cursor};
}

export function pdfSelection(range: Range, path: string, version: PdfVersion): PdfSelection {
  const layer = textLayer(range.startContainer);
  const page = Number(layer?.closest('.page[data-page-number]')?.getAttribute('data-page-number'));
  if (!layer || layer !== textLayer(range.endContainer) || !Number.isSafeInteger(page) || page < 1) {
    throw new Error('请在同一页 PDF 内选择文字。');
  }
  const raw = pageText(layer, range);
  if (!raw) throw new Error('这处 PDF 选区没有可读取的文字。');
  const normalized = normalizePdfRange(raw);
  const selected = normalized.text.slice(normalized.start, normalized.end);
  const text = selected.trim();
  if (!/\p{Script=Latin}/u.test(text) || text.length > 12000) throw new Error('请选择 1–12,000 字符的英文内容。');
  const offset = normalized.start + selected.length - selected.trimStart().length;
  const end = offset + text.length;
  const previousBreak = offset >= 2 ? normalized.text.lastIndexOf('\n\n', offset - 2) : -1;
  const blockEnd = normalized.text.indexOf('\n\n', end);
  const start = Math.max(previousBreak < 0 ? 0 : previousBreak + 2, offset - contextLimit);
  const context = normalized.text.slice(start, Math.min(blockEnd < 0 ? normalized.text.length : blockEnd, end + contextLimit));
  return {path, pdf:{...version, page, offset}, text, context, contextOffset:offset - start};
}
