import { articleBody, articleStart, assertNoBrokenTranslation, paragraphRanges, readingProjection } from './anchors';
import { planArticleSummary, sectionSource, selectDigestBatch, type ArticlePart, type ArticleSummary } from './article-summary';
import type { ResultCache } from './result-cache';
import type { InsertionReceipt } from './core';

export interface Candidate extends ArticlePart {
  text: string;
  context: string;
  inline: boolean;
}
export type ScopeReview = (items: Candidate[], included: boolean[]) => Promise<boolean[] | undefined>;

/** Work in projected text first, then map back to the exact note without ever rewriting it. */
function inspect(source: string) {
  const body = articleBody(source);
  const start = articleStart(source);
  const base = readingProjection(source,start,body.length,body);
  assertNoBrokenTranslation(base.text);
  if (/<!-- note-digest:summary(?:-end)? |\[!note-digest-summary\]/.test(base.text)) {
    throw new Error('摘要标记不完整，请先检查笔记中的旧摘要。');
  }
  const omitted: ArticlePart[] = [];
  // Exclude only explicit Obsidian comments and designated private callouts by default.
  for (const hit of base.text.matchAll(/%%[\s\S]*?%%|^> \[!note-digest-note\][^\r\n]*(?:\r?\n>[^\r\n]*)*(?:\r?\n){0,2}/gm)) {
    omitted.push({start:base.sourceOffset(hit.index,'start'),end:base.sourceOffset(hit.index+hit[0].length,'end')});
  }
  const {text,sourceOffset} = readingProjection(source,start,body.length,body,omitted);
  if (text.includes('%%')) throw new Error('有未闭合的 %% 批注，请先检查笔记。');
  const candidates: Candidate[] = [];
  const paragraphs = paragraphRanges(text);
  for (const [i, range] of paragraphs.entries()) {
    const paragraph = text.slice(range.start,range.end);
    if (!/\p{Script=Han}/u.test(paragraph)) continue;
    const inline = /（[^（）\r\n]*\p{Script=Han}[^（）\r\n]*）/gu;
    if (/\p{Script=Han}/u.test(paragraph.replace(inline,'')) || !/[a-z]/i.test(paragraph)) {
      const lines = [...paragraph.matchAll(/[^\n]+(?:\n|$)/g)];
      // An unmarked Chinese line just after English need not remove that English line.
      if (lines.length>1 && lines.some(line=>!(/\p{Script=Han}/u.test(line[0])) && /[a-z]/i.test(line[0]))) {
        for (const line of lines) {
          if (!/\p{Script=Han}/u.test(line[0])) continue;
          const offset=range.start+line.index;
          candidates.push({start:sourceOffset(offset,'start'),end:sourceOffset(offset+line[0].length,'end'),
            text:line[0].trim(),context:line[0].trim(),inline:false});
        }
        continue;
      }
      const end = paragraphs[i+1]?.start ?? range.end;
      candidates.push({start:sourceOffset(range.start,'start'),end:sourceOffset(end,'end'),
        text:paragraph, context:paragraph, inline:false});
      continue;
    }
    for (const hit of paragraph.matchAll(inline)) {
      const offset = range.start + hit.index;
      candidates.push({start:sourceOffset(offset,'start'),end:sourceOffset(offset+hit[0].length,'end'),
        text:hit[0], context:paragraph.slice(Math.max(0,hit.index-35),hit.index+hit[0].length+35), inline:true});
    }
  }
  return {omitted,candidates,text};
}

function inlineKey(path:string, source:string, start:number, end:number) {
  return ['article-inline-v1',path,start,source.slice(Math.max(0,start-40),end),source.slice(end,end+30)];
}
function verifyInline(value:unknown) {
  if (value !== true) throw new Error('批注信息不可用。');
  return true;
}

/** Remember only a hash of a confirmed insertion and its left context in the local result cache. */
export async function rememberArticleInline(cache:ResultCache, receipt:InsertionReceipt): Promise<void> {
  const {path,after,offset,length}=receipt;
  await cache.store(inlineKey(path,after,offset,offset+length),true,verifyInline);
}

export async function articleForReading(path:string,source:string,cache:ResultCache,review:ScopeReview,
    forceReview=false): Promise<ArticleSummary | undefined> {
  const {omitted,candidates,text} = inspect(source);
  if (candidates.length) {
    const key=['article-scope-v1',path,text];
    const check=(v:unknown):boolean[]=>{
      if (!Array.isArray(v) || v.length!==candidates.length || v.some(x=>typeof x!=='boolean')) throw new Error('请重新核对正文。');
      return v;
    };
    let choices=await cache.read(key,check);
    if (!choices || forceReview) {
      const known=await Promise.all(candidates.map(item=>item.inline &&
        cache.read(inlineKey(path,source,item.start,item.end),verifyInline)));
      if (!forceReview && known.every(Boolean)) choices=candidates.map(()=>false);
      else {
        choices=await review(candidates,choices ?? candidates.map(()=>false));
        if (!choices) return;
      }
      await cache.store(key,choices,check);
    }
    candidates.forEach(({start,end},index)=>{ if (!choices[index]) omitted.push({start,end}); });
  }
  const plan=planArticleSummary(path,source,omitted.sort((a,b)=>a.start-b.start));
  for (const part of plan.parts) assertNoBrokenTranslation(sectionSource(plan,part).text);
  return plan;
}

/** Rebind a completed overview to freshly planned positions only when the entire reading scope matches. */
export function restoreOverview(previous:ArticleSummary, fresh:ArticleSummary):ArticleSummary {
  const changed = () => new Error('原文已修改，请重新打开 Digest。');
  if (previous.selection || fresh.selection || previous.path!==fresh.path || !previous.overview) throw changed();
  const before=planArticleSummary(previous.path,previous.source,previous.omitted);
  const equal=(a:ArticleSummary,b:ArticleSummary)=>a.parts.length===b.parts.length &&
    a.parts.every((part,i)=>sectionSource(a,part).text.trim()===sectionSource(b,b.parts[i]).text.trim());
  if (!equal(before,fresh)) throw changed();
  const current=previous.batch ? selectDigestBatch(fresh, previous.batch.index) : fresh;
  if (!equal(previous,current)) throw changed();
  return {...previous,...current,omitted:fresh.omitted,supplements:current.supplements,
    batches:current.batches,sections:previous.sections,overview:previous.overview};
}
