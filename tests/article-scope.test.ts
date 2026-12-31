import assert from 'node:assert/strict';
import {test} from 'node:test';
import {articleForReading,rememberArticleInline,restoreOverview,type ScopeReview} from '../src/article-scope';
import {articleTranslationParagraphs,overviewInsertion,planArticleSummary,sectionSource} from '../src/article-summary';
import {planArticleTranslation,selectTranslationVolume,translateArticle,articleTranslationFinished} from '../src/article-translation';
import {changeArticleTranslation,changeSectionTranslation} from '../src/section-translation';
import {ResultCache} from '../src/result-cache';
import {snapshot,translationInsertion,wordAnnotationRemoval} from '../src/core';
import {LEARNING_BOUNDARY} from '../src/anchors';
import {withReadingLink} from '../src/reading-links';
import type {Transport} from '../src/provider';

const path = 'Example.md';
const original = 'First line.\n\nThey had agency.\n\nIt was limited.';
const cache = (data = new Map<string,unknown>())=>new ResultCache({load:k=>data.get(k),save:(k,v)=>data.set(k,v)});
const noReview:ScopeReview = async()=>assert.fail('no ambiguous notes expected');
const body = (s:string) => planArticleSummary(path,s);
async function read(s:string,c=cache(),review:ScopeReview=noReview){
  return (await articleForReading(path,s,c,review))!;
}
function translate(c=cache()) {
  const calls:string[][]=[];
  const transport:Transport=async request=>{
    const payload=JSON.parse(JSON.parse(String(request.body)).messages[1].content);
    const texts:string[]=payload.paragraphs.map((p:any)=>p.text);
    calls.push(texts);
    const translations=texts.map((_,id)=>({id,translation:'翻译'+id}));
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({translations})}}]}};
  };
  return {calls,run:async(article:ReturnType<typeof body>,regenerate=false)=>{
    const initial=selectTranslationVolume(planArticleTranslation(article));
    const state=await translateArticle(initial,'test',transport,{cache:c,checkCurrent(){},onProgress(){},regenerate});
    assert.ok(articleTranslationFinished(state));
    return state;
  }};
}

test('confirmed note ranges stay out of translation and share cached results after notes change',async()=>{
  const c=cache(),{calls,run}=translate(c);
  await run(body(original));
  const old=overviewInsertion(original,{...body(original),overview:'自动摘要'})!;
  const annotated='我的前言。\n\n'+old.after.replace('agency.', 'agency（能动性）.\n\n我的思考。')+LEARNING_BOUNDARY+'Secret';
  const plan=await read(annotated,c,async(items,defaults)=>{
    assert.deepEqual(items.map(i=>i.text),['我的前言。','（能动性）','我的思考。']);
    return defaults;
  });
  const state=await run(plan);
  assert.deepEqual(calls,[['First line.','They had agency.','It was limited.']]);
  const saved=await changeArticleTranslation(state,false);
  assert.match(saved.state.article.source,/agency（能动性）\./);
  const reopened=await read(saved.state.article.source,c);
  const rebuilt=await run(reopened);
  const undone=await changeArticleTranslation(rebuilt,true);
  assert.equal(undone.state.article.source,annotated);
  assert.equal(calls.length,1);
});

test('only ambiguous ranges need review and cancel never selects them for transmission',async()=>{
  const c=cache();
  const raw='First.\n\n研究原文。\n\n%%private%%\n\n> [!note-digest-note] 思考\n> private note.\n\nLast.';
  assert.equal(await articleForReading(path,raw,c,async()=>undefined),undefined);
  const plan=await read(raw,c,async items=>items.map(()=>true));
  const text=sectionSource(plan,plan.parts[0]).text;
  assert.ok(text.includes('研究原文'));
  assert.doesNotMatch(text,/private|思考/);
  const changed=(await articleForReading(path,raw,c,async()=>[false],true))!;
  assert.doesNotMatch(sectionSource(changed,changed.parts[0]).text,/研究原文/);
  await assert.rejects(read('%%not closed'),/未闭合/);
  await assert.rejects(read('<!-- note-digest:summary -->\n\n> private'),/摘要标记不完整/);
});

test('an inline receipt is local, keeps a terminal annotation next to the word and never changes English input',async()=>{
  const c=cache(),raw='They have agency';
  const receipt=translationInsertion(raw,snapshot(path,raw,'agency'),'能动性','inline');
  await rememberArticleInline(c,receipt);
  const article=await read(receipt.after,c);
  const {calls,run}=translate(c);
  const saved=await changeArticleTranslation(await run(article),false);
  assert.deepEqual(calls,[[raw]]);
  assert.ok(saved.state.article.source.startsWith(receipt.after+'\n\n<!--'));
  assert.equal((await changeArticleTranslation(saved.state,true)).state.article.source,receipt.after);
});

test('confirmed IPA and glosses survive reopening, nearby insertions, generated links and translation blocks',async()=>{
  const data=new Map<string,unknown>();
  const c=cache(data);
  const raw='First word.\n\nThey had agency（作者原注）.\n\n私人笔记';
  const before=await read(raw,c,async items=>{
    assert.deepEqual(items.map(i=>i.text),['（作者原注）','私人笔记']);
    return [true,false];
  });
  const add=async(source:string,word:string,value:string)=>{
    const receipt=translationInsertion(source,snapshot(path,source,word),value,'inline');
    await rememberArticleInline(c,receipt);
    return receipt.after;
  };
  const visible=(article:typeof before)=>article.inlineNotes?.map(({start,end})=>article.source.slice(start,end));
  const ipa=await add(raw,'agency','/ˈeɪdʒənsi/');
  assert.deepEqual(visible(await read(ipa,cache(data))),['（/ˈeɪdʒənsi/）']);
  const both=await add(ipa,'agency','能动性');
  const adjacent=await add(both,'had','拥有');
  const all=await add(adjacent,'word','/wɜːd/');
  assert.doesNotMatch(JSON.stringify([...data]),/能动性|作者原注|agency|私人笔记|wɜːd/);
  const linked=withReadingLink(all,0,'a'.repeat(32),'Reading notes.md','阅读笔记');
  const updated=overviewInsertion(linked,{...body(linked),overview:'摘要'})!.after+LEARNING_BOUNDARY+'Vocabulary';
  const expected=['（/wɜːd/）','（拥有）','（能动性）','（/ˈeɪdʒənsi/）'];
  const restored=await read(updated,cache(data));
  assert.deepEqual(visible(restored),expected);
  assert.equal(sectionSource(restored,restored.parts[0]).text,sectionSource(before,before.parts[0]).text);
  const {calls,run}=translate();
  const saved=await changeArticleTranslation(await run(restored),false);
  assert.deepEqual(calls,[['First word.','They had agency（作者原注）.']]);
  const reopened=await read(saved.state.article.source,cache(data));
  assert.deepEqual(visible(reopened),expected);
  await run(reopened);
  assert.equal(calls.length,1);
});

test('undoing either of two annotations restores only the remaining confirmed span',async()=>{
  const c=cache();
  const selected=snapshot(path,original,'agency');
  const ipa=translationInsertion(original,selected,'/ˈeɪdʒənsi/','inline');
  const gloss=translationInsertion(ipa.after,snapshot(path,ipa.after,'agency'),'释义','inline');
  await rememberArticleInline(c,ipa);
  await rememberArticleInline(c,gloss);
  for (const [removed,kept,text] of [[ipa,gloss,'释义'],[gloss,ipa,'/ˈeɪdʒənsi/']] as const) {
    const undone=wordAnnotationRemoval(gloss.after,selected,removed,{text,receipt:kept});
    await rememberArticleInline(c,undone.remaining!);
    const article=await read(undone.after,c);
    assert.deepEqual(article.inlineNotes?.map(r=>undone.after.slice(r.start,r.end)),['（'+text+'）']);
    assert.equal(sectionSource(article,article.parts[0]).text,original);
  }
  assert.equal((await read(original,c)).inlineNotes,undefined);
});

test('unknown IPA, handwritten brackets and damaged or stale receipts never become display annotations',async()=>{
  const data=new Map<string,unknown>();
  const c=cache(data);
  const raw='A word（/a/） appears twice. A word（/a/）.';
  const receipt=translationInsertion(raw,snapshot(path,raw,'appears'),'/a/','inline');
  await rememberArticleInline(c,{...receipt,before:raw+' changed'});
  assert.equal((await read(receipt.after,c)).inlineNotes,undefined);
  await rememberArticleInline(c,receipt);
  assert.deepEqual((await read(receipt.after,c)).inlineNotes,[{start:receipt.offset,end:receipt.offset+receipt.length}]);
  const mixed=receipt.after+'（手写）';
  const review=await read(mixed,c,async items=>{
    assert.deepEqual(items.map(item=>item.text),['（手写）']);
    return [false];
  });
  assert.equal(review.inlineNotes,undefined);
  assert.equal(sectionSource(review,review.parts[0]).text,receipt.after);
  assert.equal((await articleForReading('Other.md',receipt.after,c,noReview))!.inlineNotes,undefined);
  const entries=data.get('note-digest-results-v1') as [string,{ranges?:{start:number;end:number}[]}][];
  const positions=entries.find(([,v])=>v.ranges)![1].ranges!;
  positions[0]={start:raw.indexOf('（'),end:raw.indexOf('）')+1};
  assert.equal((await read(receipt.after,cache(data))).inlineNotes,undefined);
});

test('confirmed annotations inside a private paragraph stay private and reuse the previous review',async()=>{
  const c=cache();
  const raw='An essay.\n\n私人想法 about agency.\n\nNext paragraph.';
  await read(raw,c,async()=>[false]);
  const receipt=translationInsertion(raw,snapshot(path,raw,'agency'),'能动性','inline');
  await rememberArticleInline(c,receipt);
  const article=await read(receipt.after,c);
  assert.equal(article.inlineNotes,undefined);
  assert.doesNotMatch(sectionSource(article,article.parts[0]).text,/私人|agency|能动性/);
});

test('a moved or deleted overview can be rebuilt but changed claims, numbers and paragraph order are rejected',async()=>{
  const saved=overviewInsertion(original,{...body(original),overview:'旧摘要'})!.after;
  const previous={...body(saved),overview:'新摘要'};
  for (const raw of [original,'---\ntags: [read]\n---\n'+original,original+LEARNING_BOUNDARY+'word',
    '<!-- note-digest:summary -->\n\n<!-- note-digest:summary-end -->\n\n'+original]){
    const fresh=restoreOverview(previous,await read(raw));
    const inserted=overviewInsertion(raw,fresh)!;
    assert.ok(inserted.after.includes('新摘要'));
    assert.ok(inserted.after.includes(original));
  }
  for (const raw of [original.replace('was','was not'),original+' 3',original.split('\n\n').reverse().join('\n\n')]){
    const fresh=await read(raw);
    assert.throws(()=>restoreOverview(previous,fresh),/原文已修改/);
  }
});

test('an old section and a newly translated batch can be combined without re-sending the saved paragraph',async()=>{
  const article=body('# Heading\n\nOld part.\n\n## Second\n\nNew part.');
  const first=article.parts[0];
  const rows=articleTranslationParagraphs(article,first).map(row=>({...row,translation:'保留旧译'}));
  const saved=await changeSectionTranslation(article,first,rows,false);
  const {calls,run}=translate();
  const result=await run(body(saved.source));
  assert.equal(result.translations[0]![0].translation,'保留旧译');
  assert.deepEqual(calls,[['Second','New part.']]);
  const added=await changeArticleTranslation(result,false);
  assert.equal(added.skipped,2);
  assert.equal((await changeArticleTranslation(added.state,true)).state.article.source,saved.source);
  await run(body(saved.source),true);
  assert.ok(calls.some(call=>call.includes('Old part.')));
});

test('identical English in different articles cannot borrow a translation from another context',async()=>{
  const {calls,run}=translate();
  for(const first of ['Floods.','Savings.'])await run(body(first+'\n\n## Outcome\n\nThe bank collapsed.'));
  assert.equal(calls.filter(c=>c.includes('The bank collapsed.')).length,2);
});
