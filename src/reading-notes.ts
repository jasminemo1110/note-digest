import type { App, MarkdownView, TFile, WorkspaceLeaf } from 'obsidian';
import { digestText, frontmatterEnd } from './anchors';
import { createMarkdownNote, siblingMarkdownPath } from './markdown-export';
import { readingLinkRanges, withReadingLink } from './reading-links';

const INDEX = 'note-digest-reading-notes-v1';
const MARKER = '<!-- note-digest:reading-note:';
type Link = {source: string | null; note: string; id: string};
type NoteLabel = '新建阅读笔记' | '打开阅读笔记' | '收起阅读笔记';

/** Even a damaged marker or a missing local index must not expose the note to article requests. */
export function isReadingNoteText(text: string): boolean {
  return text.includes(MARKER) || readingLinkRanges(text).some(link=>link.label === '返回原文');
}

function marker(text: string) {
  const match = /^<!-- note-digest:reading-note:v1 ([a-f0-9]{32}) ([a-f0-9]{64}) -->[ \t]*\r?$/m.exec(text);
  if (!match || text.indexOf(MARKER) !== text.lastIndexOf(MARKER)) return;
  const newline = text.indexOf('\n',match.index);
  return {id:match[1], origin:match[2], end:newline < 0 ? text.length : newline + 1};
}

function managedLink(text: string) {
  const links = readingLinkRanges(text);
  if (links.length > 1 || links.length !== text.split('<!-- note-digest:reading-link').length - 1) {
    throw new Error('阅读双链标记有重复或损坏，请检查原文和阅读笔记。');
  }
  return links[0];
}

function headerEnd(text: string): number {
  const offset = frontmatterEnd(text);
  if (offset <= 1 && /^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(text)) {
    throw new Error('原文的属性区未闭合，无法安全添加阅读双链。');
  }
  return offset;
}

function validPath(path: unknown): path is string {
  return typeof path === 'string' && /\.md$/i.test(path) && !/[\\:\0\r\n]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}

function inside(path: string, root: string) {
  return path === root || path.startsWith(root + '/');
}

/** Only paths and opaque IDs are indexed. The native Markdown editor owns all edits and saving. */
export class ReadingNotes {
  private links: Link[] = [];
  private panes = new Map<string, WorkspaceLeaf>();
  private pending = new Map<string, Promise<void>>();
  private linking = new Map<string, Promise<void>>();

  constructor(private app: App) {
    let rows: unknown;
    try { rows = app.loadLocalStorage(INDEX); } catch { return; }
    if (!Array.isArray(rows)) return;
    for (const item of rows) {
      if (!item || !validPath(item.note) || (item.source !== null && !validPath(item.source)) ||
          item.source === item.note || typeof item.id !== 'string' || !/^[a-f0-9]{32}$/.test(item.id)) continue;
      if (!this.links.some(link => link.note === item.note || link.id === item.id ||
        (item.source && link.source === item.source))) {
        this.links.push({source:item.source,note:item.note,id:item.id});
      }
    }
  }

  private persist(): void {
    try { this.app.saveLocalStorage(INDEX, this.links); }
    catch { /* Keep the live association. The file also has a recovery marker. */ }
  }

  isNote(path: string): boolean { return this.links.some(row => row.note === path); }

  sourceFor(path: string): string | undefined {
    const source = this.links.find(row => row.note === path)?.source;
    if (source && !this.isNote(source) && this.app.vault.getFileByPath(source)) return source;
  }

  rename(oldPath: string, newPath: string): void {
    let changed = false;
    for (const row of this.links) {
      for (const key of ['source','note'] as const) {
        const path = row[key];
        if (path && inside(path,oldPath)) {
          row[key] = newPath + path.slice(oldPath.length);
          changed = true;
        }
      }
    }
    if (changed) this.persist();
  }

  delete(path: string): void {
    // Retain orphaned notes as private notes, even if another article later reuses the source name.
    let changed = false;
    this.links = this.links.filter(row => {
      if (inside(row.note,path)) { this.panes.delete(row.id); changed = true; return false; }
      if (row.source && inside(row.source,path)) { row.source = null; changed = true; }
      return true;
    });
    if (changed) this.persist();
  }

  private openPane(link: Link): WorkspaceLeaf | undefined {
    const pane = this.panes.get(link.id);
    if (!pane) return;
    if (this.app.workspace.getLeavesOfType('markdown').includes(pane) &&
        (pane.view as MarkdownView).file?.path === link.note) return pane;
    this.panes.delete(link.id);
  }

  label(path: string): NoteLabel {
    const link = this.links.find(row => row.source === path);
    if (!link) return '新建阅读笔记';
    return this.openPane(link) ? '收起阅读笔记' : '打开阅读笔记';
  }

  toggle(path: string, leaf: WorkspaceLeaf, expected: string = this.label(path)): Promise<void> {
    if (this.linking.has(path)) return Promise.reject(new Error('正在补齐阅读双链，请稍后重试。'));
    const active = this.pending.get(path);
    if (active) return active;
    const operation = this.changePane(path,leaf,expected).finally(() => this.pending.delete(path));
    this.pending.set(path,operation);
    return operation;
  }

  private resolve(target: string, from: TFile): TFile | null {
    return this.app.metadataCache?.getFirstLinkpathDest(target,from.path) ??
      this.app.vault.getFileByPath(target + '.md');
  }

  /** Follow the specific linked file first. Legacy notes only have a sibling name and origin hash. */
  private async recover(source: TFile, text: string, origin: string): Promise<Link | undefined> {
    const saved = managedLink(text);
    if (saved) {
      const candidate = this.resolve(saved.target,source);
      const conflict = new Error('无法核对阅读双链指向的笔记，请确认两份文件已同步且关联标记完整。');
      if (!candidate || candidate === source || !validPath(candidate.path) || this.isNote(candidate.path) ||
          this.links.some(row=>row.id === saved.id) || saved.label !== '阅读笔记') throw conflict;
      const body = await this.app.vault.read(candidate);
      const mark = marker(body);
      const back = managedLink(body);
      if (!mark || mark.id !== saved.id || this.app.vault.getFileByPath(candidate.path) !== candidate) throw conflict;
      if (back ? back.id !== saved.id || back.label !== '返回原文' || this.resolve(back.target,candidate) !== source :
          mark.origin !== origin) throw conflict;
      return {source:source.path,note:candidate.path,id:mark.id};
    }
    const stem = siblingMarkdownPath(source.path,'阅读笔记').slice(0,-3);
    let found: Link | undefined;
    for (const file of source.parent?.children ?? []) {
      if (!file.path.startsWith(stem) || !/^(?: \(\d+\))?\.md$/i.test(file.path.slice(stem.length))) continue;
      const candidate = this.app.vault.getFileByPath(file.path);
      if (!candidate || this.isNote(candidate.path)) continue;
      const body = await this.app.vault.read(candidate);
      const mark = marker(body);
      if (mark?.origin !== origin || this.links.some(row => row.id === mark.id)) continue;
      const back = managedLink(body);
      if (back && (back.id !== mark.id || back.label !== '返回原文' || this.resolve(back.target,candidate) !== source)) {
        throw new Error('阅读笔记中的返回链接与原文不符，请检查两份文件。');
      }
      if (found) throw new Error('找到多份具有相同来源的阅读笔记，请先检查原文目录。');
      found = {source:source.path,note:candidate.path,id:mark.id};
    }
    return found;
  }

  private checkEditor(file: TFile, text: string): void {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view as MarkdownView;
      if (view.file === file && view.getMode() === 'source' && view.getViewData() !== text) {
        throw new Error('编辑器尚有未同步的修改，请稍后重试。');
      }
    }
  }

  private addLink(file: TFile, text: string, offset: number, id: string, to: TFile, label: '阅读笔记'|'返回原文') {
    const saved = managedLink(text);
    if (saved) {
      if (saved.id !== id || saved.label !== label || this.resolve(saved.target,file) !== to) {
        throw new Error('已有阅读双链与当前关联不符，请检查原文和阅读笔记。');
      }
      return text;
    }
    // Keep the user's own link and alias. Verify its cached coordinates against the current file.
    const manual = this.app.metadataCache?.getFileCache(file)?.links ?? [];
    if (manual.some(({link,original,position}) => text.slice(position.start.offset,position.end.offset) === original &&
        this.resolve(link.split('#')[0].replace(/\.md$/i,''),file) === to)) return text;
    return withReadingLink(text,offset,id,to.path,label);
  }

  /** An explicit repair never creates a note. Both destinations must be verified before either write. */
  ensureLinks(path: string): Promise<void> {
    if (this.pending.has(path)) return Promise.reject(new Error('正在打开或收起阅读笔记，请稍后重试。'));
    const active = this.linking.get(path);
    if (active) return active;
    const operation = this.repair(path).finally(()=>this.linking.delete(path));
    this.linking.set(path,operation);
    return operation;
  }

  private async repair(path: string) {
    const {vault} = this.app;
    const source = vault.getFileByPath(path);
    if (!source || !validPath(path) || this.isNote(path)) throw new Error('请从 Markdown 原文补齐阅读双链。');
    const text = await vault.read(source);
    if (isReadingNoteText(text)) throw new Error('请从原文补齐阅读双链。');
    let link = this.links.find(row=>row.source === path);
    if (!link) {
      link = await this.recover(source,text,await digestText(path));
      if (!link || source.path !== path || vault.getFileByPath(path) !== source) {
        throw new Error('没有找到可核对的阅读笔记，请先打开阅读笔记。');
      }
      this.links.push(link);
      this.persist();
    }
    await this.writeLinks(source,text,link);
  }

  private async writeLinks(source: TFile, text: string, link: Link, verify?: () => void) {
    const {vault} = this.app;
    const {source:path,note:name,id} = link;
    const note = vault.getFileByPath(name);
    if (!path || !note || note === source) throw new Error('未找到关联的阅读笔记。');
    const body = await vault.read(note);
    if (await vault.read(source) !== text) throw new Error('原文在核对期间已有变化，请重新打开。');
    const mark = marker(body);
    if (!mark || mark.id !== id) throw new Error('阅读笔记关联标记有变化，请检查原文件。');
    const check = () => {
      verify?.();
      if (!this.links.includes(link) || link.source !== path || link.note !== name ||
          vault.getFileByPath(path) !== source || vault.getFileByPath(name) !== note) {
        throw new Error('原文或阅读笔记已切换或移动，请重试。');
      }
    };
    check();
    this.checkEditor(source,text);
    this.checkEditor(note,body);
    const next = this.addLink(source,text,headerEnd(text),id,note,'阅读笔记');
    const back = this.addLink(note,body,mark.end,id,source,'返回原文');
    const write = async (file:TFile, before:string, after:string) => {
      if (before === after) return;
      await vault.process(file,current=>{
        check();
        if (current !== before) throw new Error('文件在写入前有变化，已保留修改，请重试。');
        this.checkEditor(file,current);
        return after;
      });
      check();
      if (await vault.read(file) !== after) throw new Error('保存后文件又有修改，请检查阅读双链。');
    };
    await write(note,body,back);
    try { await write(source,text,next); }
    catch (error) {
      if (back === body) throw error;
      throw new Error('已添加「返回原文」，原文链接未能确认。请检查原文并重试补齐双链。');
    }
  }

  private async changePane(path: string, leaf: WorkspaceLeaf, expected: string): Promise<void> {
    const {workspace,vault} = this.app;
    const source = vault.getFileByPath(path);
    if (!source || !validPath(path) || this.isNote(path)) throw new Error('请从 Markdown 原文打开阅读笔记。');
    if (this.label(path) !== expected) throw new Error('阅读笔记状态已变化，请重新点击。');
    let link = this.links.find(row => row.source === path);
    const pane = link && this.openPane(link);
    if (link && pane) {
      const current = link;
      const view = pane.view as MarkdownView;
      const file = view.file!;
      if (pane.getViewState().pinned) throw new Error('阅读笔记已固定，请先取消固定。');
      // Await the native save before detaching. Never close a tab which has since been repurposed.
      const samePane = () => this.openPane(current) === pane && pane.view === view && view.file === file &&
        vault.getFileByPath(file.path) === file && !pane.getViewState().pinned;
      if (view.getMode() === 'source') {
        let disk = await vault.read(file);
        if (!samePane()) return;
        if (view.getViewData() !== disk) {
          if (view.data !== disk) throw new Error('阅读笔记有其他修改，请确认已同步再收起。');
          await view.save();
          disk = await vault.read(file);
          if (!samePane()) return;
          if (view.getViewData() !== disk) throw new Error('阅读笔记仍有未保存的修改，请稍后再收起。');
        }
      }
      if (!samePane()) return;
      this.panes.delete(link.id);
      pane.detach();
      return;
    }
    const originView = leaf.view;
    const check = () => {
      if (source.path !== path || vault.getFileByPath(path) !== source || leaf.view !== originView ||
          ('file' in originView && originView.file !== source)) throw new Error('原文已切换或移动，请重新打开阅读笔记。');
    };
    const sourceText = await vault.read(source);
    if (isReadingNoteText(sourceText)) throw new Error('请从原文打开阅读笔记。');
    check();
    const saved = managedLink(sourceText);
    if (link && saved && link.id !== saved.id) throw new Error('原文中的阅读双链与本机关联不符，请先核对。');
    let created = false;
    if (!link) {
      if (expected !== '新建阅读笔记') throw new Error('阅读笔记已移动或删除。');
      const base = siblingMarkdownPath(path,'阅读笔记');
      const origin = await digestText(path);
      link = await this.recover(source,sourceText,origin);
      check();
      if (!link) {
        headerEnd(sourceText);
        this.checkEditor(source,sourceText);
        const id = crypto.randomUUID().replaceAll('-','');
        const header = `${MARKER}v1 ${id} ${origin} -->\n`;
        const content = withReadingLink(header,header.length,id,path,'返回原文');
        const note = await createMarkdownNote(vault,base,content,check);
        link = {source:vault.getFileByPath(source.path) === source ? source.path : null,note,id};
        created = true;
      }
      this.links.push(link);
      this.persist();
      if (created) {
        try { await this.writeLinks(source,sourceText,link,check); }
        catch { throw new Error('阅读笔记已新建并保留，原文链接未能确认。请检查原文并重试补齐双链。'); }
      }
    }
    const note = vault.getFileByPath(link.note);
    const text = note && await vault.read(note);
    if (!note || note === source || !text || marker(text)?.id !== link.id) {
      throw new Error('阅读笔记已移动或关联标记有变化，请检查原文件。未覆盖任何内容。');
    }
    check();
    if (link.source !== path || !this.links.includes(link) || vault.getFileByPath(link.note) !== note) {
      throw new Error('阅读笔记已切换或移动，请重试。');
    }
    const editors = workspace.getLeavesOfType('markdown').filter(item => (item.view as MarkdownView).file === note);
    // Revealing another tab in the reader's tab group would hide the very text being studied.
    const existing = editors.find(item => item.parent !== leaf.parent);
    if (!existing && editors.some(item => {
      const view = item.view as MarkdownView;
      return view.getMode() === 'source' && view.getViewData() !== text;
    })) throw new Error('已有阅读笔记尚未同步，请稍后再打开。');
    const target = existing ?? workspace.createLeafBySplit(leaf,'vertical',false);
    if (existing && (existing.view as MarkdownView).getMode() === 'source') {
      await workspace.revealLeaf(existing);
    } else {
      try { await target.openFile(note, {active:true, state:{mode:'source'}, ...(created && {eState:{line:text.split('\n').length-1}})}); }
      catch (error) {
        if (!existing && target.view.getViewType() === 'empty') target.detach();
        throw error;
      }
    }
    if ((target.view as MarkdownView).file === note) this.panes.set(link.id,target);
  }
}
