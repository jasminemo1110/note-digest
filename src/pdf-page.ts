import type { PdfVersion } from './core';
import { normalizePdfParagraph } from './pdf-selection';

export interface PdfPageSource {
  path: string;
  page: number;
  version: PdfVersion;
  paragraphs: string[];
}

export interface PdfPageTranslation {
  source: PdfPageSource;
  translations: (string | null)[];
  failures: Record<number, string>;
}

interface PdfLine { text: string; left: number; right: number; y: number }
interface PdfFragment { text: string; rect: DOMRect; y: number }
const textSpans = '.textLayerNode, span[data-idx], span[role="presentation"]';
const layoutError = '这一页的阅读顺序暂时无法确认，可以划选需要翻译的内容后使用 Digest。';

export function currentPdfPage(content: HTMLElement): number | undefined {
  const value = content.querySelector<HTMLInputElement>('input.pdf-page-input')?.valueAsNumber;
  if (value !== undefined && Number.isSafeInteger(value) && value > 0) return value;
}

function median(values: number[]): number | undefined {
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.floor(ordered.length / 2)];
}

function visualLines(fragments: PdfFragment[], height: number): PdfLine[] {
  // A PDF can emit a footer before the body and a chapter heading after it.
  const rows: {y: number; fragments: PdfFragment[]}[] = [];
  for (const fragment of fragments.sort((left, right) => left.y - right.y)) {
    const row = rows.at(-1);
    if (row && fragment.y - row.y <= height * 0.55) row.fragments.push(fragment);
    else rows.push({y:fragment.y, fragments:[fragment]});
  }

  const lines: PdfLine[] = [];
  const gutters: {left: number; right: number; y: number}[] = [];
  for (const row of rows) {
    let line: PdfLine | undefined;
    let space = false;
    for (const {text, rect} of row.fragments.sort((left, right) => left.rect.left - right.rect.left)) {
      if (!text.trim()) { space = true; continue; }
      if (!line) line = {text,left:rect.left,right:rect.right,y:row.y};
      else {
        const left = line.right;
        const gap = rect.left - left;
        if (gap > height * 2.2) throw new Error(layoutError);
        if (gap > height * 0.85) {
          // A repeated empty vertical strip can separate columns even with a narrow gutter.
          if (gutters.some(other => row.y > other.y && row.y - other.y < height * 4 &&
              Math.min(rect.left, other.right) - Math.max(left, other.left) > height * 0.55)) throw new Error(layoutError);
          gutters.push({left,right:rect.left,y:row.y});
        }
        if ((space || gap > height * 0.15) && !/\s$/.test(line.text) && !/^\s/.test(text)) line.text += ' ';
        line.text += text;
        line.right = Math.max(line.right, rect.right);
      }
      space = false;
    }
    if (line) lines.push(line);
  }
  return lines;
}

export function pdfPageParagraphs(layer: Element): string[] {
  const fragments = Array.from(layer.querySelectorAll<HTMLElement>(textSpans))
    .filter(element => !element.parentElement?.closest(textSpans))
    .map(element => {
      const rect = element.getBoundingClientRect();
      return {text:element.textContent ?? '', rect, y:rect.top + rect.height / 2};
    }).filter(({text, rect}) => text && rect.width > 0 && rect.height > 0);
  const height = median(fragments.filter(({text}) => text.trim()).map(({rect}) => rect.height));
  if (!height) throw new Error('本页没有可读取的英文文字。');
  const lines = visualLines(fragments, height);

  const baseline = Math.min(...lines.map(({left}) => left));
  const typicalStep = median(lines.slice(1).map(({y}, index) => y - lines[index].y)
    .filter(step => step >= height * 0.7 && step <= height * 1.7)) ?? height * 1.2;
  const paragraphs: string[][] = [];
  for (const [index, current] of lines.entries()) {
    const previous = lines[index - 1];
    const next = lines[index + 1];
    const gap = height * 0.55;
    const outdentsNext = next && next.left < current.left - gap;
    const startsInward = previous && current.left > previous.left + gap;
    const endsSentence = previous && /[.!?][”’"')\]]*$/.test(previous.text.trimEnd());
    const indented = previous && current.left > baseline + gap &&
      ((outdentsNext && (startsInward || endsSentence)) || (startsInward && endsSentence));
    if (previous && current.y - previous.y <= height * 1.7 &&
        (current.left > previous.right + height * 0.5 || previous.left > current.right + height * 0.5) &&
        Math.min(current.right - current.left, previous.right - previous.left) > height * 7) throw new Error(layoutError);
    if (!previous || current.y - previous.y > Math.max(height * 1.55, typicalStep * 1.4) || indented) paragraphs.push([]);
    paragraphs.at(-1)!.push(current.text);
  }
  const result = paragraphs.map(normalizePdfParagraph).filter(text => /\p{Script=Latin}/u.test(text));
  if (!result.length) throw new Error('本页没有可读取的英文文字。');
  return result;
}
