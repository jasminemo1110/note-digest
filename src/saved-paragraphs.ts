import { digestText, readingProjection, sectionTranslationRanges, SECTION_TRANSLATION_CALLOUT } from './anchors';
import { articlePartIsLocated, articleTranslationParagraphs, sectionSource, type ArticlePart, type ArticleSummary } from './article-summary';
import { escapeMarkdown } from './core';
import type { ParagraphTranslation } from './reading-layout';

type Block = ReturnType<typeof sectionTranslationRanges>[number];
type Row = ReturnType<typeof articleTranslationParagraphs>[number];

/** Reverse only the escaping performed by the writer. Reject noncanonical or edited Markdown. */
function decode(quoted: string): string | undefined {
  const lines = quoted.split(/\r?\n/);
  if (lines.some(line => !line.startsWith('> '))) return;
  const encoded = lines.map(line => line.slice(2)).join('\n');
  const text = encoded.replace(/\\(.)/g, '$1')
    .replace(/&#(36|37|58|94);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  if (!text || text !== text.trim() || text.length > 24000 || text.includes('\0')) return;
  if (escapeMarkdown(text).replace(/[%$^:]/g, char => `&#${char.charCodeAt(0)};`) === encoded) return text;
}

function unquote(block: Block): (string | undefined)[] {
  const [header, ...lines] = block.content.split(/\r?\n/);
  const body = lines.join('\n');
  if (block.paragraph === undefined) {
    // The original section writer separated paragraphs with a bare ">" line.
    if (header !== `> [!${SECTION_TRANSLATION_CALLOUT}] 本节译文`) return [];
    return body.split('\n>\n').map(decode);
  }
  const prefix = `> [!${SECTION_TRANSLATION_CALLOUT}|paragraph]`;
  return header === prefix + ' 译文' || header === prefix + '- 译文' ? [decode(body)] : [];
}

/** The digest covers the original section and its callouts together, never a single row in isolation. */
async function verified(article: ArticleSummary, part: ArticlePart, rows: Row[], blocks: Block[]): Promise<ParagraphTranslation[]> {
  const first = blocks[0];
  const legacy = first.paragraph === undefined;
  const positions = new Map(rows.map((row,i) => [row.insertionOffset, i]));
  if (!rows.length || positions.size !== rows.length) return [];
  const indices = legacy ? rows.map((_,i) => i) : blocks.map(b => positions.get(b.start) ?? -1);
  if (legacy) {
    const section = sectionSource(article,part);
    if (first.group || blocks.length !== 1 || first.start !== section.sourceOffset(section.text.trimEnd().length,'end')) return [];
  } else {
    if (!first.group && blocks.length !== rows.length) return [];
    if (blocks.some((block,i) => indices[i] < 0 || (i > 0 && indices[i] <= indices[i-1]) ||
        block.length !== first.length || block.paragraph !== i+1 || block.total !== blocks.length ||
        block.group !== first.group || block.digest !== first.digest)) return [];
  }

  const values = blocks.flatMap(unquote);
  if (values.length !== indices.length || values.some(v => !v)) return [];
  const candidates = [{part, indices}];
  // A saved selection can sit between paragraphs added by a later bulk write.
  if (first.group?.startsWith('selection-') && indices.length < rows.length &&
      indices.every((n,i) => n === indices[0]+i)) {
    candidates.push({part:{start:rows[indices[0]].start, end:rows[indices.at(-1)!].insertionOffset},
      indices:indices.map((_,i) => i)});
  }
  const contents = blocks.map(b => b.content);
  for (const candidate of candidates) {
    const {start,end} = candidate.part;
    // Older digests can include an inline annotation excluded from today's reading text.
    const texts = new Set([sectionSource(article,candidate.part).text.trim()]);
    if (article.omitted?.length) texts.add(readingProjection(article.source,start,end).text.trim());
    for (const text of texts) {
      if (!text || text.length !== first.length) continue;
      const payload = first.group ? [text,contents,candidate.indices,first.group] : [text,legacy ? first.content : contents];
      if (await digestText(JSON.stringify(payload)) !== first.digest) continue;
      return indices.map((index,i) => {
        const {start,end,source} = rows[index];
        return {start,end,source,translation:values[i]!};
      });
    }
  }
  return [];
}

/** Match only file-backed paragraphs in this scope. Never reuse a joined translation for a fragment. */
export async function savedParagraphs(article: ArticleSummary): Promise<Map<number,ParagraphTranslation>> {
  const result = new Map<number,ParagraphTranslation>();
  if (!article.path || !articlePartIsLocated(article)) return result;
  const ranges = sectionTranslationRanges(article.source);
  if (!ranges.length) return result;
  const stacked = new Set<Block>();
  for (let i=1; i<ranges.length; i++) {
    if (!article.source.slice(ranges[i-1].end, ranges[i].start).trim()) {
      stacked.add(ranges[i-1]).add(ranges[i]);
    }
  }
  for (const part of article.parts) {
    const blocks = ranges.filter(b => b.start >= part.start && b.start <= part.end);
    if (!blocks.length || blocks.some(b => stacked.has(b))) continue;
    if (blocks.length > 1 && blocks.some(b => b.paragraph === undefined)) continue;
    const rows = articleTranslationParagraphs(article,part);
    const groups = new Map<string,Block[]>();
    for (const block of blocks) {
      const key = block.group ?? block.digest;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key)!.push(block);
    }
    for (const group of groups.values()) {
      for (const row of await verified(article,part,rows,group)) result.set(row.start,row);
    }
  }
  return new Map([...result].sort(([a],[b]) => a-b));
}
