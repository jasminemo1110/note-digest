import { sectionTranslationRanges } from './anchors';
import { articleTranslationParagraphs, planArticleSummary, readerSourceShift, rebaseAfterOverview, type ArticleSummary } from './article-summary';
import type { InsertionReceipt } from './core';
import { articleTranslationFinished, planArticleTranslation, selectTranslationVolume,
  type ArticleTranslation, type TranslationPlan } from './article-translation';

interface Book {
  plan: TranslationPlan;
  volumes: Map<number, ArticleTranslation>;
}

function volumeOf({article}: ArticleTranslation) {
  const batch = article.batch;
  if (article.path && !article.selection && batch && batch.total > 1 && Number.isInteger(batch.index) &&
      batch.index >= 0 && batch.index < batch.total) return batch;
}

function bookFor({article}: ArticleTranslation): Book | undefined {
  try {
    const plan = planArticleTranslation({...planArticleSummary(article.path, article.source, article.omitted),inlineNotes:article.inlineNotes});
    if (plan.volumes.length === article.batch?.total) return {plan, volumes:new Map()};
  } catch {
    // An obsolete plan must not interfere with reading or saving the current volume.
  }
}

/** Reconstruct labels and positions locally. Repeated text must still match its original location. */
export function checkedVolume(state: ArticleTranslation, plan: TranslationPlan, rebase = false) {
  const batch = state.article.batch ? volumeOf(state) : {index:0,total:1};
  if (state.article.selection || state.article.path !== plan.article.path || !batch ||
      batch.total !== plan.volumes.length || state.regeneratePending?.length || !articleTranslationFinished(state)) return;
  const fresh = selectTranslationVolume(plan, batch.index);
  if (fresh.article.parts.length !== state.article.parts.length) return;
  for (const [i, part] of fresh.article.parts.entries()) {
    const old = state.article.parts[i];
    if (!rebase && (old.start !== part.start || old.end !== part.end)) return;
    const rows = state.translations[i]!;
    const expected = articleTranslationParagraphs(fresh.article, part);
    if (expected.length !== rows.length || rows.some((row, j) => row.source !== expected[j].source ||
        row.translation.length > 24_000 || (!rebase && (row.start !== expected[j].start || row.end !== expected[j].end)))) return;
    fresh.translations[i] = expected.map(({source, start, end}, j) => ({source, start, end, translation:rows[j].translation}));
  }
  return fresh;
}

/** A verified write/undo can add or remove one group, never change text outside that group. */
function oneVolumeEdit(before: ArticleTranslation, after: ArticleTranslation): boolean {
  const [larger, smaller] = before.article.source.length > after.article.source.length
    ? [before.article, after.article] : [after.article, before.article];
  const kept = new Set(sectionTranslationRanges(smaller.source).map(block => block.group));
  const edits = sectionTranslationRanges(larger.source).filter(block => block.group?.startsWith('volume-') && !kept.has(block.group));
  if (!edits.length || !larger.parts.length) return false;
  let source = '', cursor = 0;
  for (const block of edits) {
    if (block.group !== edits[0].group || block.start < larger.parts[0].start || block.start > larger.parts.at(-1)!.end) return false;
    source += larger.source.slice(cursor, block.start);
    cursor = block.end;
  }
  return source + larger.source.slice(cursor) === smaller.source;
}

function bookSize({plan, volumes}: Book): number {
  // Count the shared source once, and budget overhead for the plan and individual rows.
  let chars = plan.article.source.length + plan.article.parts.length * 128;
  for (const state of volumes.values()) {
    for (const section of state.translations) {
      for (const row of section!) chars += row.source.length + row.translation.length + 64;
    }
  }
  return chars;
}

/** Session-only collection of independently requested volumes. Never fetches a missing volume. */
export class TranslationLibrary {
  private readonly books = new Map<string, Book>();
  constructor(private readonly maxFiles = 6, private readonly maxCharacters = 4_000_000) {}

  private get(state: ArticleTranslation): Book | undefined {
    const batch = volumeOf(state);
    const {path,source} = state.article;
    const book = this.books.get(path);
    if (!batch || !book || source !== book.plan.article.source ||
        JSON.stringify(state.article.omitted) !== JSON.stringify(book.plan.article.omitted) || batch.total !== book.plan.volumes.length) return;
    this.books.delete(path);
    this.books.set(path, book);
    return book;
  }

  private store(book: Book): void {
    const path = book.plan.article.path;
    this.books.delete(path);
    if (!book.volumes.size || bookSize(book) > this.maxCharacters) return;
    this.books.set(path, book);
    let total = 0;
    for (const item of this.books.values()) total += bookSize(item);
    for (const [key, item] of this.books) {
      if (this.books.size <= this.maxFiles && total <= this.maxCharacters) break;
      total -= bookSize(item);
      this.books.delete(key);
    }
  }

  remember(state: ArticleTranslation): void {
    const batch = volumeOf(state);
    if (!batch) return;
    let book = this.get(state);
    if (!book) {
      this.books.delete(state.article.path);
      if (state.article.source.length > this.maxCharacters) return;
      book = bookFor(state);
    }
    if (!book) return;
    const volume = checkedVolume(state, book.plan);
    if (volume) book.volumes.set(batch.index, volume);
    else book.volumes.delete(batch.index);
    this.store(book);
  }

  forget(state: ArticleTranslation): void {
    const book = this.get(state);
    if (!book) return;
    book.volumes.delete(state.article.batch!.index);
    if (!book.volumes.size) this.books.delete(state.article.path);
  }

  savedVolume(plan: TranslationPlan, index: number): ArticleTranslation | undefined {
    const book = this.books.get(plan.article.path);
    if (!book || plan.article.selection || plan.article.source !== book.plan.article.source ||
        JSON.stringify(plan.article.omitted) !== JSON.stringify(book.plan.article.omitted) || plan.volumes.length !== book.plan.volumes.length) return;
    return book.volumes.get(index);
  }

  nextMissing(state: ArticleTranslation): number | undefined {
    const book = this.get(state);
    if (!book) return;
    const {index, total} = state.article.batch!;
    for (let step = 1; step < total; step++) {
      const next = (index + step) % total;
      if (!book.volumes.has(next)) return next;
    }
  }

  progress(state: ArticleTranslation): number {
    return this.get(state)?.volumes.size ?? 0;
  }

  completed(state: ArticleTranslation): ArticleTranslation[] | undefined {
    const book = this.get(state);
    if (!book || book.volumes.size !== book.plan.volumes.length || !articleTranslationFinished(state) || state.regeneratePending?.length) return;
    const current = book.volumes.get(state.article.batch!.index)!;
    if (state.translations.length !== current.translations.length || state.translations.some((rows, i) => {
      const saved = current.translations[i]!;
      return !rows || rows.length !== saved.length || rows.some((row, j) => row.translation !== saved[j].translation ||
        row.source !== saved[j].source || row.start !== saved[j].start || row.end !== saved[j].end);
    })) return;
    return book.plan.volumes.map((_, index) => book.volumes.get(index)!);
  }

  /** Retain completed volumes only after a confirmed header insertion and a fresh paragraph check. */
  rebaseOverview(receipt: InsertionReceipt): void {
    const original = this.books.get(receipt.path);
    if (!original || original.plan.article.source !== receipt.before) return;
    this.books.delete(receipt.path);
    if (receipt.after.length > this.maxCharacters || receipt.length <= 0 ||
        readerSourceShift(original.plan.article,receipt.after) !== receipt.length) return;
    try {
      const shifted = rebaseAfterOverview(original.plan.article, receipt);
      this.rebuild(original,{...planArticleSummary(shifted.path,shifted.source,shifted.omitted),inlineNotes:shifted.inlineNotes});
    } catch {
      // An invalidated plan must never turn a completed note write into a failed save.
    }
  }

  rebaseAnnotations(before:string, article:ArticleSummary):void {
    const book = this.books.get(article.path);
    if (book && readerSourceShift(book.plan.article,before) !== undefined) this.rebuild(book,article);
  }

  private rebuild(original:Book, article:ArticleSummary):void {
    const plan=planArticleTranslation(article);
    const next:Book = {plan, volumes:new Map()};
    for (const [index, state] of original.volumes) {
      const volume = checkedVolume(state,plan,true);
      if (!volume) return;
      next.volumes.set(index,volume);
    }
    this.store(next);
  }

  /** Only called with both sides of a successfully committed plugin write. */
  rebase(before: ArticleTranslation, after: ArticleTranslation): void {
    const original = this.get(before);
    const batch = volumeOf(after);
    if (!original || !batch || before.article.path !== after.article.path ||
        batch.index !== before.article.batch!.index || batch.total !== before.article.batch!.total) return;
    this.books.delete(before.article.path);
    if (after.article.source.length > this.maxCharacters || !oneVolumeEdit(before, after)) return;
    const next = bookFor(after);
    if (!next) return;
    for (const [index, state] of original.volumes) {
      if (index === batch.index) continue;
      const shifted = checkedVolume(state, next.plan, true);
      if (!shifted) return;
      next.volumes.set(index, shifted);
    }
    const changed = checkedVolume(after, next.plan);
    if (changed) next.volumes.set(batch.index, changed);
    this.store(next);
  }

  clear(): void {
    this.books.clear();
  }
}
