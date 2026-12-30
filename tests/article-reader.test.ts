import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEARNING_BOUNDARY } from '../src/anchors';
import { articleForReading } from '../src/article-scope';
import { readArticleLocally } from '../src/article-reader';
import { articleTranslationParagraphs, overviewInsertion, planArticleSummary, planSelectedSummary,
  type ArticleSummary } from '../src/article-summary';
import { planArticleTranslation, selectTranslationVolume, translateArticle, type ArticleTranslation } from '../src/article-translation';
import { snapshot } from '../src/core';
import { translateArticlePart, type Transport } from '../src/provider';
import { ResultCache } from '../src/result-cache';
import { changeArticleTranslation, changeSectionTranslation } from '../src/section-translation';
import { translationExport } from '../src/translation-export';
import { TranslationLibrary } from '../src/translation-library';

const path = 'Essay.md';
const source = '# Opening\n\nRepeated.\n\n# Middle\n\nRepeated.\n\n# End\n\nFinal.';
const plan = (text: string) => planArticleSummary(path,text);
const library = () => new TranslationLibrary();
const makeCache = (data = new Map<string,unknown>()) =>
  new ResultCache({load:key=>data.get(key), save:(key,value)=>data.set(key,value)});

function offline(cache = makeCache()) {
  cache.run = async () => assert.fail('the reader cannot call a provider, even on a miss');
  cache.store = async () => assert.fail('the reader cannot generate or store new translations');
  return cache;
}
function translated(article:ArticleSummary, index = 0) {
  const state = selectTranslationVolume(planArticleTranslation(article),index);
  state.translations = state.article.parts.map((part,i) => articleTranslationParagraphs(article,part)
    .map(({source,start,end},j) => ({source,start,end,translation:`原有译文${index}-${i}-${j}`})));
  return state;
}
function session() {
  const data = new Map<string,unknown>();
  const sent: string[][] = [];
  const cache = makeCache(data);
  const transport: Transport = async ({body}) => {
    const {paragraphs} = JSON.parse(JSON.parse(body as string).messages[1].content);
    sent.push(paragraphs.map(({text}:{text:string})=>text));
    const translations = paragraphs.map(({id,text}:{id:number;text:string})=>({id,translation:'新译 '+text}));
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({translations})}}]}};
  };
  const translate = (article:ArticleSummary,index=0) =>
    translateArticle(selectTranslationVolume(planArticleTranslation(article),index),'test',transport,
      {cache,checkCurrent:()=>{},onProgress:()=>{}});
  return {cache,transport,sent,translate,reopen:()=>offline(makeCache(data))};
}

test('a new article opens as ordered English without credentials, requests, or generated or private notes',async()=>{
  const body = '---\ntitle: Old\n---\n\n# Heading\n\nFirst.\n\n%%private%%\n\nAgain.\n\n## Notes\n\nExtra.' + LEARNING_BOUNDARY + 'A saved card.';
  const text = overviewInsertion(body,{...plan(body),overview:'旧概览'})!.after;
  const cache = offline();
  const article = (await articleForReading(path,text,cache,async()=>assert.fail()))!;
  const result = await readArticleLocally(article,cache,library());
  assert.equal(result.article,article);
  assert.equal(result.complete,undefined);
  assert.deepEqual(result.rows.map(row=>[row.source,row.translation]),[['Heading',''],['First.',''],['Again.','']]);
  assert.equal(result.rows[2].start,text.indexOf('Again.'));
  const selection = planSelectedSummary(snapshot(path,text,'First.'),'translation');
  for (const invalid of [selection,{...article,parts:article.parts.slice(1)}, {...article,batch:{index:0,total:2}}]) {
    await assert.rejects(readArticleLocally(invalid,cache,library()),/完整/);
  }
});

test('only the cached middle section returns, across headers but never across changed contexts or files',async()=>{
  const {cache,transport,sent,reopen} = session();
  const article = plan(source);
  await translateArticlePart(article,article.parts[1],'test',transport,{cache});
  const inserted = overviewInsertion(source,{...article,overview:'新增概览'})!;
  const {rows,complete} = await readArticleLocally(plan(inserted.after),reopen(),library());
  assert.equal(complete,undefined);
  assert.deepEqual(rows.map(row=>row.translation),['','','新译 Middle','新译 Repeated.','','']);
  assert.equal(rows[3].start,inserted.after.lastIndexOf('Repeated.'));
  for (const other of [plan(source+' new'),{...article,path:'Another.md'}]) {
    const changed=await readArticleLocally(other,reopen(),library());
    assert.ok(changed.rows.every(row=>!row.translation));
  }
  assert.equal(sent.length,1);
});

test('verified single paragraphs and the cache for their remaining siblings restore a complete reading',async()=>{
  const text = 'First.\n\nRepeated.\n\nThird.\n\nLast.';
  const selected = planSelectedSummary(snapshot(path,text,'Repeated.\n\nThird.'),'translation');
  const saved = await changeArticleTranslation(translated(selected),false);
  const article = plan(saved.state.article.source);
  const partial = await readArticleLocally(article,offline(),library());
  assert.deepEqual(partial.rows.map(row=>row.translation),['','原有译文0-0-0','原有译文0-0-1','']);
  assert.equal(partial.complete,undefined);
  const edited = plan(article.source.replace('原有译文','手工修改'));
  assert.ok((await readArticleLocally(edited,offline(),library())).rows.every(row=>!row.translation));
  const {translate,sent,reopen}=session();
  const completed = await translate(article);
  assert.deepEqual(sent,[['First.','Last.']]);
  const result = await readArticleLocally(article,reopen(),library());
  assert.deepEqual(result.rows.map(row=>row.translation),['新译 First.','原有译文0-0-0','原有译文0-0-1','新译 Last.']);
  assert.deepEqual(translationExport(result.complete!),translationExport(completed));
});

test('merged batches restore saved sections, separate section caches and just the missing rows in original order',async()=>{
  const text = Array.from({length:16},(_,i)=>'# Heading '+i+'\n\nRepeated.').join('\n\n');
  const initial = plan(text);
  const section = translated(initial).translations[4]!;
  const article = plan((await changeSectionTranslation(initial,initial.parts[4],section,false)).source);
  const {cache,transport,translate,reopen,sent}=session();
  await translateArticlePart(article,article.parts[8],'test',transport,{cache});
  const partial = await readArticleLocally(article,reopen(),library());
  assert.equal(partial.rows.filter(row=>row.translation).length,4);
  assert.equal(partial.rows[9].translation,'原有译文0-4-1');
  assert.equal(partial.rows[17].translation,'新译 Repeated.');
  assert.equal(partial.rows[19].translation,'');
  const done=await translate(article);
  assert.equal(done.batches.length,1);
  assert.equal(sent[1].length,28);
  const restored=await readArticleLocally(article,reopen(),library());
  assert.equal(restored.rows.length,32);
  assert.deepEqual(translationExport(restored.complete!),translationExport(done));
  assert.equal(sent.length,2);
});

test('the current translation and remembered second volume match their own ranges and combine only when complete',async()=>{
  const article=plan(Array.from({length:6},(_,i)=>'# Part '+i+'\n\n'+('word '.repeat(950)).trim()).join('\n\n'));
  const first=translated(article), second=translated(article,1);
  const saved=library();
  saved.remember(second);
  const partial=await readArticleLocally(article,offline(),saved);
  assert.equal(partial.complete,undefined);
  assert.equal(partial.completedVolumes?.length,1);
  assert.equal(partial.completedVolumes![0].article.batch?.index,1);
  assert.equal(partial.rows[0].translation,'');
  assert.equal(partial.rows.at(-1)!.translation,second.translations.at(-1)!.at(-1)!.translation);
  const complete=await readArticleLocally(article,offline(),saved,first);
  assert.equal(complete.completedVolumes?.length,2);
  assert.deepEqual(translationExport(complete.complete!),translationExport([first,second]));
  assert.equal(saved.progress(second),1);
  const other=await readArticleLocally(plan(article.source+' edit'),offline(),saved,first);
  assert.ok(other.rows.every(row=>!row.translation));
  const {reopen,translate}=session();
  const cachedSecond=await translate(article,1);
  const fromCache=await readArticleLocally(article,reopen(),library());
  assert.deepEqual(fromCache.rows.filter(row=>row.translation),cachedSecond.translations.flat());
  assert.deepEqual(fromCache.rows.filter(row=>!row.translation),partial.rows.filter(row=>!row.translation));
  assert.equal(fromCache.completedVolumes?.[0].article.batch?.index,1);
});

test('a stale or damaged latest result cannot attach translations to repeated text, or unlock export', async()=>{
  const article=plan('Again.\n\nAgain.');
  const state=translated(article);
  const swapped=[...state.translations[0]!].reverse();
  const invalid: ArticleTranslation[] = [
    {...state,translations:[swapped]},
    {...state,translations:[[...swapped.slice(0,1)]]},
    {...state,article:{...article,path:'other.md'}},
    {...state,article:{...article,source:article.source+'\n'}},
    {...state,article:{...article,omitted:[{start:0,end:1}]}},
    {...state,regeneratePending:[0]},
  ];
  for(const wrong of invalid) {
    const result=await readArticleLocally(article,offline(),library(),wrong);
    assert.equal(result.complete,undefined);
    assert.ok(result.rows.every(row=>!row.translation));
  }
  const valid=await readArticleLocally(article,offline(),library(),state);
  assert.deepEqual(valid.rows.map(row=>row.translation),['原有译文0-0-0','原有译文0-0-1']);
  assert.ok(valid.complete);
});

test('a long paragraph rejoins across volumes without suppressing the untranslated fragments',async()=>{
  const text = 'word '.repeat(5300).trim();
  const article = plan(text);
  const sourceOnly=await readArticleLocally(article,offline(),library());
  assert.deepEqual(sourceOnly.rows,[{source:text,start:0,end:text.length,translation:''}]);
  const first=translated(article), second=translated(article,1);
  const partial=await readArticleLocally(article,offline(),library(),second);
  assert.equal(partial.rows.length,2);
  assert.equal(partial.rows[0].translation,'');
  assert.equal(partial.rows[0].end,partial.rows[1].start);
  assert.equal(partial.rows[1].end,text.length);
  assert.ok(partial.rows[1].translation);
  const saved=library(); saved.remember(first);
  const completed=await readArticleLocally(article,offline(),saved,second);
  assert.deepEqual(completed.rows.map(row=>row.source),[text]);
  assert.equal(completed.rows[0].translation,translationExport(completed.complete!).text);
});

test('identical sections never count twice on an ambiguous cache hit, but a live section or whole result has exact positions',async()=>{
  const article=plan('# Same\n\nRepeated.\n\n# Same\n\nRepeated.');
  const {cache,transport,reopen}=session();
  const section=translated({...article,parts:[article.parts[1]]});
  section.translations[0]=await translateArticlePart(article,article.parts[1],'test',transport,{cache});
  const unplaced=await readArticleLocally(article,reopen(),library());
  assert.ok(unplaced.rows.every(row=>!row.translation));
  assert.equal(unplaced.complete,undefined);
  const partial=await readArticleLocally(article,reopen(),library(),section);
  assert.deepEqual(partial.rows.map(row=>row.translation),['','','新译 Same','新译 Repeated.']);
  assert.equal(partial.complete,undefined);
  const full=await readArticleLocally(article,reopen(),library(),translated(article));
  assert.deepEqual(full.rows.map(row=>row.translation),['原有译文0-0-0','原有译文0-0-1','原有译文0-1-0','原有译文0-1-1']);
  assert.ok(full.complete);
});
