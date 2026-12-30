import type { ArticleSummary } from './article-summary';
import { escapeMarkdown } from './core';

export const MATERIAL_LABELS = {summary:'摘要', terms:'术语表', other:'其他资料'} as const;
export type ArticlePane = keyof typeof MATERIAL_LABELS;

function present(value: string): boolean {
  return typeof value === 'string' && !!value.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}

/** Only expose the selected page of a completed, validated whole-article profile. */
export function hasArticleMaterial(article: ArticleSummary, pane: ArticlePane): boolean {
  const {profile, parts, sections} = article;
  if (!profile || article.selection || article.batch || !article.path || !parts.length ||
      !present(profile.overview) || article.overview !== profile.overview ||
      profile.sections.length !== parts.length || sections.length !== parts.length ||
      !profile.sections.every((row, i) => present(row.title) && present(row.summary) &&
        row.title === sections[i]?.title && row.summary === sections[i]?.summary)) return false;
  const located = (id: number) => Number.isInteger(id) && id >= 0 && id < parts.length;
  switch (pane) {
    case 'summary': return true;
    case 'terms': return profile.terms.length > 0 && profile.terms.every(row =>
      located(row.section) && present(row.term) && present(row.translation) && present(row.meaning));
    case 'other': return !!(profile.outline.length || profile.people.length || profile.style) &&
      profile.outline.every(present) && (!profile.style || present(profile.style)) &&
      profile.people.every(row => located(row.section) && present(row.name) && present(row.description));
    default: return false;
  }
}

// Only the template controls line breaks, including when nested in a folded callout.
function inline(value: string): string {
  return escapeMarkdown(value.trim().replace(/\s+/gu, ' '))
    .replace(/[%$^:@]/g, char => `&#${char.charCodeAt(0)};`);
}

/** Shared body for a standalone note and a callout. The caller supplies the title and newline style. */
export function articleMaterialMarkdown(article: ArticleSummary, pane: ArticlePane): string {
  const {profile} = article;
  if (!profile || !hasArticleMaterial(article, pane)) throw new Error('本页没有可保存的完整资料。');
  if (pane === 'summary') {
    return ['**全文概览**', inline(profile.overview), '**分节摘要**',
      ...profile.sections.map(({title,summary}, i) =>
        `**第 ${i + 1} 节 · ${inline(title)}**\n\n${inline(summary)}`)].join('\n\n');
  }
  if (pane === 'terms') {
    return profile.terms.map(({term,translation,meaning,section}) =>
      `- **${inline(term)}** · ${inline(translation)}（原文第 ${section + 1} 节）\n  ${inline(meaning)}`).join('\n');
  }
  const blocks: string[] = [];
  if (profile.outline.length) blocks.push('**论证与结构**',
    profile.outline.map((step, i) => `${i + 1}. ${inline(step)}`).join('\n'));
  if (profile.people.length) blocks.push('**人物与机构关系**',
    profile.people.map(({name,description,section}) =>
      `- **${inline(name)}**（原文第 ${section + 1} 节）\n  ${inline(description)}`).join('\n'));
  if (profile.style) blocks.push('**文风与翻译建议**', inline(profile.style));
  return blocks.join('\n\n');
}
