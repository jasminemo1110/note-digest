import assert from 'node:assert/strict';
import {test} from 'node:test';
import {articleForReading,rememberArticleInline,restoreOverview,type ScopeReview} from '../src/article-scope';
import {articleTranslationParagraphs,overviewInsertion,planArticleSummary,sectionSource} from '../src/article-summary';
import {planArticleTranslation,selectTranslationVolume,translateArticle,articleTranslationFinished} from '../src/article-translation';
import {changeArticleTranslation,changeSectionTranslation} from '../src/section-translation';
import {ResultCache} from '../src/result-cache';
import {snapshot,translationInsertion} from '../src/core';
import {LEARNING_BOUNDARY} from '../src/anchors';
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
