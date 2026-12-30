import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestText, sectionTranslationRanges } from '../src/anchors';
import { articleTranslationParagraphs, planArticleSummary, planSelectedSummary, type ArticleSummary } from '../src/article-summary';
import { planArticleTranslation, selectTranslationVolume } from '../src/article-translation';
import { insertTranslation, snapshot } from '../src/core';
import { savedParagraphs } from '../src/saved-paragraphs';
import { changeArticleTranslation, changeSectionTranslation } from '../src/section-translation';

const path = 'demo.md';
const plan = (text: string) => planArticleSummary(path, text);
function translated(article: ArticleSummary) {
  const state = selectTranslationVolume(planArticleTranslation(article));
  state.translations = state.article.parts.map((part,i) =>
    articleTranslationParagraphs(state.article,part).map(({start,end,source},j) =>
      ({start,end,source,translation:`第${i+1}节第${j+1}段`})));
  return state;
}
async function oldMarker(source: string, content: string, paragraph = false) {
  const digest = await digestText(JSON.stringify([source,paragraph ? [content] : content]));
  return source + `\n\n<!-- note-digest:section-translation:${source.length}:${paragraph?'1/1:':''}${digest} -->\n\n${content}\n\n<!-- note-digest:section-translation-end -->\n\n`;
}

test('old paragraph and whole-section callouts restore exact plaintext, rejecting ambiguous unnumbered groups', async () => {
  const old = '> [!note-digest-translation|paragraph] 译文\n> 一段。';
  const one = await savedParagraphs(plan(await oldMarker('First.',old,true)));
  assert.deepEqual(one.get(0),{start:0,end:6,source:'First.',translation:'一段。'});
  const source = 'First.\n\nLast.';
  const content = '> [!note-digest-translation] 本节译文\n> 一段。\n> \n> 有空行。\n>\n> 二段。';
  const two = await savedParagraphs(plan(await oldMarker(source,content)));
  assert.deepEqual([...two.values()].map(row=>row.translation), ['一段。\n\n有空行。','二段。']);
  assert.equal((await savedParagraphs(plan(await oldMarker(source,content.replace('\n>\n','\n> \n'))))).size,0);
  assert.equal((await savedParagraphs(plan(await oldMarker('First.',old.replace('一段。','[[raw link]]'),true)))).size,0);
});

test('folded section translations roundtrip all escaped Markdown and retain local positions including CRLF', async () => {
  const phrase = '甲（注） & <b> &lt; &#37; % $ ^ : [[test]] *a* + \\_\n\n> [!box] # tag';
  for (const nl of ['\n','\r\n']) {
    const source = ['# Heading','','Again.','','Again.','','# New','','Another.'].join(nl);
    const state = translated(plan(source));
    state.translations[0]![1].translation = phrase;
    const updated = await changeSectionTranslation(state.article,state.article.parts[0],state.translations[0]!,false);
    const article = plan(updated.source);
    const rows = await savedParagraphs(article);
    assert.equal(rows.size,3);
    const expected = articleTranslationParagraphs(article,article.parts[0]);
    expected.forEach(({start,end,source},i) => {
      assert.deepEqual(rows.get(start),{start,end,source,translation:state.translations[0]![i].translation});
    });
    assert.equal(updated.source,article.source);
  }
});

test('edited, missing, stacked, reordered and moved markers do not recover either of two repeated paragraphs', async () => {
  const state = translated(plan('Again.\n\nAgain.'));
  const {source} = await changeSectionTranslation(state.article,state.article.parts[0],state.translations[0]!,false);
  const [a,b] = sectionTranslationRanges(source);
  const first = source.slice(a.start,a.end), second = source.slice(b.start,b.end);
  assert.equal((await savedParagraphs(plan(source))).size,2);
  for (const modified of [
    source.replace('Again.','Other.'), source.replace('第1节第1段','我的笔记'),
    source.replace('1/2:', '1/3:'), source.replace('1/2:', '2/2:'),
    source.replace(first,''), source.replace(second,second + second),
    source.slice(0,a.start)+second+source.slice(a.end,b.start)+first,
    source.slice(0,a.start - 1)+first+source.slice(a.start - 1,a.start)+source.slice(a.end),
  ]) assert.equal((await savedParagraphs(plan(modified))).size,0);
});

test('selection translations mixed with a newer whole-article write retain independent identities', async () => {
  const source = 'First.\n\nSecond.\n\nThird.\n\nLast.';
  const selected = planSelectedSummary(snapshot(path,source,'Second.\n\nThird.'),'translation');
  const part = await changeArticleTranslation(translated(selected),false);
  const previous = part.state.article.source;
  assert.equal((await savedParagraphs(plan(previous))).size,2);
  const full = translated(plan(previous));
  full.translations[0]![0].translation = '全文首段';
  const saved = await changeArticleTranslation(full,false);
  const current = saved.state.article.source;
  const all = await savedParagraphs(plan(current));
  assert.deepEqual([...all.values()].map(x=>x.translation),
    ['全文首段','第1节第1段','第1节第2段','第1节第4段']);
  const edited = await savedParagraphs(plan(current.replace('全文首段','自己改写')));
  assert.deepEqual([...edited.values()].map(x=>x.source),['Second.','Third.']);
});

test('legacy digests can include a confirmed inline gloss omitted from the current source', async () => {
  const raw = 'They had agency（能动性）.\n\nOthers disagreed.';
  const state = translated(plan(raw));
  const saved = await changeSectionTranslation(state.article,state.article.parts[0],state.translations[0]!,false);
  const start = raw.indexOf('（'), end = raw.indexOf('）')+1;
  const reopened = planArticleSummary(path,saved.source,[{start,end}]);
  const rows = await savedParagraphs(reopened);
  assert.equal(rows.size,2);
  assert.equal(rows.get(0)?.source,'They had agency.');
  const edited = saved.source.replace('Others disagreed.','Others discussed.');
  assert.equal((await savedParagraphs(planArticleSummary(path,edited,[{start,end}]))).size,0);
});

test('short selections without digests, sidebar and joined long paragraphs never supply row translations',async()=>{
  const source = 'Again.\n\nOther.';
  const below = insertTranslation(source,snapshot(path,source,'Again.'),'再一次。','below');
  assert.equal((await savedParagraphs(plan(below))).size,0);
  const state = translated(plan('Word '.repeat(2600).trim()));
  assert.ok(state.article.parts.length>1);
  const saved = await changeArticleTranslation(state,false);
  const note = saved.state.article.source;
  assert.equal(sectionTranslationRanges(note).length,1);
  assert.equal((await savedParagraphs(plan(note))).size,0);
  const sidebar = planSelectedSummary({sidebar:true,text:note,context:note,contextOffset:0},'translation');
  assert.equal((await savedParagraphs(sidebar)).size,0);
});
