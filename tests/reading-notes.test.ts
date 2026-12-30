import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {App, WorkspaceLeaf} from 'obsidian';
import {ReadingNotes, isReadingNoteText} from '../src/reading-notes';

const path = 'Reading/Essay.md';
const other = 'Reading/Other.md';
const expected = 'Reading/Essay - 阅读笔记.md';

function setup() {
  type File = {path:string; text:string; parent:{children:File[]}};
  const files = new Map<string, File>();
  const created: string[] = [];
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
  const vault = {
    getFileByPath:(key:string)=>files.get(key) ?? null,
    getAbstractFileByPath:(key:string)=>files.get(key) ?? null,
    read:async (file:File)=>file.text,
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
  return {app,files,created,local,put,source,reader,panes,notes,rename,remove,
    interceptCreate:(hook:typeof beforeCreate)=>beforeCreate=hook,
    interceptSave:(hook:typeof beforeSave)=>beforeSave=hook};
}

test('reading alone is read-only, double-click creates one editable sibling, and native saves survive reopening',async()=>{
  const {app,notes,reader,created,source,files,local,panes}=setup();
  assert.equal(notes.label(path),'新建阅读笔记');
  assert.equal(created.length,0);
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
  assert.equal(source.text,'Original essay.');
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
