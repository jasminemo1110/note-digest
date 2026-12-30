import { articleFileSource, articleTranslationParagraphs, planArticleSummary, planSelectedSummary, type ArticleSummary } from './article-summary';
import { articleTranslationFinished, planArticleTranslation, type ArticleTranslation } from './article-translation';
import { escapeMarkdown, validateResult } from './core';
import { markdownBody, parseMarkdown } from './markdown-source';
import type { ParagraphTranslation } from './reading-layout';

export type TranslationSource = ArticleTranslation | readonly ArticleTranslation[];

function sameScope(a: ArticleSummary, b: ArticleSummary) {
  if (JSON.stringify(a.omitted) !== JSON.stringify(b.omitted) || a.path !== b.path || a.source !== b.source || articleFileSource(a) !== articleFileSource(b)) return false;
  const first = a.selection, second = b.selection;
  if (!first || !second) return first === second;
  if (first.text !== second.text) return false;
  if ('sidebar' in first || 'sidebar' in second) {
    return 'sidebar' in first && 'sidebar' in second && first.context === second.context && first.contextOffset === second.contextOffset;
  }
  return first.start === second.start && first.end === second.end && first.readOnly === second.readOnly;
}

/** Match the original scope, including slots with repeated English, before exposing any result. */
function checkedRows(states: TranslationSource) {
  const items = 'article' in states ? [states] : [...states];
  if (!items.length) throw new Error('没有可以导出的译文。');
  const {article} = items[0];
  const whole = article.selection ? planSelectedSummary(article.selection, 'translation') : planArticleSummary(article.path, article.source, article.omitted);
  if (!sameScope(whole, article)) throw new Error('选区与原文不一致，请重新翻译。');
  const {volumes} = planArticleTranslation(whole);
  const all = !('article' in states);
  if (all && items.length !== volumes.length) throw new Error('请完成每一篇翻译后再合并导出。');
  items.sort((a,b) => (a.article.batch?.index ?? 0) - (b.article.batch?.index ?? 0));
  const rows: ParagraphTranslation[] = [];
  for (const [position, state] of items.entries()) {
    if (!sameScope(whole, state.article)) throw new Error('各篇的原文或选区不同，无法合并。');
    const {batch, parts} = state.article;
    const index = batch?.index ?? 0;
    const volume = volumes[index];
    if (!volume || !Number.isInteger(index) || (all && index !== position) ||
        (volumes.length > 1 ? batch?.total !== volumes.length : !!batch) || parts.length !== volume.parts.length) {
      throw new Error('分篇范围不完整或有重复，请重新打开翻译。');
    }
    if (!articleTranslationFinished(state) || state.regeneratePending?.length) throw new Error('请先完成全部翻译。');
    for (const [i, part] of volume.parts.entries()) {
      const source = articleTranslationParagraphs(whole, part);
      const translated = state.translations[i]!;
      if (part.start !== parts[i].start || part.end !== parts[i].end || source.length !== translated.length) {
        throw new Error('段落范围已变化，请重新打开翻译。');
      }
      for (const [j, {start, end, source: text}] of source.entries()) {
        const row = translated[j];
        if (row.start !== start || row.end !== end || row.source !== text) throw new Error('译文无法逐段对应原文。');
        const {translation} = validateResult({translation:row.translation}, 'translate');
        if (translation.includes('\0')) throw new Error('译文含无效字符。');
        rows.push({source:text, start, end, translation:translation.replace(/\r\n?/g, '\n')});
      }
    }
  }
  return {article, rows};
}

/** A request or volume can split one natural paragraph. Never merge adjacent headings or separate blocks. */
export function getTranslationRows(states: TranslationSource): ParagraphTranslation[] {
  const {article, rows} = checkedRows(states);
  const blocks = article.selection && ('sidebar' in article.selection || article.selection.readOnly)
    ? parseMarkdown(article.source).children : markdownBody(article.source).children;
  const output: ParagraphTranslation[] = [];
  let block = 0;
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i];
    while (block < blocks.length && blocks[block].position!.end.offset! <= first.start) block++;
    const current = blocks[block];
    let last = i;
    if (current?.type === 'paragraph' && current.position!.start.offset! <= first.start) {
      while (rows[last + 1]?.start === rows[last].end && rows[last].end < current.position!.end.offset!) last++;
    }
    if (last === i) {
      output.push(first);
      continue;
    }
    const start = first.start, end = rows[last].end;
    const joined = articleTranslationParagraphs(article, {start,end});
    if (joined.length !== 1) throw new Error('无法核对超长段落，请重新打开翻译。');
    output.push({source:joined[0].source, start, end, translation:rows.slice(i,last + 1).map(row => row.translation).join('')});
    i = last;
  }
  return output;
}

function notePath(article: ArticleSummary, all: boolean): string | undefined {
  const {path, batch, selection} = article;
  if (!path) return;
  if (!/\.md$/i.test(path) || /[\\:\0\r\n]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('无法确认原笔记的目录。');
  }
  const scope = [selection && '选区', !all && batch && `第 ${batch.index + 1} 篇`].filter(Boolean).join(' · ');
  return path.slice(0, -3) + ' - 译文' + (scope ? `（${scope}）` : '') + '.md';
}

export function translationExport(states: TranslationSource): {text:string; markdown:string; path?:string} {
  const rows = getTranslationRows(states);
  const text = rows.map(row => row.translation).join('\n\n');
  const markdown = escapeMarkdown(text).replace(/[%$^:=@]/g, char => `&#${char.charCodeAt(0)};`)
    .replace(/^[ \t]+/gm, spaces => spaces.replace(/./g, char => `&#${char.charCodeAt(0)};`)) + '\n';
  const article = 'article' in states ? states.article : states[0].article;
  return {text, markdown, path:notePath(article, Array.isArray(states))};
}

interface ExportVault {
  getAbstractFileByPath(path: string): unknown;
  create(path: string, data: string): Promise<unknown>;
}

/** Use Vault.create exclusively. A second writer may claim a name during the asynchronous source check. */
export async function createTranslationNote(vault: ExportVault, states: TranslationSource,
  verify: () => void | Promise<void>): Promise<string> {
  const {path, markdown} = translationExport(states);
  if (!path) throw new Error('侧栏选区没有原笔记目录，请复制译文。');
  for (let number = 1; ; number++) {
    const target = number === 1 ? path : `${path.slice(0, -3)} (${number}).md`;
    if (vault.getAbstractFileByPath(target)) continue;
    await verify();
    try {
      await vault.create(target, markdown);
      return target;
    } catch (error) {
      // Only a confirmed collision permits another create. An unrelated I/O error can be ambiguous.
      if (!vault.getAbstractFileByPath(target) || !(error instanceof Error) ||
          !(/already exists?|EEXIST|已存在/i.test(error.message) || ('code' in error && error.code === 'EEXIST'))) throw error;
    }
  }
}
