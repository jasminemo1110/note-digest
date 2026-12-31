import {test} from 'node:test';
import assert from 'node:assert/strict';
import {frontmatterEnd} from '../src/anchors';
import {articleForReading} from '../src/article-scope';
import {articleTranslationParagraphs, overviewInsertion, planArticleSummary, readerSourceShift} from '../src/article-summary';
import {currentReaderLookup} from '../src/article-reader';
import {snapshot} from '../src/core';
import {readingLinkRanges, withReadingLink} from '../src/reading-links';
import {translationContext} from '../src/provider';
import {ResultCache} from '../src/result-cache';

const id='9'.repeat(32),path='Essays/Topic.md',note='Essays/Topic - 阅读笔记.md';
const cache=new ResultCache({load:()=>null,save:()=>{}});
test('native reading links stay out of the article, selection context and translation cache identity',async()=>{
  for (const prefix of ['', '\uFEFF','---\ntags: [study]\n---\n','\uFEFF---\r\ntags: [study]\r\n---\r\n']) {
    const before=prefix+'One sentence.\n\nNext sentence.';
    const plan=planArticleSummary(path,before);
    const linked=withReadingLink(before,frontmatterEnd(before),id,note,'阅读笔记');
    assert.ok(linked.startsWith(prefix));
    assert.equal(readingLinkRanges(linked)[0].target,note.slice(0,-3));
    const withSummary=overviewInsertion(linked,{...planArticleSummary(path,linked),overview:'摘要'})!.after;
    for (const raw of [linked,withSummary]) {
      const article=(await articleForReading(path,raw,cache,async()=>assert.fail('no review for links')))!;
      assert.equal(await translationContext(article),await translationContext(plan));
      assert.deepEqual(article.parts.flatMap(p=>articleTranslationParagraphs(article,p)).map(r=>r.source),
        ['One sentence.','Next sentence.']);
      assert.equal(readerSourceShift(plan,raw),raw.length-before.length);
      assert.equal(readerSourceShift(plan,raw.replace('Next','Other')),undefined);
      const lookup=currentReaderLookup({...snapshot(path,before,'Next'),fromReader:true},raw);
      assert.equal(lookup.start,raw.indexOf('Next'));
      assert.doesNotMatch(snapshot(path,raw,'One').context,/阅读笔记|Essays/);
    }
  }
});

test('handwritten wikilinks stay in the body, and broken navigation or unsafe names never become a new link',async()=>{
  const raw='First.\n\n[[Keep|My own link]]';
  assert.equal(readingLinkRanges(raw).length,0);
  assert.throws(()=>withReadingLink(raw,0,id,'Bad]] [[Other.md','阅读笔记'),/路径/);
  const broken=withReadingLink(raw,0,id,note,'阅读笔记').replace(']]',']');
  await assert.rejects(articleForReading(path,broken,cache,async()=>[]),/链接标记/);
});
