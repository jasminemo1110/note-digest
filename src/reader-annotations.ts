import {readingProjection} from './anchors';
import {articleTranslationParagraphs, readerSourceShift, sectionSource, type ArticleSummary} from './article-summary';
import {planArticleTranslation, type ArticleTranslation} from './article-translation';
import {proseText} from './markdown-source';
import {checkedVolume} from './translation-library';
import {getTranslationRows, type TranslationSource} from './translation-export';
import type {ArticleReading} from './article-reader';
import type {ParagraphTranslation} from './reading-layout';

/** Locate confirmed annotations in the displayed prose. Only show them if removing
 * the placeholders reconstructs exactly the paragraph used for translation. */
export function annotatedProse(article:ArticleSummary,row:ParagraphTranslation) {
  if (!article.inlineNotes?.length) return;
  let end=row.end;
  const notes=article.inlineNotes.filter(note=>{
    if (note.start<row.start || note.start>end) return false;
    end=Math.max(end,note.end);
    return true;
  });
  if (!notes.length) return;
  const token='\uE000';
  if (article.source.slice(row.start,end).includes(token)) return;
  const pieces:string[]=[];
  let cursor=row.start;
  for (const note of notes) {
    pieces.push(readingProjection(article.source,cursor,note.start,article.source,article.omitted).text);
    cursor=note.end;
  }
  pieces.push(readingProjection(article.source,cursor,end,article.source,article.omitted).text);
  const spans=proseText(pieces.join(token)).split(token);
  if (spans.length!==notes.length+1 || spans.join('')!==row.source) return;
  return spans.map((text,i)=>({text,annotation:i<notes.length?
    proseText(article.source.slice(notes[i].start,notes[i].end)):''}));
}

/** Preserve the displayed translation, including uncached rows and partial coverage.
 * Ordinal and text must agree throughout. Never transfer by searching for a matching word. */
export function rebindReading(previous:ArticleReading,before:string,fresh:ArticleSummary):ArticleReading|undefined {
  const {article,rows,complete}=previous;
  if (article.path!==fresh.path || article.selection || fresh.selection || fresh.batch ||
      readerSourceShift(article,before)===undefined) return;
  if (complete) {
    const plan=planArticleTranslation(fresh);
    const volumes:ArticleTranslation[]=[];
    for (const state of 'article' in complete ? [complete] : complete) {
      const rebound=checkedVolume(state,plan,true);
      if (!rebound) return;
      volumes.push(rebound);
    }
    const target:TranslationSource='article' in complete ? volumes[0] : volumes;
    const updated=getTranslationRows(target);
    if (updated.length!==rows.length || rows.some((row,i)=>row.source!==updated[i].source)) return;
    return {article:article.batch?volumes[0].article:fresh,rows:updated,complete:target};
  }
  if (article.batch) return;
  const paragraphs=(a:ArticleSummary)=>a.parts.flatMap(part=>articleTranslationParagraphs(a,part));
  const old=paragraphs(article),next=paragraphs(fresh);
  if (old.length!==next.length || old.some((row,i)=>row.source!==next[i].source)) return;
  const updated:ParagraphTranslation[]=[];
  let i=0;
  for (const row of rows) {
    if (old[i]?.start!==row.start) return;
    const start=next[i].start;
    // The reader may have joined several pieces of one long natural paragraph.
    while (old[i]?.end < row.end) i++;
    if (old[i]?.end!==row.end) return;
    const end=next[i++].end;
    if (proseText(sectionSource(fresh,{start,end}).text)!==row.source) return;
    updated.push({...row,start,end});
  }
  if (i===old.length) return {article:fresh,rows:updated};
}
