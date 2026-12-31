import { assertNoBrokenTranslation } from './anchors';
import { articleTranslationParagraphs, sectionSource, type ArticlePart, type ArticleSummary } from './article-summary';
import { cachedArticleParagraphs, translateArticleParagraphs, translationContext, type Transport } from './provider';
import type { ParagraphTranslation } from './reading-layout';
import { savedParagraphs } from './saved-paragraphs';
import type { ResultCache } from './result-cache';

export const MAX_TRANSLATION_WORDS = 5000;
export const MAX_TRANSLATION_BATCHES = 40;
const MERGE_AFTER_SECTIONS = 12;
const MAX_BATCH_CHARACTERS = 6000;
const MAX_MERGED_PARAGRAPHS = 80;

/** Batches refer to original sections within their volume, never to a newly parsed span. */
export interface TranslationBatch { first: number; count: number }
export interface TranslationVolume {
  parts: ArticlePart[];
  label: string;
  words: number;
  batches: TranslationBatch[];
  paragraphCounts: number[];
}
export interface TranslationPlan { article: ArticleSummary; words: number; volumes: TranslationVolume[] }
export interface ArticleTranslation {
  article: ArticleSummary;
  words: number;
  batches: TranslationBatch[];
  paragraphCounts: number[];
  translations: (ParagraphTranslation[] | null)[];
  failures: Record<number, string>;
  regeneratePending?: number[];
}

/** Plan locally. Summary batches and trailing supplements do not determine the translation range. */
export function planArticleTranslation(article: ArticleSummary): TranslationPlan {
  const volumes: TranslationVolume[] = [];
  let batchCharacters = 0;
  let batchParagraphs = 0;
  const merge = article.parts.length > MERGE_AFTER_SECTIONS;
  for (const part of article.parts) {
    const paragraphs = articleTranslationParagraphs(article, part);
    if (!paragraphs.length) continue;
    const text = paragraphs.map(p => p.source).join('\n\n');
    const words = text.match(/\p{Script=Latin}+(?:['’-]\p{Script=Latin}+)*/gu)?.length ?? 0;
    let volume = volumes.at(-1);
    const combine = merge && batchCharacters + 2 + text.length <= MAX_BATCH_CHARACTERS &&
      batchParagraphs + paragraphs.length <= MAX_MERGED_PARAGRAPHS;
    if (!volume || volume.words + words > MAX_TRANSLATION_WORDS ||
        (!combine && volume.batches.length >= MAX_TRANSLATION_BATCHES)) {
      volume = {parts: [], label: text.replace(/\s+/g, ' ').slice(0, 48), words: 0, batches: [], paragraphCounts: []};
      volumes.push(volume);
    }
    if (combine && volume.batches.length) {
      volume.batches.at(-1)!.count++;
      batchCharacters += 2 + text.length;
      batchParagraphs += paragraphs.length;
    } else {
      volume.batches.push({first: volume.parts.length, count: 1});
      batchCharacters = text.length;
      batchParagraphs = paragraphs.length;
    }
    volume.parts.push(part);
    volume.paragraphCounts.push(paragraphs.length);
    volume.words += words;
  }
  if (!volumes.length) throw new Error('没有可翻译的正文。');
  return {article, words: volumes.reduce((sum, volume) => sum + volume.words, 0), volumes};
}

export function selectTranslationVolume(plan: TranslationPlan, index = 0): ArticleTranslation {
  const volume = plan.volumes[index];
  if (!volume) throw new Error('分篇范围已变化，请重新打开翻译。');
  const {path, source, selection} = plan.article;
  const {parts, label, words, batches, paragraphCounts} = volume;
  const article: ArticleSummary = {path, source, parts, sections: [], ...(selection && {selection}),
    ...(plan.article.omitted && {omitted:plan.article.omitted}),
    ...(plan.article.inlineNotes && {inlineNotes:plan.article.inlineNotes}),
    ...(plan.volumes.length > 1 && {batch: {index, total: plan.volumes.length, label}})};
  return {article, words, batches, paragraphCounts, translations: parts.map(() => null), failures: {}};
}

export function articleTranslationFinished(state: ArticleTranslation): boolean {
  return state.translations.length > 0 && state.translations.length === state.article.parts.length &&
    !Object.keys(state.failures).length && state.translations.every((rows, i) =>
      rows && rows.length > 0 && rows.length === state.paragraphCounts[i] && rows.every(row => row.translation.trim()));
}

interface ArticleTranslationRequest {
  cache: ResultCache;
  checkCurrent: () => Promise<void> | void;
  onProgress: (state: ArticleTranslation) => void;
  retry?: number;
  regenerate?: boolean;
}

/** Look up a planned batch without requesting missing rows. Both the reader and translator
 * trust a verified callout at its own source position ahead of an older cached translation. */
export async function localBatchRows(sections: ReturnType<typeof articleTranslationParagraphs>[],
  saved: ReadonlyMap<number,ParagraphTranslation>,
  lookup: (rows: ReturnType<typeof articleTranslationParagraphs>) => Promise<ParagraphTranslation[]|undefined>) {
  const flat = sections.flat();
  const cached = await lookup(flat);
  const known = new Map<number,ParagraphTranslation>();
  if (cached) {
    for (const row of cached) known.set(row.start,row);
  } else if (sections.length > 1) {
    const partial = await Promise.all(sections.map(lookup));
    for (const rows of partial) for (const row of rows ?? []) known.set(row.start,row);
  }
  for (const row of flat) {
    const prior = saved.get(row.start);
    if (prior && row.end===prior.end && row.source===prior.source) known.set(row.start,prior);
  }
  return {known, cachedBatch: !!cached};
}

/** Keep each published snapshot immutable so cancellation can resume at the last confirmed batch. */
export async function translateArticle(state: ArticleTranslation, key: string, transport: Transport,
  request: ArticleTranslationRequest): Promise<ArticleTranslation> {
  const {cache, checkCurrent, onProgress, retry, regenerate} = request;
  const {regeneratePending, ...base} = state;
  const {article, batches} = base;
  if (article.path) {
    for (const part of article.parts) assertNoBrokenTranslation(sectionSource(article, part).text);
  }
  if (retry !== undefined && !batches[retry]) throw new Error('没有对应的翻译批次。');
  const translations = [...state.translations];
  const failures = {...state.failures};
  const pending = new Set(regeneratePending);
  const snapshot = (): ArticleTranslation => ({...base, translations: [...translations], failures: {...failures},
    ...(pending.size && {regeneratePending: [...pending]})});
  if (regenerate) {
    batches.forEach(({first, count}, index) => {
      if (retry !== undefined && retry !== index) return;
      pending.add(index);
      translations.fill(null, first, first + count);
      delete failures[index];
    });
  }
  await checkCurrent();
  onProgress(snapshot());
  const scope = await translationContext(article);
  const saved = regenerate ? new Map<number,ParagraphTranslation>() : await savedParagraphs(article);
  for (const [index, {first, count}] of batches.entries()) {
    if (retry !== undefined && retry !== index) continue;
    const end = first + count;
    if (translations.slice(first, end).every(Boolean)) continue;
    const sections = article.parts.slice(first, end).map(part => articleTranslationParagraphs(article, part));
    const {known, cachedBatch} = pending.has(index)
      ? {known:new Map<number,ParagraphTranslation>(), cachedBatch:false}
      : await localBatchRows(sections,saved,rows=>cachedArticleParagraphs(rows,cache,scope));
    if (cachedBatch) translations.fill(null, first, end);
    const fillKnown = () => sections.forEach((section,i)=>{
      if (translations[first+i]) return;
      const complete = section.map(row=>known.get(row.start));
      if (complete.every(row=>row !== undefined)) translations[first+i]=complete;
    });
    fillKnown();
    const missing = sections.flatMap((section,i)=>translations[first+i] ? [] : section.filter(row=>!known.has(row.start)));
    let rows: ParagraphTranslation[] | undefined;
    let stop = false;
    if (!rows && missing.length) {
      let verificationFailure: unknown;
      const guarded: Transport = async input => {
        // The key lookup in ResultCache is asynchronous. Recheck immediately before sending.
        try { await checkCurrent(); }
        catch (error) { verificationFailure = error; throw error; }
        const response = await transport(input);
        stop = [401, 403, 429].includes(response.status);
        return response;
      };
      try {
        rows = await translateArticleParagraphs(missing, key, guarded, scope, {cache, regenerate: pending.has(index)});
      } catch (error) {
        // The provider sanitizes transport errors, but a local source check must abort the job.
        if (verificationFailure !== undefined) throw verificationFailure;
        failures[index] = error instanceof Error ? error.message : '翻译失败，请重试。';
        if (!key.trim()) stop = true;
      }
    }
    await checkCurrent();
    if (rows) {
      for (const row of rows) known.set(row.start,row);
      fillKnown();
    }
    if (rows || !missing.length) {
      pending.delete(index);
      delete failures[index];
    }
    onProgress(snapshot());
    if (stop) break;
  }
  return snapshot();
}
