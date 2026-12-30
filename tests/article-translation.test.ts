import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEARNING_BOUNDARY } from '../src/anchors';
import { articleTranslationParagraphs, overviewInsertion, planArticleSummary, planSelectedSummary } from '../src/article-summary';
import { articleTranslationFinished, MAX_TRANSLATION_BATCHES, MAX_TRANSLATION_WORDS, planArticleTranslation,
  selectTranslationVolume, translateArticle, type ArticleTranslation } from '../src/article-translation';
import { snapshot } from '../src/core';
import { translateArticlePart, type Transport } from '../src/provider';
import { ResultCache } from '../src/result-cache';
import { changeSectionTranslation } from '../src/section-translation';

const path = 'private.md';
const source = '# First\n\nOne.\n\n# Second\n\nTwo.\n\n# Third\n\nThree.';
const plan = (text: string) => planArticleTranslation(planArticleSummary(path, text));
const fresh = () => selectTranslationVolume(plan(source));
const cache = (data = new Map<string, unknown>()) =>
  new ResultCache({load: key => data.get(key), save: (key, value) => data.set(key, value)});

function session() {
  const requests: string[][] = [];
  const progress: ArticleTranslation[] = [];
  const status: number[] = [];
  const transport: Transport = async request => {
    const input = JSON.parse(JSON.parse(request.body as string).messages[1].content);
    const texts: string[] = input.paragraphs.map(({text}: {text: string}) => text);
    requests.push(texts);
    const translations = texts.map((text, id) => ({id, translation: '译：' + text})).reverse();
    const code = status.shift() ?? 200;
    if (code === 206) translations.pop();
    return {status: code, json: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify({translations})}}]}};
  };
  const request = {cache: cache(), checkCurrent: () => {}, onProgress: (state: ArticleTranslation) => { progress.push(state); }};
  return {requests, progress, status, transport, request};
}

test('one action translates only the article body, reusing section results and skipping generated material', async () => {
  const original = '---\ntitle: Private\n---\n' + source + '\n\n## References\n\nA footnote.' + LEARNING_BOUNDARY + 'A saved word.';
  const saved = overviewInsertion(original, {...planArticleSummary(path, original), overview: '上次摘要'})!;
  const article = planArticleSummary(path, saved.after);
  const {requests, progress, request, transport} = session();
  const data = new Map<string, unknown>();
  const rows = await translateArticlePart(article, article.parts[0], 'test', transport, {cache: cache(data)});
  const inserted = await changeSectionTranslation(article, article.parts[0], rows, false);
  const state = selectTranslationVolume(plan(inserted.source));
  assert.equal(state.article.supplements, undefined);
  assert.deepEqual(state.paragraphCounts, [2, 2, 2]);
  const result = await translateArticle(state, 'test', transport, {...request, cache: cache(data)});
  assert.deepEqual(requests, [['First', 'One.'], ['Second', 'Two.'], ['Third', 'Three.']]);
  assert.deepEqual(progress.map(s => s.translations.filter(Boolean).length), [0, 1, 2, 3]);
  assert.ok(articleTranslationFinished(result));
  assert.ok(!articleTranslationFinished({...result, translations: [rows.slice(0, 1), ...result.translations.slice(1)]}));
  assert.ok(!articleTranslationFinished(state));
  assert.equal(result.article.source, inserted.source);
  await translateArticle(state, '', transport, {...request, cache: cache(data)});
  assert.equal(requests.length, 3);
});

test('3,000 words with dense headings use a single volume and preserve each section and paragraph', async () => {
  const article = Array.from({length: 60}, (_, i) => '## Topic ' + i + '\n\n' + 'word '.repeat(49).trim()).join('\n\n');
  const full = plan(article);
  assert.ok(full.article.batches);
  assert.equal(full.words, 3000);
  assert.equal(full.volumes.length, 1);
  const state = selectTranslationVolume(full);
  const {requests, transport, request} = session();
  const result = await translateArticle(state, 'test', transport, request);
  assert.ok(requests.length < 10 && requests.length === state.batches.length);
  assert.ok(requests.every(texts => texts.join('\n\n').length <= 6000));
  assert.ok(articleTranslationFinished(result));
  assert.deepEqual(result.translations, full.article.parts.map(part =>
    articleTranslationParagraphs(full.article, part).map(({source, start, end}) => ({source, start, end, translation: '译：' + source}))));
});

test('word and batch limits split between original sections and only send the selected volume', async () => {
  assert.equal(plan('word '.repeat(MAX_TRANSLATION_WORDS)).volumes.length, 1);
  const long = plan('word '.repeat(MAX_TRANSLATION_WORDS + 1));
  assert.equal(long.volumes.length, 2);
  assert.equal(long.words, MAX_TRANSLATION_WORDS + 1);
  assert.ok(long.volumes.every(volume => volume.words <= MAX_TRANSLATION_WORDS));
  assert.deepEqual(long.volumes.flatMap(volume => volume.parts), long.article.parts);
  const dense = plan(Array.from({length: MAX_TRANSLATION_BATCHES + 1}, (_, i) =>
    '## Chapter ' + i + '\n\n' + 'z'.repeat(3400)).join('\n\n'));
  assert.deepEqual(dense.volumes.map(v => v.batches.length), [MAX_TRANSLATION_BATCHES, 1]);
  const state = selectTranslationVolume(dense, 1);
  assert.equal(state.article.batch?.index, 1);
  const {requests, transport, request} = session();
  await translateArticle(state, 'test', transport, request);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], 'Chapter ' + MAX_TRANSLATION_BATCHES);
  assert.throws(() => selectTranslationVolume(dense, 2), /范围/);
});

test('cached middle sections do not shift adjacent unseparated headings when a complete batch appears after failure', async () => {
  const text = Array.from({length: 18}, (_, i) => '# Heading ' + i + (i === 5 ? '\n\nAlready read.' : '')).join('\n');
  const state = selectTranslationVolume(plan(text));
  assert.equal(state.batches.length, 1);
  const {requests, transport, request, status} = session();
  const cached = await translateArticlePart(state.article, state.article.parts[5], 'test', transport, request);
  status.push(503);
  const partial = await translateArticle(state, 'test', transport, request);
  assert.deepEqual(partial.translations[5], cached);
  assert.ok(partial.failures[0]);
  assert.ok(!requests[1].includes('Heading 5') && !requests[1].includes('Already read.'));
  const complete = await translateArticle(state, 'test', transport, {...request, regenerate: true});
  assert.deepEqual(complete.translations.map(section => section?.[0].translation), state.article.parts.map((_, i) => '译：Heading ' + i));
  const retry = await translateArticle(partial, 'test', transport, {...request, retry: 0});
  assert.deepEqual(retry, complete);
  assert.equal(requests.length, 3);
});

test('missing paragraph IDs and provider failures leave gaps, with single-batch and remaining retries', async () => {
  const {requests, status, transport, request} = session();
  status.push(206, 503, 200);
  const partial = await translateArticle(fresh(), 'test', transport, request);
  assert.ok(!articleTranslationFinished(partial));
  assert.deepEqual(Object.keys(partial.failures), ['0', '1']);
  assert.deepEqual(partial.translations.map(Boolean), [false, false, true]);
  const retry = await translateArticle(partial, 'test', transport, {...request, retry: 1});
  assert.ok(!articleTranslationFinished(retry));
  assert.deepEqual(Object.keys(retry.failures), ['0']);
  const complete = await translateArticle(retry, 'test', transport, request);
  assert.ok(articleTranslationFinished(complete));
  assert.deepEqual(requests.map(batch => batch[0]), ['First', 'Second', 'Third', 'Second', 'First']);
  await assert.rejects(translateArticle(partial, 'test', transport, {...request, retry: 3}), /批次/);
});

test('stop and resume preserve the regeneration intent for unfinished batches only', async () => {
  const {requests, transport, request, progress} = session();
  const result = await translateArticle(fresh(), 'test', transport, request);
  let stopped = false;
  await assert.rejects(translateArticle(result, 'test', transport, {...request, regenerate: true,
    checkCurrent: async () => { if (stopped) throw new Error('已停止'); },
    onProgress: current => { progress.push(current); stopped = !!current.translations[0]; },
  }), /已停止/);
  const paused = progress.at(-1)!;
  assert.deepEqual(paused.translations.map(Boolean), [true, false, false]);
  assert.equal(requests.length, 4);
  const continued = await translateArticle(paused, 'test', transport, request);
  assert.deepEqual(continued, result);
  assert.deepEqual(requests.slice(3).map(batch => batch[0]), ['First', 'Second', 'Third']);
});

test('stale requests never publish success or failure, and provider quota stops further requests', async () => {
  for (const code of [200, 503]) {
    const {requests, transport, request, progress, status} = session();
    status.push(code);
    await assert.rejects(translateArticle(fresh(), 'test', transport, {...request,
      checkCurrent: () => { if (requests.length) throw new Error('原文改变'); },
    }), /原文改变/);
    assert.equal(requests.length, 1);
    assert.equal(progress.length, 1);
    assert.deepEqual(progress[0], fresh());
  }
  const {requests, transport, request, status} = session();
  status.push(429);
  const limited = await translateArticle(fresh(), 'test', transport, request);
  assert.match(limited.failures[0], /额度/);
  assert.equal(requests.length, 1);
  assert.ok(!articleTranslationFinished(limited));
});

test('a failed last-moment source check aborts without becoming a recoverable network failure', async () => {
  const {requests, transport, request, progress} = session();
  let checks = 0;
  await assert.rejects(translateArticle(fresh(), 'test', transport, {...request,
    checkCurrent: async () => { if (++checks === 2) throw new Error('无法确认原文'); },
  }), /无法确认原文/);
  assert.equal(requests.length, 0);
  assert.deepEqual(progress, [fresh()]);
});

test('selections retain their exact scope including pathless sidebar text and skip empty image-only sections', async () => {
  assert.throws(() => plan('![](private.png)'), /没有可翻译/);
  assert.equal(plan('![](private.png)\n\n# Body\n\nFirst.').volumes[0].parts.length, 1);
  const text = 'One.\n\n# Second\n\nTwo.';
  const {transport, requests, request} = session();
  for (const selected of [snapshot(path, source, text), {sidebar: true as const, text, context: source, contextOffset: 9}]) {
    const state = selectTranslationVolume(planArticleTranslation(planSelectedSummary(selected, 'translation')));
    assert.deepEqual(state.article.selection, selected);
    const result = await translateArticle(state, 'test', transport, request);
    assert.ok(articleTranslationFinished(result));
  }
  // Identical sentences from a different selection context have independent cache entries.
  assert.deepEqual(requests, [['One.'], ['Second', 'Two.'], ['One.'], ['# Second', 'Two.']]);
});
