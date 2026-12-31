import { articleStart } from './anchors';
import { articleTranslationParagraphs, planArticleSummary, readerTextShift, type ArticlePart, type ArticleSummary } from './article-summary';
import { canCollectSelection, type SelectionSnapshot } from './core';
import { articleTranslationFinished, localBatchRows, planArticleTranslation, selectTranslationVolume,
  type ArticleTranslation } from './article-translation';
import { cachedArticleParagraphs, translationContext } from './provider';
import type { ParagraphTranslation } from './reading-layout';
import type { ResultCache } from './result-cache';
import { savedParagraphs } from './saved-paragraphs';
import { getTranslationRows, joinReadingParagraphs, type TranslationSource } from './translation-export';
import type { TranslationLibrary } from './translation-library';

export interface ArticleReading {
  article: ArticleSummary;
  rows: ParagraphTranslation[];
  complete?: TranslationSource;
  completedVolumes?: ArticleTranslation[];
}

/** A collection can append a learning section while the reader is still open.
 * Recheck both the article and the selected occurrence against the latest saved file. */
export function currentReaderLookup(lookup:SelectionSnapshot, current:string|null):SelectionSnapshot {
  if (current === lookup.source) return lookup;
  const shift = current === null ? undefined : readerTextShift(lookup.source,current);
  if (current === null || shift === undefined) throw new Error('原文已修改或移动，请重新打开阅读页后划选。');
  const update = (selection:SelectionSnapshot):SelectionSnapshot => {
    const fresh = {...selection, source:current};
    if (!fresh.readOnly) {
      fresh.start += shift;
      fresh.end += shift;
      if (fresh.start < articleStart(current) || !canCollectSelection(fresh)) {
        throw new Error('无法确认原文位置，请重新打开阅读页后划选。');
      }
    }
    if (selection.originalSelection) fresh.originalSelection = update(selection.originalSelection);
    return fresh;
  };
  return update(lookup);
}

type Section = ReturnType<typeof articleTranslationParagraphs>;
type Lookup = (rows: Section) => Promise<ParagraphTranslation[]|undefined>;

function sameParts(a: ArticlePart[], b: ArticlePart[]) {
  return a.length === b.length && a.every(({start,end},i) => start === b[i].start && end === b[i].end);
}

function sameSource(current: ArticleSummary, candidate: ArticleSummary) {
  return !candidate.selection && current.path === candidate.path && current.source === candidate.source &&
    sameParts(current.omitted ?? [], candidate.omitted ?? []);
}

function sameVolume(current: ArticleSummary, candidate: ArticleSummary) {
  return sameSource(current,candidate) && current.batch?.index === candidate.batch?.index &&
    current.batch?.total === candidate.batch?.total && sameParts(current.parts,candidate.parts);
}

function valid(text: string | undefined): text is string {
  return typeof text === 'string' && !!text.trim() && text.length <= 24_000 && !text.includes('\0');
}

/** Old cache keys contain ordered paragraphs and document context but no offsets. Two identical
 * requests at different positions can only be placed with a saved marker or a live result. */
function positionedLookup(batches: Section[][], saved: ReadonlyMap<number,ParagraphTranslation>,
  cache: ResultCache, scope: string): Lookup {
  const positions = new Map<string,number>();
  const key = (rows: Section) => JSON.stringify(rows.map(row => row.source));
  function index(rows: Section) {
    if (!rows.length) return;
    const identity = key(rows);
    const prior = positions.get(identity);
    positions.set(identity,prior === undefined || prior === rows[0].start ? rows[0].start : -1);
  }
  for (const batch of batches) {
    for (const rows of batch.length === 1 ? batch : [...batch,batch.flat()]) {
      index(rows);
      if (saved.size) index(rows.filter(row => !saved.has(row.start)));
    }
  }
  return async rows => {
    const start = positions.get(key(rows));
    if (start === undefined || start === rows[0].start) return cachedArticleParagraphs(rows,cache,scope);
  };
}

/** Recreate the exact request for gaps around previously saved paragraphs or cached sections. */
async function recoverBatch(sections: Section[], lookup: Lookup, saved: ReadonlyMap<number,ParagraphTranslation>) {
  const {known} = await localBatchRows(sections,saved,lookup);
  if (!known.size) return known;
  const missing = sections.flat().filter(row => !known.has(row.start));
  if (!missing.length) return known;
  const rows = await lookup(missing);
  if (rows) {
    for (const row of rows) known.set(row.start,row);
  } else if (sections.length > 1) {
    for (const section of sections) {
      const gap = section.filter(row => !known.has(row.start));
      if (!gap.length || gap.length === section.length || gap.length === missing.length) continue;
      for (const row of await lookup(gap) ?? []) known.set(row.start,row);
    }
  }
  return known;
}

/** Read the same reviewed scope and paragraph order as full translation. Empty strings
 * are display gaps only. Never promote incomplete content to a copy or export target. */
export async function readArticleLocally(article: ArticleSummary, cache: ResultCache,
  library: TranslationLibrary, latest?: ArticleTranslation): Promise<ArticleReading> {
  if (!article.path || article.selection || article.batch ||
      !sameParts(article.parts,planArticleSummary(article.path,article.source,article.omitted).parts)) {
    throw new Error('请从完整的 Markdown 原文打开「阅读本文」。');
  }
  const plan = planArticleTranslation(article);
  const saved = await savedParagraphs(article);
  const volumes = plan.volumes.map(volume => {
    const sections = volume.parts.map(part => articleTranslationParagraphs(article,part));
    return volume.batches.map(({first,count})=>sections.slice(first,first+count));
  });
  const lookup = positionedLookup(volumes.flat(),saved,cache,await translationContext(article));
  const single = latest && sameSource(article,latest.article) && !latest.article.batch &&
    latest.article.parts.length === 1 && !latest.regeneratePending?.length && articleTranslationFinished(latest) ? latest : undefined;
  const rows: ParagraphTranslation[] = [];
  const states: ArticleTranslation[] = [];
  for (const [index,batches] of volumes.entries()) {
    const state = selectTranslationVolume(plan,index);
    states.push(state);
    const existing = latest && sameVolume(state.article,latest.article) ? latest : library.savedVolume(plan,index);
    for (const [batch,sections] of batches.entries()) {
      const {first} = state.batches[batch];
      const pending = existing?.regeneratePending?.includes(batch);
      const known = pending ? new Map<number,ParagraphTranslation>() : await recoverBatch(sections,lookup,saved);
      sections.forEach((section,i) => {
        const part = state.article.parts[first+i];
        const prior = single && sameParts(single.article.parts,[part]) ? single.translations[0] :
          pending ? undefined : existing?.translations[first+i];
        const matches = prior && prior.length === section.length && prior.every((row,j) =>
          row.start === section[j].start && row.end === section[j].end && row.source === section[j].source && valid(row.translation));
        const translated = section.map(({source,start,end},j) => {
          const text = matches ? prior[j].translation : known.get(start)?.translation;
          return {source,start,end,translation:valid(text) ? text : ''};
        });
        rows.push(...translated);
        if (translated.every(row => row.translation)) state.translations[first+i] = translated;
      });
    }
  }
  const finished = states.filter(articleTranslationFinished);
  const reading: ArticleReading = {article,rows};
  if (states.length > 1 && finished.length) reading.completedVolumes = finished;
  if (finished.length === states.length) {
    reading.complete = states.length === 1 ? states[0] : states;
    reading.rows = getTranslationRows(reading.complete);
  } else {
    reading.rows = joinReadingParagraphs(article,rows);
  }
  return reading;
}
