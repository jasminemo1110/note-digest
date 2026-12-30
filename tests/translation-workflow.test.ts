import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {ResultCache} from '../src/result-cache';
import {snapshot} from '../src/core';
import {articleTranslationFinished, planArticleTranslation, type ArticleTranslation} from '../src/article-translation';
import {cachedArticleOverview, summarizeArticle, type Transport} from '../src/provider';
import {planArticleSummary} from '../src/article-summary';

const bundled = await build({entryPoints:['src/main.ts'],bundle:true,write:false,format:'cjs',external:['obsidian'],platform:'node'});
const require = createRequire(import.meta.url);
const source = '# First\n\nRead this.\n\n# Second\n\nThen this.';
const path = 'a.md';
function workflow() {
  const file = {extension:'md',path};
  const requests: string[][] = [];
  const notices: string[] = [];
  const output: {state:ArticleTranslation; status?:string; busy?:boolean}[] = [];
  const doc = {source, file, writes:0, onRequest:()=>{}};
  const app = {workspace:{getActiveFile:()=>doc.file}, secretStorage:{getSecret:()=>'test'}};
  const obsidian = {
    Plugin: class {app=app;}, ItemView:class {}, PluginSettingTab:class {},
    Notice:class {constructor(text:string){notices.push(text);}},
    requestUrl:async ({body}:{body:string}) => {
      const messages = JSON.parse(body).messages;
      assert.equal(messages.length,2);
      const payload = JSON.parse(messages[1].content);
      assert.deepEqual(Object.keys(payload),['paragraphs']);
      const {paragraphs} = payload;
      requests.push(paragraphs.map((p:any)=>p.text));
      doc.onRequest();
      const translations = paragraphs.map(({id,text}:any)=>({id,translation:'中文'+text}));
      return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({translations})}}]}};
    },
  };
  const mod={exports:{} as any};
  new Function('require','module','exports',bundled.outputFiles[0].text)((name:string)=>name==='obsidian'?obsidian:require(name),mod,mod.exports);
  const plugin = new mod.exports.default();
  plugin.collection = {secretName:'test',isLearningNote:()=>false};
  plugin.storage = {read:async()=>doc.source,update:async (_:string,change:(source:string)=>string)=>{
    doc.source=change(doc.source); doc.writes++;
  }};
  plugin.resultCache = new ResultCache({load:()=>undefined,save:()=>{}});
  plugin.openPanel = async()=>({clearResultHistory:()=>{},
    renderArticleTranslation:(state:ArticleTranslation,status?:string,busy?:boolean)=>output.push({state,status,busy})});
  return {plugin,doc,requests,notices,output};
}

test('full and long-selection toolbar actions call translation directly without a summary or a write', async () => {
  const {plugin,doc,requests,output,notices} = workflow();
  const selected = snapshot(path, source, 'Read this.\n\n# Second');
  plugin.latestSelection = async()=>({selection:selected});
  await plugin.runSelectionAction('translate');
  assert.deepEqual(requests,[['Read this.'],['Second']]);
  assert.equal(output.at(-1)!.state.article.selection,selected);
  await plugin.translateCurrentArticle();
  assert.deepEqual(requests.slice(2),[['First','Read this.'],['Second','Then this.']]);
  assert.ok(articleTranslationFinished(output.at(-1)!.state));
  assert.equal(doc.writes,0);
  assert.deepEqual(notices,[]);
});

test('editing the source or stopping during a request prevents late display and the next batch',async()=>{
  for (const action of ['edit','stop']) {
    const {plugin,doc,requests,output} = workflow();
    doc.onRequest = ()=>{ if (action==='stop') plugin.stopArticleTranslation(); else doc.source += ' edit'; };
    await plugin.translateCurrentArticle();
    assert.equal(requests.length,1);
    assert.match(output.at(-1)!.status!,action==='stop'?/停止/:/修改/);
    assert.equal(output.at(-1)!.state.translations.filter(Boolean).length,0);
    doc.onRequest = ()=>{};
    await plugin.retryArticleTranslation(output.at(-1)!.state);
    if (action==='edit') assert.equal(requests.length,1);
    else assert.ok(articleTranslationFinished(output.at(-1)!.state));
  }
});

test('a previous overview is only read from the matching cache, without extra requests',async()=>{
  const cache = new ResultCache({load:()=>undefined, save:()=>{}});
  let calls = 0;
  const transport: Transport = async ({body})=>{
    const payload=JSON.parse(JSON.parse(body as string).messages[1].content);
    calls++;
    const result = payload.sections ? {summary:'完整概览'} : {title:'标题',summary:'小节'};
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}};
  };
  const article = planArticleSummary(path,source);
  assert.equal(await cachedArticleOverview(article,cache), undefined);
  await summarizeArticle(article,'test',transport,async()=>{},()=>{}, {cache});
  assert.equal(await cachedArticleOverview(article,cache),'完整概览');
  assert.equal(await cachedArticleOverview(planArticleSummary(path,source+' edit'),cache),undefined);
  assert.equal(calls,3);
});

test('only explicit bulk actions commit a single checked change and a stale source prevents writing',async()=>{
  const {plugin,doc,output} = workflow();
  await plugin.translateCurrentArticle();
  const state = output.at(-1)!.state;
  assert.equal(doc.writes,0);
  const result = await plugin.writeArticleTranslation(state,false);
  assert.equal(doc.writes,1);
  assert.equal(doc.source,result.state.article.source);
  assert.equal(result.changed,4);
  await assert.rejects(plugin.writeArticleTranslation(state,false),/修改/);
  await plugin.writeArticleTranslation(result.state,true);
  assert.equal(doc.source,source);
  assert.equal(doc.writes,2);
  const update = plugin.storage.update;
  plugin.storage.update = async (...args:any[]) => {
    doc.source += ' Manual changes';
    await update(...args);
  };
  await assert.rejects(plugin.writeArticleTranslation(state,false),/已变化/);
  assert.equal(doc.source,source+' Manual changes');
  assert.equal(doc.writes,2);
});

test('a new operation while verifying a batch write invalidates the previous click', async()=>{
  const {plugin,doc,output} = workflow();
  await plugin.translateCurrentArticle();
  plugin.storage.read = async()=>{plugin.generation++; return doc.source;};
  await assert.rejects(plugin.writeArticleTranslation(output.at(-1)!.state,false),/操作已变化/);
  assert.equal(doc.writes,0);
});

test('a damaged translation marker prevents any request containing generated or edited notes',async()=>{
  const {plugin,doc,requests,output,notices}=workflow();
  await plugin.translateCurrentArticle();
  await plugin.writeArticleTranslation(output.at(-1)!.state,false);
  requests.length=0;
  doc.source=doc.source.replace('|paragraph]- 译文','|paragraph]- 私人批注');
  await plugin.translateCurrentArticle();
  assert.equal(requests.length,0);
  assert.match(notices.at(-1)!, /标记不完整/);
});

test('export verifies its own source when the active tab is a reader, blocks duplicate clicks and rejects stale results',async()=>{
  const {plugin,doc,requests,output,notices}=workflow();
  const files=new Map<string,string>();
  plugin.app.vault={
    getAbstractFileByPath:(path:string)=>files.has(path)?{}:null,
    create:async(path:string,contents:string)=>files.set(path,contents),
  };
  await plugin.translateCurrentArticle();
  const state=output.at(-1)!.state;
  const before=requests.length;
  plugin.app.workspace.getActiveFile=()=>null;
  await Promise.all([plugin.exportTranslation(state),plugin.exportTranslation(state)]);
  assert.equal(files.size,1);
  assert.deepEqual([...files.keys()],['a - 译文.md']);
  assert.match(notices.at(-1)!,/已保存/);
  assert.equal(doc.writes,0);
  assert.equal(doc.source,source);
  doc.source+=' manual edit';
  await plugin.exportTranslation(state);
  await plugin.openTranslationReader(state);
  assert.equal(files.size,1);
  assert.match(notices.at(-1)!,/已修改/);
  assert.equal(requests.length,before);
});

test('4800-word first volume never sends the next chapter, and local merging adds no requests or source writes',async()=>{
  const {plugin,doc,requests,output}=workflow();
  const files=new Map<string,string>();
  plugin.app.vault={
    getAbstractFileByPath:(name:string)=>files.has(name)?{}:null,
    create:async(name:string,contents:string)=>files.set(name,contents),
  };
  doc.source=Array.from({length:6},(_,i)=>'## Chapter '+i+'\n\n'+('word '.repeat(960).trim())).join('\n\n');
  const plan=planArticleTranslation(planArticleSummary(path,doc.source));
  assert.equal(plan.volumes.length,2);
  assert.equal(plan.volumes[0].words,4805);
  await plugin.translateVolume(plan,0);
  const first=output.at(-1)!.state;
  assert.ok(articleTranslationFinished(first));
  assert.ok(!plugin.translationLibrary.completed(first));
  assert.equal(requests.length,5);
  requests.forEach((batch,i)=>assert.deepEqual(batch,['Chapter '+i,'word '.repeat(960).trim()]));
  await plugin.translateVolume(plan,1);
  assert.deepEqual(requests[5],['Chapter 5','word '.repeat(960).trim()]);
  const last=output.at(-1)!.state;
  const all=plugin.translationLibrary.completed(last);
  assert.deepEqual(all.map((item:ArticleTranslation)=>item.article.batch!.index),[0,1]);
  await plugin.exportTranslation(all);
  const saved=files.get('a - 译文.md')!;
  assert.deepEqual(saved.match(/中文Chapter \d/g),Array.from({length:6},(_,i)=>'中文Chapter '+i));
  assert.equal(doc.writes,0);
  const inserted=await plugin.writeArticleTranslation(last,false);
  assert.ok(plugin.translationLibrary.completed(inserted.state));
  const undone=await plugin.writeArticleTranslation(inserted.state,true);
  assert.ok(plugin.translationLibrary.completed(undone.state));
  assert.equal(requests.length,6);
  assert.equal(doc.source,plan.article.source);
});

test('removing the old overview after Digest allows one atomic save against the latest article, without another request',async()=>{
  const {plugin,doc,requests}=workflow();
  const original='---\ntags: [read]\n---\n'+source;
  doc.source=original;
  const old=await plugin.saveOverview({...planArticleSummary(path,original),overview:'旧摘要'});
  const newer={...planArticleSummary(path,old.article.source),overview:'新版摘要'};
  doc.source=original;
  const result=await plugin.saveOverview(newer);
  assert.equal(result.article.source,doc.source);
  assert.match(doc.source,/新版摘要/);
  assert.doesNotMatch(doc.source,/旧摘要/);
  assert.equal(doc.source.slice(result.article.parts[0].start).trim(),source);
  assert.equal((await plugin.saveOverview(newer)).receipt,undefined);
  doc.source=original.replace('Read this','Do not read this');
  await assert.rejects(plugin.saveOverview(newer),/原文已修改/);
  assert.ok(!doc.source.includes('新版摘要'));
  const update=plugin.storage.update;
  doc.source=original;
  plugin.storage.update=async (...args:any[])=>{doc.source+=' AFTER'; await update(...args);};
  await assert.rejects(plugin.saveOverview(newer),/再次变化/);
  assert.equal(doc.source,original+' AFTER');
  assert.equal(requests.length,0);
});
