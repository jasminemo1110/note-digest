import { articleBody, articleStart, assertNoBrokenTranslation, digestText, paragraphRanges, readingProjection } from './anchors';
import { planArticleSummary, sectionSource, selectDigestBatch, type ArticlePart, type ArticleSummary } from './article-summary';
import type { ResultCache } from './result-cache';
import type { InsertionReceipt } from './core';

export interface Candidate extends ArticlePart {
  text: string;
  context: string;
  inline: boolean;
}
export type ScopeReview = (items: Candidate[], included: boolean[]) => Promise<boolean[] | undefined>;

function articleProjection(source:string) {
  const body = articleBody(source);
  const start = articleStart(source);
  return {body,start,...readingProjection(source,start,body.length,body)};
}

/** Work in projected text first, then map back to the exact note without ever rewriting it. */
function inspect(source:string, base:ReturnType<typeof articleProjection>, inlineNotes:ArticlePart[]) {
  const {start,body}=base;
  assertNoBrokenTranslation(base.text);
  if (/<!-- note-digest:summary(?:-end)? |\[!note-digest-summary\]/.test(base.text)) {
    throw new Error('摘要标记不完整，请先检查笔记中的旧摘要。');
  }
  const omitted: ArticlePart[] = [...inlineNotes];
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

// Store only positions in the exact projected document. The checksum also binds the
// ranges to that document, so damaged local data cannot hide an unrelated parenthesis.
type InlineIndex = {ranges:ArticlePart[]; checksum:string};
function checkIndex(value:unknown):InlineIndex {
  const entry=value as InlineIndex;
  if (!Array.isArray(entry?.ranges) || typeof entry.checksum!=='string') throw new Error('批注信息不可用。');
  return entry;
}

function inlineIndexKey(path:string,text:string) {
  return ['article-inline-v2',path,text];
}

async function confirmedRanges(cache:ResultCache,path:string,text:string):Promise<ArticlePart[]> {
  if (!text.includes('（')) return [];
  const key=inlineIndexKey(path,text);
  const saved=await cache.read(key,checkIndex);
  if (!saved) return [];
  let previous=0;
  for (const range of saved.ranges) {
    if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start<previous ||
        range.end>text.length || !/^（[^\r\n]+）$/.test(text.slice(range.start,range.end))) return [];
    previous=range.end;
  }
  return saved.checksum===await digestText(JSON.stringify([key,saved.ranges])) ? saved.ranges : [];
}

/** Advance all prior receipt positions, including adjacent glosses added at the same word. */
export async function rememberArticleInline(cache:ResultCache, receipt:InsertionReceipt): Promise<void> {
  const {path,before,after,offset,length}=receipt;
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset<0 || length<3 ||
      after.length!==before.length+length || after.slice(0,offset)+after.slice(offset+length)!==before ||
      !/^（[^\r\n]+）$/.test(after.slice(offset,offset+length))) return;
  const old=articleProjection(before);
  const next=articleProjection(after);
  const start=readingProjection(after,next.start,offset).text.length;
  const end=start+length;
  if (next.sourceOffset(start,'start')!==offset || next.sourceOffset(end,'end')!==offset+length ||
      next.text.slice(0,start)+next.text.slice(end)!==old.text) return;
  const prior=await confirmedRanges(cache,path,old.text);
  if (prior.some(span=>span.start<start && span.end>start)) return;
  const ranges=prior.map(span=>span.start<start ? span : {start:span.start+length,end:span.end+length});
  ranges.push({start,end});
  ranges.sort((a,b)=>a.start-b.start);
  const key=inlineIndexKey(path,next.text);
  const checksum=await digestText(JSON.stringify([key,ranges]));
  await cache.store(key,{ranges,checksum},checkIndex);
}

export async function articleForReading(path:string,source:string,cache:ResultCache,review:ScopeReview,
    forceReview=false): Promise<ArticleSummary | undefined> {
  const base=articleProjection(source);
  const inlineNotes=(await confirmedRanges(cache,path,base.text)).flatMap(span=>{
    const start=base.sourceOffset(span.start,'start'),end=base.sourceOffset(span.end,'end');
    return source.slice(start,end)===base.text.slice(span.start,span.end) ? [{start,end}] : [];
  });
  const {omitted,candidates,text} = inspect(source,base,inlineNotes);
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
  // Never draw a gloss inside an excluded comment, callout or user-reviewed paragraph.
  const hidden=omitted.slice(inlineNotes.length);
  const visible=inlineNotes.filter(note=>!hidden.some(other=>other.start<note.end && other.end>note.start));
  const plan=planArticleSummary(path,source,omitted.sort((a,b)=>a.start-b.start));
  if (visible.length) plan.inlineNotes=visible;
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
  return {...previous,...current,omitted:fresh.omitted,inlineNotes:fresh.inlineNotes,supplements:current.supplements,
    batches:current.batches,sections:previous.sections,overview:previous.overview};
}
