import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEARNING_BOUNDARY, readingProjection, sectionTranslationRanges } from '../src/anchors';
import { articleTranslationParagraphs, overviewInsertion, planArticleSummary, planSelectedSummary, type ArticleSummary } from '../src/article-summary';
import { planArticleTranslation, selectTranslationVolume } from '../src/article-translation';
import { changeArticleTranslation, changeSectionTranslation, savedTranslationGroup } from '../src/section-translation';
import { snapshot, insertTranslation } from '../src/core';

const path = 'mock.md';
const text = '# Opening\n\nSame sentence.\n\nSecond paragraph.\n\n# Next\n\nSame sentence.';
function translated(article: ArticleSummary, volume = 0) {
  const state = selectTranslationVolume(planArticleTranslation(article), volume);
  state.translations = state.article.parts.map((part, index) =>
    articleTranslationParagraphs(state.article, part).map((row, i) => ({
      ...row, translation:`译文${index + 1}段${i + 1} <script> [[link]] \n> [!other]`,
    })));
  return state;
}

test('one bulk undo restores the exact source, including overview, notes, prior short callouts and learning records', async () => {
  for (const newline of ['\n','\r\n']) {
    const original = ('---\ntitle: Private\n---\n\n'+text+'\n\n## Notes\n\nSupplement.').replaceAll('\n',newline) + LEARNING_BOUNDARY + 'Word.';
    const withSummary = overviewInsertion(original, {...planArticleSummary(path,original),overview:'中文摘要内容。'})!.after;
    const source = insertTranslation(withSummary, snapshot(path,withSummary,'Second paragraph.'),'手工保留的短句译文','below');
    const state = translated(planArticleSummary(path,source));
    assert.equal(savedTranslationGroup(state.article),undefined);
    const saved = await changeArticleTranslation(state,false);
    assert.equal(saved.changed,5);
    const note = saved.state.article.source;
    assert.ok(savedTranslationGroup(saved.state.article));
    assert.doesNotMatch(note, /<script>|\[\[link\]\]/);
    const ranges = sectionTranslationRanges(note);
    assert.equal(new Set(ranges.map(r=>r.group)).size,1);
    assert.equal(ranges.length,5);
    assert.ok(ranges.every(r=>r.content.includes('|paragraph]- 译文')));
    assert.equal(readingProjection(note,0,note.length).text, readingProjection(source,0,source.length).text);
    await assert.rejects(changeArticleTranslation(saved.state,false),/已有批量/);
    const reopened = translated(planArticleSummary(path,note));
    const undo = await changeArticleTranslation(reopened,true);
    assert.equal(undo.state.article.source,source);
    assert.equal(undo.changed,5);
    assert.equal((await changeArticleTranslation(undo.state,false)).changed,5);
  }
});

test('existing individual section translations and user edits are never replaced or swept into a bulk undo',async()=>{
  const state = translated(planArticleSummary(path,text));
  const first = await changeSectionTranslation(state.article,state.article.parts[0],state.translations[0]!,false);
  const modified = first.source.replace('译文1段1','我手工改过的译文');
  const saved = await changeArticleTranslation(translated(planArticleSummary(path,modified)),false);
  assert.equal(saved.skipped,3);
  assert.equal(saved.changed,2);
  assert.ok(saved.state.article.source.includes('我手工改过的译文'));
  const undo = await changeArticleTranslation(saved.state,true);
  assert.equal(undo.state.article.source,modified);
});

test('bulk changes reject missing results, swaps of repeated text, unsafe placements and manual changes',async()=>{
  const article = planArticleSummary(path,text);
  const state = translated(article);
  await assert.rejects(changeArticleTranslation({...state,failures:{0:'失败'}},false),/完成/);
  await assert.rejects(changeArticleTranslation({...state,translations:[state.translations[0],null]},false),/完成/);
  const swapped = translated(article);
  [swapped.translations[0]![1],swapped.translations[1]![1]] = [swapped.translations[1]![1],swapped.translations[0]![1]];
  await assert.rejects(changeArticleTranslation(swapped,false),/无法与/);
  const saved = await changeArticleTranslation(state,false);
  const note = saved.state.article.source;
  for (const edited of [note.replace('译文2段2','读者修改'),note.replace('Second paragraph.','Manual paragraph.'),
    note.replace('|paragraph]- 译文','|paragraph]- 手写'),note.replace('1/3:', '2/3:')]) {
    await assert.rejects(changeArticleTranslation(translated(planArticleSummary(path,edited)),true));
  }
  const source = 'First sentence.\n\nHalf a sentence left out.';
  const partial = planSelectedSummary(snapshot(path,source,'First sentence.\n\nHalf a'), 'translation');
  await assert.rejects(changeArticleTranslation(translated(partial),false), /完整 Markdown/);
  const sidebar = planSelectedSummary({sidebar:true,text:source,context:source,contextOffset:0},'translation');
  await assert.rejects(changeArticleTranslation(translated(sidebar),false),/位置/);
});

test('an individual volume can be inserted and removed without touching the adjacent volume',async()=>{
  const original = Array.from({length:56},(_,i)=>`## Part ${i}\n\n` + 'read '.repeat(100).trim()).join('\n\n');
  const first = await changeArticleTranslation(translated(planArticleSummary(path,original)),false);
  const next = await changeArticleTranslation(translated(planArticleSummary(path,first.state.article.source),1),false);
  assert.notEqual(savedTranslationGroup(first.state.article),savedTranslationGroup(next.state.article));
  const restored = await changeArticleTranslation(next.state,true);
  assert.equal(restored.state.article.source,first.state.article.source);
  assert.equal((await changeArticleTranslation(first.state,true)).state.article.source,original);
});

test('selected whole paragraphs keep their own scope after saving, undo and repeating',async()=>{
  const source = 'Before.\n\nRead this.\n\nAnd this.\n\nAfter.';
  const article = planSelectedSummary(snapshot(path,source,'Read this.\n\nAnd this.'),'translation');
  const saved = await changeArticleTranslation(translated(article),false);
  assert.equal(saved.changed,2);
  const undo = await changeArticleTranslation(saved.state,true);
  assert.equal(undo.state.article.source, source);
  assert.equal((await changeArticleTranslation(undo.state,false)).changed,2);
});

test('request boundaries inside one long paragraph result in one callout after the entire paragraph',async()=>{
  const source = 'Opening.\n\n'+'This is a sentence. '.repeat(780).trim()+'\n\nFinal.';
  const state = translated(planArticleSummary(path,source));
  assert.ok(state.article.parts.length > 3);
  const saved = await changeArticleTranslation(state,false);
  const blocks = sectionTranslationRanges(saved.state.article.source);
  assert.equal(blocks.length,3);
  assert.ok(blocks[1].content.includes('译文2段1') && blocks[1].content.includes('译文3段1'));
  assert.equal((await changeArticleTranslation(translated(planArticleSummary(path,saved.state.article.source)),true)).state.article.source,source);
});

test('full translation fills only gaps around a previously saved selection, then independently undoes those gaps',async()=>{
  const original = 'First.\n\nSecond.\n\nThird.\n\nFourth.';
  const article = planSelectedSummary(snapshot(path,original,'Second.\n\nThird.'),'translation');
  const selection = await changeArticleTranslation(translated(article),false);
  const source = selection.state.article.source;
  const saved = await changeArticleTranslation(translated(planArticleSummary(path,source)),false);
  assert.equal(saved.changed,2);
  assert.equal(saved.skipped,2);
  const ranges = sectionTranslationRanges(saved.state.article.source);
  assert.deepEqual(ranges.map(block=>block.group!.split('-')[0]),['whole','selection','selection','whole']);
  const reopened = translated(planArticleSummary(path,saved.state.article.source));
  assert.equal((await changeArticleTranslation(reopened,true)).state.article.source,source);
});

test('CRLF learning blocks are excluded before planning the translation',()=>{
  const original = 'Article text.\n\n## Note Digest 学习笔记' + LEARNING_BOUNDARY + 'Private record.';
  const state = translated(planArticleSummary(path,original.replaceAll('\n','\r\n')));
  assert.deepEqual(state.translations.flat().map(row=>row!.source), ['Article text.']);
});
