import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {normalizeWordLookup,readingSnapshot,snapshot,translationInsertion,wordAnnotationRemoval,type DigestResult,type InsertionReceipt,type PdfSelection,type SelectionSnapshot} from '../src/core';
import {proseText} from '../src/markdown-source';
import {articleForReading,rememberArticleInline} from '../src/article-scope';
import {ResultCache} from '../src/result-cache';
import {translationExport} from '../src/translation-export';
import {articleTranslationParagraphs,overviewInsertion,planArticleSummary,rebaseAfterOverview,savedOverviewRange,sectionAt,selectDigestBatch} from '../src/article-summary';
import {planArticleTranslation,selectTranslationVolume} from '../src/article-translation';
import {TranslationLibrary} from '../src/translation-library';
import {changeArticleTranslation,changeSectionTranslation} from '../src/section-translation';
import type {PdfPageSource, PdfPageTranslation} from '../src/pdf-page';
const bundled=await build({entryPoints:['src/view.ts'],bundle:true,write:false,format:'cjs',external:['obsidian'],platform:'node'});
function setup() {
  const dom=new JSDOM('<body></body>');const document=dom.window.document;
  const prototype=dom.window.HTMLElement.prototype as any;
  prototype.empty=function(){this.replaceChildren();};
  prototype.addClass=function(cls:string){this.classList.add(cls);};
  prototype.createEl=function(tag:string,options:any={}){
    const el=document.createElement(tag);if(options.text!==undefined)el.textContent=options.text;
    if(options.cls)el.className=options.cls;if(options.value!==undefined)(el as any).value=options.value;
    for(const [key,value] of Object.entries(options.attr??{}))el.setAttribute(key,String(value));
    this.append(el);return el;
  };
  prototype.createDiv=function(options:any){return this.createEl('div',options);};
  const calls:any[]=[];
  const app={workspace:{getActiveFile:()=>null,openLinkText:async()=>{}},vault:{getAbstractFileByPath:()=>null}};
  class ItemView {contentEl=document.createElement('div');app=app;constructor(){document.body.append(this.contentEl);}}
  const module={exports:{} as any};
  new Function('require','module','exports',bundled.outputFiles[0].text)(()=>({ItemView}),module,module.exports);
  const plugin={currentSourceFile:()=>app.workspace.getActiveFile(),readingNoteLabel:(_path:string)=>'新建阅读笔记',
    openCurrentReader:async()=>calls.push(['openCurrentReader']),
    toggleReadingNotes:async(...args:any[])=>calls.push(['notes',...args]),
    translationLibrary:new TranslationLibrary(),collection:{recordsFor:()=>[],notePathFor:()=>undefined,matchingWords:async():Promise<any[]>=>[],updateExplanation:async(...args:any[])=>{calls.push(["update",...args]);return "已更新单词卡";}},run:async(...args:any[])=>calls.push(['run',...args]),collect:async(...args:any[])=>{calls.push(['collect',...args]);return {text:'已保存',duplicate:false};},removeNotes:async(...args:any[])=>{calls.push(['removeNotes',...args]);return '已删除';},insert:async(...args:any[])=>calls.push(['insert',...args]),
    openArticleProfile:()=>calls.push(['profile']),
    summarizeCurrentArticle:(...args:any[])=>calls.push(['summarize',...args]),
    summarizeSelection:(...args:any[])=>calls.push(['summarizeSelection',...args]),
    retryDigest:(...args:any[])=>calls.push(['retry',...args]),
    openDigestBatch:(...args:any[])=>calls.push(['openBatch',...args]),
    translateSection:(...args:any[])=>calls.push(['translateSection',...args]),
    returnToDigest:(...args:any[])=>calls.push(['return',...args]),
    restoreResultFromHistory:async (source?: Pick<SelectionSnapshot, 'path' | 'source'>): Promise<boolean | undefined> => {
      calls.push(['history',source]);
      return true;
    },
    saveOverview:async (article:any)=>{calls.push(['saveOverview',article]);return {article};},
    writeSectionTranslation:async (article:any,index:number,paragraphs:any,undo:boolean)=>{
      calls.push(['writeSectionTranslation',index,undo]);
      return changeSectionTranslation(article,sectionAt(article,index),paragraphs,undo);
    },
    runSelectionAction:(action:any,selection:any)=>calls.push(['run',selection,action]),stopArticleSummary:()=>calls.push(['stop']),revealArticlePart:(...args:any[])=>calls.push(['locate',...args])};
  return {view:new module.exports.DigestView({},plugin),document,calls,plugin};
}
const selected=snapshot('a.md','A compelling argument.','compelling');
const explained:DigestResult={translation:'有说服力的',pronunciation:'/kəmˈpelɪŋ/',meaning:'含义',usage:'用法',example:'例句',assessment:{status:'natural',explanation:'不应显示这句话',correction:null}};
test('PDF page results keep their original page label and offer single paragraph retry', async () => {
  const {view,document,calls,plugin}=setup();
  const source: PdfPageSource = {path:'Books/Reading.pdf', page:2, version:{mtime:1, size:4},
    paragraphs:['Start here.', 'Continue here.']};
  const state: PdfPageTranslation = {source, translations:['从这里开始。',null], failures:{1:'请求超时，请重试。'}};
  (plugin as any).retryPdfPage = async (...args:unknown[]) => calls.push(['retryPdfPage',...args]);
  (view.app.workspace as any).getActiveFile = () => ({path:'Books/Different.pdf', extension:'pdf'});
  view.renderPdfPage(source,state);
  assert.match(document.body.textContent!, /Reading\.pdf · 第 2 页/);
  assert.match(document.body.textContent!, /已翻译 1\/2 段 · 1 段失败/);
  const rows = [...document.querySelectorAll('.note-digest-paragraph')];
  assert.match(rows[0].textContent!, /Start here\.从这里开始。/);
  assert.match(rows[1].textContent!, /Continue here\.请求超时/);
  assert.equal((document.querySelector('.note-digest-translate-pdf-page') as HTMLButtonElement).hidden,false);
  const button = [...document.querySelectorAll('button')].find(button => button.textContent === '重试本段')!;
  await button.onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls.at(-1), ['retryPdfPage',state,1]);
});
test('PDF results open in the ordinary learning panel with page-specific independent collection', async () => {
  const {view,document,calls,plugin} = setup();
  const selection: PdfSelection = {path:'Books/Reading.pdf', pdf:{page:4, offset:10, mtime:10, size:50},
    text:'compelling', context:'A compelling story.', contextOffset:2};
  plugin.collection.recordsFor = (() => [{id:'pdf-card', kind:'word', anchor:{text:'compelling'}, result:explained,
    pdf:{page:4, offset:10}, unlocated:true, active:true, savedTo:['a.md']}]) as any;
  view.render(selection, explained, '', 'explain');
  const labels = [...document.querySelectorAll('button:not([hidden])')].map(button => button.textContent);
  assert.deepEqual(labels.slice(0, 2), ['翻译', '语境解释']);
  assert.ok(!labels.includes('Digest 全文'));
  assert.ok(!labels.includes('翻译全文'));
  assert.ok(!labels.includes('英语学习') && !labels.includes('文章阅读'));
  assert.ok(labels.includes('翻译本页'));
  view.updatePdfPageAction(false);
  const article = [...document.querySelectorAll<HTMLButtonElement>('button:not([hidden])')].find(button => button.textContent === '文章阅读')!;
  article.click();
  assert.ok([...document.querySelectorAll('button:not([hidden])')].some(button => button.textContent === '翻译全文'));
  assert.ok(labels.includes('取消收藏高亮'));
  assert.ok(labels.includes('返回 PDF 原文'));
  assert.ok(document.querySelector('[aria-label="返回 PDF 第 4 页的原文"]'));
  assert.match(document.body.textContent!, /Reading\.pdf · 第 4 页/);
  assert.equal(document.querySelector('[aria-label="收藏保存位置"]'), null);
  const save = document.querySelector('.note-digest-save .mod-cta') as HTMLButtonElement;
  await save.onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls[0], ['collect', selection, explained, 'word', 'note']);
  view.render(selection, {translation:'有说服力的'}, '', 'translate');
  assert.ok(![...document.querySelectorAll('button')].some(button => /添加|括号/.test(button.textContent!)));
});
test('cancelling a PDF mark is a separate action that retains the saved card', async () => {
  const {view,document,calls,plugin} = setup();
  const selection: PdfSelection = {path:'Books/Reading.pdf', pdf:{page:4, offset:10, mtime:10, size:50},
    text:'compelling', context:'A compelling story.', contextOffset:2};
  const record = {id:'pdf-card', kind:'word', anchor:{text:'compelling'}, result:explained,
    pdf:{page:4, offset:10}, unlocated:true, active:true, savedTo:['a.md']};
  plugin.collection.recordsFor = (() => [record]) as any;
  (plugin as any).removeHighlight = async (id: string) => { calls.push(['removeHighlight',id]); record.active = false; };
  view.render(selection, explained, '', 'explain');
  const cancel = () => [...document.querySelectorAll('button')].find(button => button.textContent === '取消收藏高亮')!;
  await cancel().onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls, [['removeHighlight','pdf-card']]);
  assert.equal(cancel().disabled, true);
  assert.match(document.querySelector('.note-digest-collection')!.textContent!, /已取消高亮，学习笔记保留/);
  assert.deepEqual(record.savedTo, ['a.md']);
});
test('both lookup modes describe the actual selection adjustment, separately from the explanation headword', () => {
  const {view,document,calls} = setup();
  const source = 'A drought ends. It rains steadily.';
  const adjustment = () => document.querySelector('.note-digest-selection-adjustment')?.textContent;
  const whitespace = normalizeWordLookup(snapshot('a.md', source, 'drought '));
  view.render(whitespace, undefined, '正在请求…', 'translate');
  assert.equal(adjustment(), '选区已调整：原选「drought 」，按「drought」查词。');
  view.render(whitespace, {translation:'干旱'}, '', 'translate');
  assert.equal(adjustment(), '选区已调整：原选「drought 」，按「drought」查词。');
  [...document.querySelectorAll('button')].find(button => button.textContent === '语境解释')!.click();
  assert.deepEqual(calls.at(-1), ['run', whitespace, 'explain']);

  const clipped = normalizeWordLookup(snapshot('a.md', source, 'rains st'));
  view.render(clipped, {...explained, headword:'rain'}, '', 'explain');
  assert.equal(adjustment(), '选区已调整：原选「rains st」，按「rains」查词。');
  assert.equal(document.querySelector('blockquote')?.textContent, source);
  assert.equal(document.querySelector('h3.note-digest-original')?.textContent, 'rain');
  view.render(snapshot('a.md', source, 'rains'), {...explained, headword:'rain'}, '', 'explain');
  assert.equal(adjustment(), undefined);
});
test('base headword leads explanation and collection while saving keeps the original selection', async () => {
  const {view,document,calls,plugin}=setup();
  const selection=snapshot('a.md','Interpreting Research Findings','Interpreting');
  const result={...explained,headword:'interpret',translation:'解读',pronunciation:'/ɪnˈtɜːprɪt/'};
  plugin.collection.recordsFor=(()=>[{id:'saved',kind:'word',anchor:{text:'Interpreting'},result,active:true,savedTo:['a.md']}]) as any;
  view.render(selection,result);
  assert.equal(document.querySelector('h3.note-digest-original')?.textContent,'interpret');
  assert.match(document.body.textContent!,/原文词形：Interpreting/);
  assert.equal(document.querySelector('blockquote')?.textContent,selection.context);
  assert.equal(document.querySelector('.note-digest-saved-row p')?.textContent,'interpret');
  const save=document.querySelector('.note-digest-save button') as HTMLButtonElement;
  await save.onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls[0],['collect',selection,result,'word','both']);
  view.render(selection,{...result,headword:null});
  assert.equal(document.querySelector('h3.note-digest-original')?.textContent,'Interpreting');
  assert.ok(!document.body.textContent!.includes('原文词形：'));
});
test('toolbar precedes original; insert buttons directly follow translation; save defaults to both',async()=>{
  const {view,document,calls}=setup();view.render(selected,{translation:'有说服力的'});
  const toolbar=document.querySelector('.note-digest-toolbar')!;const original=document.querySelector('.note-digest-original')!;
  assert.ok(toolbar.compareDocumentPosition(original)&4);
  assert.equal(document.querySelector('.note-digest-word-row')?.textContent,'有说服力的在选区后加括号');
  assert.match(document.body.textContent!,/音标暂不可用/);
  assert.doesNotMatch(document.body.textContent!,/添加到原文下方/);
  assert.equal(document.querySelector('.note-digest-save .note-digest-insert'),null);
  assert.equal((document.querySelector('[aria-label="收藏保存位置"]') as HTMLSelectElement).value,'both');
  const save=document.querySelector('.note-digest-save button') as HTMLButtonElement;assert.equal(save.textContent,'保存');
  await save.onclick!(new (domEvent(document))('click') as any);
  assert.equal(calls[0][3],'quote');assert.equal(calls[0][4],'both');
});
test('word translation toggles IPA and meaning independently and protects existing annotations', async () => {
  const source = '**今日主题：生态演替与自然恢复（Ecological Succession & Natural Recovery）**\n';
  const selection = snapshot('a.md', source, 'Natural ');
  const translation = {translation:'自然的（自然形成） [形容词] | 天生的', wordPronunciation:{uk:'/ˈnætʃ.ər.əl/', us:'/ˈnætʃ.ɚ.əl/'}};
  const annotations = {
    音标:String.raw`（英 /ˈnætʃ\.ər\.əl/ · 美 /ˈnætʃ\.ɚ\.əl/）`,
    含义:String.raw`（自然的（自然形成） \[形容词\] &#124; 天生的）`,
  };

  for (const [first, second] of [['音标','含义'], ['含义','音标']] as const) {
    const {view,document,calls,plugin} = setup();
    let written = source;
    Object.assign(plugin, {
      insert: async (selection: SelectionSnapshot, text: string) => {
        const receipt = translationInsertion(written, selection, text, 'inline');
        written = receipt.after;
        return receipt;
      },
      undoWordAnnotation: async (_selection: SelectionSnapshot, original: SelectionSnapshot, removed: InsertionReceipt,
        kept?: {text: string; receipt: InsertionReceipt}) => {
        const removal = wordAnnotationRemoval(written, original, removed, kept);
        written = removal.after;
        return removal;
      },
    });
    const addButton = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="在选区后加括号（${label}）"]`)!;
    const undoButton = (label: string) => [...document.querySelectorAll('button')].find(button => button.textContent === `撤销${label}`)!;
    const click = async (control: HTMLButtonElement) => {
      assert.equal(control.disabled, false);
      await control.onclick!(new (domEvent(document))('click') as any);
    };

    view.render(selection, translation);
    assert.equal(document.querySelector('.note-digest-word-translation h3')?.textContent, 'Natural');
    assert.deepEqual([...document.querySelectorAll('.note-digest-word-row p')].map(node=>node.textContent),
      ['英 /ˈnætʃ.ər.əl/ · 美 /ˈnætʃ.ɚ.əl/', translation.translation]);
    assert.equal(written, source);
    await click(addButton(first));
    assert.equal(written, source.replace('Natural ', 'Natural'+annotations[first]+' '));
    assert.equal(addButton(first), null);
    await click(addButton(second));
    assert.equal(written, source.replace('Natural ', 'Natural'+annotations[second]+annotations[first]+' '));
    const withBoth = written;

    [...document.querySelectorAll('button')].find(button=>button.textContent==='重新生成')!.click();
    const [, regenerated, mode, force] = calls.at(-1);
    assert.equal(regenerated.source, written);
    assert.equal(regenerated.text, 'Natural');
    assert.equal(regenerated.context, selection.context);
    assert.equal(mode, 'translate');
    assert.equal(force, true);

    await click(undoButton(first));
    assert.equal(written, source.replace('Natural ', 'Natural'+annotations[second]+' '));
    await click(addButton(first));
    assert.equal(written, source.replace('Natural ', 'Natural'+annotations[first]+annotations[second]+' '));
    await click(undoButton(first));
    assert.equal(written, source.replace('Natural ', 'Natural'+annotations[second]+' '));
    await click(undoButton(second));
    assert.equal(written, source);
    assert.equal(addButton(first).disabled, false);
    assert.equal(addButton(second).disabled, false);
    [...document.querySelectorAll('button')].find(button => button.textContent === '语境解释')!.click();
    assert.equal(calls.at(-1)[1].source, source);
    assert.equal(calls.at(-1)[1].context, selection.context);

    const paragraph = proseText(withBoth);
    const reopened = readingSnapshot('a.md', withBoth, 'Natural', {
      section:{lineStart:0,lineEnd:0,text:withBoth},
      paragraph, offset:paragraph.indexOf('Natural'), tag:'p',
    });
    assert.equal(reopened.start, withBoth.indexOf('Natural'));
    view.render(reopened, translation);
    assert.match(addButton(first).title, /已包含/);
    assert.match(addButton(second).title, /已包含/);
    assert.equal(undoButton(first), undefined);
    assert.equal(undoButton(second), undefined);
  }
});

test('shared UK and US IPA is shown once, and phrase translation keeps the existing controls', () => {
  const {view,document} = setup();
  view.render(selected, {translation:'有说服力的', wordPronunciation:{uk:'/kəmˈpelɪŋ/', us:'/kəmˈpelɪŋ/'}});
  assert.equal(document.querySelector('.note-digest-word-row p')?.textContent, '/kəmˈpelɪŋ/');
  assert.equal(document.querySelectorAll('.note-digest-word-row button').length, 2);

  const phrase = snapshot('a.md', 'A compelling argument.', 'compelling argument');
  view.render(phrase, {translation:'有说服力的论点'});
  assert.equal(document.querySelector('.note-digest-word-row'), null);
  assert.deepEqual([...document.querySelectorAll('.note-digest-insert button')].map(button=>button.textContent),
    ['添加到原文下方', '在选区后加括号']);
});
function domEvent(document:Document):typeof Event{return document.defaultView!.Event;}
test('explanation hides insertion and natural assessment but still saves a full word card',()=>{
  const {view,document}=setup();view.render(selected,explained);
  assert.equal(document.querySelector('.note-digest-insert'),null);assert.ok(!document.body.textContent!.includes('不应显示这句话'));
  assert.equal((document.querySelector('[aria-label="收藏分类"]') as HTMLSelectElement).value,'word');
  view.render(selected,{...explained,assessment:{status:'incorrect',explanation:'有语法问题',correction:'corrected expression'}});
  assert.ok(document.body.textContent!.includes('有语法问题'));assert.ok(document.body.textContent!.includes('corrected expression'));
});
test('expressions can be collected from translation or explanation and appear in their own group', async () => {
  const {view,document,calls,plugin}=setup();
  const selection = snapshot('a.md', 'She took a deep breath.', 'took a deep breath');
  const translation = {translation:'深吸了一口气'};
  const explanation = {...explained,...translation,headword:'take a deep breath'};
  const category = () => document.querySelector<HTMLSelectElement>('[aria-label="收藏分类"]')!;
  const save = () => document.querySelector<HTMLButtonElement>('.note-digest-save button')!.onclick!(new (domEvent(document))('click') as any);

  view.render(selection,translation);
  assert.deepEqual([...category().options].map(option => option.value), ['expression','quote']);
  assert.equal(category().value, 'quote');
  category().value = 'expression';
  plugin.collection.recordsFor=(() => [{id:'saved',kind:'expression',anchor:{text:selection.text},result:translation,
    active:true,savedTo:[selection.path]}]) as any;
  await save();
  assert.deepEqual(calls.at(-1), ['collect',selection,translation,'expression','both']);
  assert.equal(document.querySelector('.note-digest-collection h4')?.textContent,'表达');
  assert.equal(document.querySelector('.note-digest-saved-row p')?.textContent,selection.text);

  view.render(selection,explanation);
  assert.deepEqual([...category().options].map(option => option.value), ['word','expression','quote']);
  assert.equal(category().value,'expression');
  await save();
  assert.deepEqual(calls.at(-1), ['collect',selection,explanation,'expression','both']);
  view.render(selected,explained);
  category().value = 'expression';
  await save();
  assert.deepEqual(calls.at(-1), ['collect',selected,explained,'expression','both']);
});
test('the contextual expression can be collected under its pattern while retaining the verified source span', async () => {
  const {view,document,calls}=setup();
  const sentence = 'Years of drift took him from one temporary job to the next.';
  const source = 'He took a deep breath.\n\n' + sentence;
  const selection = snapshot('a.md', source, 'took', source.lastIndexOf('took'));
  const contextExpression = {
    title:'take someone from A to B', meaning:'使某人从 A 到 B', sourceText:'took him from one temporary job to the next',
  };
  view.render(selection, {...explained, headword:'take', contextExpression});
  const headings = Array.from(document.querySelectorAll('h3'), heading=>heading.textContent);
  assert.equal(headings[headings.indexOf('用法') + 1], '本句表达');
  const card = document.querySelector('.note-digest-context-expression')!;
  assert.equal(card.querySelector('strong')?.textContent, contextExpression.title);
  assert.equal(card.querySelector('blockquote')?.textContent, contextExpression.sourceText);
  assert.equal(calls.length, 0);
  const save = card.querySelector<HTMLButtonElement>('button')!;
  assert.equal(save.textContent, '收藏此表达');
  await save.onclick!(new (domEvent(document))('click') as any);
  const [, picked, result, kind, target] = calls[0];
  assert.equal(picked.start, selection.start);
  assert.equal(picked.end, picked.start + contextExpression.sourceText.length);
  assert.equal(picked.text, contextExpression.sourceText);
  assert.equal(picked.context, sentence);
  assert.equal(picked.contextOffset, sentence.indexOf('took'));
  assert.deepEqual(result, {headword:contextExpression.title,translation:contextExpression.meaning});
  assert.deepEqual([kind,target], ['expression','note']);
  assert.equal(card.querySelector('[role="status"]')?.textContent,'已保存');

  view.render(selection, {...explained, contextExpression:{...contextExpression,sourceText:'took a deep breath'}});
  assert.equal(document.querySelector('.note-digest-context-expression'), null);
});
test('other common usages appear after contextual explanation and are hidden for an empty list', () => {
  const {view,document} = setup();
  const selection = snapshot('a.md','They issued a statement.','issued');
  const explanation = {...explained,headword:'issue',translation:'发布',example:'issue a statement（发表声明）'};
  view.render(selection,{...explanation,commonUsages:[{partOfSpeech:'名词',meaning:'问题',example:'a serious issue（一个严重的问题）'}],
    wordFamily:[{word:'issuance',pronunciation:'/ˈɪʃuːəns/',partOfSpeech:'名词',meaning:'发行；发布'}]});
  const headings = Array.from(document.querySelectorAll('h3'), heading => heading.textContent);
  assert.ok(headings.indexOf('例句') < headings.indexOf('其他常见用法'));
  assert.equal(document.querySelector('ul li strong')?.textContent,'名词 · 问题');
  assert.match(document.querySelector('ul li')!.textContent!,/a serious issue/);
  assert.ok(headings.indexOf('其他常见用法') < headings.indexOf('同族词'));
  assert.match(document.body.textContent!,/issuance · \/ˈɪʃuːəns\/ · 名词 · 发行/);
  view.render(selection,{...explanation,commonUsages:[]});
  assert.doesNotMatch(document.body.textContent!,/其他常见用法/);
  assert.doesNotMatch(document.body.textContent!,/同族词/);
});

test('a Claudian excerpt keeps the selected part of an explanation with its original sentence', () => {
  const {view, document} = setup();
  view.render(selected, {...explained, meaning:'强调论据确实有说服力。'});
  const paragraph = Array.from(document.querySelectorAll('p')).find(el => el.textContent?.startsWith('强调'))!;
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 2);
  range.setEnd(paragraph.firstChild!, 6);
  const selection = document.getSelection()!;
  selection.addRange(range);
  const {region, excerpt, digest} = view.resultExcerpt(selection);
  assert.deepEqual(excerpt, {source:'A compelling argument.', text:'论据确实'});
  assert.equal(digest, undefined);

  const save = document.querySelector('.note-digest-save button')!;
  range.setEnd(save.firstChild!, 1);
  assert.equal(view.resultExcerpt(selection), undefined);
  view.render();
  assert.equal(region.isConnected, false);
});

test('Digest selections use the selected example and the exact occurrence, independently of the Claudian source', () => {
  const {view, document} = setup();
  const example = 'The pitch impressed her, so she revised her own pitch.\n她因此修改了自己的提案。';
  const commonExample = 'Her voice rose in pitch.（她的音调升高了。）';
  view.render(selected, {...explained, example, commonUsages:[{partOfSpeech:'名词',meaning:'音调',example:commonExample}]});
  const selection = document.getSelection()!;
  for (const [text, offset] of [[example, example.lastIndexOf('pitch')], [commonExample, commonExample.indexOf('pitch')]] as const) {
    const node = [...document.querySelectorAll('p, li > div')].find(el => el.textContent === text)!.firstChild!;
    selection.setBaseAndExtent(node, offset + 'pitch'.length, node, offset);
    const {digest, excerpt} = view.resultExcerpt(selection);
    assert.deepEqual(digest, {sidebar:true,text:'pitch',context:text,contextOffset:offset});
    assert.deepEqual(excerpt, {source:'A compelling argument.',text:'pitch'});
  }
});

test('nested Digest results return one page at a time and restore each reading position', async () => {
  const {view, document, calls} = setup();
  const pitch = {sidebar:true,text:'pitch',context:'Her voice rose in pitch.',contextOffset:18};
  const revise = {sidebar:true,text:'revise',context:'She will revise her pitch.',contextOffset:9};
  const exampleA = 'Her voice rose in pitch.';
  const exampleB = 'She will revise her pitch.';
  const example = (text: string) => [...document.querySelectorAll('p')].find(el => el.textContent === text)!;
  const back = () => document.querySelector<HTMLButtonElement>('.note-digest-back');
  const forward = () => document.querySelector<HTMLButtonElement>('.note-digest-forward');
  const event = new (domEvent(document))('click') as any;
  view.render(selected, {...explained,example:exampleA}, '', 'explain');
  view.contentEl.scrollTop = 145;
  assert.equal(view.rememberResult(example(exampleA)), true);
  assert.equal(view.rememberResult(example(exampleA)), true);
  view.render(pitch, {translation:'音调'}, '', 'translate');
  assert.equal(view.contentEl.scrollTop, 0);
  view.render(pitch, {...explained,example:exampleB}, '', 'explain');
  view.contentEl.scrollTop = 63;
  assert.equal(view.rememberResult(example(exampleB)), true);
  view.render(revise, undefined, '正在请求…', 'translate');

  await back()!.onclick!(event);
  assert.ok(example(exampleB));
  assert.equal(view.contentEl.scrollTop, 63);
  assert.equal(forward()?.disabled, true);
  assert.equal(document.querySelector('.note-digest-toolbar > [aria-pressed="true"]')?.textContent, '语境解释');
  await back()!.onclick!(event);
  assert.ok(example(exampleA));
  assert.equal(view.contentEl.scrollTop, 145);
  assert.equal(back()?.disabled, true);
  assert.equal(forward()?.disabled, false);
  assert.deepEqual(calls, [['history',undefined],['history',selected]]);
});

test('the arrow revisits completed results in order and a new lookup replaces the forward history', async () => {
  const {view, document} = setup();
  const exampleA = 'Her voice rose in pitch.';
  const exampleB = 'She will revise her pitch.';
  const example = (text: string) => [...document.querySelectorAll('p')].find(el => el.textContent === text)!;
  const back = () => document.querySelector<HTMLButtonElement>('.note-digest-back')!;
  const forward = () => document.querySelector<HTMLButtonElement>('.note-digest-forward')!;
  const event = new (domEvent(document))('click') as any;
  const word = (text: string) => ({sidebar:true,text,context:'',contextOffset:0});
  const heading = () => document.querySelector('h3.note-digest-original')?.textContent;
  view.render(selected, {...explained,example:exampleA}, '', 'explain');
  view.contentEl.scrollTop = 145;
  view.rememberResult(example(exampleA));
  view.render(word('pitch'), {...explained,example:exampleB}, '', 'explain');
  view.contentEl.scrollTop = 63;
  view.rememberResult(example(exampleB));
  view.render(word('revise'), {translation:'修改'}, '', 'translate');
  view.contentEl.scrollTop = 20;
  assert.equal(forward().disabled, true);

  await back().onclick!(event);
  await back().onclick!(event);
  assert.equal(back().disabled, true);
  assert.equal(back().nextElementSibling,forward());
  assert.equal(forward().textContent, '→');
  assert.equal(forward().getAttribute('aria-label'), '回到下一条');
  assert.ok(example(exampleA));
  assert.equal(view.contentEl.scrollTop, 145);

  await forward().onclick!(event);
  assert.ok(example(exampleB));
  assert.equal(document.querySelector('.note-digest-toolbar > [aria-pressed="true"]')?.textContent, '语境解释');
  assert.equal(view.contentEl.scrollTop, 63);
  await forward().onclick!(event);
  assert.equal(heading(), 'revise');
  assert.equal(view.contentEl.scrollTop, 20);
  assert.equal(forward().disabled, true);

  await back().onclick!(event);
  view.rememberResult(example(exampleB));
  view.render(word('will'), {translation:'将会'}, '', 'translate');
  assert.equal(forward().disabled, true);
  await back().onclick!(event);
  await forward().onclick!(event);
  assert.equal(heading(), 'will');
  view.clearResultHistory();
  assert.equal(document.querySelector('.note-digest-history'), null);
});

test('returns to a section translation and discards a history entry whose original file changed', async () => {
  const {view, document, plugin} = setup();
  const article = planArticleSummary('a.md', '# First\nOne.\n# Second\nTwo.');
  const paragraphs = [{source:'One.',translation:'一。',start:8,end:12}];
  const word = {sidebar:true,text:'One',context:'One.',contextOffset:0};
  const back = () => document.querySelector<HTMLButtonElement>('.note-digest-back');
  const event = new (domEvent(document))('click') as any;
  const openWord = () => {
    view.contentEl.scrollTop = 87;
    assert.equal(view.rememberResult(document.querySelector('.note-digest-paragraph')), true);
    view.render(word, {translation:'一'}, '', 'translate');
  };
  view.renderSectionTranslation(article, 0, 42, paragraphs);
  openWord();
  await back()!.onclick!(event);
  assert.equal(view.contentEl.scrollTop, 87);
  assert.ok([...document.querySelectorAll('button')].some(button => button.textContent === '返回摘要'));

  openWord();
  plugin.restoreResultFromHistory = async source => {
    assert.deepEqual(source, {path:article.path, source:article.source});
    return false;
  };
  await back()!.onclick!(event);
  assert.equal(document.querySelector('h3')?.textContent, 'One');
  assert.equal(back(), null);
});

test('Claudian excerpts pair a translation or section summary with its own source', () => {
  const {view, document} = setup();
  const excerptFrom = (node: Element) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return view.resultExcerpt(selection)?.excerpt;
  };
  const source = 'First.\n\nSecond.';
  view.render(snapshot('a.md', source, source), {translation:'第一。\n\n第二。', paragraphs:[
    {source:'First.', start:0, end:6, translation:'第一。'},
    {source:'Second.', start:8, end:15, translation:'第二。'},
  ]});
  assert.deepEqual(excerptFrom(document.querySelectorAll('.note-digest-paragraph .note-digest-result')[1]),
    {source:'Second.', text:'第二。'});

  const article = {
    ...planArticleSummary('Clippings/Essay.md', '# First\nOne.\n# Second\nTwo.'),
    overview:'全文概览正文',
    sections:[{title:'第一节', summary:'第一节摘要'}, {title:'第二节', summary:'第二节摘要'}],
  };
  view.renderArticleSummary(article.path, article);
  const results = document.querySelectorAll('.note-digest-result');
  assert.deepEqual(excerptFrom(results[0]), {title:'Essay', text:'全文概览正文'});
  assert.deepEqual(excerptFrom(results[2]), {title:'Essay · 第二节', source:'# Second\nTwo.', text:'第二节摘要'});
});

test('long selection stays blank until chosen action, then displays aligned bilingual paragraphs',()=>{
  const {view,document}=setup();const long=snapshot('a.md','First.\n\nSecond.','First.\n\nSecond.');
  view.render(long,undefined,'','idle');assert.ok(!document.body.textContent!.includes('First.'));assert.ok(document.body.textContent!.includes('Digest 选中段落'));assert.equal(document.querySelector('.note-digest-save'),null);
  view.render(long,{translation:'第一。\n\n第二。',paragraphs:[{source:'First.',start:0,end:6,translation:'第一。'},{source:'Second.',start:8,end:15,translation:'第二。'}]});
  const pairs=document.querySelectorAll('.note-digest-paragraph');assert.equal(pairs.length,2);assert.ok(pairs[0].textContent!.startsWith('First.第一。'));assert.ok(pairs[1].textContent!.startsWith('Second.第二。'));
  view.render(long,{translation:'',summary:'摘要内容'},'','summarize');assert.ok(document.body.textContent!.includes('摘要内容'));assert.equal(document.querySelector('.note-digest-save'),null);
});

test('full summary is reachable without selecting text and partial results offer stop, locate and resume', () => {
  const {view, document, calls} = setup();
  const button = (text: string) => [...document.querySelectorAll('button')].find(button => button.textContent === text)!;
  view.render();
  assert.equal(calls.length, 0);
  button('文章阅读').click();
  button('Digest 全文').click();
  const article = {...planArticleSummary('Clippings/Long Essay.md', '# First\nOne.\n# Second\nTwo.'), sections: [{title: '<img src=x>', summary: '第一节内容'}]};
  view.renderArticleSummary(article.path, article, '正在总结第 2/2 节…', true);
  assert.match(document.body.textContent!, /部分摘要 · 已完成 1\/2 节/);
  assert.ok(!document.querySelector('img, .note-digest-save'));
  assert.ok(!document.body.textContent!.includes('全文概览'));
  button('定位原文').click();
  button('停止摘要').click();
  button('继续摘要').click();
  assert.deepEqual(calls, [['summarize'], ['locate', article, article.parts[0]], ['stop'], ['retry', article]]);
});

test('switching reading tools preserves the live selection and the result without running an action', () => {
  const {view, document, calls} = setup();
  const visible = () => [...document.querySelectorAll<HTMLButtonElement>('.note-digest-toolbar button:not([hidden])')];
  const labels = () => visible().map(button => button.textContent);
  const tool = (label: string) => visible().find(button => button.textContent === label)!;
  const study = ['英语学习', '文章阅读', '翻译', '语境解释', 'Digest 选中段落'];
  const article = ['英语学习', '文章阅读', '阅读本文', 'Digest 全文', '翻译全文', '文章资料'];
  view.render();
  assert.deepEqual(labels(), study);
  assert.equal(tool('英语学习').getAttribute('aria-pressed'), 'true');
  const hiddenFull = [...document.querySelectorAll('button')].find(button => button.textContent === 'Digest 全文')!;
  hiddenFull.click();
  assert.deepEqual(calls, []);
  tool('文章阅读').click();
  assert.deepEqual(labels(), article);
  assert.match(document.querySelector('.note-digest-mode-hint')!.textContent!, /Digest 全文/);
  view.render(selected, explained);
  assert.deepEqual(labels(), study);
  assert.equal(tool('语境解释').getAttribute('aria-pressed'), 'true');
  const result = document.querySelector('blockquote')!;
  const selection = document.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(result);
  selection.addRange(range);
  const down = new document.defaultView!.MouseEvent('mousedown', {bubbles:true, cancelable:true});
  tool('文章阅读').dispatchEvent(down);
  assert.ok(down.defaultPrevented);
  tool('文章阅读').click();
  assert.deepEqual(labels(), article);
  assert.equal(tool('文章阅读').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('blockquote'), result);
  assert.equal(selection.toString(), selected.context);
  assert.deepEqual(calls, []);
  tool('Digest 全文').click();
  assert.deepEqual(calls.at(-1), ['summarize']);
  view.renderArticleSummary(selected.path, undefined, '正在读取正文…', true);
  assert.deepEqual(labels(), article);
  assert.equal(tool('Digest 全文').getAttribute('aria-pressed'), 'true');
  tool('英语学习').click();
  assert.deepEqual(labels(), study);
  assert.equal(document.querySelector('[role="status"]')?.textContent, '正在读取正文…');
  const lookupDown = new document.defaultView!.MouseEvent('mousedown', {bubbles:true, cancelable:true});
  tool('语境解释').dispatchEvent(lookupDown);
  assert.ok(lookupDown.defaultPrevented);
  tool('语境解释').click();
  assert.deepEqual(calls.at(-1), ['run', selected, 'explain']);
  tool('Digest 选中段落').click();
  assert.deepEqual(calls.at(-1), ['summarizeSelection', selected]);
  view.renderArticleSummary(selected.path, undefined, '正在读取选区…', true, selected);
  assert.deepEqual(labels(), study);
  assert.equal(tool('Digest 选中段落').getAttribute('aria-pressed'), 'true');
  view.renderArticleSummary('other.md', undefined, '正在读取正文…', true);
  tool('英语学习').click();
  tool('翻译').click();
  assert.deepEqual(calls.at(-1), ['run', undefined, 'translate']);
});

test('section actions open a separate bilingual page and return to the original summary position', async () => {
  const {view, document, calls} = setup();
  const source = '# First\nOne.\n# Second\nTwo.';
  const article = {...planArticleSummary('a.md', source), overview:'全文',
    sections:[{title:'第一节',summary:'一'}, {title:'第二节',summary:'二'}]};
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!;
  view.renderArticleSummary(article.path, article);
  view.contentEl.scrollTop = 142;
  button('翻译本节').click();
  assert.deepEqual(calls.at(-1), ['translateSection', article, 0, 142]);
  await button('添加到文首').onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls.at(-1), ['saveOverview', article]);
  view.renderSectionTranslation(article, 0, 142, [{source:'One.',translation:'一。',start:8,end:12}]);
  assert.equal(document.querySelector('.note-digest-paragraph')?.textContent, 'One.一。');
  button('重新生成').click();
  assert.deepEqual(calls.at(-1), ['translateSection', article, 0, 142, true]);
  button('返回摘要').click();
  assert.deepEqual(calls.at(-1), ['return', view, article, 142]);
});

test('bilingual page locates the section and switches between writing and one-click undo', async () => {
  const {view, document, calls} = setup();
  const article = planArticleSummary('a.md', '# Body\n\nFirst.\n\n**Notes**\n\nEndnote.');
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(control => control.textContent === text)!;
  view.renderArticleSummary(article.path, {...article, sections:[{title:'正文',summary:'正文摘要'}], overview:'全文概览'});
  const notes = document.querySelector('.note-digest-supplement')!;
  assert.match(notes.textContent!, /Notes定位原文翻译本节/);
  const index = article.parts.length;
  const paragraphs = [{source:'Notes',translation:'注释',start:15,end:24}, {source:'Endnote.',translation:'注释。',start:27,end:35}];
  view.renderSectionTranslation(article, index, 42, paragraphs);
  button('定位原文').click();
  assert.deepEqual(calls.at(-1), ['locate', article, article.supplements![0]]);
  assert.equal(document.querySelector('h3')?.textContent, 'Notes');
  const event = new (domEvent(document))('click') as any;
  await button('将本节译文加入原文').onclick!(event);
  assert.deepEqual(calls.at(-1), ['writeSectionTranslation', index, false]);
  assert.match(document.querySelector('[role="status"]')?.textContent ?? '', /已逐段加入本节译文/);
  await button('撤销加入译文').onclick!(event);
  assert.deepEqual(calls.at(-1), ['writeSectionTranslation', index, true]);
  assert.match(document.querySelector('[role="status"]')?.textContent ?? '', /已撤销本节译文/);
  assert.ok(button('将本节译文加入原文'));
});

test('oversized articles show a local plan and let the reader start and continue by batch', () => {
  const {view, document, calls} = setup();
  const source = Array.from({length:42}, (_, i) => `## Chapter ${i + 1}\n\nText.`).join('\n\n');
  const article = planArticleSummary('Book.md', source);
  const button = (label: string) => [...document.querySelectorAll('button')].find(el => el.textContent === label);
  view.renderArticleBatchPlan(article);
  assert.equal(calls.length, 0);
  assert.match(document.body.textContent!, /正文共 42 节，已按原文顺序分为 2 篇/);
  assert.match(document.querySelector('details')?.textContent ?? '', /Chapter 41 — Chapter 42/);
  button('从第 1 篇开始')!.click();
  assert.deepEqual(calls.at(-1), ['openBatch', article, 0]);
  const first = {...selectDigestBatch(article, 0), overview:'本篇摘要'};
  view.renderArticleSummary(article.path, first);
  assert.match(document.body.textContent!, /第 1 \/ 2 篇/);
  assert.equal(document.querySelector('h4')?.textContent, '本篇概览');
  button('下一篇')!.click();
  assert.deepEqual(calls.at(-1), ['openBatch', first, 1]);
  const next = selectDigestBatch(article, 1);
  view.renderArticleSummary(article.path, next, '已停止');
  button('重试摘要')!.click();
  assert.deepEqual(calls.at(-1), ['retry', next]);
  button('上一篇')!.click();
  assert.deepEqual(calls.at(-1), ['openBatch', next, 0]);
  assert.equal(button('下一篇'), undefined);
});


test('inactive retained card exposes independent delete button and invokes only explicit deletion',async()=>{
  const {view,document,calls,plugin}=setup();
  (plugin.collection as any).recordsFor=()=>[{id:'saved-word',kind:'word',anchor:{text:'compelling'},result:{translation:'有说服力的'},active:false,savedTo:['a.md']}];
  view.render(selected,{translation:'有说服力的'});
  const buttons=[...document.querySelectorAll('button')];
  const cancel=buttons.find(button=>button.textContent==='取消收藏高亮')!;
  const erase=buttons.find(button=>button.textContent==='取消高亮并删除笔记')!;
  assert.equal(cancel.disabled,true);assert.equal(erase.disabled,false);assert.equal(calls.length,0);
  await erase.onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls[0],['removeNotes','saved-word']);assert.ok(document.body.textContent!.includes('已删除'));
});

test('insert then explain uses updated source and original English context without another Digest',async()=>{
  const {view,document,calls,plugin}=setup();
  (plugin as any).insert=async(selection:any,translation:string,mode:any)=>translationInsertion(selection.source,selection,translation,mode);
  view.render(selected,{translation:'有说服力的'});
  const insert=[...document.querySelectorAll('button')].find(button=>button.textContent==='在选区后加括号')!;
  await insert.onclick!(new (domEvent(document))('click') as any);
  const explain=[...document.querySelectorAll('button')].find(button=>button.textContent==='语境解释')!;
  explain.click();
  assert.equal(calls[0][0],'run');assert.equal(calls[0][2],'explain');
  assert.equal(calls[0][1].source,'A compelling（有说服力的） argument.');
  assert.equal(calls[0][1].text,'compelling');assert.equal(calls[0][1].context,selected.context);
});
test('failed insertion leaves original selection usable and restores controls',async()=>{
  const {view,document,calls,plugin}=setup();(plugin as any).insert=async()=>undefined;
  view.render(selected,{translation:'有说服力的'});
  const insert=[...document.querySelectorAll('button')].find(button=>button.textContent==='在选区后加括号')!;
  await insert.onclick!(new (domEvent(document))('click') as any);
  const explain=[...document.querySelectorAll('button')].find(button=>button.textContent==='语境解释')!;
  assert.equal(explain.disabled,false);explain.click();assert.equal(calls[0][1].source,selected.source);
});
test('late insertion response cannot replace a newer selected word in the sidebar',async()=>{
  const {view,document,calls,plugin}=setup();let finish:(value:any)=>void=()=>{};
  (plugin as any).insert=()=>new Promise(resolve=>{finish=resolve;});
  view.render(selected,{translation:'有说服力的'});
  const insert=[...document.querySelectorAll('button')].find(button=>button.textContent==='在选区后加括号')!;
  const pending=insert.onclick!(new (domEvent(document))('click') as any);
  assert.equal([...document.querySelectorAll('button')].find(button=>button.textContent==='语境解释')!.disabled,true);
  const next=snapshot('b.md','A different idea.','idea');view.render(next,{translation:'想法'});
  finish(translationInsertion(selected.source,selected,'有说服力的','inline'));await pending;
  [...document.querySelectorAll('button')].find(button=>button.textContent==='语境解释')!.click();
  assert.equal(calls[0][1].path,'b.md');assert.equal(calls[0][1].text,'idea');
});


test('an unresolved reading selection retains contextual explanation and can save only to its learning note', async () => {
  const {view,document,calls} = setup();
  const selection = readingSnapshot('a.md', 'An unrelated example.', 'example', undefined, {text:'A visible example.',offset:10});
  view.render(selection, explained, '', 'explain');
  assert.equal(document.querySelector('blockquote')?.textContent, 'A visible example.');
  assert.equal(document.querySelector('.note-digest-insert'), null);
  const destinations = document.querySelector<HTMLSelectElement>('[aria-label="收藏保存位置"]')!;
  assert.deepEqual(Array.from(destinations.options, option => option.value), ['note']);
  const save = document.querySelector<HTMLButtonElement>('.note-digest-save button')!;
  assert.equal(calls.length, 0);
  await save.onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls[0], ['collect',selection,explained,'word','note']);
});

test('sidebar explanation reuses the captured context and saves only after clicking its notebook action', async () => {
  const {view, document, calls, plugin} = setup();
  plugin.collection.recordsFor = () => assert.fail('Sidebar selections have no article collection');
  Object.assign(plugin.collection, {
    saveSidebarWord: async (...args: any[]) => {
      calls.push(['saveSidebarWord', ...args]);
      return {text:'已收藏到单词笔记', duplicate:false, path:'Digest/单词学习/compelling.md'};
    },
  });
  const selection = {sidebar:true, text:'compelling', context:'A compelling argument.', contextOffset:2};
  view.render(selection, {translation:'有说服力的'});
  assert.match(document.body.textContent!, /侧栏 · 临时选区/);
  assert.equal(document.querySelector('.note-digest-insert, .note-digest-save'), null);
  const buttons = [...document.querySelectorAll('button')];
  assert.ok(buttons.every(button => button.textContent !== '总结全文'));
  buttons.find(button => button.textContent === '语境解释')!.click();
  assert.deepEqual(calls, [['run', selection, 'explain']]);
  view.render(selection, explained);
  assert.equal(document.querySelector('blockquote')?.textContent, selection.context);
  assert.equal(document.querySelector('.note-digest-insert, select'), null);
  assert.equal(calls.length, 1);
  const save = Array.from(document.querySelectorAll('.note-digest-save button')).find(button => button.textContent === '收藏到单词笔记') as HTMLButtonElement;
  await save.onclick!(new (domEvent(document))('click') as any);
  assert.deepEqual(calls[1], ['saveSidebarWord', selection, explained]);
  assert.match(document.querySelector('.note-digest-save [role="status"]')!.textContent!, /已收藏到单词笔记/);
  view.app.workspace.openLinkText = (path: string) => { calls.push(['open',path]); };
  [...document.querySelectorAll('button')].find(button => button.textContent === '打开单词笔记')!.click();
  assert.deepEqual(calls.at(-1), ['open','Digest/单词学习/compelling.md']);
});

test('duplicate saving shows one prominent message without paths', async () => {
  const {view,document,plugin}=setup();
  plugin.collect=async()=>({text:'本词已收藏',duplicate:true});
  view.render(selected,explained);
  const section=document.querySelector('.note-digest-save')!;
  const save=section.querySelector('button')!;
  await save.onclick!(new (domEvent(document))('click') as any);
  const message=section.querySelector('[role="status"]')!;
  assert.equal(message.textContent,'本词已收藏');
  assert.ok(message.classList.contains('note-digest-save-duplicate'));
  assert.equal(section.querySelector<HTMLButtonElement>('[aria-label="撤销本次保存"]')?.hidden, true);
});

test('translation and explanation show Undo next to the save status and retry the same save', async () => {
  for (const mode of ['translate', 'explain'] as const) {
    const {view,document,plugin,calls} = setup();
    const receipt = {recordId:'saved', id:'this-save'};
    plugin.collect = async (...args) => {
      calls.push(['collect', ...args]);
      return {text:'已保存', duplicate:false, undo:receipt};
    };
    let attempts = 0;
    Object.assign(plugin, {undoCollectionSave: async (undo: unknown) => {
      calls.push(['undo', undo]);
      return ++attempts === 1 ? {text:'撤销尚未完成，可重试。', complete:false} : {text:'已撤销本次保存。', complete:true};
    }});
    view.render(selected, explained, '', mode);
    const section = document.querySelector('.note-digest-save')!;
    const save = section.querySelector<HTMLButtonElement>('button')!;
    const undo = section.querySelector<HTMLButtonElement>('[aria-label="撤销本次保存"]')!;
    const destination = section.querySelector<HTMLSelectElement>('[aria-label="收藏保存位置"]')!;
    const message = section.querySelector('[role="status"]')!;
    assert.equal(undo.hidden, true);
    const event = new (domEvent(document))('click') as any;
    await save.onclick!(event);
    assert.equal(message.textContent, '已保存');
    assert.equal(undo.hidden, false);
    assert.equal(message.parentElement, undo.parentElement);
    destination.value = 'note';
    await undo.onclick!(event);
    assert.equal(undo.hidden, false);
    await undo.onclick!(event);
    assert.deepEqual(calls.slice(1), [['undo', receipt], ['undo', receipt]]);
    assert.equal(undo.hidden, true);
    assert.equal(message.textContent, '已撤销本次保存。');
  }
});


test('an explanation updates a matched card only when the update control is clicked', async () => {
  const {view,document,plugin,calls}=setup();
  plugin.collection.matchingWords=async()=>[{id:'old-card',anchor:{text:'compelling'},result:{translation:'旧译文'}}];
  view.render(selected,explained);
  await Promise.resolve();
  const buttons=[...document.querySelectorAll('button')];
  const save=buttons.find(button=>button.textContent==='保存')!;
  const update=buttons.find(button=>button.textContent==='用本次解释更新')!;
  const event=new (domEvent(document))('click') as any;
  await save.onclick!(event);
  assert.deepEqual(calls.map(call=>call[0]),['collect']);
  await update.onclick!(event);
  assert.deepEqual(calls.at(-1),['update',selected,'old-card',explained]);
  assert.equal(document.querySelector('.note-digest-save [role="status"]')?.textContent,'已更新单词卡');
});

test('fold actions control the current Markdown article and hide for PDFs', () => {
  const {view,document,calls,plugin} = setup();
  (plugin as any).setTranslationFolds = (expanded:boolean) => calls.push(expanded);
  view.render();
  const actions = document.querySelector<HTMLElement>('.note-digest-fold-actions')!;
  assert.equal(actions.hidden, true);
  [...document.querySelectorAll('button')].find(button => button.textContent === '文章阅读')!.click();
  assert.equal(actions.hidden, false);
  for (const button of actions.querySelectorAll('button')) button.click();
  assert.deepEqual(calls, [true,false]);
  view.updatePdfPageAction(true);
  assert.equal(actions.hidden,true);
  const visible = () => [...document.querySelectorAll('.note-digest-toolbar button:not([hidden])')].map(button => button.textContent);
  assert.deepEqual(visible(), ['翻译','语境解释','翻译本页']);
  view.updatePdfPageAction(false);
  assert.equal(actions.hidden,false);
  assert.ok(visible().includes('翻译全文') && !visible().includes('翻译本页'));
  assert.deepEqual(calls, [true,false]);
});

test('one-click article translation preserves visible text while rendering progress, stop and individual retry', () => {
  const {view,document,calls,plugin}=setup();
  const mock = plugin as any;
  mock.translateCurrentArticle = () => calls.push('article');
  mock.retryArticleTranslation = (...args:any[]) => calls.push(['retry', ...args]);
  mock.stopArticleTranslation = () => calls.push('stop');
  const button = (text:string) => [...document.querySelectorAll('button')].find(b=>b.textContent===text)!;
  view.render();
  button('文章阅读').click();
  button('翻译全文').click();
  assert.deepEqual(calls,['article']);
  const state = selectTranslationVolume(planArticleTranslation(planArticleSummary('Essay.md','# Start\n\nOne.\n\n# End\n\nTwo.')));
  state.article.overview = '概览';
  state.translations[0] = [{source:'Start',translation:'开头',start:0,end:7},{source:'One.',translation:'一。',start:9,end:13}];
  view.renderArticleTranslation(state,'',true);
  assert.equal(button('文章阅读').getAttribute('aria-pressed'),'true');
  assert.equal(button('翻译全文').hidden,false);
  assert.match(document.body.textContent!, /全文概览概览/);
  assert.match(document.body.textContent!, /2\/4 段/);
  button('停止翻译').click();
  assert.equal(calls.at(-1),'stop');
  const first = document.querySelector('.note-digest-paragraph');
  const partial = {...state,failures:{1:'请求超时'}};
  view.renderArticleTranslation(partial);
  assert.equal(document.querySelector('.note-digest-paragraph'),first);
  button('重试本批').click();
  assert.deepEqual(calls.at(-1),['retry',partial,1]);
  assert.ok(!button('重新生成'));
  assert.ok(!button('将全文译文加入原文'));
});

test('oversized translation plans wait for a chosen volume and never trigger Digest', () => {
  const {view,document,plugin,calls}=setup();
  const plan = planArticleTranslation(planArticleSummary('a.md', 'word '.repeat(5001)));
  (plugin as any).translateVolume = (...args:any[])=>calls.push(args);
  view.renderTranslationPlan(plan);
  assert.deepEqual(calls,[]);
  [...document.querySelectorAll('button')].find(b=>b.textContent==='翻译第 2 篇')!.click();
  assert.deepEqual(calls,[[plan,1]]);
});

test('bulk insertion and undo are explicit, display the record count and restore the original action',async()=>{
  const {view,document,plugin,calls}=setup();
  const state=selectTranslationVolume(planArticleTranslation(planArticleSummary('a.md','One.\n\nTwo.')));
  state.translations[0]=articleTranslationParagraphs(state.article,state.article.parts[0]).map(p=>({...p,translation:'中文。'}));
  const button = (text:string) => [...document.querySelectorAll('button')].find(b=>b.textContent===text)!;
  const event=new (domEvent(document))('click') as any;
  (plugin as any).writeArticleTranslation = async (current:typeof state, undo:boolean)=>{
    calls.push(undo);
    return changeArticleTranslation(current,undo);
  };
  view.renderArticleTranslation(state);
  assert.deepEqual(calls,[]);
  await button('将全文译文加入原文').onclick!(event);
  assert.match(document.body.textContent!, /已加入 2 段译文/);
  assert.ok(!button('将全文译文加入原文'));
  await button('撤销全文译文').onclick!(event);
  assert.match(document.body.textContent!, /已撤销本次加入的 2 段译文/);
  assert.deepEqual(calls,[false,true]);
  assert.ok(button('将全文译文加入原文'));
  (plugin as any).writeArticleTranslation = async()=>{throw new Error('原文已修改');};
  await button('将全文译文加入原文').onclick!(event);
  assert.match(document.body.textContent!, /原文已修改/);
  assert.equal(button('将全文译文加入原文').disabled,false);
});

const bundledReader = await build({entryPoints:['src/translation-reader.ts'],bundle:true,write:false,format:'cjs',external:['obsidian'],platform:'node'});
function readerFixture() {
  const {document,calls,plugin,view} = setup();
  class ItemView {contentEl=document.createElement('div');constructor(){document.body.append(this.contentEl);}}
  const module={exports:{} as any};
  new Function('require','module','exports',bundledReader.outputFiles[0].text)(()=>({ItemView}),module,module.exports);
  const reader = new module.exports.TranslationReader({},plugin);
  const button = (label:string) => Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label)!;
  const state = selectTranslationVolume(planArticleTranslation(planArticleSummary('Notes/Article.md','A simple paragraph.\n\nRead on.')));
  const rows = articleTranslationParagraphs(state.article,state.article.parts[0]).map((p,i)=>({...p,translation:i?'再读一段。':'<img src=x> 简短的段落。'}));
  state.translations=[rows];
  Object.assign(plugin,{
    exportTranslation:async(target:unknown)=>calls.push(['export',target]),
    copyTranslation:async(target:unknown)=>calls.push(['copy',target]),
    openReaderSource:async(...args:unknown[])=>calls.push(['source',...args]),
    openTranslationReader:async(target:unknown)=>calls.push(['reader',target]),
  });
  return {document,calls,reader,button,view,rows,state,plugin};
}

test('complete results open the reader or export directly, without inserting into the source',async()=>{
  const {view,button,state,calls} = readerFixture();
  view.renderArticleTranslation({...state,translations:[null]});
  assert.ok(!button('双语阅读') && !button('导出纯译文'));
  view.renderArticleTranslation(state);
  assert.deepEqual(calls,[]);
  button('双语阅读').click();
  button('导出纯译文').click();
  assert.deepEqual(calls,[['reader',state],['export',state]]);
});

test('reader switches the same pairs among three modes, isolates English lookups and exports only on request',async()=>{
  const {reader,document,button,state,rows,calls} = readerFixture();
  await reader.onOpen();
  reader.present(state,rows);
  const root=reader.contentEl as HTMLElement;
  const first=root.querySelector<HTMLElement>('.note-digest-reader-original')!;
  assert.equal(root.dataset.mode,'columns');
  assert.equal(root.querySelectorAll('.note-digest-reader-pair').length,2);
  assert.ok(!root.querySelector('img'));
  const range=document.createRange();
  range.setStart(first.firstChild!,2);
  range.setEnd(first.firstChild!,8);
  const selected=document.getSelection()!;
  selected.addRange(range);
  assert.deepEqual(reader.selectedEnglish(selected,true),{fromReader:true,text:'simple',context:'A simple paragraph.',contextOffset:2,
    source:state.article.source,path:state.article.path,start:2,end:8});
  button('上下对照').click();
  assert.equal(root.dataset.mode,'stacked');
  assert.equal(button('上下对照').getAttribute('aria-pressed'),'true');
  button('仅看译文').click();
  assert.ok(first.hidden);
  assert.ok(!reader.selectedEnglish(selected,true));
  assert.equal(root.querySelectorAll('.note-digest-reader-original:not([hidden])').length,0);
  button('左右对照').click();
  assert.equal(first,root.querySelector('.note-digest-reader-original'));
  assert.equal(first.hidden,false);
  assert.deepEqual(calls,[]);
  button('复制译文').click();
  button('导出纯译文').click();
  button('回到原文').click();
  assert.deepEqual(calls,[['copy',state],['export',state],['source',state,0]]);
  reader.sourceChanged('Other.md');
  assert.equal(root.querySelector('.note-digest-reader-status')!.textContent,'');
  reader.sourceChanged(state.article.path);
  assert.match(root.querySelector('.note-digest-reader-status')!.textContent!,/原文有变化/);
  await reader.onClose();
  assert.equal(root.children.length,0);
});

test('the reader offers ordinary learning destinations and never writes from a lookup alone',async()=>{
  const {reader,document,button,state,rows,calls,view}=readerFixture();
  await reader.onOpen();
  reader.present(state,rows);
  const node=document.querySelector('.note-digest-reader-original')!.firstChild!;
  const select=(end:number)=>{
    const range=document.createRange();
    range.setStart(node,2); range.setEnd(node,end);
    const live=document.getSelection()!;
    live.removeAllRanges(); live.addRange(range);
    return reader.selectedEnglish(live,true);
  };
  for (const [mode,end,category,destination] of [
    ['translate',8,'quote','source'],['explain',8,'word','both'],['explain',18,'expression','note'],
  ] as const) {
    const selection=select(end);
    const result=mode==='translate'?{translation:'简单'}:explained;
    view.render(selection,result,'',mode);
    const target=document.querySelector<HTMLSelectElement>('[aria-label="收藏保存位置"]')!;
    assert.deepEqual(Array.from(target.options,o=>o.value),['both','source','note']);
    assert.match(view.contentEl.textContent,/原文 · Article\.md/);
    assert.equal(target.value,'both');
    assert.equal(document.querySelector<HTMLSelectElement>('[aria-label="收藏分类"]')!.value,category);
    assert.doesNotMatch(view.contentEl.textContent,/临时选区|在选区后加括号|无法确认选区/);
    if (mode==='translate') assert.ok(button('在原文加括号'));
    assert.equal(calls.length,0);
    target.value=destination;
    await button('保存').onclick!(new (domEvent(document))('click') as any);
    assert.deepEqual(calls.pop(),['collect',selection,result,category,destination]);
  }
  view.render({...select(8),readOnly:true,start:-1,end:-1},explained,'','explain');
  const target=document.querySelector<HTMLSelectElement>('[aria-label="收藏保存位置"]')!;
  assert.deepEqual(Array.from(target.options,o=>o.value),['note']);
  assert.match(view.contentEl.textContent,/无法确认选区/);
  assert.equal(calls.length,0);
});

test('reader annotates the original only on click, keeps English clean and undoes either item without losing the translation',async()=>{
  for (const full of [true,false]) {
    const {reader,document,button,state,rows,view,plugin}=readerFixture();
    await reader.onOpen();
    if (full) reader.present(state,rows);
    else reader.presentArticle({article:state.article,rows:[rows[0],{...rows[1],translation:''}]});
    button('上下对照').click();
    const cache=new ResultCache({load:()=>null,save:()=>{}});
    const {source,path}=state.article;
    let written=source;
    const refresh=async(after:string,receipt?:InsertionReceipt)=>{
      if (receipt) await rememberArticleInline(cache,receipt);
      const fresh=await articleForReading(path,after,cache,async()=>assert.fail('must not ask for another review'));
      reader.refreshAnnotations(written,fresh);
      written=after;
      assert.equal(reader.article.source,written);
      assert.equal(reader.contentEl.dataset.mode,'stacked');
      if (full) assert.equal(translationExport(reader.target).text,translationExport(state).text);
      else assert.equal(reader.contentEl.querySelectorAll('.note-digest-reader-missing').length,1);
    };
    Object.assign(plugin,{
      insert:async(selection:SelectionSnapshot,text:string,mode:'inline')=>{
        assert.equal(mode,'inline');
        const receipt=translationInsertion(written,selection,text,mode);
        await refresh(receipt.after,receipt);
        return receipt;
      },
      undoWordAnnotation:async(_:SelectionSnapshot,original:SelectionSnapshot,receipt:InsertionReceipt,kept?:{text:string;receipt:InsertionReceipt})=>{
        const result=wordAnnotationRemoval(written,original,receipt,kept);
        await refresh(result.after,result.remaining);
        return result;
      },
    });
    const pick=(i:number,text:string)=>{
      const p=document.querySelectorAll('.note-digest-reader-original')[i];
      const node=Array.from(p.childNodes).find(n=>n.textContent?.includes(text))!;
      const start=node.textContent!.indexOf(text);
      const range=document.createRange();
      range.setStart(node,start);range.setEnd(node,start+text.length);
      const live=document.getSelection()!;
      live.removeAllRanges();live.addRange(range);
      return reader.selectedEnglish(live,true);
    };
    const badges=()=>Array.from(document.querySelectorAll<HTMLElement>('.note-digest-reader-annotation'),e=>e.dataset.annotation);
    const click=async(b:HTMLButtonElement)=>{
      assert.equal(b.disabled,false);
      await b.onclick!(new (domEvent(document))('click') as any);
    };
    const add=(label:string)=>document.querySelector<HTMLButtonElement>(`button[aria-label="在原文加括号（${label}）"]`)!;
    view.render(pick(0,'simple'),{translation:'简单的',wordPronunciation:{uk:'/sɪm.pəl/',us:'/sɪm.pəl/'}});
    assert.equal(written,source);
    await click(add('音标'));
    assert.deepEqual(badges(),['（/sɪm.pəl/）']);
    await click(add('含义'));
    assert.deepEqual(badges(),['（简单的）','（/sɪm.pəl/）']);
    assert.equal(pick(0,'paragraph').context,'A simple paragraph.');
    assert.equal(pick(0,'paragraph').start,written.indexOf('paragraph'));
    assert.match(translationInsertion(written,pick(0,'paragraph'),'段落','inline').after,/paragraph（段落）/);
    assert.equal(pick(1,'Read').start,written.indexOf('Read'));
    await click(button(full?'撤销音标':'撤销含义'));
    assert.deepEqual(badges(),full?['（简单的）']:['（/sɪm.pəl/）']);
    await click(button(full?'撤销含义':'撤销音标'));
    assert.deepEqual(badges(),[]);
    assert.equal(written,source);
    view.render(pick(0,'simple paragraph'),{translation:'简单的段落'});
    assert.ok(!button('添加到原文下方'));
    await click(button('在原文加括号'));
    assert.deepEqual(badges(),['（简单的段落）']);
  }
});

test('reader changes layout around the first visible pair and can still switch to columns in a small pane',async()=>{
  const {reader,state,rows,button} = readerFixture();
  await reader.onOpen();
  const root = reader.contentEl as HTMLElement;
  Object.defineProperty(root,'clientWidth',{value:480});
  reader.present(state,rows);
  assert.equal(root.dataset.mode,'stacked');
  const scroll=root.querySelector<HTMLElement>('.note-digest-reader-scroll')!;
  const pairs=root.querySelectorAll<HTMLElement>('.note-digest-reader-pair');
  scroll.scrollTop=420;
  scroll.getBoundingClientRect=()=>({top:50} as DOMRect);
  pairs[0].getBoundingClientRect=()=>({top:-110,bottom:30,height:140} as DOMRect);
  pairs[1].getBoundingClientRect=()=>({top:root.dataset.mode==='stacked'?30:-100,bottom:160,height:260} as DOMRect);
  button('左右对照').click();
  assert.equal(scroll.scrollTop,290);
  assert.equal(root.dataset.mode,'columns');
});

test('volume choices reuse only finished results and enable full reading and export only when all are available',async()=>{
  const {view,button,plugin,document,calls}=readerFixture();
  const plan=planArticleTranslation(planArticleSummary('a.md','word '.repeat(5300)));
  const [a,b]=plan.volumes.map((_,index)=>{
    const state=selectTranslationVolume(plan,index);
    state.translations=state.article.parts.map(part=>articleTranslationParagraphs(state.article,part)
      .map(({start,end,source})=>({start,end,source,translation:'译文'+index})));
    return state;
  });
  (plugin as any).translateVolume = (plan:unknown,index:number)=>calls.push(['translate',index]);
  (plugin as any).writeArticleTranslation = ()=>calls.push(['write']);
  plugin.translationLibrary.remember(b);
  view.renderArticleTranslation(b);
  assert.match(document.body.textContent!,/本次已完成 1\/2 篇/);
  assert.ok(!button('通读全文') && !button('导出全文译文'));
  assert.ok(button('将本篇译文加入原文'));
  button('阅读本篇').click();
  button('导出本篇译文').click();
  button('翻译第 1 篇').click();
  assert.deepEqual(calls,[['reader',b],['export',b],['translate',0]]);
  button('查看分篇').click();
  assert.ok(button('查看第 2 篇') && button('翻译第 1 篇'));
  await button('查看第 2 篇').onclick!(new (domEvent(document))('click') as any);
  assert.equal(calls.at(-1)![0],'history');
  assert.ok(button('阅读本篇'));
  plugin.translationLibrary.remember(a);
  view.renderArticleTranslation(a);
  assert.ok(!button('翻译第 2 篇'));
  button('通读全文').click();
  button('导出全文译文').click();
  button('导出本篇译文').click();
  assert.deepEqual(calls.slice(-3),[['reader',[a,b]],['export',[a,b]],['export',a]]);
  plugin.translationLibrary.forget(b);
  view.renderArticleTranslation(a);
  assert.ok(!button('导出全文译文'));
  assert.ok(button('翻译第 2 篇'));
});

function profileFixture() {
  const {view,document,calls,plugin}=setup();
  const overview='文章总览';
  const sections=[{title:'引入',summary:'作者的例子。'},{title:'论证',summary:'自由的限制。'}];
  const article={...planArticleSummary('Essay.md','# First\n\nAlice writes.\n\n# Second\n\nWe have agency.'), overview, sections,
    profile:{overview,sections,terms:[{term:'agency',meaning:'行动能力',translation:'能动性',section:1}],
      people:[{name:'Alice',description:'<img src=x>',section:0}],outline:['提出问题'],style:'<script>example</script>'}};
  const button=(label:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===label)!;
  const active=()=>document.querySelector('.note-digest-profile-tabs button[aria-pressed="true"]')?.textContent;
  return {view,document,calls,plugin,article,button,active};
}

test('Digest shows only the summary, cached notes open on terms and local switches never request or write',()=>{
  const {view,document,calls,article,button,active}=profileFixture();
  view.renderArticleSummary(article.path,article);
  assert.equal(active(),'摘要');
  assert.match(document.body.textContent!,/文章总览.*分节摘要.*自由的限制/);
  assert.ok(button('仅添加概览') && button('翻译本节') && button('重新生成'));
  assert.ok(button('术语表 (1)') && button('其他资料'));
  assert.equal(document.querySelector('.note-digest-profile'),null);
  button('文章资料').click();
  assert.deepEqual(calls,[['profile']]);
  view.contentEl.scrollTop=480;
  view.renderArticleSummary(article.path,article,'已读取本机文章资料。',false,undefined,true);
  assert.equal(active(),'术语表 (1)');
  assert.equal(view.contentEl.scrollTop,0);
  assert.match(document.querySelector('.note-digest-profile-list')!.textContent!,/agency · 能动性行动能力原文 · 第 2 节/);
  assert.doesNotMatch(document.body.textContent!,/文章总览|分节摘要|自由的限制|提出问题|Alice|文风|仅添加概览|翻译本节|重新生成/);
  button('其他资料').click();
  assert.equal(active(),'其他资料');
  assert.match(document.body.textContent!,/提出问题.*Alice<img src=x>.*<script>example<\/script>/);
  assert.doesNotMatch(document.body.textContent!,/文章总览|分节摘要|仅添加概览|agency|翻译本节|重新生成/);
  assert.equal(document.querySelector('script,img'),null);
  button('摘要').click();
  assert.equal(active(),'摘要');
  assert.match(document.body.textContent!,/文章总览.*仅添加概览/);
  button('术语表 (1)').click();
  assert.equal(active(),'术语表 (1)');
  assert.deepEqual(calls,[['profile']]);
  button('原文 · 第 2 节').click();
  assert.deepEqual(calls.at(-1),['locate',article,article.parts[1]]);
  button('其他资料').click();
  button('原文 · 第 1 节').click();
  assert.deepEqual(calls.at(-1),['locate',article,article.parts[0]]);
});

test('missing terms and partial notes have clear empty states and keep the summary accessible',()=>{
  const {view,document,calls,article,button,active}=profileFixture();
  const profile={...article.profile,terms:[],people:[],outline:[],style:'',partial:true};
  view.renderArticleSummary(article.path,{...article,profile},'',false,undefined,true);
  assert.equal(active(),'术语表 (0)');
  assert.match(document.body.textContent!,/已略过.*没有可与原文核对的术语/);
  assert.equal(document.querySelector('.note-digest-profile-entry'),null);
  assert.ok(!button('仅添加概览') && !button('加入原文') && !button('导出术语表'));
  button('其他资料').click();
  assert.ok(!button('加入原文') && !button('导出其他资料'));
  assert.equal(document.querySelector('.note-digest-profile h5, .note-digest-profile ol'),null);
  assert.match(document.body.textContent!,/没有可展示的其他资料/);
  button('摘要').click();
  assert.match(document.body.textContent!,/文章总览/);
  assert.ok(button('仅添加概览'));
  assert.deepEqual(calls,[]);
});

test('local profile panes round trip with the history entry, article identity and scroll position',async()=>{
  const {view,document,article,calls,button,active}=profileFixture();
  view.renderArticleSummary(article.path,article);
  button('其他资料').click();
  view.contentEl.scrollTop=81;
  assert.ok(view.rememberResult(document.querySelector('.note-digest-profile-entry')));
  view.render(selected,explained);
  assert.equal(active(),undefined);
  await document.querySelector<HTMLButtonElement>('.note-digest-back')!.onclick!(new (domEvent(document))('click') as any);
  assert.equal(active(),'其他资料');
  assert.equal(view.contentEl.scrollTop,81);
  assert.deepEqual(calls,[['history',{path:article.path,source:article.source}]]);
  view.renderArticleSummary(article.path,article,'',false,selected);
  assert.equal(active(),undefined);
});

test('jump to the note header appears only after a confirmed insert or an already present overview',async()=>{
  for (const result of ['added','existing','failed']) {
    const {view,document,plugin,calls,article,button}=profileFixture();
    const event=new (domEvent(document))('click') as any;
    const receipt=overviewInsertion(article.source,article)!;
    const saved=rebaseAfterOverview(article,receipt);
    plugin.saveOverview=async()=>{
      if (result==='failed') throw new Error('未写入。');
      return {article:saved,receipt:result==='added'?receipt:undefined};
    };
    view.renderArticleSummary(article.path,article);
    assert.ok(!button('查看文首'));
    await button('仅添加概览').onclick!(event);
    if (result==='failed') {
      assert.ok(!button('查看文首'));
      assert.deepEqual(calls,[]);
      continue;
    }
    assert.ok(!button('仅添加概览') && button('查看文首'));
    assert.deepEqual(calls,[]);
    button('查看文首').click();
    assert.deepEqual(calls,[['locate',saved,savedOverviewRange(saved)]]);
    view.renderArticleSummary(article.path,saved);
    assert.ok(button('查看文首') && !button('仅添加概览'));
    button('术语表 (1)').click();
    button('摘要').click();
    assert.ok(button('查看文首') && !button('仅添加概览'));
    view.renderArticleSummary(article.path,{...saved,overview:'不同的摘要'});
    assert.ok(button('仅添加概览') && !button('查看文首'));
  }
});

test('reader notices only reflect the latest verified change, never a delayed read of the original',async()=>{
  const {reader,state,rows}=readerFixture();
  await reader.onOpen();
  reader.present(state,rows);
  const status=reader.contentEl.querySelector('.note-digest-reader-status');
  const {article}=state;
  const receipt=overviewInsertion(article.source,{...article,overview:'已保存的摘要'})!;
  reader.sourceChanged(article.path,async()=>receipt.after);
  await Promise.resolve();
  assert.equal(status.textContent,'');
  let resolve!:(value:string)=>void;
  const slow=new Promise<string>(done=>{resolve=done;});
  reader.sourceChanged(article.path,()=>slow);
  reader.sourceChanged(article.path,async()=>receipt.after+' Edit.');
  await Promise.resolve();
  resolve(article.source);
  await Promise.resolve();
  assert.match(status.textContent,/原文有变化/);
  reader.sourceChanged(article.path,async()=>article.source);
  await Promise.resolve();
  assert.equal(status.textContent,'');
});

test('switching to study shows this note’s collection, hides the article and restores its tab and scroll', async()=>{
  const {view,document,calls,plugin,article,button,active}=profileFixture();
  const file={path:article.path,extension:'md'};
  view.app.workspace.getActiveFile=()=>file;
  const action=Object.assign(plugin,{actionVersion:1});
  plugin.collection.recordsFor=((path:string)=>[{id:'card',kind:'word',anchor:{text:path===article.path?'agency':'next'},
    result:explained,active:true,savedTo:[]}]) as any;
  const visible=(selector:string)=>[...document.querySelectorAll(selector)].filter(el=>!el.closest('[hidden]'));
  view.renderArticleSummary(article.path,article,'',false,undefined,true);
  view.contentEl.scrollTop=144;
  assert.equal(visible('.note-digest-collection').length,0);
  button('英语学习').click();
  assert.equal(view.contentEl.scrollTop,0);
  assert.equal(visible('.note-digest-profile-tabs,.note-digest-profile-entry').length,0);
  assert.match(visible('.note-digest-collection')[0].textContent!,/本文收藏（1）.*agency/);
  button('文章阅读').click();
  assert.equal(active(),'术语表 (1)');
  assert.equal(view.contentEl.scrollTop,144);
  assert.equal(visible('.note-digest-profile-entry').length,1);
  assert.equal(visible('.note-digest-collection').length,0);
  assert.deepEqual(calls,[]);
  button('英语学习').click();
  action.actionVersion++;
  view.render(snapshot(article.path,article.source,'agency'),explained);
  assert.equal(visible('blockquote').length,1);
  await button('文章阅读').onclick!(new (domEvent(document))('click') as any);
  assert.equal(visible('.note-digest-profile-entry').length,1);
  assert.equal(view.contentEl.scrollTop,144);
  assert.deepEqual(calls.map(c=>c[0]),['history']);
  file.path='B.md';
  view.updatePdfPageAction(false);
  button('英语学习').click();
  assert.match(visible('.note-digest-collection')[0].textContent!,/next/);
  button('文章阅读').click();
  assert.equal(visible('.note-digest-profile-entry').length,0);
});

test('a late Digest completion stays behind the study tab and new commands select their own mode',()=>{
  const {view,document,plugin,article,button,calls}=profileFixture();
  view.app.workspace.getActiveFile=()=>({path:article.path,extension:'md'});
  const action=Object.assign(plugin,{actionVersion:7});
  view.renderArticleSummary(article.path,undefined,'正在通读',true);
  button('英语学习').click();
  view.renderArticleSummary(article.path,article);
  assert.equal(button('英语学习').getAttribute('aria-pressed'),'true');
  assert.ok(document.querySelector('.note-digest-profile-tabs')!.closest('[hidden]'));
  button('文章阅读').click();
  assert.ok(!document.querySelector('.note-digest-profile-tabs')!.closest('[hidden]'));
  button('英语学习').click();
  action.actionVersion++;
  view.renderArticleSummary(article.path,article,'',false,undefined,true);
  assert.equal(button('文章阅读').getAttribute('aria-pressed'),'true');
  assert.ok(!document.querySelector('.note-digest-profile-tabs')!.closest('[hidden]'));
  assert.deepEqual(calls,[]);
});

test('profile actions apply to just the displayed page, stay on that tab and locate the saved block',async()=>{
  const {view,document,calls,plugin,article,button,active}=profileFixture();
  const event=new (domEvent(document))('click') as any;
  let current=article;
  Object.assign(plugin,{
    exportArticleMaterial:async (item:typeof article,pane:import('../src/article-material').ArticlePane)=>{
      assert.equal(item,current);
      calls.push(['export',pane]);
    },
    saveOverview:async (item:typeof article,pane:import('../src/article-material').ArticlePane)=>{
      assert.equal(item,current);
      calls.push(['insert',pane]);
      const receipt=overviewInsertion(item.source,item,pane)!;
      current=rebaseAfterOverview(item,receipt) as typeof article;
      return {article:current,receipt};
    },
  });
  view.renderArticleSummary(article.path,article);
  for (const [pane,label,tab] of [['terms','术语表','术语表 (1)'],['other','其他资料','其他资料'],['summary','摘要','摘要']] as const) {
    button(tab).click();
    assert.equal(calls.length,0);
    const before=current;
    await button('导出'+label).onclick!(event);
    assert.equal(before,current);
    await button('加入原文').onclick!(event);
    assert.equal(active(),tab);
    assert.ok(button('导出'+label) && !button('加入原文'));
    button('查看已存'+label).click();
    assert.deepEqual(calls,[['export',pane],['insert',pane],['locate',current,savedOverviewRange(current,pane)]]);
    calls.length=0;
  }
  assert.ok(!button('仅添加概览'));
  button('术语表 (1)').click();
  assert.ok(!button('加入原文') && button('查看已存术语表'));
  button('原文 · 第 2 节').click();
  assert.deepEqual(calls,[['locate',current,current.parts[1]]]);
});

test('a failed material write leaves its original pane with enabled controls and never claims success',async()=>{
  const {view,document,plugin,article,button,active}=profileFixture();
  plugin.saveOverview=async()=>{throw new Error('原文已经变化');};
  view.renderArticleSummary(article.path,article,'',false,undefined,true);
  await button('加入原文').onclick!(new (domEvent(document))('click') as any);
  assert.equal(active(),'术语表 (1)');
  assert.match(document.body.textContent!,/原文已经变化/);
  assert.ok(!button('加入原文').disabled && !button('查看已存术语表'));
  button('其他资料').click();
  assert.equal(active(),'其他资料');
});

test('read article leads article tools, the note button tracks the source and changing tabs never creates a file',async()=>{
  const {view,document,calls,plugin}=setup();
  const file={path:'Essay.md',extension:'md'};
  view.app.workspace.getActiveFile=()=>file;
  view.render();
  const visible=()=>[...document.querySelectorAll<HTMLButtonElement>('.note-digest-toolbar button:not([hidden])')];
  const click=async(label:string)=>visible().find(b=>b.textContent===label)!.onclick!(new (domEvent(document))('click') as any);
  await click('文章阅读');
  assert.deepEqual(visible().map(b=>b.textContent),['英语学习','文章阅读','阅读本文','新建阅读笔记','Digest 全文','翻译全文','文章资料']);
  assert.deepEqual(calls,[]);
  await click('阅读本文');
  assert.deepEqual(calls,[['openCurrentReader']]);
  await click('新建阅读笔记');
  assert.deepEqual(calls.at(-1),['notes','Essay.md','新建阅读笔记']);
  plugin.readingNoteLabel=()=> '收起阅读笔记';
  view.updatePdfPageAction(false);
  await click('收起阅读笔记');
  assert.deepEqual(calls.at(-1),['notes','Essay.md','收起阅读笔记']);
  await click('英语学习');
  assert.ok(!visible().some(b=>b.textContent?.includes('阅读笔记')||b.textContent==='阅读本文'));
});
