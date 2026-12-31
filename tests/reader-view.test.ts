import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {articleTranslationParagraphs, overviewInsertion, planArticleSummary, readerSourceShift, rebaseAfterOverview} from '../src/article-summary';
import {planArticleTranslation, selectTranslationVolume} from '../src/article-translation';
import {canCollectSelection, normalizeWordLookup, snapshot} from '../src/core';
import {currentReaderLookup} from '../src/article-reader';
import {CollectionStore, loadCollection} from '../src/collection';
import {articleBody} from '../src/anchors';

const bundled = await build({entryPoints:['src/translation-reader.ts'],bundle:true,write:false,format:'cjs',
  external:['obsidian'],platform:'node'});

async function setup() {
  const {window} = new JSDOM('<body></body>');
  const {document} = window;
  const prototype = window.HTMLElement.prototype as any;
  prototype.empty = function(){this.replaceChildren();};
  prototype.addClass = function(name:string){this.classList.add(name);};
  prototype.createEl = function(tag:string,options:any={}) {
    const el=document.createElement(tag);
    if (options.text !== undefined) el.textContent=options.text;
    if (options.cls) el.className=options.cls;
    for (const [key,value] of Object.entries(options.attr??{})) el.setAttribute(key,String(value));
    this.append(el);
    return el;
  };
  prototype.createDiv=function(options:any){return this.createEl('div',options);};
  class ItemView {
    contentEl = document.createElement('div');
    constructor(){document.body.append(this.contentEl);}
  }
  const module={exports:{} as any};
  new Function('require','module','exports',bundled.outputFiles[0].text)(()=>({ItemView}),module,module.exports);
  const calls:unknown[][]=[];
  const plugin={
    label:'新建阅读笔记',
    readingNoteLabel(){return this.label;},
    async runReaderAction(view:unknown,...args:unknown[]) {
      assert.equal(view,reader);
      calls.push(args);
      if (args[0]==='notes') this.label='收起阅读笔记';
    },
    openReaderSource:(...args:unknown[])=>calls.push(['back',...args]),
    copyTranslation:(target:unknown)=>calls.push(['copy',target]),
    exportTranslation:(target:unknown)=>calls.push(['export',target]),
  };
  const reader=new module.exports.TranslationReader({},plugin);
  await reader.onOpen();
  const root=reader.contentEl as HTMLElement;
  const button=(text:string)=>Array.from(root.querySelectorAll('button')).find(b=>b.textContent===text)!;
  const article=planArticleSummary('Essay.md','A moment to think.\n\nA moment to think.\n\nNext.');
  const rows=articleTranslationParagraphs(article,article.parts[0]).map(row=>({...row,translation:''}));
  const partial=rows.map((row,i)=>({...row,translation:i===1?'想一想。':''}));
  const translated=rows.map((row,i)=>({...row,translation:'译文 '+i}));
  const complete=selectTranslationVolume(planArticleTranslation(article));
  complete.translations=[translated];
  return {reader,article,rows,partial,translated,complete,root,document,calls,plugin,button,window};
}

test('an untranslated article opens offline, retains English learning and binds every explicit action to this reader',async()=>{
  const {reader,article,rows,root,document,calls,plugin,button,window}=await setup();
  reader.presentArticle({article,rows});
  assert.equal(reader.article,article);
  assert.ok(reader.wholeArticle);
  assert.equal(root.dataset.mode,'original');
  assert.equal(root.querySelectorAll('.note-digest-reader-original').length,3);
  assert.equal(root.querySelectorAll('.note-digest-reader-translation,.note-digest-reader-missing').length,0);
  assert.ok(!button('复制译文')&&!button('导出纯译文'));
  assert.deepEqual(calls,[]);
  const range=document.createRange();
  range.selectNodeContents(root.querySelector('.note-digest-reader-original')!);
  range.setStart(range.startContainer.firstChild!,2);
  range.setEnd(range.startContainer,8);
  const selection=document.getSelection()!;
  selection.addRange(range);
  assert.deepEqual(reader.selectedEnglish(selection,true),{text:'moment',context:'A moment to think.',contextOffset:2,
    path:article.path,source:article.source,start:2,end:8,fromReader:true});
  button('翻译全文').click();
  button('文章资料').click();
  button('Digest 全文').click();
  await button('新建阅读笔记').onclick!(new window.MouseEvent('click') as any);
  assert.ok(button('收起阅读笔记'));
  plugin.label='打开阅读笔记';
  reader.refreshNotes();
  assert.ok(button('打开阅读笔记'));
  button('回到原文').click();
  assert.deepEqual(calls,[['translate'],['profile'],['digest'],['notes','新建阅读笔记'],['back',article,0]]);
  reader.sourceChanged(article.path);
  const status=root.querySelector('.note-digest-reader-status')!;
  assert.match(status.textContent!,/原文有变化/);
  reader.sourceChanged(article.path,async()=>article.source);
  await Promise.resolve();
  assert.equal(status.textContent,'');
  await reader.onClose();
  reader.refreshNotes();
  assert.equal(reader.article,undefined);
  assert.equal(reader.wholeArticle,false);
});

test('repeated reader selections collect at the chosen occurrence and survive a saved tail and overview',async()=>{
  const {reader,article,partial,root,document,button}=await setup();
  const {path,source}=article;
  const files=new Map([[path,source]]);
  const store=new CollectionStore(loadCollection(null),{
    read:async key=>files.get(key) ?? null,
    update:async (key,change)=>{files.set(key,change(files.get(key) ?? null));},
    persist:async()=>{},
  });
  reader.presentArticle({article,rows:partial});
  const pick=(index:number,start:number,end:number)=>{
    const node=root.querySelectorAll('.note-digest-reader-original')[index].firstChild!;
    const range=document.createRange();
    range.setStart(node,start); range.setEnd(node,end);
    const selected=document.getSelection()!;
    selected.removeAllRanges(); selected.addRange(range);
    return reader.selectedEnglish(selected,true);
  };
  const second=pick(1,2,8);
  assert.equal(second.start,source.lastIndexOf('moment'));
  assert.equal(second.context,'A moment to think.');
  const saved=await store.save(second,{translation:'片刻'},'quote','both');
  assert.equal(saved.record.anchor.location?.start,second.start);
  assert.equal(saved.targets.length,2);
  assert.ok(saved.targets.every(r=>r.ok));
  assert.ok(files.has(path)&&files.size===2);
  const appended=files.get(path)!;
  assert.equal(articleBody(appended),source);
  assert.equal(readerSourceShift(article,appended),0);
  reader.sourceChanged(path,async()=>appended);
  await Promise.resolve();
  assert.equal(root.querySelector('.note-digest-reader-status')!.textContent,'');
  button('上下对照').click();
  const first=currentReaderLookup(normalizeWordLookup(pick(0,3,7)),appended);
  assert.equal(first.text,'moment');
  assert.equal(first.start,2);
  assert.equal(first.originalSelection?.start,3);
  assert.equal(first.source,appended);
  assert.ok(canCollectSelection(first));
  const next=await store.save(first,{translation:'片刻'},'quote','source');
  assert.equal(next.targets.length,1);
  assert.ok(next.targets[0].ok);
  assert.notEqual(next.record.id,saved.record.id);
  const latest=files.get(path)!;
  const receipt=overviewInsertion(latest,{...planArticleSummary(path,latest),overview:'概览'})!;
  const shifted=currentReaderLookup(first,receipt.after);
  assert.equal(shifted.start,receipt.length+2);
  assert.equal(shifted.originalSelection?.start,receipt.length+3);
  assert.equal(readerSourceShift(article,receipt.after),receipt.length);
  assert.equal(shifted.context,first.context);
  for (const changed of [null,latest.replace('Next.','Different.'),latest.replace('note-digest:learning','broken')]) {
    assert.equal(readerSourceShift(article,changed),undefined);
    assert.throws(()=>currentReaderLookup(second,changed),/修改或移动/);
  }
  files.set(path,latest.replace('Next.','Different.'));
  await assert.rejects(store.save(first,{translation:'片刻'},'quote','both'),/修改或移动/);
});

test('reader maps a word past hidden notes, repeated labels and the context limit, without leaking them',async()=>{
  const {reader,root,document}=await setup();
  const secret='%%Private annotation%%';
  const source='Other paragraph.\n\n'+'prefix '.repeat(200)+'word'+secret+' [word](https://test.invalid/word) **word**.';
  const pos=source.indexOf(secret);
  const article=planArticleSummary('Original.md',source,[{start:pos,end:pos+secret.length}]);
  const rows=article.parts.flatMap(part=>articleTranslationParagraphs(article,part)).map(row=>({...row,translation:'译文'}));
  reader.presentArticle({article,rows});
  const node=Array.from(root.querySelectorAll('.note-digest-reader-original')).at(-1)!.firstChild!;
  const text=node.textContent!;
  const pick=(start:number,end:number)=>{
    const range=document.createRange();
    range.setStart(node,start); range.setEnd(node,end);
    const selected=document.getSelection()!;
    selected.removeAllRanges(); selected.addRange(range);
    return reader.selectedEnglish(selected,true);
  };
  const at=text.lastIndexOf('word');
  const selection=pick(at,at+4);
  assert.equal(selection.start,source.lastIndexOf('word'));
  assert.equal(selection.contextOffset,1200);
  assert.ok(!/Other paragraph|annotation|invalid|译文/.test(selection.context));
  const crosses=pick(at-5,at+4);
  assert.equal(crosses.text,'word word');
  assert.equal(crosses.readOnly,true);
  assert.equal(crosses.path,article.path);
  assert.ok(!canCollectSelection(crosses));
  assert.equal(pick(0,500).sidebar,true);
});

test('partial coverage marks gaps in Chinese, hides them in English and never exports until complete',async()=>{
  const {reader,article,rows,partial,translated,complete,root,button,calls}=await setup();
  reader.presentArticle({article,rows});
  reader.presentArticle({article,rows:partial});
  assert.equal(root.dataset.mode,'columns');
  assert.match(root.querySelector('.note-digest-reader-meta')!.textContent!,/已译 1\/3 段/);
  assert.equal(root.querySelectorAll('.note-digest-reader-missing').length,2);
  button('仅看译文').click();
  assert.equal(root.querySelectorAll('.note-digest-reader-original:not([hidden])').length,0);
  assert.match(root.querySelector('.note-digest-reader-missing')!.textContent!,/第 1 段未译/);
  button('仅看原文').click();
  assert.equal(root.querySelectorAll('.note-digest-reader-original:not([hidden])').length,3);
  assert.equal(root.querySelectorAll('.note-digest-reader-translation:not([hidden]),.note-digest-reader-missing:not([hidden])').length,0);
  button('上下对照').click();
  reader.presentArticle({article,rows:partial,complete});
  assert.ok(!button('复制译文')&&!button('导出纯译文'));
  reader.presentArticle({article,rows:translated,complete});
  assert.equal(root.dataset.mode,'stacked');
  assert.deepEqual(calls,[]);
  button('复制译文').click();
  button('导出纯译文').click();
  assert.deepEqual(calls,[['copy',complete],['export',complete]]);
});

test('the reader distinguishes articles, whole-article merges, individual volumes and user selections',async()=>{
  const {reader,article,rows,translated,complete,button,root}=await setup();
  const single={...complete,article:{...article,batch:{index:1,total:2}}};
  reader.presentArticle({article,rows});
  assert.ok(reader.accepts(complete));
  assert.ok(!reader.accepts({...complete,article:{...article,path:'Another.md'}}));
  assert.ok(!reader.accepts(single));
  reader.present(single,translated);
  assert.equal(reader.wholeArticle,false);
  assert.match(root.querySelector('.note-digest-reader-meta')!.textContent!,/第 2 \/ 2 篇/);
  assert.ok(button('翻译全文') && button('新建阅读笔记') && button('导出本篇译文'));
  reader.present([single],translated);
  assert.ok(reader.wholeArticle && button('导出纯译文'));
  const selection=snapshot(article.path,article.source,'Next.');
  reader.present({...complete,article:{...article,selection}},translated);
  assert.ok(!reader.wholeArticle);
  for (const label of ['Digest 全文','翻译全文','文章资料','新建阅读笔记']) assert.ok(!button(label));
  assert.ok(!reader.accepts(complete));
});

test('explicit translation restores comparison on a narrow screen and detached controls cannot target a new article',async()=>{
  const {reader,article,partial,translated,complete,button,calls,root}=await setup();
  Object.defineProperty(root,'clientWidth',{value:480});
  reader.presentArticle({article,rows:partial});
  const notes=button('新建阅读笔记');
  button('仅看原文').click();
  button('翻译全文').click();
  reader.presentArticle({article,rows:translated,complete});
  assert.equal(root.dataset.mode,'stacked');
  reader.presentArticle({article:{...article,path:'Next.md'},rows:partial});
  notes.click();
  assert.deepEqual(calls,[['translate']]);
});

test('refresh after a generated header keeps the second repeated paragraph as the visible anchor',async()=>{
  const {reader,article,rows,partial,root,window}=await setup();
  reader.presentArticle({article,rows});
  const scroll=root.querySelector<HTMLElement>('.note-digest-reader-scroll')!;
  const pairs=scroll.querySelectorAll<HTMLElement>('.note-digest-reader-pair');
  scroll.scrollTop=300;
  scroll.getBoundingClientRect=()=>({top:50} as DOMRect);
  pairs[0].getBoundingClientRect=()=>({top:-100,bottom:20} as DOMRect);
  pairs[1].getBoundingClientRect=()=>({top:20,bottom:120} as DOMRect);
  const receipt=overviewInsertion(article.source,{...article,overview:'概览'})!;
  const fresh=rebaseAfterOverview(article,receipt);
  window.HTMLElement.prototype.getBoundingClientRect=function(){
    if (this.classList.contains('note-digest-reader-scroll')) return {top:30} as DOMRect;
    return {top:200*Number(this.dataset.index),height:180} as DOMRect;
  };
  reader.presentArticle({article:fresh,rows:partial.map(row=>({...row,start:row.start+receipt.length,end:row.end+receipt.length}))});
  assert.equal(root.querySelector<HTMLElement>('.note-digest-reader-scroll')!.scrollTop,200);
});
