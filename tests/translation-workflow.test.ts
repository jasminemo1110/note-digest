import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {ResultCache} from '../src/result-cache';
import {snapshot} from '../src/core';
import {articleTranslationFinished, planArticleTranslation, type ArticleTranslation} from '../src/article-translation';
import {cachedArticleOverview, summarizeArticle, type Transport} from '../src/provider';
import {planArticleSummary, type ArticleSummary} from '../src/article-summary';

const bundled = await build({entryPoints:['src/main.ts'],bundle:true,write:false,format:'cjs',external:['obsidian'],platform:'node'});
const require = createRequire(import.meta.url);
const source = '# First\n\nRead this.\n\n# Second\n\nThen this.';
const path = 'a.md';
function workflow() {
  const file = {extension:'md',path};
  const requests: string[][] = [];
  const notices: string[] = [];
  const guides: {article?:ArticleSummary; status?:string; busy?:boolean; expanded?:boolean}[] = [];
  const plans: ArticleSummary[] = [];
  const reads: {sections?:{id:number;paragraphs:string[]}[];groups?:unknown[]}[] = [];
  const excerpts: string[] = [];
  const sections: string[][] = [];
  const output: {state:ArticleTranslation; status?:string; busy?:boolean}[] = [];
  const doc = {source, file, writes:0, onRequest:()=>{}, blankRead:false};
  const app = {workspace:{getActiveFile:()=>doc.file}, secretStorage:{getSecret:()=>'test'}};
  const obsidian = {
    Plugin: class {app=app;}, ItemView:class {}, PluginSettingTab:class {},
    Notice:class {constructor(text:string){notices.push(text);}},
    requestUrl:async ({body}:{body:string}) => {
      const messages = JSON.parse(body).messages;
      assert.equal(messages.length,2);
      const payload = JSON.parse(messages[1].content);
      const respond=(result:unknown)=>({status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}});
      if (payload.section) {
        excerpts.push(payload.section);
        return respond({title:'选区',summary:'选区概览'});
      }
      if (payload.sections?.[0].paragraphs || payload.groups) {
        reads.push(payload);
        doc.onRequest();
        if (doc.blankRead) return {status:200,json:{choices:[{finish_reason:'stop',message:{content:'  '}}]}};
        return respond({overview:'文章概览',outline:['提出问题'],style:'随笔',people:[],
          terms:[{term:'First',translation:'第一',meaning:'开头',section:0}],
          sections:payload.sections?.map(({id}:{id:number})=>({id,title:'标题',summary:'摘要'}))});
      }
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
  plugin.openPanel = async()=>({clearResultHistory:()=>{}, contentEl:{scrollTop:0},
    renderArticleSummary:(_:string,article?:ArticleSummary,status?:string,busy?:boolean,_selection?:unknown,expanded?:boolean)=>
      guides.push({article,status,busy,expanded}),
    renderArticleBatchPlan:(plan:ArticleSummary)=>plans.push(plan),
    renderSectionTranslation:(_:unknown,_index:number,_scroll:number,rows:{translation:string}[])=>
      sections.push(rows.map(row=>row.translation)),
    renderArticleTranslation:(state:ArticleTranslation,status?:string,busy?:boolean)=>output.push({state,status,busy})});
  return {plugin,doc,requests,notices,output,guides,plans,reads,excerpts,sections};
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

test('a profile is opt-in and reopens offline on the same reading text, even after saving the overview',async()=>{
  const {plugin,doc,guides,notices,reads,requests,output}=workflow();
  await plugin.openArticleProfile();
  assert.match(notices.pop()!,/本机还没有/);
  assert.equal(reads.length,0);
  doc.source=source+'\n\n%% my private thoughts %%';
  await plugin.summarizeCurrentArticle();
  assert.deepEqual(reads,[{sections:[{id:0,paragraphs:['First','Read this.']},{id:1,paragraphs:['Second','Then this.']}]}]);
  const article=guides.at(-1)!.article!;
  assert.equal(article.profile?.terms[0].term,'First');
  assert.equal(doc.writes,0);
  await plugin.saveOverview(article);
  plugin.collection.secretName='';
  await plugin.openArticleProfile();
  assert.equal(guides.at(-1)!.expanded,true);
  assert.equal(guides.at(-1)!.article!.source,doc.source);
  assert.deepEqual(guides.at(-1)!.article!.profile,article.profile);
  await plugin.summarizeCurrentArticle();
  assert.equal(guides.at(-1)!.article!.overview,'文章概览');
  assert.equal(guides.at(-1)!.expanded,false);
  assert.equal(reads.length,1);
  plugin.collection.secretName='test';
  await plugin.translateCurrentArticle();
  assert.equal(output.at(-1)!.state.article.overview,'文章概览');
  assert.deepEqual(requests,[['First','Read this.'],['Second','Then this.']]);
  assert.equal(reads.length,1);
  await plugin.retryDigest(guides.at(-1)!.article,true);
  assert.equal(reads.length,2);
  doc.source+='\n\nChange.';
  await plugin.openArticleProfile();
  assert.match(notices.pop()!,/本机还没有/);
  assert.equal(reads.length,2);
  assert.equal(doc.writes,1);
});

test('large pre-reads require an explicit action on the same note and a still-valid plan',async()=>{
  const {plugin,doc,guides,plans,reads}=workflow();
  doc.source=Array.from({length:43},(_,i)=>'## Topic '+i+'\n\nOne example.').join('\n\n');
  await plugin.summarizeCurrentArticle();
  assert.equal(plans.length,1);
  assert.equal(reads.length,0);
  const previous=doc.source;
  doc.source+=' Edit.';
  await plugin.readWholeArticle(plans[0]);
  assert.equal(reads.length,0);
  doc.source=previous;
  await plugin.readWholeArticle(plans[0]);
  assert.deepEqual(reads.map(r=>r.sections?.length??r.groups?.length),[32,11,2]);
  const complete=guides.at(-1)!.article!;
  assert.equal(complete.profile?.sections.length,43);
  await plugin.openArticleProfile();
  assert.equal(guides.at(-1)!.expanded,true);
  doc.file={extension:'md',path:'other.md'};
  await plugin.retryDigest(complete,true);
  assert.equal(reads.length,3);
});

test('selected-text retries never turn into pre-reading, even if all the body was selected',async()=>{
  const {plugin,doc,guides,excerpts,reads}=workflow();
  doc.source='One example.';
  const selection=snapshot(path,doc.source,doc.source);
  plugin.latestSelection=async()=>({selection});
  await plugin.summarizeSelection();
  assert.equal(guides.at(-1)!.article!.selection,selection);
  await plugin.retryDigest(guides.at(-1)!.article,true);
  assert.deepEqual(excerpts,[doc.source,doc.source]);
  assert.equal(reads.length,0);
});

test('a cancelled or outdated pre-read never becomes a saved article profile',async()=>{
  for (const edit of [true,false]) {
    const {plugin,doc,guides,reads,notices}=workflow();
    doc.onRequest=()=>{ if (edit) doc.source+=' Edit.'; else plugin.stopArticleSummary(); };
    await plugin.summarizeCurrentArticle();
    assert.equal(guides.some(g=>g.article?.profile),false);
    doc.source=source;
    await plugin.openArticleProfile();
    assert.match(notices.at(-1)!,/本机还没有/);
    assert.equal(reads.length,1);
    assert.equal(doc.writes,0);
  }
});

test('translating a partially studied section after Digest sends only its missing paragraphs',async()=>{
  const {plugin,doc,requests,output,reads,sections,guides}=workflow();
  doc.source='First.\n\nSecond.\n\nThird.\n\nLast.\n\n# Another\n\nOther text.';
  const selection=snapshot(path,doc.source,'Second.\n\nThird.');
  plugin.latestSelection=async()=>({selection});
  await plugin.runSelectionAction('translate');
  const state=output.at(-1)!.state;
  state.translations[0]![0].translation='旧的第二段';
  await plugin.writeArticleTranslation(state,false);
  await plugin.summarizeCurrentArticle();
  assert.doesNotMatch(JSON.stringify(reads),/旧的第二段|note-digest/);
  const guide=guides.at(-1)!.article!;
  await plugin.translateSection(guide,0,0);
  assert.deepEqual(requests,[['Second.','Third.'],['First.','Last.']]);
  assert.deepEqual(sections.at(-1),['中文First.','旧的第二段','中文Third.','中文Last.']);
  await plugin.translateSection(guide,0,0);
  assert.equal(requests.length,2);
  await plugin.translateSection(guide,0,0,true);
  assert.deepEqual(requests[2],['First.','Second.','Third.','Last.']);
  assert.equal(reads.length,1);
  assert.equal(doc.writes,1);
});

test('a blank pre-read stops at a manual retry and never writes to the note',async()=>{
  const {plugin,doc,guides,reads}=workflow();
  doc.blankRead=true;
  await plugin.summarizeCurrentArticle();
  assert.equal(reads.length,1);
  const failure=guides.at(-1)!;
  assert.equal(failure.busy,false);
  assert.match(failure.status!,/全文通读未完成.*空白内容/);
  assert.equal(failure.article!.profile,undefined);
  doc.blankRead=false;
  await plugin.retryDigest(failure.article);
  assert.equal(reads.length,2);
  assert.equal(guides.at(-1)!.article!.profile!.overview,'文章概览');
  assert.equal(doc.writes,0);
});
