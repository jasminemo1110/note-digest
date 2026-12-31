import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {App, WorkspaceLeaf} from 'obsidian';
import {ReadingNotes, isReadingNoteText} from '../src/reading-notes';
import {digestText} from '../src/anchors';
import {readingLinkRanges} from '../src/reading-links';

const path = 'Reading/Essay.md';
const other = 'Reading/Other.md';
const expected = 'Reading/Essay - 阅读笔记.md';

function setup() {
  type File = {path:string; text:string; parent:{children:File[]}};
  const files = new Map<string, File>();
  const created: string[] = [];
  const writes: string[] = [];
  const local = new Map<string, unknown>();
  const folder = {children:[] as File[]};
  const put = (path:string,text:string) => {
    const file = {path,text,parent:folder};
    folder.children.push(file);
    files.set(path,file);
    return file;
  };
  const source = put(path,'Original essay.');
  put(other,'Another article.');
  const reader = {parent:{},view:{getViewType:()=> 'note-digest-reader'}} as unknown as WorkspaceLeaf;
  let beforeCreate = (_name:string)=>{};
  let beforeSave = ()=>{};
  let beforeProcess = (_name:string)=>{};
  const vault = {
    getFileByPath:(key:string)=>files.get(key) ?? null,
    getAbstractFileByPath:(key:string)=>files.get(key) ?? null,
    read:async (file:File)=>file.text,
    process:async (file:File,change:(text:string)=>string)=>{
      beforeProcess(file.path);
      file.text=change(file.text);
      writes.push(file.path);
      return file.text;
    },
    create:async (key:string,text:string)=>{
      beforeCreate(key);
      if (files.has(key)) throw new Error('File already exists.');
      created.push(key);
      return put(key,text);
    },
  };
  class Leaf {
    parent={};
    pinned=false;
    mode='';
    attached=true;
    saved=0;
    view={
      file:null as File|null,
      data:'', value:'',
      getMode:()=>this.mode,
      getViewData:()=>this.view.value,
      save:async()=>{
        beforeSave();
        this.saved++;
        this.view.file!.text=this.view.data=this.view.value;
      },
    };
    async openFile(file:File, options:{state:{mode:string}}) {
      this.mode=options.state.mode;
      this.view.file=file;
      this.view.value=this.view.data=file.text;
    }
    getViewState() {return {pinned:this.pinned};}
    detach() {this.attached=false;}
  }
  const panes: Leaf[] = [];
  const app={
    vault,
    metadataCache:{
      getFirstLinkpathDest:(link:string,from:string)=>files.get(link+'.md') ??
        files.get(from.slice(0,from.lastIndexOf('/')+1)+link+'.md') ?? null,
      getFileCache:(file:File)=>({links:Array.from(file.text.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g),match=>({
        original:match[0], link:match[1],
        position:{start:{offset:match.index},end:{offset:match.index+match[0].length}},
      }))}),
    },
    loadLocalStorage:(key:string)=>structuredClone(local.get(key)),
    saveLocalStorage:(key:string,value:unknown)=>local.set(key,structuredClone(value)),
    workspace:{
      getLeavesOfType:(name:string)=>name==='markdown'?panes.filter(p=>p.attached):[],
      createLeafBySplit:(leaf:WorkspaceLeaf,direction:string,before:boolean)=>{
        assert.equal(leaf,reader);
        assert.equal(direction,'vertical');
        assert.equal(before,false);
        const pane=new Leaf();
        panes.push(pane);
        return pane;
      },
      revealLeaf:async (leaf:Leaf)=>assert.ok(leaf.attached),
    },
  } as unknown as App;
  const notes=new ReadingNotes(app);
  const rename=(oldPath:string,newPath:string)=>{
    for (const [key,file] of files) if (key===oldPath||key.startsWith(oldPath+'/')) {
      files.delete(key);
      file.path=newPath+key.slice(oldPath.length);
      files.set(file.path,file);
    }
    notes.rename(oldPath,newPath);
  };
  const remove=(key:string)=>{
    const file=files.get(key)!;
    files.delete(key);
    folder.children.splice(folder.children.indexOf(file),1);
    notes.delete(key);
  };
  return {app,files,created,writes,local,put,source,reader,panes,notes,rename,remove,
    interceptCreate:(hook:typeof beforeCreate)=>beforeCreate=hook,
    interceptProcess:(hook:typeof beforeProcess)=>beforeProcess=hook,
    interceptSave:(hook:typeof beforeSave)=>beforeSave=hook};
}

test('reading alone is read-only, double-click creates one editable sibling, and native saves survive reopening',async()=>{
  const {app,notes,reader,created,writes,source,files,local,panes}=setup();
  assert.equal(notes.label(path),'新建阅读笔记');
  assert.equal(created.length,0);
  assert.deepEqual(writes,[]);
  assert.equal(local.size,0);
  await Promise.all([notes.toggle(path,reader),notes.toggle(path,reader)]);
  assert.deepEqual(created,[expected]);
  assert.equal(panes.length,1);
  const pane=panes[0];
  assert.equal(pane.mode,'source');
  assert.ok(isReadingNoteText(pane.view.value));
  assert.ok(isReadingNoteText('<!-- note-digest:reading-note:broken'));
  assert.ok(!isReadingNoteText(source.text));
  assert.equal(notes.sourceFor(expected),path);
  assert.equal(notes.label(path),'收起阅读笔记');
  pane.view.value+='A private note.';
  await notes.toggle(path,reader);
  assert.equal(pane.saved,1);
  assert.equal(pane.attached,false);
  const restarted=new ReadingNotes(app);
  assert.equal(restarted.label(path),'打开阅读笔记');
  await restarted.toggle(path,reader);
  assert.equal(panes[1].view.value,files.get(expected)?.text);
  assert.match(panes[1].view.value,/A private note\.$/);
  assert.match(source.text,/\[\[Reading\/Essay - 阅读笔记\|阅读笔记\]\]\n\nOriginal essay\.$/);
  assert.match(pane.view.value,/\[\[Reading\/Essay\|返回原文\]\]/);
  assert.equal(readingLinkRanges(source.text)[0].id,readingLinkRanges(pane.view.value)[0].id);
  assert.deepEqual(writes,[path]);
  assert.doesNotMatch(JSON.stringify([...local]),/A private note|Original essay/);
  assert.deepEqual(created,[expected]);
});

test('an unrelated sibling and racing creator are untouched; an intact marker recovers an unindexed note',async()=>{
  const {app,notes,reader,created,local,panes,put,remove,interceptCreate}=setup();
  const manual=put(expected,'Personal file.');
  const collision='Reading/Essay - 阅读笔记 (2).md';
  interceptCreate(name=>{if(name===collision) put(name,'Other writer.');});
  await notes.toggle(path,reader);
  const note='Reading/Essay - 阅读笔记 (3).md';
  assert.deepEqual(created,[note]);
  assert.equal(manual.text,'Personal file.');
  assert.equal(notes.sourceFor(expected),undefined);
  panes[0].view.value+='My changes.';
  await notes.toggle(path,reader);
  local.clear();
  remove(collision);
  const recovered=new ReadingNotes(app);
  await recovered.toggle(path,reader);
  assert.equal(recovered.sourceFor(note),path);
  assert.match(panes[1].view.value,/My changes\.$/);
  assert.deepEqual(created,[note]);
});

test('reopening an existing right editor preserves its draft; a same-group tab cannot cover the reader',async()=>{
  const {app,notes,reader,panes,created}=setup();
  await notes.toggle(path,reader);
  panes[0].view.value+='Unfinished.';
  const resumed=new ReadingNotes(app);
  await resumed.toggle(path,reader);
  assert.equal(panes.length,1);
  assert.match(panes[0].view.value,/Unfinished\.$/);
  const elsewhere=new ReadingNotes(app);
  panes[0].parent=reader.parent;
  await assert.rejects(elsewhere.toggle(path,reader),/尚未同步/);
  await panes[0].view.save();
  await elsewhere.toggle(path,reader);
  assert.equal(panes.length,2);
  assert.equal(panes[0].attached,true);
  assert.equal(panes[1].view.value,panes[0].view.value);
  assert.deepEqual(created,[expected]);
});

test('independent articles retain the right association after source, note and parent folder renames',async()=>{
  const {app,notes,reader,rename,created}=setup();
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  await notes.toggle(other,reader);
  rename(path,'Reading/New.md');
  rename(expected,'Reading/Memo.md');
  rename('Reading','Elsewhere');
  const recovered=new ReadingNotes(app);
  assert.equal(recovered.sourceFor('Elsewhere/Memo.md'),'Elsewhere/New.md');
  assert.equal(recovered.sourceFor('Elsewhere/Other - 阅读笔记.md'),'Elsewhere/Other.md');
  await recovered.toggle('Elsewhere/New.md',reader);
  assert.equal(created.length,2);
  assert.equal(recovered.label('Elsewhere/New.md'),'收起阅读笔记');
});

test('deleting a source keeps its private note protected; a reused filename cannot claim an orphan',async()=>{
  const {notes,reader,remove,put,files,created}=setup();
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  remove(path);
  assert.ok(notes.isNote(expected));
  assert.equal(notes.sourceFor(expected),undefined);
  put(path,'A new essay.');
  await notes.toggle(path,reader);
  assert.equal(notes.sourceFor(expected),undefined);
  const second='Reading/Essay - 阅读笔记 (2).md';
  assert.equal(notes.sourceFor(second),path);
  assert.ok(files.has(expected));
  await notes.toggle(path,reader);
  remove(second);
  await assert.rejects(notes.toggle(path,reader,'打开阅读笔记'),/状态已变化/);
  assert.equal(created.length,2);
});

test('opening an edited note with a missing marker never overwrites it or creates another without consent',async()=>{
  const {notes,reader,files,created}=setup();
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  files.get(expected)!.text='Personal changes without a marker.';
  await assert.rejects(notes.toggle(path,reader),/标记/);
  assert.equal(files.get(expected)!.text,'Personal changes without a marker.');
  assert.deepEqual(created,[expected]);
  await assert.rejects(notes.toggle(expected,reader),/原文/);
});

test('closing never discards a newer edit, closes a pinned or repurposed pane, or overwrites an external change',async()=>{
  const {notes,reader,panes,files,interceptSave}=setup();
  await notes.toggle(path,reader);
  const pane=panes[0];
  pane.view.value+='New edit';
  interceptSave(()=>{throw new Error('Save failed');});
  await assert.rejects(notes.toggle(path,reader),/Save failed/);
  assert.ok(pane.attached);
  files.get(expected)!.text+='External change';
  await assert.rejects(notes.toggle(path,reader),/其他修改/);
  assert.match(files.get(expected)!.text,/External change$/);
  assert.ok(pane.attached);
  pane.pinned=true;
  await assert.rejects(notes.toggle(path,reader),/固定/);
  pane.pinned=false;
  pane.view.file=files.get(other)!;
  assert.equal(notes.label(path),'打开阅读笔记');
  assert.ok(pane.attached);
});

test('a changed article during the asynchronous lookup aborts before creation; lost index cannot nest private notes',async()=>{
  const {notes,reader,app,created,local,rename}=setup();
  const request=notes.toggle(path,reader);
  rename(path,'Reading/Later.md');
  await assert.rejects(request,/切换或移动/);
  assert.deepEqual(created,[]);
  await notes.toggle(other,reader);
  local.clear();
  const restored=new ReadingNotes(app);
  await assert.rejects(restored.toggle(created[0],reader),/原文/);
  assert.equal(created.length,1);
});

async function legacy() {
  const state=setup();
  const id='b'.repeat(32);
  const marker=`<!-- note-digest:reading-note:v1 ${id} ${await digestText(path)} -->`;
  const note=state.put(expected,marker+'\n\nMy words.');
  return {...state,note,marker,id};
}

test('opening a legacy pair is read-only until repair, which preserves YAML, line endings, and personal text',async()=>{
  const {notes,source,reader,marker,note,created,writes}=await legacy();
  const yaml='\uFEFF---\r\ntitle: Test\r\n---\r\n';
  source.text=yaml+'\r\nOriginal essay.';
  note.text=marker+'\r\n\r\nMy words.';
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  assert.deepEqual([created,writes],[[],[]]);
  await Promise.all([notes.ensureLinks(path),notes.ensureLinks(path)]);
  await notes.ensureLinks(path);
  assert.deepEqual(writes,[expected,path]);
  assert.ok(source.text.startsWith(yaml));
  assert.ok(source.text.endsWith('\r\nOriginal essay.'));
  assert.ok(note.text.startsWith(marker));
  assert.ok(note.text.endsWith('\r\nMy words.'));
  assert.ok(!/(?<!\r)\n/.test(source.text+note.text));
  assert.equal(readingLinkRanges(source.text)[0].target,expected.slice(0,-3));
  assert.equal(readingLinkRanges(note.text)[0].target,path.slice(0,-3));
});

test('repair uses a matching manual wikilink without duplicating it or adopting an unmarked sibling',async()=>{
  const {notes,source,note,writes,files}=await legacy();
  source.text='[[Essay - 阅读笔记|Open my thoughts]]\n\nOriginal essay.';
  await notes.ensureLinks(path);
  assert.equal(source.text,'[[Essay - 阅读笔记|Open my thoughts]]\n\nOriginal essay.');
  assert.match(note.text,/返回原文/);
  assert.deepEqual(writes,[expected]);
  await assert.rejects(notes.ensureLinks(other),/没有找到/);
  note.text='Handmade content';
  await assert.rejects(notes.ensureLinks(path),/关联标记/);
  assert.equal(files.get(expected)?.text,'Handmade content');
  assert.deepEqual(writes,[expected]);
});

test('failed first link leaves the new note intact and retry completes only the missing side',async()=>{
  const {notes,reader,source,files,created,writes,interceptProcess}=setup();
  interceptProcess(name=>{assert.equal(name,path);source.text+=' New line.';});
  await assert.rejects(notes.toggle(path,reader),/已新建并保留/);
  assert.equal(source.text,'Original essay. New line.');
  assert.deepEqual(writes,[]);
  assert.deepEqual(created,[expected]);
  const note=files.get(expected)!;
  assert.match(note.text,/返回原文/);
  interceptProcess(()=>{});
  await notes.toggle(path,reader);
  assert.deepEqual(writes,[]);
  await notes.ensureLinks(path);
  assert.deepEqual(writes,[path]);
  assert.equal(readingLinkRanges(note.text).length,1);
  assert.ok(source.text.endsWith('Original essay. New line.'));
});

test('repair rejects an unsaved editor, late external edits, and broken or conflicting links',async()=>{
  const {notes,reader,source,note,writes,panes,interceptProcess}=await legacy();
  await notes.toggle(path,reader);
  panes[0].view.value+=' Unsaved draft.';
  await assert.rejects(notes.ensureLinks(path),/未同步/);
  assert.deepEqual(writes,[]);
  await notes.toggle(path,reader);
  interceptProcess(name=>{if(name===path) source.text+=' Outside edit.';});
  await assert.rejects(notes.ensureLinks(path),/已添加「返回原文」/);
  assert.equal(source.text,'Original essay. Outside edit.');
  assert.ok(note.text.endsWith('My words. Unsaved draft.'));
  interceptProcess(()=>{});
  await notes.ensureLinks(path);
  assert.deepEqual(writes,[expected,path]);
  note.text=note.text.replace('Reading/Essay|','Reading/Other|');
  await assert.rejects(notes.ensureLinks(path),/关联不符/);
  source.text=source.text.replace('阅读笔记]]','Removed');
  await assert.rejects(notes.ensureLinks(path),/损坏/);
  assert.deepEqual(writes,[expected,path]);
});

test('synced wikilinks re-identify a moved pair without a local index and never adopt a mismatched copy',async()=>{
  const {app,notes,reader,source,local,rename,files,created,writes}=setup();
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  rename(path,'Reading/New.md');
  rename(expected,'Other/Journal.md');
  const note=files.get('Other/Journal.md')!;
  source.text=source.text.replace('Reading/Essay - 阅读笔记|','Other/Journal|');
  note.text=note.text.replace('Reading/Essay|','Reading/New|');
  local.clear();
  const restored=new ReadingNotes(app);
  await restored.toggle(source.path,reader);
  assert.equal(restored.sourceFor(note.path),source.path);
  assert.deepEqual(writes,[path]);
  await restored.toggle(source.path,reader);
  local.clear();
  note.text=note.text.replace(/reading-note:v1 [a-z0-9]+/,'reading-note:v1 '+ 'a'.repeat(32));
  await assert.rejects(new ReadingNotes(app).toggle(source.path,reader),/无法核对/);
  assert.deepEqual(created,[expected]);
  assert.deepEqual(writes,[path]);
});

test('a source with unclosed YAML or a missing linked note never receives an extra file',async()=>{
  const {app,notes,reader,source,created,writes,local,remove}=setup();
  source.text='---\ntitle: Test\n';
  await assert.rejects(notes.toggle(path,reader),/属性区/);
  assert.deepEqual(created,[]);
  source.text='Essay.';
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  remove(expected);
  local.clear();
  await assert.rejects(new ReadingNotes(app).toggle(path,reader),/无法核对/);
  assert.deepEqual(created,[expected]);
  assert.deepEqual(writes,[path]);
});

test('source replacement during identity checks does not modify the existing note or restore an unrelated association',async()=>{
  const {app,source,notes,note,reader,writes,created}=await legacy();
  await notes.toggle(path,reader);
  await notes.toggle(path,reader);
  const read=app.vault.read;
  app.vault.read=async file=>{
    if (file.path===expected) source.text='Replaced.';
    return read(file);
  };
  const unchanged=note.text;
  await assert.rejects(notes.ensureLinks(path),/已有变化/);
  assert.equal(note.text,unchanged);
  assert.deepEqual(writes,[]);
  app.vault.read=read;
  source.text='<!-- note-digest:reading-link:v1 '+'a'.repeat(32)+' -->\n\n[[Reading/Other|阅读笔记]]\n\nReplaced.';
  await assert.rejects(notes.toggle(path,reader),/本机关联不符/);
  assert.deepEqual(created,[]);
});
