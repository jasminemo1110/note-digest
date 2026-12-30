import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEARNING_BOUNDARY } from '../src/anchors';
import { articleTranslationParagraphs, overviewInsertion, planArticleSummary, planSelectedSummary, type ArticleSummary } from '../src/article-summary';
import { planArticleTranslation, selectTranslationVolume, type ArticleTranslation } from '../src/article-translation';
import { readingSnapshot, snapshot } from '../src/core';
import { parseMarkdown } from '../src/markdown-source';
import { changeArticleTranslation } from '../src/section-translation';
import { createTranslationNote, getTranslationRows, translationExport } from '../src/translation-export';

const path = 'Books/One.md';
function completed(article: ArticleSummary) {
  const plan = planArticleTranslation(article);
  let n = 0;
  return plan.volumes.map((_,i) => {
    const state = selectTranslationVolume(plan, i);
    state.translations = state.article.parts.map(part => articleTranslationParagraphs(state.article, part)
      .map(({start, end, source}) => ({start,end,source,translation:`译文${++n}。`})));
    return state;
  });
}
const example = () => completed(planArticleSummary(path, 'Again.\n\nAgain.'))[0];

test('plain and Markdown outputs contain only translations, before and after insertion into the source', async () => {
  const source = '---\ntitle: TEST\n---\n\n# Heading\n\nFirst sentence.\n\n## Notes\n\nExtra.' + LEARNING_BOUNDARY + 'Learning record.';
  const overview = overviewInsertion(source, {...planArticleSummary(path,source),overview:'不要导出概览'})!.after;
  const [state] = completed(planArticleSummary(path,overview));
  state.article.overview = '不要导出概览';
  const expected = {text:'译文1。\n\n译文2。',markdown:'译文1。\n\n译文2。\n',path:'Books/One - 译文.md'};
  assert.deepEqual(translationExport(state),expected);
  const saved = await changeArticleTranslation(state,false);
  assert.deepEqual(translationExport(saved.state),expected);
});

test('copy keeps literal model text but exporting cannot create markup, wikilinks, properties, comments or HTML', () => {
  const state = example();
  const unsafe = '---\r\ntags: #evil\r\n---\n# 章节\n\n    * 项目\n\t![[target]]\n> [!tip] test\n\n<script>alert(1)</script>\n[[link]] [label](https://example.org)\n%%隐藏%% $formula$ ==highlight== ^block';
  state.translations[0]![0].translation = unsafe;
  const {text,markdown} = translationExport(state);
  assert.ok(text.startsWith(unsafe.replaceAll('\r\n','\n')));
  assert.ok(!markdown.includes('[[link]]') && !markdown.includes('%%') && !markdown.includes('<script>'));
  assert.ok(!markdown.startsWith('---') && !markdown.includes('https://'));
  const ast = parseMarkdown(markdown);
  assert.ok(ast.children.every(node => node.type === 'paragraph' && node.children.every(child => child.type === 'text')));
});

test('selected text never expands to the whole note, and an unlocated rendered selection can still use the source directory',async()=>{
  const source = 'Before.\n\nRead this.\n\nAnd this.\n\nAfter.';
  const text = 'Read this.\n\nAnd this.';
  const [selected] = completed(planSelectedSummary(snapshot(path,source,text),'translation'));
  const saved = await changeArticleTranslation(selected,false);
  const [unlocated] = completed(planSelectedSummary(readingSnapshot(path,source,text),'translation'));
  assert.ok(unlocated.article.selection && 'readOnly' in unlocated.article.selection);
  for (const state of [selected,saved.state,unlocated]) {
    assert.deepEqual(getTranslationRows(state).map(row => row.source),['Read this.','And this.']);
    assert.equal(translationExport(state).path,'Books/One - 译文（选区）.md');
  }
  const [sidebar] = completed(planSelectedSummary({sidebar:true,text,context:source,contextOffset:9},'translation'));
  assert.equal(translationExport(sidebar).path,undefined);
  assert.equal(translationExport(sidebar).text,'译文1。\n\n译文2。');
  await assert.rejects(createTranslationNote({getAbstractFileByPath:()=>null,create:async()=>assert.fail()},sidebar,()=>assert.fail()),/复制译文/);
});

test('merged output checks all volumes, orders them without mutating inputs and restores a paragraph split across volumes',()=>{
  const original = 'word '.repeat(5300).trim();
  const [first,second] = completed(planArticleSummary(path,original));
  assert.equal(first.article.batch?.total,2);
  const reverse = [second,first];
  const rows = getTranslationRows(reverse);
  assert.deepEqual(reverse,[second,first]);
  const expected = [first,second].flatMap(s=>s.translations.flat().map(row=>row!.translation)).join('');
  assert.deepEqual(rows,[{source:original,start:0,end:original.length,translation:expected}]);
  assert.equal(translationExport(reverse).path,'Books/One - 译文.md');
  const single = translationExport(second);
  assert.equal(single.path,'Books/One - 译文（第 2 篇）.md');
  assert.ok(!single.text.includes('译文1。'));
  assert.throws(()=>translationExport([second]),/每一篇/);
  assert.throws(()=>translationExport([second,second]),/重复/);
  for (const changes of [{path:'another.md'},{source:original + ' edit'}]) {
    assert.throws(()=>translationExport([first,{...second,article:{...second.article,...changes}}]),/不同/);
  }
});

test('a heading next to another block does not become part of a continuous paragraph',()=>{
  const source = '# One\n## Two\n### Three';
  const [state] = completed(planArticleSummary(path,source));
  assert.deepEqual(getTranslationRows(state).map(row=>row.source),['One','Two','Three']);
});

test('missing rows, partial failures, tampered positions, wrong source and oversized output cannot be exported',()=>{
  const state = example();
  const invalid: ArticleTranslation[] = [
    {...state,failures:{0:'请求失败'}}, {...state,translations:[null]}, {...state,regeneratePending:[0]},
    {...state,translations:[[...state.translations[0]!].reverse()]},
    {...state,translations:[state.translations[0]!.slice(1)],paragraphCounts:[1]},
    {...state,article:{...state.article,source:'Elsewhere.\n\nAgain.'}},
    {...state,article:{...state.article,path:'../One.md'}},
  ];
  for (const altered of invalid) assert.throws(()=>translationExport(altered));
  for (const translation of ['', 'x'.repeat(24001),'译文\0']) {
    const broken = example();
    broken.translations[0]![0].translation = translation;
    assert.throws(()=>translationExport(broken));
  }
});

test('exclusive create preserves prior files and retries name collisions with a new source check',async()=>{
  const files = new Map([['Books/One - 译文.md','我的原稿']]);
  const state = example();
  let checks = 0;
  const vault = {
    getAbstractFileByPath:(name:string)=>files.has(name)?{}:null,
    async create(name:string,data:string) {
      if (files.has(name)) throw new Error('File already exists.');
      files.set(name,data);
    },
  };
  const exported = await createTranslationNote(vault,state,() => {
    if (++checks === 1) files.set('Books/One - 译文 (2).md','刚创建的另一篇');
  });
  assert.equal(exported,'Books/One - 译文 (3).md');
  assert.equal(checks,2);
  assert.deepEqual([...files.values()],['我的原稿','刚创建的另一篇',translationExport(state).markdown]);
  await assert.rejects(createTranslationNote(vault,state,async()=>{throw new Error('原文已改动');}),/已改动/);
  assert.equal(files.size,3);
  await assert.rejects(createTranslationNote({...vault,create:async()=>{throw new Error('无写入权限');}},state,()=>{}),/无写入权限/);
});

test('after bulk insertion, heading and paragraph boundaries still match with blank lines and no trailing newline',async()=>{
  for (const newline of ['\n','\r\n']) {
    const original = '# First\n\nFirst paragraph.\n\nSecond paragraph.\n\n## End\n\nFinal paragraph.'.replaceAll('\n',newline);
    const [state] = completed(planArticleSummary(path,original));
    const expected = translationExport(state);
    const saved = await changeArticleTranslation(state,false);
    assert.equal(saved.changed,5);
    assert.deepEqual(translationExport(saved.state),expected);
    const undo = await changeArticleTranslation(saved.state,true);
    assert.equal(undo.state.article.source, original);
    assert.deepEqual(translationExport(undo.state),expected);
  }
});
