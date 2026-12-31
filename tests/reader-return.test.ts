import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';

const bundled = await build({stdin:{contents:"export {ReaderReturn} from './src/reader-return';export {TranslationReader} from './src/translation-reader'",
  resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'cjs',external:['obsidian'],platform:'node'});

function setup() {
  const {document}=new JSDOM('<body></body>').window;
  const shown:unknown[]=[];
  const notices:string[]=[];
  const leaves=new Map<string,Array<{view:unknown}>>([['markdown',[]],['note-digest-reader',[]]]);
  const workspace={
    getLeavesOfType:(type:string)=>leaves.get(type),
    revealLeaf:async (leaf:unknown)=>{shown.push(leaf);},
  };
  class MarkdownView {
    app={workspace};
    containerEl=document.body.appendChild(document.createElement('div'));
    file:{path:string};
    constructor(path:string) { this.file={path}; }
    addAction(_icon:string,label:string,onClick:()=>void) {
      const button=this.containerEl.appendChild(document.createElement('button'));
      button.setAttribute('aria-label',label);
      button.onclick=onClick;
      return button;
    }
  }
  const module={exports:{} as any};
  const api={MarkdownView,ItemView:class {},Notice:class {constructor(message:string){notices.push(message);}}};
  new Function('require','module','exports',bundled.outputFiles[0].text)(()=>api,module,module.exports);
  const actions=new module.exports.ReaderReturn();
  const source=(path:string)=>{
    const leaf={view:new MarkdownView(path)};
    leaves.get('markdown')!.push(leaf);
    return leaf;
  };
  const reader=(path:string,index?:number)=>{
    const view=new module.exports.TranslationReader({},{});
    view.displayed={path,...(index!==undefined&&{batch:{index,total:2}})};
    view.target={article:view.displayed};
    view.mode='stacked';
    view.scroll={scrollTop:1276};
    const leaf={view};
    leaves.get('note-digest-reader')!.push(leaf);
    return leaf;
  };
  const sync=()=>actions.sync(workspace);
  const button=(leaf:ReturnType<typeof source>)=>leaf.view.containerEl.querySelector<HTMLButtonElement>('.note-digest-reader-return');
  return {leaves,source,reader,actions,workspace,button,sync,shown,notices,document};
}

test('the source action reveals the exact prior volume per split and preserves the live layout and scroll',()=>{
  const {source,reader,button,actions,sync,shown,document}=setup();
  const left=source('Essay.md'),right=source('Essay.md');
  source('Essay - 阅读笔记.md');
  source('Other.md');
  const first=reader('Essay.md',0),second=reader('Essay.md',1),whole=reader('Essay.md');
  sync(); sync();
  assert.equal(document.querySelectorAll('button').length,2);
  assert.equal(button(left)!.textContent,'回到阅读页');
  button(left)!.click();
  assert.equal(shown[0],whole);
  actions.remember(left,second);
  actions.remember(right,first);
  button(left)!.click();
  button(right)!.click();
  assert.equal(shown[1],second);
  assert.equal(shown[2],first);
  assert.equal(second.view.mode,'stacked');
  assert.equal(second.view.scroll.scrollTop,1276);
  actions.remember(left,whole);
  button(left)!.click();
  assert.equal(shown[3],whole);
});

test('a closed or repurposed reader falls back to the whole article, never to another file',()=>{
  const {source,reader,leaves,button,actions,shown,sync}=setup();
  const original=source('Essay.md');
  const volume=reader('Essay.md',1),whole=reader('Essay.md');
  actions.remember(original,volume);
  volume.view.displayed.path='Different.md';
  button(original)!.click();
  assert.equal(shown[0],whole);
  const stale=button(original)!;
  leaves.get('note-digest-reader')!.pop();
  stale.click();
  assert.equal(shown.length,1);
  assert.equal(button(original),null);
  leaves.get('note-digest-reader')!.push({view:{}});
  sync();
  assert.equal(button(original),null);
});

test('reused source leaves, replaced headers and plugin shutdown retire previous callbacks',()=>{
  const {source,reader,leaves,button,actions,shown,sync,document}=setup();
  const original=source('Essay.md');
  const first=reader('Essay.md'),next=reader('New.md');
  sync();
  const stale=button(original)!;
  original.view.file={path:'New.md'};
  stale.click();
  assert.equal(shown.length,0);
  assert.ok(!stale.isConnected);
  button(original)!.click();
  assert.equal(shown[0],next);
  original.view.containerEl.replaceChildren();
  sync(); sync();
  assert.equal(document.querySelectorAll('button').length,1);
  const latest=button(original)!;
  leaves.get('markdown')!.length=0;
  sync();
  assert.ok(!latest.isConnected);
  const reopened=source('Essay.md');
  sync();
  const last=button(reopened)!;
  last.click();
  assert.equal(shown[1],first);
  actions.destroy();
  actions.remember(reopened,first);
  sync();
  last.click();
  assert.equal(shown.length,2);
  assert.equal(document.querySelectorAll('button').length,0);
});
