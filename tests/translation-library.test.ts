import {test} from 'node:test';
import assert from 'node:assert/strict';
import {articleTranslationParagraphs, planArticleSummary} from '../src/article-summary';
import {planArticleTranslation, selectTranslationVolume} from '../src/article-translation';
import {changeArticleTranslation} from '../src/section-translation';
import {TranslationLibrary} from '../src/translation-library';
import {getTranslationRows, translationExport} from '../src/translation-export';
import {annotatedProse, rebindReading} from '../src/reader-annotations';
import {snapshot, translationInsertion} from '../src/core';
import {articleForReading, rememberArticleInline} from '../src/article-scope';
import {ResultCache} from '../src/result-cache';

const source = Array.from({length: 6}, (_, i) => '## Chapter ' + i + '\n\n' + 'a '.repeat(900).trim()).join('\n\n');

function volumes(path = 'Article.md', text = source) {
  const plan = planArticleTranslation(planArticleSummary(path, text));
  return plan.volumes.map((_, index) => {
    const state = selectTranslationVolume(plan, index);
    state.translations = state.article.parts.map((part, i) => articleTranslationParagraphs(state.article, part)
      .map(({source, start, end}, j) => ({source,start,end,translation:`第${index}篇第${i}节第${j}段`})));
    return state;
  });
}

test('a final word annotation stays visible in its volume and merged reader without changing either export',async()=>{
  const library=new TranslationLibrary();
  const path='Book.md';
  const text=source+' word';
  const all=volumes(path,text);
  const last=all.at(-1)!;
  for (const state of all) library.remember(state);
  const cache=new ResultCache({load:()=>null,save:()=>{}});
  const receipt=translationInsertion(text,{...snapshot(path,text,'word'),fromReader:true},'词','inline');
  await rememberArticleInline(cache,receipt);
  const article=(await articleForReading(path,receipt.after,cache,async()=>assert.fail('no scope review')))!;
  library.rebaseAnnotations(text,article);
  const current=library.savedVolume(planArticleTranslation(article),all.length-1)!;
  assert.ok(current);
  assert.equal(library.completed(current)?.length,all.length);
  for (const complete of [last,all]) {
    const original=Array.isArray(complete)?planArticleSummary(path,text):last.article;
    const previous={article:original,rows:getTranslationRows(complete),complete};
    const rebound=rebindReading(previous,text,article)!;
    assert.equal(rebound.article.batch?.index,original.batch?.index);
    assert.equal(translationExport(rebound.complete!).text,translationExport(complete).text);
    assert.equal(annotatedProse(rebound.article,rebound.rows.at(-1)!)?.[0].annotation,'（词）');
    assert.equal(rebindReading(previous,'other body',article),undefined);
  }
});

test('independent volumes are collected once each and returned in source order only when complete',()=>{
  const library = new TranslationLibrary();
  const all = volumes('Book.md',source + '\n\n' + source);
  assert.equal(all.length,3);
  const [a,b,c] = all;
  library.remember(c);
  library.remember(a);
  library.remember(a);
  assert.equal(library.progress(c),2);
  assert.equal(library.completed(c),undefined);
  library.remember(b);
  assert.deepEqual(library.completed(a),all);
  library.forget(b);
  assert.equal(library.completed(c),undefined);
  library.remember(b);
  library.remember({...b,failures:{0:'error'}});
  assert.equal(library.completed(a),undefined);
  library.remember(b);
  library.remember({...c,regeneratePending:[0]});
  assert.equal(library.progress(a),2);
  library.remember(c);
  library.clear();
  assert.equal(library.progress(c),0);
});

test('stale snapshots, different files, partial selections and mismatched locations cannot complete a collection',()=>{
  const library = new TranslationLibrary();
  const [first,second] = volumes();
  const other = volumes('Other.md')[1];
  library.remember(first);
  library.remember(other);
  library.remember({...second, article:{...second.article,selection:{sidebar:true,text:'a',context:'a',contextOffset:0}}});
  assert.equal(library.progress(second),1);
  assert.equal(library.completed(second),undefined);
  const moved = structuredClone(second);
  moved.translations[0]![1].start++;
  library.remember(moved);
  assert.equal(library.completed(first),undefined);
  const swapped = structuredClone(second);
  swapped.article.batch!.index = 0;
  library.remember(swapped);
  assert.equal(library.completed(second),undefined);
  library.remember(first);
  const edited = volumes('Article.md',source.replace('Chapter 1','Chapter 9'))[1];
  library.remember(edited);
  assert.equal(library.completed(edited),undefined);
  assert.equal(library.progress(first),0);
  library.remember(first);
  assert.equal(library.progress(first),1);
  library.remember(second);
  const changed = structuredClone(second);
  changed.translations[0]![0].translation = '新译文';
  library.remember(changed);
  assert.equal(library.completed(second),undefined);
  assert.deepEqual(library.completed(changed),[first,changed]);
});

test('saving and undoing one volume remaps its siblings, even when they finished first',async()=>{
  const [first,second] = volumes();
  const library = new TranslationLibrary();
  library.remember(second);
  library.remember(first);
  const saved = (await changeArticleTranslation(first,false)).state;
  library.rebase(first,saved);
  const all = library.completed(saved);
  assert.ok(all);
  assert.deepEqual(all,volumes(first.article.path,saved.article.source));
  assert.ok(all[1].translations[0]![0].start > second.translations[0]![0].start);
  assert.equal(library.completed(second),undefined);
  const reverted = (await changeArticleTranslation(saved,true)).state;
  library.rebase(saved,reverted);
  assert.deepEqual(library.completed(reverted),[first,second]);
});

test('saving the first volume before translating the next one supports merging but any unrelated edits prevent rebase',async()=>{
  const first = volumes()[0];
  const saved = (await changeArticleTranslation(first,false)).state;
  const next = volumes(first.article.path,saved.article.source)[1];
  const library = new TranslationLibrary();
  library.remember(first);
  library.rebase(first,saved);
  library.remember(next);
  assert.deepEqual(library.completed(next),volumes(first.article.path,saved.article.source));
  const manual = volumes(first.article.path,source + '\n\nPrivate edit.')[0];
  library.rebase(saved,manual);
  assert.equal(library.progress(manual),0);
});

test('file recency, total character and oversized single-file limits bound memory',()=>{
  const [a,b,c] = ['a.md','b.md','c.md'].map(path=>volumes(path)[0]);
  const library = new TranslationLibrary(2);
  library.remember(a);
  library.remember(b);
  assert.equal(library.progress(a),1);
  library.remember(c);
  assert.equal(library.progress(b),0);
  assert.equal(library.progress(a),1);
  const limited = new TranslationLibrary(6,28_000);
  limited.remember(a);
  limited.remember(b);
  assert.equal(limited.progress(a),0);
  assert.equal(limited.progress(b),1);
  const oversized = new TranslationLibrary(6,1_000);
  oversized.remember(c);
  assert.equal(oversized.progress(c),0);
});
