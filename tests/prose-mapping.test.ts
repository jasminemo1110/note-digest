import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapProseRange, proseText } from '../src/markdown-source';

test('reader offsets identify the selected occurrence even beside a hidden URL and repeated labels', () => {
  const source = '## 📖 **word** [*word*](https://site.test/word "word") word';
  const paragraph = '📖 word word word';
  assert.equal(proseText(source),paragraph);
  const starts = [source.indexOf('word'), source.indexOf('[*') + 2, source.lastIndexOf('word')];
  for (const [i, match] of [...paragraph.matchAll(/word/g)].entries()) {
    assert.deepEqual(mapProseRange(source,paragraph,match.index,'word'),{start:starts[i],end:starts[i]+4});
  }
});

test('reader positions include structural separators and exclude hidden or trimmed text', () => {
  for (const [source,paragraph] of [
    ['> **A**\n>\n> - word\n> - *word*','A\nword\nword'],
    ['| Task | word |\n| --- | --- |\n| word | **word** |','Task\nword\nword\nword'],
    ['<i></i>  word <b>word</b>','word word'],
    ['> word\r\n> word','word\r\nword'],
    ['word &amp; word','word & word'],
    ['![word](image.png) `word` word','word word word'],
  ]) {
    assert.equal(proseText(source),paragraph);
    const start = source.lastIndexOf('word');
    assert.deepEqual(mapProseRange(source,paragraph,paragraph.lastIndexOf('word'),'word'),{start,end:start+4});
  }
});

test('no fallback to a matching string elsewhere for stale, discontinuous or transformed selections', () => {
  const source = 'One **two**. One two. A w&#111;rd is a word.';
  const paragraph = proseText(source);
  assert.equal(mapProseRange(source,paragraph,0,'One two'),undefined);
  assert.equal(mapProseRange(source,paragraph,paragraph.indexOf('word'),'word'),undefined);
  assert.equal(mapProseRange(source,paragraph+'!',0,'One'),undefined);
  assert.equal(mapProseRange(source,paragraph,1,'One'),undefined);
  assert.equal(mapProseRange(source,paragraph,0.5,'One'),undefined);
  assert.equal(mapProseRange(source,paragraph,3,' '),undefined);
  assert.equal(mapProseRange('&amp;amp;amp;','&amp;amp;',5,'amp'),undefined);
  assert.equal(mapProseRange('![word](word) word','word word',0,'word'),undefined);
});
