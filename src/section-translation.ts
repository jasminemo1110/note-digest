import { assertNoBrokenTranslation, digestText, sectionTranslationRanges, SECTION_TRANSLATION_CALLOUT } from './anchors';
import { articlePartIsLocated, articleTranslationParagraphs, sectionSource, translationChunks, type ArticlePart, type ArticleSummary } from './article-summary';
import { escapeMarkdown } from './core';
import { markdownBody, markdownStructure } from './markdown-source';
import { articleTranslationFinished, type ArticleTranslation } from './article-translation';
import type { ParagraphTranslation } from './reading-layout';

interface TranslationEdit { start: number; end: number; text: string }

function sectionLayout(article: ArticleSummary, part: ArticlePart, saved = sectionTranslationRanges(article.source), joined = false) {
  const section = sectionSource(article, part);
  const lastTextOffset = section.sourceOffset(section.text.trimEnd().length, 'end');
  const paragraphs = joined ? articleTranslationParagraphs(article, part) :
    translationChunks(article, part).flatMap(chunk => articleTranslationParagraphs(article, chunk));
  const boundary = Math.max(lastTextOffset, paragraphs.at(-1)?.insertionOffset ?? 0);
  const blocks = saved.filter(range => range.start >= part.start && range.start <= boundary);
  const text = section.text.trim();
  const legacy = blocks.find(block => block.start === lastTextOffset && block.paragraph === undefined && block.length === text.length);
  const interleaved = blocks.filter(block => block.paragraph !== undefined && block.length === text.length);
  return {text, paragraphs, blocks, legacy, interleaved, indices:paragraphs.map((_, i) => i)};
}

export function savedSectionTranslation(article: ArticleSummary, part: ArticlePart): boolean {
  if (!articlePartIsLocated(article)) return false;
  const {legacy, interleaved} = sectionLayout(article, part);
  return !!legacy || interleaved.length > 0;
}

function paragraphCallout(translation: string, newline: string): string {
  const lines = escapeMarkdown(translation.trim()).replace(/[%$^:]/g, char => `&#${char.charCodeAt(0)};`)
    .split(/\r\n|\r|\n/).map(line => '> ' + line);
  return [`> [!${SECTION_TRANSLATION_CALLOUT}|paragraph]- 译文`, ...lines].join(newline);
}

/** Builds one edit against a known snapshot. The caller verifies that snapshot atomically before writing. */
export async function changeSectionTranslation(article: ArticleSummary, part: ArticlePart,
  translations: ParagraphTranslation[], undo: boolean): Promise<ArticleSummary> {
  if (!articlePartIsLocated(article)) throw new Error('无法确认本节在原文中的位置。');
  const layout = sectionLayout(article, part);
  return applyTranslationEdits(article, await sectionEdits(article.source, layout, translations, undo));
}

function sectionDigest(text: string, callouts: string[], indices: number[], group?: string) {
  return digestText(JSON.stringify(group ? [text, callouts, indices, group] : [text, callouts]));
}

async function sectionEdits(source: string, layout: ReturnType<typeof sectionLayout>,
  translations: ParagraphTranslation[], undo: boolean, group?: string): Promise<TranslationEdit[]> {
  const {text, paragraphs, blocks, legacy, interleaved} = layout;
  let edits: TranslationEdit[];
  if (undo) {
    if (legacy) {
      if (await digestText(JSON.stringify([text, legacy.content])) !== legacy.digest) {
        throw new Error('本节原文或译文已手动修改，请在原文中编辑。');
      }
      edits = [{start: legacy.start, end: legacy.end, text: ''}];
    } else {
      if (!interleaved.length) throw new Error('原文中没有可撤销的本节译文。');
      const complete = interleaved.length === paragraphs.length && interleaved.every((block, index) =>
        block.start === paragraphs[index].insertionOffset && block.paragraph === index + 1 && block.total === paragraphs.length &&
        block.digest === interleaved[0].digest && block.group === interleaved[0].group);
      if (!complete || await sectionDigest(text, interleaved.map(block => block.content), layout.indices, interleaved[0].group) !== interleaved[0].digest) {
        throw new Error('本节原文或译文已手动修改，请在原文中编辑。');
      }
      edits = interleaved.map(({start, end}) => ({start, end, text: ''}));
    }
  } else {
    if (blocks.length) throw new Error('原文已有译文，请从原来的小节撤销后再加入。');
    if (!translations.length || translations.length !== paragraphs.length ||
        !translations.every((row, index) => row.source === paragraphs[index].source &&
          (!group || (row.start === paragraphs[index].start && row.end === paragraphs[index].end)) &&
          row.translation.trim() && row.translation.length <= 24000)) {
      throw new Error('译文无法与目前的英文段落逐一对应，请重新打开本节。');
    }
    const newline = source.match(/\r?\n/)?.[0] ?? '\n';
    const callouts = translations.map(({translation}) => paragraphCallout(translation, newline));
    const digest = await sectionDigest(text, callouts, layout.indices, group);
    edits = paragraphs.map(({insertionOffset: offset}, index) => ({
      start: offset,
      end: offset,
      text: ['', '', `<!-- note-digest:section-translation:${text.length}:${index + 1}/${paragraphs.length}:${digest}${group ? ':' + group : ''} -->`,
        '', callouts[index], '', '<!-- note-digest:section-translation-end -->', '', ''].join(newline),
    }));
  }
  return edits;
}

function applyTranslationEdits(article: ArticleSummary, edits: TranslationEdit[]): ArticleSummary {
  const {source} = article;
  let after = '';
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor || edit.end < edit.start || edit.end > source.length) throw new Error('译文位置重叠，请重新打开原文。');
    after += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  after += source.slice(cursor);
  if (markdownStructure(markdownBody(source)) !== markdownStructure(markdownBody(after))) {
    throw new Error('本节没有可安全写入的完整 Markdown 段落边界，译文仍可在侧栏阅读。');
  }

  const shift = (position: number, end = false) => {
    let delta = 0;
    for (const edit of edits) {
      if (position < edit.start || (end && position === edit.start)) break;
      if (position < edit.end) return edit.start + delta + edit.text.length;
      delta += edit.text.length - (edit.end - edit.start);
    }
    return position + delta;
  };
  const rebase = <T extends ArticlePart>(range: T): T =>
    ({...range, start: shift(range.start), end: shift(range.end, true)});
  const previous = article.selection;
  let selection = previous;
  if (previous && 'path' in previous) {
    const range = rebase(previous);
    selection = {...range, source: after, text: after.slice(range.start, range.end)};
  }
  return {...article, source: after, selection, parts: article.parts.map(rebase),
    ...(article.omitted && {omitted:article.omitted.map(rebase)}),
    ...(article.inlineNotes && {inlineNotes:article.inlineNotes.map(rebase)}),
    ...(article.supplements && {supplements: article.supplements.map(rebase)})};
}

function groupScope(article: ArticleSummary) {
  return article.selection ? 'selection' : article.batch ? 'volume' : 'whole';
}

/** Bulk writes have their own provenance. A previous per-section insertion never becomes part of an undo. */
export function savedTranslationGroup(article: ArticleSummary, ranges = sectionTranslationRanges(article.source)): string | undefined {
  if (!articlePartIsLocated(article) || !article.parts.length) return;
  const first = article.parts[0].start, last = article.parts.at(-1)!.end;
  return ranges.find(row => row.start >= first && row.start <= last &&
    row.group?.startsWith(groupScope(article) + '-'))?.group;
}

// A 6,000-character request boundary can fall inside one very long paragraph.
// Join only contiguous fragments of that Markdown paragraph before inserting its single callout.
function insertionUnits(article: ArticleSummary) {
  const blocks = markdownBody(article.source).children;
  const units: {part: ArticlePart; first:number; last:number}[] = [];
  let cursor = 0;
  article.parts.forEach((part, index) => {
    while (cursor < blocks.length && blocks[cursor].position!.end.offset! <= part.start) cursor++;
    const block = blocks[cursor];
    const previous = units.at(-1);
    if (block?.type === 'paragraph' && block.position!.start.offset! < part.start) {
      if (!previous || previous.part.end !== part.start) throw new Error('选区或分篇从段落中间开始，请选取完整段落后再写入。');
      previous.part.end = part.end;
      previous.last = index;
    } else {
      units.push({part:{...part},first:index,last:index});
    }
  });
  return units;
}

function joinFragments(state: ArticleTranslation, first: number, last: number,
  paragraphs: ReturnType<typeof articleTranslationParagraphs>): ParagraphTranslation[] {
  const fragments = state.translations.slice(first, last + 1).flatMap(rows => rows ?? []);
  let cursor = 0;
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
  const joined = paragraphs.map(({source, start, end}) => {
    const begin = cursor;
    while (cursor < fragments.length && fragments[cursor].end <= end) cursor++;
    const rows = fragments.slice(begin, cursor);
    if (!rows.length || rows[0].start !== start || rows.at(-1)!.end !== end ||
        rows.some((row, i) => i && rows[i - 1].end !== row.start) ||
        normalize(rows.map(row => row.source).join(' ')) !== normalize(source)) {
      throw new Error('超长段落无法逐一核对，译文保留在侧栏。');
    }
    return {source, start, end, translation:rows.map(row => row.translation).join('')};
  });
  if (cursor !== fragments.length) throw new Error('部分译文未能对应原段，请检查原文。');
  return joined;
}

/** Prepare the entire change in memory. The caller commits it in one Vault.process. */
export async function changeArticleTranslation(state: ArticleTranslation, undo: boolean) {
  const {article} = state;
  if (!articlePartIsLocated(article) || !article.path) throw new Error('无法确认译文在原文中的位置，仍可在侧栏阅读。');
  if (!undo && !articleTranslationFinished(state)) throw new Error('请先完成全部翻译。');
  const ranges = sectionTranslationRanges(article.source);
  const saved = savedTranslationGroup(article, ranges);
  if (undo && !saved) throw new Error('当前范围内没有可批量撤销的译文。');
  if (!undo && saved) throw new Error('原文已有批量加入的译文。');
  const group = saved ?? groupScope(article) + '-' + crypto.randomUUID().replaceAll('-', '');
  const edits: TranslationEdit[] = [];
  let skipped = 0;
  for (const {part,first,last} of insertionUnits(article)) {
    const layout = sectionLayout(article, part, ranges, first !== last);
    assertNoBrokenTranslation(layout.text);
    const own = layout.blocks.filter(block => block.group === group);
    if (undo && !own.length) continue;
    // Legacy whole-section callouts do not expose paragraph positions. Never write through them.
    if (!undo && layout.blocks.some(block => block.paragraph === undefined)) {
      skipped += layout.paragraphs.length;
      continue;
    }
    const positions = new Set(layout.blocks.map(block => block.start));
    const targets = new Set(own.map(block => block.start));
    const available = (offset:number) => undo ? targets.has(offset) : !positions.has(offset);
    const indices = layout.indices.filter(i => available(layout.paragraphs[i].insertionOffset));
    if (!undo) {
      const previous = layout.paragraphs.length - indices.length;
      if (previous !== positions.size) throw new Error('已有译文位置与原文不一致，未改动笔记。');
      skipped += previous;
    }
    if (!indices.length) continue;
    const subset = {...layout, indices, blocks:own, legacy:undefined,
      paragraphs:indices.map(i => layout.paragraphs[i]),
      interleaved:layout.interleaved.filter(block => block.group === group)};
    const rows = undo ? [] : first === last ? state.translations[first]! : joinFragments(state, first, last, layout.paragraphs);
    edits.push(...await sectionEdits(article.source, subset, undo ? [] : indices.map(i => rows[i]), undo, group));
  }
  if (undo && edits.length !== ranges.filter(block => block.group === group).length) {
    throw new Error('无法核对同一次加入的所有译文，请检查原文。');
  }
  if (!edits.length) throw new Error(undo ? '没有可核对的译文。' : '这些段落已有译文，未重复写入。');
  const changed = applyTranslationEdits(article, edits);
  const translations = state.translations.map((rows, index) => {
    if (!rows) return null;
    const fresh = articleTranslationParagraphs(changed, changed.parts[index]);
    if (rows.length !== fresh.length || rows.some((row, i) => row.source !== fresh[i].source)) {
      throw new Error('写入会改变英文段落，已保留原文。');
    }
    return rows.map((row, i) => ({...row, start:fresh[i].start, end:fresh[i].end}));
  });
  return {state:{...state, article:changed, translations}, changed:edits.length, skipped};
}
