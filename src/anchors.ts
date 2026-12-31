import { readingLinkRanges } from './reading-links';

/** Generated learning sections never become source material or contextual matches. */
export const LEARNING_BOUNDARY = '\n\n<!-- note-digest:learning -->\n';
export const LEARNING_HEADING = '## Note Digest 学习笔记';
export const SUMMARY_CALLOUT = 'note-digest-summary';
export const SUMMARY_START = '<!-- note-digest:summary -->';
export const SUMMARY_END = '<!-- note-digest:summary-end -->';
// A user can add a preface above a summary or delete just the visible callout in Live Preview.
const summaryBlock = /^<!-- note-digest:summary -->[ \t]*\r?\n(?:[ \t]*\r?\n)*(?:> \[!note-digest-summary\][+-]? [^\r\n]+\r?\n(?:>[^\r\n]*\r?\n)*(?:[ \t]*\r?\n)*)?<!-- note-digest:summary-end -->[ \t]*(?:\r?\n|$)/gm;
export const SECTION_TRANSLATION_CALLOUT = 'note-digest-translation';
const sectionTranslationBlock = /(?<nl>\r?\n)\k<nl><!-- note-digest:section-translation:(?<length>\d{1,8})(?::(?<paragraph>\d{1,8})\/(?<total>\d{1,8}))?:(?<digest>[0-9a-f]{64})(?::(?<group>(?:whole|volume|selection)-[0-9a-f]{32}))? -->\k<nl>\k<nl>(?<content>> \[!note-digest-translation(?:\|paragraph)?\]-? (?:本节译文|译文)(?:\k<nl>>[^\r\n]*)*)\k<nl>\k<nl><!-- note-digest:section-translation-end -->\k<nl>\k<nl>/g;

export function sectionTranslationRanges(source: string) {
  return [...source.matchAll(sectionTranslationBlock)].map(match => {
    const {length, content, digest, paragraph, total, group} = match.groups!;
    return {start: match.index, end: match.index + match[0].length, length: Number(length), content, digest, ...(group && {group}),
      ...(paragraph !== undefined && {paragraph: Number(paragraph), total: Number(total)})};
  });
}

// Short selections have no section digest and must never be removed by a section undo.
const selectionTranslationBlock = /(?<nl>\r?\n)\k<nl>> \[!note-digest-translation\|selection\]- 译文(?:\k<nl>> [^\r\n]*)+\k<nl>\k<nl>/g;
export function translationRanges(source: string) {
  const short = [...source.matchAll(selectionTranslationBlock)].map(match => ({
    start: match.index, end: match.index + match[0].length,
  }));
  return [...short, ...sectionTranslationRanges(source)].sort((a, b) => a.start - b.start);
}

/** Unrecognized plugin markup must not be included as English or overwritten. */
export function assertNoBrokenTranslation(text: string): void {
  if (text.includes('<!-- note-digest:reading-link:')) throw new Error('阅读笔记链接标记不完整，请检查原文。');
  if (/<!-- note-digest:section-translation|\[!note-digest-translation[|\]]/.test(text)) {
    throw new Error('原文中的译文标记不完整，请检查译文框。未改动笔记。');
  }
}

/** Omit saved translations for AI and section planning, with offsets back to the real note. */
export function readingProjection(source: string, start: number, end: number, body = source,
    extra: readonly {start:number;end:number}[] = []) {
  const omitted = [...translationRanges(source), ...readingHeaderRanges(source), ...extra]
    .filter(range => range.end > start && range.start < end)
    .map(range => ({start: Math.max(start, range.start), end: Math.min(end, range.end)}))
    .sort((a,b) => a.start-b.start || b.end-a.end);
  // A private annotation can span a generated block. Count each removed character once.
  let n = 0;
  for (const range of omitted) {
    if (n && range.start < omitted[n - 1].end) omitted[n - 1].end = Math.max(omitted[n - 1].end, range.end);
    else omitted[n++] = range;
  }
  omitted.length = n;
  let cursor = start;
  const pieces: string[] = [];
  for (const range of omitted) {
    pieces.push(body.slice(cursor, range.start));
    cursor = range.end;
  }
  pieces.push(body.slice(cursor, end));
  return {
    text: pieces.join(''),
    sourceOffset(offset: number, edge: 'start' | 'end') {
      let position = start + offset;
      for (const range of omitted) {
        if (position < range.start || (position === range.start && edge === 'end')) break;
        position += range.end - range.start;
      }
      return position;
    },
  };
}

export function frontmatterEnd(source: string): number {
  return source.match(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/)?.[0].length ??
    Number(source.startsWith('\uFEFF'));
}

export function savedSummaryRanges(source: string): {start: number; end: number}[] {
  const start = frontmatterEnd(source);
  return [...source.slice(start).matchAll(summaryBlock)].map(match =>
    ({start:start + match.index, end:start + match.index + match[0].length}));
}

export function readingHeaderRanges(source: string): {start: number; end: number}[] {
  return [...savedSummaryRanges(source),...readingLinkRanges(source)].sort((a,b)=>a.start-b.start);
}

export function articleStart(source: string): number {
  let prefix = frontmatterEnd(source);
  for (const range of readingHeaderRanges(source)) {
    if (range.start < prefix) continue;
    if (source.slice(prefix, range.start).trim()) break;
    prefix = range.end;
  }
  return prefix + (source.slice(prefix).match(/^(?:[ \t]*\r?\n)*/)?.[0].length ?? 0);
}

export function articleBody(source: string): string {
  let body = beforeLearningSection(source);
  for (const {start, end} of [...readingHeaderRanges(source), ...translationRanges(source)]) {
    if (start < body.length) body = body.slice(0, start) + body.slice(start, end).replace(/[^\r\n]/g, ' ') + body.slice(end);
  }
  return body.trimEnd();
}

export function beforeLearningSection(source: string): string {
  const marker = /\r?\n\r?\n<!-- note-digest:learning -->\r?\n/.exec(source);
  if (!marker) return source;
  const boundary = marker.index;
  const headingStart = source.slice(0, boundary).match(/\r?\n\r?\n## Note Digest 学习笔记$/)?.index;
  // A marker below the heading stays inside that section when reordered in Outline.
  if (headingStart !== undefined) {
    return source.slice(0, headingStart);
  }
  const afterMarker = boundary + marker[0].length;
  // Content can be inserted between the hidden marker and the generated heading in a rendered editor.
  const tail = source.slice(afterMarker);
  const heading = /^## Note Digest 学习笔记[ \t]*\r?\n[ \t\r\n]*(?=<!-- note-digest:(?:group:(?:word|expression|quote)|record:[\w-]+) -->)/m.exec(tail);
  if (heading && tail.slice(0, heading.index).trim()) {
    const hiddenMarker = marker[0].replace(/[^\r\n]/g, ' ');
    return source.slice(0, boundary) + hiddenMarker + tail.slice(0, heading.index);
  }
  return source.slice(0, boundary);
}
export function paragraphRanges(text: string): { start: number; end: number }[] {
  const ranges = [];
  let start = 0;
  for (const separator of text.matchAll(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*/g)) {
    ranges.push({start, end: separator.index});
    start = separator.index + separator[0].length;
  }
  ranges.push({start, end: text.length});
  return ranges;
}
export interface Anchor { block: string; offset: number; text: string; excerpt?: true; location?: { start: number; digest: string } }

export async function digestText(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizeCollectionRange(source: string, offset: number, text: string, wordSelection: boolean) {
  const edges = wordSelection ? /[\s.,!?;:()[\]{}"'“”‘’，。！？；：（）【】—–]/u : /\s/u;
  let start = offset;
  let end = offset + text.length;
  while (start < end && edges.test(source[start])) start++;
  while (end > start && edges.test(source[end - 1])) end--;
  if (wordSelection && start < end) {
    const word = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
    const words: {start: number; end: number}[] = [];
    word.lastIndex = start;
    while (word.lastIndex > 0 && !/[\s()[\]{}]/u.test(source[word.lastIndex - 1])) word.lastIndex--;
    for (const match of source.matchAll(word)) {
      if (match.index >= end) break;
      const wordEnd = match.index + match[0].length;
      if (wordEnd > start) words.push({start: match.index, end: wordEnd});
    }
    const hasCompleteWord = words.some(word => word.start >= start && word.end <= end);
    if (hasCompleteWord) {
      const first = words[0];
      const last = words.at(-1)!;
      if (first.start < start && /^[\p{L}]{1,2}$/u.test(source.slice(start, first.end))) start = first.end;
      if (last.end > end && /^[\p{L}]{1,2}$/u.test(source.slice(last.start, end))) end = last.start;
      while (start < end && edges.test(source[start])) start++;
      while (end > start && edges.test(source[end - 1])) end--;
    }
  }
  return start === end ? {offset, text} : {offset: start, text: source.slice(start, end)};
}

export function makeAnchor(source: string, start: number, text: string): Anchor {
  const body = articleBody(source);
  if (start < 0 || body.slice(start, start + text.length) !== text) throw new Error('请选择原文章中的内容，不要收藏生成的学习区。');
  const ranges = paragraphRanges(body);
  let blockStart = 0;
  for (const range of ranges) {
    if (range.start > start) break;
    blockStart = range.start;
  }
  const end = start + text.length;
  const blockEnd = ranges.find(range => range.end >= end)?.end ?? body.length;
  if (blockEnd - blockStart > 24000) {
    if (text.length > 12000) throw new Error('请选择 1–12,000 字符的 Markdown 英文内容。');
    // A large Markdown table is one paragraph for anchor purposes. Keep a bounded exact excerpt.
    const excerptStart = Math.max(blockStart, start - 6000);
    return {block:body.slice(excerptStart, Math.min(blockEnd, end + 6000)), offset:start - excerptStart, text, excerpt:true};
  }
  return {block: body.slice(blockStart, blockEnd), offset: start - blockStart, text};
}
/** Match the complete stored context and its boundaries, including older LF-only anchors. */
export function locateAnchor(source: string, anchor: Anchor): number | null {
  if (anchor.block.slice(anchor.offset, anchor.offset + anchor.text.length) !== anchor.text) return null;
  const body = articleBody(source);
  if (anchor.excerpt) {
    const start = body.indexOf(anchor.block);
    return start >= 0 && body.indexOf(anchor.block, start + 1) < 0 ? start + anchor.offset : null;
  }
  const ranges = paragraphRanges(body);
  const ends = new Set(ranges.map(range => range.end));
  const matches = new Set<number>();
  for (const {start} of ranges) {
    if (ends.has(start + anchor.block.length) && body.startsWith(anchor.block, start)) matches.add(start + anchor.offset);
  }
  let offset = 0;
  for (const block of body.split('\n\n')) {
    if (block === anchor.block) matches.add(offset + anchor.offset);
    offset += block.length + 2;
  }
  return matches.size === 1 ? matches.values().next().value ?? null : null;
}
