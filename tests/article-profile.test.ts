import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEARNING_BOUNDARY } from '../src/anchors';
import { cachedArticleProfile, prepareArticleProfile } from '../src/article-profile';
import { articleTranslationParagraphs, overviewInsertion, planArticleSummary, selectDigestBatch } from '../src/article-summary';
import type { Transport } from '../src/provider';
import { ResultCache } from '../src/result-cache';
import { changeSectionTranslation } from '../src/section-translation';

const body = '# Choice\n\nAlice discusses agency.\n\n# Reply\n\nThe author disagrees.';
const plan = (source = body) => planArticleSummary('Private/Personal.md',source);
const long = () => plan(Array.from({length:43},(_,i) => '## Topic '+i+'\n\nOne example.').join('\n\n'));
const guide = {overview:'讨论选择与行动。', style:'保持论证的语气。', outline:['界定概念','回应异议'], terms:[], people:[]};
type Input = {sections:{id:number; paragraphs:string[]}[]; groups?:unknown[]};
function summaries({sections}:Input) {
  return {...guide,sections:sections.map(({id}) => ({id,title:'标题'+id,summary:'摘要'+id})).reverse()};
}
function fixture(reply:(input:Input)=>unknown = input => input.groups ? guide : summaries(input)) {
  const values = new Map<string,unknown>();
  const reopen = () => new ResultCache({load:key=>values.get(key), save:(key,data)=>values.set(key,data)});
  const payloads:Input[] = [];
  const transport:Transport = async request => {
    const payload = JSON.parse(JSON.parse(request.body as string).messages[1].content);
    payloads.push(payload);
    const content = JSON.stringify(reply(payload));
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content}}]}};
  };
  const options = {cache:reopen(),checkCurrent:()=>{}};
  return {transport,payloads,options,reopen,values};
}

test('a single pre-read covers only visible body prose and grounds optional suggestions in their source section',async()=>{
  const {transport,payloads,options,reopen,values} = fixture(input => ({
    ...summaries(input), unwanted:'extra field',
    terms:['agency','Age','choice','invented'].map(term=>({term,section:0,translation:'译法',meaning:'释义'})),
    people:[{name:'Alice',description:'作者提及的人',section:0},{name:'Alice',description:'错误出处',section:1}],
  }));
  const text = '---\ntitle: Private title\n---\n'+body+'\n\n## References\n\nExcluded.'+LEARNING_BOUNDARY+'Personal card.';
  const article = plan(text);
  const translated = await changeSectionTranslation(article,article.parts[0],
    articleTranslationParagraphs(article,article.parts[0]).map(row => ({...row,translation:'旧译文'})),false);
  const withSummary = overviewInsertion(translated.source,{...translated,overview:'旧摘要'})!.after;
  const extra = '（我的私人注释）';
  const source = withSummary.replace('Alice discusses','Alice'+extra+' discusses');
  const start = source.indexOf(extra);
  const annotated = planArticleSummary(article.path,source,[{start,end:start+extra.length}]);
  const result = await prepareArticleProfile(annotated,'test',transport,options);
  assert.deepEqual(payloads,[{sections:[
    {id:0,paragraphs:['Choice','Alice discusses agency.']},
    {id:1,paragraphs:['Reply','The author disagrees.']},
  ]}]);
  assert.deepEqual(result.terms.map(item=>item.term),['agency','choice']);
  assert.deepEqual(result.people,[{name:'Alice',description:'作者提及的人',section:0}]);
  assert.deepEqual(result.sections,[{title:'标题0',summary:'摘要0'},{title:'标题1',summary:'摘要1'}]);
  assert.ok(!('unwanted' in result));
  assert.doesNotMatch(JSON.stringify([...values.values()]),/extra field|Private title|Personal\.md|旧译文|私人注释|旧摘要|Personal card/);
  assert.deepEqual(await cachedArticleProfile(plan(),reopen()),result);
  assert.deepEqual(await prepareArticleProfile(plan(),'',transport,{...options,cache:reopen()}),result);
  assert.equal(payloads.length,1);
  assert.equal(await cachedArticleProfile(plan(body.replace('disagrees','agrees')),options.cache),undefined);
});

test('private selections, partial plans, old batches and broken markers never become whole article input',async()=>{
  const {transport,payloads,options} = fixture();
  const article = plan();
  for (const bad of [
    {...article,selection:{sidebar:true as const,text:'Alice',context:body,contextOffset:10}},
    {...article,parts:[article.parts[0]]}, selectDigestBatch(long(),0), {...article,path:''},
    plan(body+'\n\n> [!note-digest-translation|paragraph]- 无法识别\n> 个人记录'),
  ]) {
    assert.equal(await cachedArticleProfile(bad,options.cache),undefined);
    await assert.rejects(prepareArticleProfile(bad,'test',transport,options));
  }
  assert.equal(payloads.length,0);
});

test('invalid replacement data cannot poison the previous profile or silently lose a section',async()=>{
  let update:Record<string,unknown> = {};
  const {transport,options,reopen} = fixture(input => ({...summaries(input),...update}));
  const first = await prepareArticleProfile(plan(),'test',transport,options);
  const row = {id:0,title:'第一节',summary:'内容'};
  for (const edit of [{sections:[row,row]}, {sections:[row]}, {sections:[row,{...row,id:2}]}, {style:''},
    {overview:'a'.repeat(2500)}, {overview:'English only'}, {outline:[]}, {terms:[] as unknown[],people:null},
    {people:[{name:'Alice',description:'长'.repeat(2000),section:0}]}]) {
    update = edit;
    await assert.rejects(prepareArticleProfile(plan(),'test',transport,{...options,regenerate:true}),/格式异常/);
    assert.deepEqual(await cachedArticleProfile(plan(),reopen()),first);
  }
});

test('a grouped pre-read resumes at the failed group and synthesizes once, preserving all section ids',async()=>{
  let shouldFail = true;
  const {transport,options,reopen,payloads} = fixture(input => {
    if (input.groups) return {...guide,overview:'整篇概览'};
    if (input.sections[0].id && shouldFail) return {};
    return summaries(input);
  });
  const article = long();
  assert.ok(article.batches);
  await assert.rejects(prepareArticleProfile(article,'test',transport,options),/格式异常/);
  assert.equal(await cachedArticleProfile(article,reopen()),undefined);
  shouldFail = false;
  const progress:number[][] = [];
  const result = await prepareArticleProfile(article,'test',transport,{...options,cache:reopen(),onProgress:(...args)=>progress.push(args)});
  assert.equal(result.overview,'整篇概览');
  assert.equal(result.sections.length,43);
  assert.equal(result.sections[42].summary,'摘要42');
  assert.deepEqual(progress,[[1,3],[2,3],[3,3]]);
  assert.equal(payloads.length,4);
  assert.equal(payloads[0].sections[0].id,0);
  assert.deepEqual(payloads[1],payloads[2]);
  assert.equal(payloads.at(-1)?.groups?.length,2);
  assert.doesNotMatch(JSON.stringify(payloads.at(-1)),/One example|Topic/);
  assert.deepEqual(await cachedArticleProfile(article,reopen()),result);
  const edited = plan(article.source+'\n\nUpdated conclusion.');
  await prepareArticleProfile(edited,'test',transport,{...options,cache:reopen()});
  assert.equal(payloads.length,7);
});

test('cancelling during a request suppresses its late response and stops subsequent requests',async()=>{
  let stopped = false;
  const {transport,options,payloads} = fixture(input => {
    stopped = true;
    return summaries(input);
  });
  const article = long();
  const checkCurrent = () => { if (stopped) throw new Error('已停止'); };
  const onProgress = () => assert.fail('unexpected progress after cancellation');
  await assert.rejects(prepareArticleProfile(article,'test',transport,{...options,checkCurrent,onProgress}),/已停止/);
  assert.equal(payloads.length,1);
  assert.equal(await cachedArticleProfile(article,options.cache),undefined);
  await assert.rejects(prepareArticleProfile(article,'test',transport,{...options,checkCurrent}),/已停止/);
  assert.equal(payloads.length,1);
});

test('in-memory reuse continues after opting out of persistence, including concurrent reads',async()=>{
  const {transport,options,payloads,reopen} = fixture();
  options.cache.setPersistent(false);
  const [a,b] = await Promise.all([1,2].map(()=>prepareArticleProfile(plan(),'test',transport,options)));
  assert.deepEqual(a,b);
  assert.deepEqual(await cachedArticleProfile(plan(),options.cache),a);
  assert.equal(await cachedArticleProfile(plan(),reopen()),undefined);
  assert.equal(payloads.length,1);
  await prepareArticleProfile(plan(),'test',transport,{...options,regenerate:true});
  assert.equal(payloads.length,2);
});

test('ordinary prose fits one request and articles beyond the group budget stop before sending any part',async()=>{
  const {transport,options,payloads} = fixture();
  const prose = plan(Array.from({length:20},(_,i)=>'## Part '+i+'\n\n'+'word '.repeat(260).trim()).join('\n\n'));
  const profile = await prepareArticleProfile(prose,'test',transport,options);
  assert.equal(profile.sections.length,20);
  assert.equal(payloads.length,1);
  assert.equal(payloads[0].sections.length,20);
  const tooLong = plan(Array.from({length:641},(_,i)=>'## Part '+i).join('\n'));
  await assert.rejects(prepareArticleProfile(tooLong,'test',transport,options),/超出本次预读范围/);
  assert.equal(payloads.length,1);
});
