import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {ResultCache} from '../src/result-cache';
import {snapshot} from '../src/core';
import {LEARNING_BOUNDARY, LEARNING_HEADING, savedSummaryRanges} from '../src/anchors';
import {articleMaterialMarkdown, MATERIAL_LABELS} from '../src/article-material';
import {articleTranslationFinished, planArticleTranslation, type ArticleTranslation} from '../src/article-translation';
import {cachedArticleOverview, summarizeArticle, type Transport} from '../src/provider';
import {planArticleSummary, overviewInsertion, readerSourceShift, type ArticleSummary} from '../src/article-summary';

const bundled = await build({stdin:{contents:"export {default} from './src/main';export {TranslationReader} from './src/translation-reader'",
  resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'cjs',external:['obsidian'],platform:'node'});
const require = createRequire(import.meta.url);
const source = '# First\n\nRead this.\n\n# Second\n\nThen this.';
const path = 'a.md';
function workflow() {
  const file = {extension:'md',path};
  const requests: string[][] = [];
  const lookups: unknown[] = [];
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
    Plugin: class {app=app;}, ItemView:class {}, PluginSettingTab:class {}, MarkdownView:class {},
    Notice:class {constructor(text:string){notices.push(text);}},
    requestUrl:async ({body}:{body:string}) => {
      const messages = JSON.parse(body).messages;
      assert.equal(messages.length,2);
      const payload = JSON.parse(messages[1].content);
      const respond=(result:unknown)=>({status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}});
      if (payload.selected) {
        lookups.push(payload);
        return respond({translation:'读这段',headword:null,pronunciation:null,meaning:'在这里指读这段文字',
          usage:'祈使句',example:'Read this. 读这段。',assessment:{status:'natural',explanation:'表达自然',correction:null}});
      }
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
  return {plugin,doc,requests,lookups,notices,output,guides,plans,reads,excerpts,sections,MarkdownView:obsidian.MarkdownView,Reader:mod.exports.TranslationReader};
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

function readerNavigation() {
  const base=workflow();
  const {doc,plugin,MarkdownView}=base;
  const lines:(number|undefined)[]=[];
  const shown:unknown[]=[];
  const exports:string[]=[];
  const leaf={
    view:Object.assign(new MarkdownView(),{file:doc.file}),
    openFile:async(file:unknown,opts:{eState?:{line?:number}})=>{
      assert.equal(file,doc.file);
      lines.push(opts.eState?.line);
    },
  };
  Object.assign(plugin.app.workspace,{
    getLeavesOfType:()=>[leaf],getLeaf:()=>assert.fail('should reuse existing source tab'),
    revealLeaf:async(l:unknown)=>shown.push(l),
  });
  plugin.app.vault={getFileByPath:(key:string)=>key===path?doc.file:null,
    getAbstractFileByPath:()=>null, create:async(_:string,text:string)=>exports.push(text)};
  return {...base,lines,shown,exports};
}

test('a reader opened before a second overview can jump to the same repeated paragraph and export safely',async()=>{
  const {plugin,doc,requests,output,lines,shown,exports,notices}=readerNavigation();
  doc.source='---\ntags: [reading]\n---\n# One\n\nRepeat.\n\n# Two\n\nRepeat.';
  const summary=(overview:string)=>({...planArticleSummary(path,doc.source),overview});
  await plugin.saveOverview(summary('旧摘要'));
  await plugin.translateCurrentArticle();
  const state=output.at(-1)!.state;
  const offset=doc.source.lastIndexOf('Repeat.');
  const {receipt}=await plugin.saveOverview(summary('新版\n多一行'));
  assert.equal(readerSourceShift(state.article,doc.source),receipt.length);
  plugin.app.workspace.getActiveFile=()=>null;
  const prior=requests.length;
  await plugin.openReaderSource(state,offset);
  assert.deepEqual(lines,[doc.source.slice(0,doc.source.lastIndexOf('Repeat.')).split('\n').length-1]);
  assert.equal(shown.length,1);
  assert.deepEqual(notices,[]);
  await plugin.exportTranslation(state);
  assert.equal(exports.length,1);
  assert.doesNotMatch(exports[0],/新版|旧摘要/);
  assert.equal(requests.length,prior);
  assert.equal(doc.writes,2);
  assert.equal(state.article.source,receipt.before);
});

test('real edits still allow returning to the note without stale scrolling or exporting',async()=>{
  const {plugin,doc,output,lines,shown,exports,notices}=readerNavigation();
  await plugin.translateCurrentArticle();
  const state=output.at(-1)!.state;
  const offset=doc.source.indexOf('Then');
  doc.source+='\n\nA new claim.';
  await plugin.openReaderSource(state,offset);
  assert.equal(shown.length,1);
  assert.deepEqual(lines,[]);
  assert.match(notices.at(-1)!,/未跳到旧段落/);
  await plugin.exportTranslation(state);
  assert.equal(exports.length,0);
  assert.match(notices.at(-1)!,/原文已修改/);
  await assert.rejects(plugin.writeArticleTranslation(state,false),/已切换或修改/);
  plugin.storage.read=async()=>{throw new Error('编辑器尚有未同步的修改');};
  await plugin.openReaderSource(state,offset);
  assert.equal(shown.length,2);
  assert.deepEqual(lines,[]);
  plugin.app.vault.getFileByPath=()=>null;
  await plugin.openReaderSource(state,offset);
  assert.equal(shown.length,2);
  assert.match(notices.at(-1)!,/未找到原文/);
  assert.equal(doc.writes,0);
});

test('a finished second volume survives adding an overview before starting the first',async()=>{
  const {plugin,doc,output,lines,shown,exports}=readerNavigation();
  doc.source=Array.from({length:6},(_,i)=>'## Chapter '+i+'\n\n'+('word '.repeat(960).trim())).join('\n\n');
  const original=planArticleSummary(path,doc.source);
  await plugin.translateVolume(planArticleTranslation(original),1);
  const old=output.at(-1)!.state;
  await plugin.saveOverview({...original,overview:'新增概览'});
  const plan=planArticleTranslation(planArticleSummary(path,doc.source));
  const saved=plugin.translationLibrary.savedVolume(plan,1);
  assert.deepEqual(saved.translations[0].map((row:any)=>row.translation),old.translations[0]!.map(row=>row.translation));
  await plugin.openReaderSource(old,old.translations[0]![0].start);
  assert.equal(shown.length,1);
  assert.deepEqual(lines,[doc.source.slice(0,saved.translations[0][0].start).split('\n').length-1]);
  await plugin.translateVolume(plan,0);
  const combined=plugin.translationLibrary.completed(output.at(-1)!.state);
  assert.equal(combined.length,2);
  await plugin.exportTranslation(combined);
  assert.equal(exports.length,1);
});

test('the reader offset exception only covers complete leading summaries and the exact previous body',()=>{
  const body='\uFEFF---\r\ntags: [study]\r\n---\r\n\r\n# Topic\r\n\r\nI chose 5.';
  const previous=planArticleSummary(path,body);
  const receipt=overviewInsertion(body,{...previous,overview:'摘要'})!;
  const current=planArticleSummary(path,receipt.after);
  assert.equal(readerSourceShift(previous,receipt.after),receipt.length);
  assert.equal(readerSourceShift(current,body),-receipt.length);
  assert.equal(readerSourceShift(current,receipt.after.replace('摘要','新的摘要')),2);
  for (const changed of [
    receipt.after.replace('study','new'),receipt.after.replace('chose 5','chose 6'),
    receipt.after.replace('note-digest:summary-end','invalid'),receipt.after+' ',
    receipt.after.replace('# Topic','新增内容\n\n# Topic'),null,
  ]) assert.equal(readerSourceShift(previous,changed),undefined);
  assert.equal(readerSourceShift(previous,body.replace('# Topic','\r\n# Topic')),undefined);
});

test('each article page creates an independent sibling note and never replaces an existing file',async()=>{
  const {plugin,doc,reads,requests,notices,guides}=workflow();
  await plugin.summarizeCurrentArticle();
  const article=guides.at(-1)!.article!;
  const files=new Map([['a - 术语表.md','人工修订']]);
  plugin.app.vault={
    getAbstractFileByPath:(name:string)=>files.get(name),
    create:async(name:string,text:string)=>{assert.ok(!files.has(name));files.set(name,text);},
  };
  for (const pane of ['summary','terms','other'] as const) {
    const label=MATERIAL_LABELS[pane];
    const name='a - '+label+(pane==='terms'?' (2)':'')+'.md';
    await plugin.exportArticleMaterial(article,pane);
    assert.equal(files.get(name),'# '+label+'\n\n'+articleMaterialMarkdown(article,pane)+'\n');
    assert.ok(notices.at(-1)?.includes(name));
  }
  assert.equal(files.get('a - 术语表.md'),'人工修订');
  assert.equal(doc.writes,0);
  assert.equal(doc.source,source);
  assert.equal(requests.length,0);
  assert.equal(reads.length,1);
  doc.source+=' changed';
  await plugin.exportArticleMaterial(article,'terms');
  assert.match(notices.at(-1)!,/修改/);
  await assert.rejects(plugin.saveOverview(article,'other'),/修改/);
  doc.source=source;
  plugin.storage.read=async()=>{doc.file.path='other.md';return source;};
  await plugin.exportArticleMaterial(article,'summary');
  assert.match(notices.at(-1)!,/切换/);
  assert.equal(files.size,4);
  assert.equal(doc.writes,0);
});

test('three collapsed pages coexist with the old overview, preserving cache, location and reading scope',async()=>{
  for (const nl of ['\n','\r\n']) {
    const {plugin,doc,reads,guides,output,requests}=workflow();
    doc.source=('\uFEFF---\ntags: [reading]\n---\n\n'+source).replaceAll('\n',nl);
    await plugin.saveOverview({...planArticleSummary(path,doc.source),overview:'之前的概览'});
    await plugin.summarizeCurrentArticle();
    let article=guides.at(-1)!.article!;
    const original=article;
    await plugin.translateCurrentArticle();
    const calls=requests.length;
    const oldReader=output.at(-1)!.state.article;
    for (const pane of ['summary','terms','other'] as const) {
      const {article:updated,receipt}=await plugin.saveOverview(article,pane);
      assert.ok(receipt);
      assert.equal(doc.source.slice(0,receipt.offset)+doc.source.slice(receipt.offset+receipt.length),article.source);
      article=updated;
      const block=doc.source.slice(receipt.offset,receipt.offset+receipt.length);
      assert.ok(block.includes('> [!note-digest-summary]- '+MATERIAL_LABELS[pane]));
      assert.ok(block.includes(articleMaterialMarkdown(article,pane).split('\n').map(line=>line?'> '+line:'>').join(nl)));
      assert.equal(overviewInsertion(doc.source,article,pane),undefined);
      assert.deepEqual(article.parts,planArticleSummary(path,doc.source).parts);
    }
    assert.match(doc.source,/之前的概览/);
    assert.equal(savedSummaryRanges(doc.source).length,4);
    if (nl==='\r\n') assert.doesNotMatch(doc.source,/(?<!\r)\n/);
    assert.equal(readerSourceShift(oldReader,doc.source),doc.source.length-original.source.length);
    await plugin.openArticleProfile();
    assert.equal(guides.at(-1)!.article?.source,doc.source);
    assert.equal(guides.at(-1)!.expanded,true);
    await plugin.translateCurrentArticle();
    assert.equal(reads.length,1);
    assert.equal(requests.length,calls);
    assert.equal(doc.writes,4);
  }
});

test('a modified saved page and unrelated notes survive a later insert and a last-moment edit aborts it',async()=>{
  const {plugin,doc,reads,guides}=workflow();
  await plugin.summarizeCurrentArticle();
  const first=guides.at(-1)!.article!;
  const {article}=await plugin.saveOverview(first,'terms');
  doc.source=doc.source.replace('开头','个人释义');
  const {article:latest}=await plugin.saveOverview(article,'other');
  assert.match(doc.source,/个人释义/);
  assert.equal(savedSummaryRanges(doc.source).length,2);
  assert.equal(latest.source,doc.source);
  const update=plugin.storage.update;
  plugin.storage.update=async (...args:any[])=>{doc.source+=' final'; await update(...args);};
  await assert.rejects(plugin.saveOverview(latest,'summary'),/再次变化/);
  assert.equal(doc.source,latest.source+' final');
  assert.equal(reads.length,1);
});

function readingSession() {
  const base=workflow();
  const {doc,plugin,Reader,MarkdownView}=base;
  const presentations:import('../src/article-reader').ArticleReading[]=[];
  const original={view:Object.assign(new MarkdownView(),{file:doc.file,containerEl:{}})};
  const noteFile={path:'a - 阅读笔记.md',extension:'md'};
  const note={view:Object.assign(new MarkdownView(),{file:noteFile,containerEl:{}})};
  const noteCalls:unknown[][]=[];
  const workspace=plugin.app.workspace;
  const reader=Object.assign(Object.create(Reader.prototype),{
    containerEl:{},refreshNotes:()=>{},
    presentArticle(reading:import('../src/article-reader').ArticleReading){
      Object.assign(this,{displayed:reading.article,target:reading.complete});
      presentations.push(reading);
    },
  });
  const tab={view:reader,setViewState:async()=>{connected=true;}};
  let connected=false;
  const sources:string[]=[];
  const secrets:string[]=[];
  plugin.app.vault={getFileByPath:(name:string)=>name===path?doc.file:name===noteFile.path?noteFile:null};
  plugin.app.secretStorage.getSecret=(key:string)=>{secrets.push(key);return 'test';};
  plugin.storage.read=async(name:string)=>{
    sources.push(name);
    if (name===noteFile.path) return 'Private reading notes';
    assert.equal(name,path);
    return doc.source;
  };
  plugin.readingNotes={
    isNote:(name:string)=>name===noteFile.path,sourceFor:(name:string)=>name===noteFile.path?path:undefined,
    toggle:async (...args:unknown[])=>noteCalls.push(args),
  };
  Object.assign(workspace,{
    activeLeaf:original,
    getMostRecentLeaf:()=>workspace.activeLeaf,
    getActiveFile:()=>workspace.activeLeaf===original?doc.file:noteFile,
    getLeavesOfType:(type:string)=>type==='markdown'?[original,note]:type==='note-digest-reader'&&connected?[tab]:[],
    getLeaf:()=>{assert.ok(!connected,'the same whole-article tab must be reused');return tab;},
    setActiveLeaf:(item:unknown)=>{workspace.activeLeaf=item;},
    revealLeaf:async(item:unknown)=>{workspace.activeLeaf=item;},
  });
  return {...base,workspace,presentations,reader,original,tab,note,noteFile,noteCalls,sources,secrets};
}

test('Digest and the study toolbar keep the reader source local, even with a companion editor and after a save',async t=>{
  const {plugin,reader,workspace,tab,doc,lookups,reads,notices,sources,secrets,presentations}=readingSession();
  await plugin.openCurrentReader();
  const {window}=new JSDOM('<main><p class="note-digest-reader-original">Read this.</p></main>');
  const {document}=window;
  Object.defineProperty(globalThis,'window',{configurable:true,value:window});
  t.after(()=>{Reflect.deleteProperty(globalThis,'window');window.close();});
  const paragraph=document.querySelector('p')!;
  reader.scroll=document.querySelector('main');
  reader.originals=new WeakMap([[paragraph,presentations[0].rows[1]]]);
  workspace.iterateAllLeaves=(callback:Function)=>callback({...tab,getRoot:()=>({})});
  workspace.getActiveViewOfType=()=>null;
  plugin.app.vault.read=async(file:unknown)=>{assert.equal(file,doc.file);return doc.source;};
  const rendered:any[][]=[];
  plugin.openPanel=async()=>({clearResultHistory:()=>{},render:(...items:any[])=>rendered.push(items)});
  const range=document.createRange();
  range.setStart(paragraph.firstChild!,0);
  range.setEnd(paragraph.firstChild!,9);
  window.getSelection()!.addRange(range);
  await plugin.capture();
  const [lookup,translation]=rendered.at(-1)!;
  assert.equal(lookup.path,path);
  assert.equal(lookup.start,source.indexOf('Read this'));
  assert.equal(translation.translation,'读这段');
  assert.equal(lookup.fromReader,true);
  window.getSelection()!.removeAllRanges();
  doc.source+='\n\n'+LEARNING_HEADING+LEARNING_BOUNDARY+'Sensitive card';
  await plugin.runSelectionAction('explain',lookup);
  const [rechecked,result]=rendered.at(-1)!;
  assert.equal(rechecked.source,doc.source);
  assert.equal(result.usage,'祈使句');
  const input={selected:'Read this',context:'Read this.',selectionOffset:0};
  assert.deepEqual(lookups,[input,{...input,selectedContext:{before:'',after:'.'}}]);
  assert.ok(sources.every(item=>item===path));
  assert.deepEqual([reads,notices,doc.writes],[[],[],0]);
  const count=secrets.length;
  doc.source+=' more cards';
  doc.source=doc.source.replace('Then this','Edited text');
  await plugin.run(lookup,'translate',true);
  assert.match(rendered.at(-1)![2],/原文已修改/);
  assert.equal(lookups.length,2);
  assert.equal(secrets.length,count);
});

test('open an untranslated article locally, then translate directly in place without a pre-read, note or file write',async()=>{
  const {plugin,reader,requests,reads,doc,notices,presentations,workspace,tab,noteCalls,secrets,sources}=readingSession();
  await plugin.openCurrentReader();
  assert.deepEqual(notices,[]);
  assert.equal(workspace.activeLeaf,tab);
  assert.deepEqual(presentations[0].rows.map(r=>r.source),['First','Read this.','Second','Then this.']);
  assert.ok(presentations[0].rows.every(r=>!r.translation));
  await plugin.runReaderAction(reader,'profile');
  assert.match(notices.pop()!,/本机还没有/);
  assert.deepEqual([reads,requests,noteCalls,secrets],[[],[],[],[]]);
  await plugin.runReaderAction(reader,'translate');
  assert.equal(reads.length,0);
  assert.deepEqual(requests,[['First','Read this.'],['Second','Then this.']]);
  assert.ok(presentations.at(-1)!.complete);
  assert.equal(workspace.activeLeaf,tab);
  await plugin.openCurrentReader();
  assert.equal(presentations.length,3);
  assert.ok(presentations.at(-1)!.rows.every(row=>row.translation));
  assert.equal(requests.length,2);
  assert.equal(doc.writes,0);
  assert.ok(sources.every(name=>name===path));
  assert.deepEqual(notices,[]);
});

test('digest, cached profile and a single translated section belong to the reader even when the right note takes focus',async()=>{
  const {plugin,reader,workspace,note,tab,doc,requests,reads,guides,presentations,notices,noteCalls,sources}=readingSession();
  await plugin.openCurrentReader();
  await plugin.runReaderAction(reader,'notes','新建阅读笔记');
  assert.deepEqual(noteCalls,[[path,tab,'新建阅读笔记']]);
  assert.equal(reads.length,0);
  doc.onRequest=()=>{workspace.activeLeaf=note;plugin.stopIfSourceChanged();};
  await plugin.runReaderAction(reader,'digest');
  assert.equal(reads.length,1);
  assert.equal(requests.length,0);
  assert.equal(guides.at(-1)!.article?.overview,'文章概览');
  assert.equal(plugin.currentSourceFile(),doc.file);
  await plugin.runReaderAction(reader,'profile');
  assert.equal(guides.at(-1)!.expanded,true);
  await plugin.translateSection(guides.at(-1)!.article,1,0);
  assert.deepEqual(requests,[['Second','Then this.']]);
  assert.deepEqual(presentations.at(-1)!.rows.map(r=>!!r.translation),[false,false,true,true]);
  assert.equal(presentations.at(-1)!.complete,undefined);
  assert.equal(reads.length,1);
  assert.ok(sources.every(name=>name===path));
  assert.deepEqual(notices,[]);
  assert.equal(doc.writes,0);
});

test('a changed article, closed page or personal note cannot silently become the source of a reader action',async()=>{
  const {plugin,reader,workspace,note,noteCalls,doc,presentations,requests,reads,notices,secrets}=readingSession();
  await plugin.openCurrentReader();
  doc.source+=' A new argument.';
  for(const action of ['digest','translate','notes']) await plugin.runReaderAction(reader,action);
  assert.match(notices.at(-1)!,/修改/);
  doc.source=source;
  workspace.getLeavesOfType=()=>[];
  await plugin.runReaderAction(reader,'translate');
  workspace.activeLeaf=note;
  await plugin.translateCurrentArticle();
  await plugin.summarizeCurrentArticle();
  assert.equal(plugin.currentSourceFile(),null);
  assert.deepEqual([requests,reads,noteCalls,secrets],[[],[],[],[]]);
  assert.equal(presentations.length,1);
  assert.equal(doc.writes,0);
});

test('a reading note marker still blocks article requests after the association index is lost',async()=>{
  const {plugin,doc,secrets,requests,reads,notices,presentations,guides}=readingSession();
  doc.source='<!-- note-digest:reading-note:v1 invalid -->\n\nMy own thoughts.';
  await plugin.openCurrentReader();
  await plugin.summarizeCurrentArticle();
  await plugin.translateCurrentArticle();
  assert.deepEqual([requests,reads,secrets,presentations],[[],[],[],[]]);
  assert.equal(notices.length,2);
  assert.match(guides.at(-1)?.status ?? '',/阅读笔记/);
  assert.ok(notices.every(text=>text.includes('阅读笔记')));
  assert.equal(doc.writes,0);
});

test('choosing a later volume from the reader fills its own rows without changing the full reading scope',async()=>{
  const {plugin,reader,doc,reads,requests,presentations,notices,tab,workspace}=readingSession();
  doc.source=Array.from({length:6},(_,i)=>'# Chapter '+i+'\n\n'+('word '.repeat(920).trim())).join('\n\n');
  const panel=await plugin.openPanel();
  let choice:import('../src/article-translation').TranslationPlan|undefined;
  panel.renderTranslationPlan=(plan:import('../src/article-translation').TranslationPlan)=>{choice=plan;};
  plugin.openPanel=async()=>panel;
  await plugin.openCurrentReader();
  await plugin.runReaderAction(reader,'translate');
  assert.equal(choice?.volumes.length,2);
  assert.deepEqual([requests,reads],[[],[]]);
  await plugin.translateVolume(choice,1);
  const partial=presentations.at(-1)!;
  assert.equal(partial.complete,undefined);
  assert.equal(partial.rows[0].translation,'');
  assert.ok(partial.rows.at(-1)!.translation);
  assert.ok(reader.wholeArticle);
  await plugin.translateVolume(choice,0);
  assert.ok(Array.isArray(presentations.at(-1)!.complete));
  assert.ok(presentations.at(-1)!.rows.every(row=>row.translation));
  assert.equal(workspace.activeLeaf,tab);
  assert.equal(doc.writes,0);
  assert.equal(reads.length,0);
  assert.deepEqual(notices,[]);
});

test('switching away to a different article during translation stops later batches and never redirects notes',async()=>{
  const {plugin,reader,workspace,doc,requests,noteCalls,MarkdownView,presentations}=readingSession();
  await plugin.openCurrentReader();
  doc.onRequest=()=>{
    workspace.activeLeaf={view:Object.assign(new MarkdownView(),{file:{path:'Other.md',extension:'md'}})};
    plugin.stopIfSourceChanged();
  };
  await plugin.runReaderAction(reader,'translate');
  assert.equal(requests.length,1);
  assert.equal(presentations.at(-1)?.complete,undefined);
  await plugin.toggleReadingNotes(path,'新建阅读笔记');
  assert.deepEqual(noteCalls,[]);
  assert.equal(doc.writes,0);
});

test('returning to a reader with a newly inserted overview still permits looking up local material',async()=>{
  const {plugin,reader,reads,guides,notices,doc}=readingSession();
  await plugin.openCurrentReader();
  await plugin.runReaderAction(reader,'digest');
  await plugin.saveOverview(guides.at(-1)!.article,'terms');
  assert.notEqual(reader.article.source,doc.source);
  await plugin.runReaderAction(reader,'profile');
  assert.equal(guides.at(-1)!.expanded,true);
  assert.equal(guides.at(-1)!.article?.source,doc.source);
  assert.equal(reads.length,1);
  assert.equal(doc.writes,1);
  assert.deepEqual(notices,[]);
});
