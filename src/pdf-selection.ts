import type { Anchor } from './anchors';
import type { PdfSelection, PdfVersion } from './core';

const contextLimit = 600;

function textLayer(node: Node): Element | null | undefined {
  return (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.textLayer');
}

export function isPdfTextRange(range: Range): boolean {
  return !range.collapsed && !!textLayer(range.startContainer) && !!textLayer(range.endContainer);
}

export function parsePdfSourceLink(link: string, decoded = false): {path: string; page: number; id?: string} | undefined {
  const match = /^\/?([^#]+\.pdf)#page=([1-9]\d*)(?:&note-digest=([a-zA-Z0-9-]{1,80}))?$/i.exec(link);
  if (!match) return;
  const page = Number(match[2]);
  if (!Number.isSafeInteger(page)) return;
  try { return {path:decoded ? match[1] : decodeURIComponent(match[1]), page, id:match[3]}; }
  catch { /* Invalid links keep Obsidian's default behavior. */ }
}

/** PDF.js places explicit line breaks between positioned spans. Large gaps or a jump
 * back up the page end a prose block, so context does not continue into another column. */
function pageText(layer: Element) {
  const filter = layer.ownerDocument.defaultView?.NodeFilter;
  if (!filter) return;
  const walker = layer.ownerDocument.createTreeWalker(layer, filter.SHOW_ELEMENT | filter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === 3) return node.parentElement?.closest('.endOfContent') ? filter.FILTER_REJECT : filter.FILTER_ACCEPT;
      return (node as Element).localName === 'br' ? filter.FILTER_ACCEPT : filter.FILTER_SKIP;
    },
  });
  let text = '';
  const parts: {node: Text; start: number; end: number}[] = [];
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
    parts.push({node:node as Text, start:text.length, end:text.length + value.length});
    text += value;
  }
  return {text, parts};
}

function readRange(parts: NonNullable<ReturnType<typeof pageText>>['parts'], range: Range) {
  let start: number | undefined;
  let end: number | undefined;
  for (const part of parts) {
    const {node} = part;
    const from = range.startContainer === node ? range.startOffset : 0;
    const to = range.endContainer === node ? range.endOffset : node.length;
    if (to > from && range.comparePoint(node, to - 1) >= 0 && range.comparePoint(node, from + 1) <= 0) {
      start ??= part.start + from;
      end = part.start + to;
    }
  }
  if (start !== undefined && end !== undefined) return {start, end};
}

function normalizePdfText(raw: string) {
  const changes = /\u00ad(?:[^\S\n]*\n(?!\n)[^\S\n]*)?|\u2011[^\S\n]*\n(?!\n)[^\S\n]*(?=\p{Ll})|-[^\S\n]*\n(?!\n)[^\S\n]*(?=\p{Ll})|\s+|[\uFB00-\uFB06\u2011]/gu;
  let text = '';
  let cursor = 0;
  const edits: {rawStart: number; rawEnd: number; start: number; end: number}[] = [];
  for (const match of raw.matchAll(changes)) {
    const value = match[0];
    const left = match.index;
    const right = left + value.length;
    text += raw.slice(cursor, left);
    const replacement = value.startsWith('\u00ad') || (value.startsWith('\u2011') && value.includes('\n')) ? '' :
      value.startsWith('-') || value === '\u2011' ? '-' : /^\s/.test(value) ?
        (value.includes('\n\n') ? '\n\n' : ' ') : value.normalize('NFKC');
    if (replacement !== value) edits.push({rawStart:left, rawEnd:right, start:text.length, end:text.length + replacement.length});
    text += replacement;
    cursor = right;
  }
  const project = (offset: number, end: boolean, reverse = false) => {
    let shift = 0;
    for (const edit of edits) {
      const from = reverse ? edit.start : edit.rawStart;
      const to = reverse ? edit.end : edit.rawEnd;
      const left = reverse ? edit.rawStart : edit.start;
      const right = reverse ? edit.rawEnd : edit.end;
      if (offset < from || (end && offset === from)) break;
      if (offset < to) return offset === from || !end ? left : right;
      shift = right - to;
    }
    return offset + shift;
  };
  return {text:text + raw.slice(cursor), project};
}

export function pdfSelection(range: Range, path: string, version: PdfVersion): PdfSelection {
  const layer = textLayer(range.startContainer);
  const page = Number(layer?.closest('.page[data-page-number]')?.getAttribute('data-page-number'));
  if (!layer || layer !== textLayer(range.endContainer) || !Number.isSafeInteger(page) || page < 1) {
    throw new Error('请在同一页 PDF 内选择文字。');
  }
  const raw = pageText(layer);
  const edges = raw && readRange(raw.parts, range);
  if (!raw || !edges) throw new Error('这处 PDF 选区没有可读取的文字。');
  const normalized = normalizePdfText(raw.text);
  const startOffset = normalized.project(edges.start, false);
  const selected = normalized.text.slice(startOffset, normalized.project(edges.end, true));
  const text = selected.trim();
  if (!/\p{Script=Latin}/u.test(text) || text.length > 12000) throw new Error('请选择 1–12,000 字符的英文内容。');
  const offset = startOffset + selected.length - selected.trimStart().length;
  const end = offset + text.length;
  const previousBreak = offset >= 2 ? normalized.text.lastIndexOf('\n\n', offset - 2) : -1;
  const blockEnd = normalized.text.indexOf('\n\n', end);
  const start = Math.max(previousBreak < 0 ? 0 : previousBreak + 2, offset - contextLimit);
  const context = normalized.text.slice(start, Math.min(blockEnd < 0 ? normalized.text.length : blockEnd, end + contextLimit));
  return {path, pdf:{...version, page, offset}, text, context, contextOffset:offset - start};
}

/** On the original file version, use a verified offset to distinguish identical occurrences.
 * Older cards and changed files require one unique match for the saved contextual block. */
export function locatePdfRange(layer: Element, anchor: Anchor, offset: number, sameVersion: boolean): Range | undefined {
  const raw = pageText(layer);
  if (!raw) return;
  const normalized = normalizePdfText(raw.text);
  let blockStart = offset - anchor.offset;
  if (!sameVersion || blockStart < 0 || !normalized.text.startsWith(anchor.block, blockStart)) {
    blockStart = normalized.text.indexOf(anchor.block);
    if (blockStart < 0 || normalized.text.indexOf(anchor.block, blockStart + 1) >= 0) return;
  }
  const start = blockStart + anchor.offset;
  const end = start + anchor.text.length;
  if (normalized.text.slice(start, end) !== anchor.text) return;
  const rawStart = normalized.project(start, false, true);
  const rawEnd = normalized.project(end, true, true);
  if (normalized.project(rawStart, false) !== start || normalized.project(rawEnd, true) !== end) return;
  const first = raw.parts.find(part => part.start <= rawStart && rawStart < part.end);
  const last = raw.parts.find(part => part.start < rawEnd && rawEnd <= part.end);
  if (!first || !last) return;
  const range = layer.ownerDocument.createRange();
  range.setStart(first.node, rawStart - first.start);
  range.setEnd(last.node, rawEnd - last.start);
  return range.collapsed ? undefined : range;
}

export function waitForPdfTextLayer(content: HTMLElement, page: number, signal: AbortSignal): Promise<Element | undefined> {
  const selector = `.page[data-page-number="${page}"] .textLayer`;
  const ready = () => {
    const layer = content.querySelector(selector);
    return layer?.querySelector('.endOfContent') ? layer : undefined;
  };
  const layer = ready();
  if (layer || signal.aborted) return Promise.resolve(layer);
  return new Promise(resolve => {
    const finish = (result?: Element) => {
      observer.disconnect();
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      resolve(result);
    };
    const abort = () => finish();
    const observer = new MutationObserver(() => {
      const result = ready();
      if (result) finish(result);
    });
    const timeout = window.setTimeout(abort, 2500);
    signal.addEventListener('abort', abort, {once:true});
    observer.observe(content, {childList:true, subtree:true});
  });
}

export function flashPdfRange(range: Range): () => void {
  const target = range.startContainer.parentElement;
  const page = target?.closest<HTMLElement>('.page[data-page-number]');
  if (!page) return () => {};
  target?.scrollIntoView({block:'center', inline:'nearest', behavior:'instant'});
  const bounds = page.getBoundingClientRect();
  const overlay = page.createDiv({cls:'note-digest-pdf-flash', attr:{'aria-hidden':'true'}});
  for (const rect of Array.from(range.getClientRects())) {
    const mark = overlay.createSpan();
    Object.assign(mark.style, {left:`${rect.left - bounds.left - page.clientLeft}px`, top:`${rect.top - bounds.top - page.clientTop}px`,
      width:`${rect.width}px`, height:`${rect.height}px`});
  }
  const timeout = window.setTimeout(() => overlay.remove(), 1400);
  return () => { window.clearTimeout(timeout); overlay.remove(); };
}
