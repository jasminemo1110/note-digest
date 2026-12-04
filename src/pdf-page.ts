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

/** Follow the viewer's text order where supported by the line geometry. */
export function pdfPageParagraphs(layer: Element): string[] {
  const fragments = Array.from(layer.querySelectorAll<HTMLElement>(textSpans))
    .filter(element => !element.parentElement?.closest(textSpans))
    .map(element => ({text:element.textContent ?? '', rect:element.getBoundingClientRect()}))
    .filter(({text, rect}) => text && rect.width > 0 && rect.height > 0);
  const height = median(fragments.filter(({text}) => text.trim()).map(({rect}) => rect.height));
  if (!height) throw new Error('本页没有可读取的英文文字。');

  const lines: PdfLine[] = [];
  let line: PdfLine | undefined;
  let space = false;
  for (const {text, rect} of fragments) {
    if (!text.trim()) { space = true; continue; }
    const y = rect.top + rect.height / 2;
    const step = line ? y - line.y : 0;
    if (step < -height * 0.55) throw new Error(layoutError);
    if (!line || step > height * 0.55) {
      line = {text, left:rect.left, right:rect.right, y};
      lines.push(line);
    } else {
      const gap = rect.left - line.right;
      if (gap > height * 2.2 || rect.left < line.left - height * 0.55) throw new Error(layoutError);
      if ((space || gap > height * 0.15) && !/\s$/.test(line.text) && !/^\s/.test(text)) line.text += ' ';
      line.text += text;
      line.right = Math.max(line.right, rect.right);
    }
    space = false;
  }

  const baseline = Math.min(...lines.map(({left}) => left));
  const typicalStep = median(lines.slice(1).map(({y}, index) => y - lines[index].y)
    .filter(step => step >= height * 0.7 && step <= height * 1.7)) ?? height * 1.2;
  const paragraphs: string[][] = [];
  for (const [index, current] of lines.entries()) {
    const previous = lines[index - 1];
    const next = lines[index + 1];
    const gap = height * 0.55;
    const indented = previous && next && current.left > baseline + gap && current.left > previous.left + gap && Math.abs(next.left - baseline) < gap;
    if (previous && current.y - previous.y <= height * 1.7 &&
        (current.left > previous.right + height || previous.left > current.right + height) &&
        Math.min(current.right - current.left, previous.right - previous.left) > height * 7) throw new Error(layoutError);
    if (!previous || current.y - previous.y > Math.max(height * 1.55, typicalStep * 1.4) || indented) paragraphs.push([]);
    paragraphs.at(-1)!.push(current.text);
  }
  const result = paragraphs.map(normalizePdfParagraph).filter(text => /\p{Script=Latin}/u.test(text));
  if (!result.length) throw new Error('本页没有可读取的英文文字。');
  return result;
}
