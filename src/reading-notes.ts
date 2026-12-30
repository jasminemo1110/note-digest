import type { App, MarkdownView, TFile, WorkspaceLeaf } from 'obsidian';
import { digestText } from './anchors';
import { createMarkdownNote, siblingMarkdownPath } from './markdown-export';

const INDEX = 'note-digest-reading-notes-v1';
const MARKER = '<!-- note-digest:reading-note:';
type Link = {source: string | null; note: string; id: string};
type NoteLabel = '新建阅读笔记' | '打开阅读笔记' | '收起阅读笔记';

/** Even a damaged marker or a missing local index must not expose the note to article requests. */
export function isReadingNoteText(text: string): boolean {
  return text.includes(MARKER);
}

function marker(text: string) {
  const match = /^<!-- note-digest:reading-note:v1 ([a-f0-9]{32}) ([a-f0-9]{64}) -->[ \t]*\r?$/m.exec(text);
  if (match && text.indexOf(MARKER) === text.lastIndexOf(MARKER)) return {id:match[1], origin:match[2]};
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
    const active = this.pending.get(path);
    if (active) return active;
    const operation = this.changePane(path,leaf,expected).finally(() => this.pending.delete(path));
    this.pending.set(path,operation);
    return operation;
  }

  /** Check only possible sibling names, never the rest of the vault. Never adopt an unmarked file. */
  private async recover(source: TFile, base: string, origin: string): Promise<Link | undefined> {
    const stem = base.slice(0,-3);
    let found: Link | undefined;
    for (const file of source.parent?.children ?? []) {
      if (!file.path.startsWith(stem) || !/^(?: \(\d+\))?\.md$/i.test(file.path.slice(stem.length))) continue;
      const candidate = this.app.vault.getFileByPath(file.path);
      if (!candidate || this.isNote(candidate.path)) continue;
      const mark = marker(await this.app.vault.read(candidate));
      if (mark?.origin !== origin || this.links.some(row => row.id === mark.id)) continue;
      if (found) throw new Error('找到多份具有相同来源的阅读笔记，请先检查原文目录。');
      found = {source:source.path,note:candidate.path,id:mark.id};
    }
    return found;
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
    if (isReadingNoteText(await vault.read(source))) throw new Error('请从原文打开阅读笔记。');
    check();
    let created = false;
    if (!link) {
      if (expected !== '新建阅读笔记') throw new Error('阅读笔记已移动或删除。');
      const base = siblingMarkdownPath(path,'阅读笔记');
      const origin = await digestText(path);
      link = await this.recover(source,base,origin);
      check();
      if (!link) {
        const id = crypto.randomUUID().replaceAll('-','');
        const note = await createMarkdownNote(vault,base,`${MARKER}v1 ${id} ${origin} -->\n\n`,check);
        link = {source:vault.getFileByPath(source.path) === source ? source.path : null,note,id};
        created = true;
      }
      this.links.push(link);
      this.persist();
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
      try { await target.openFile(note, {active:true, state:{mode:'source'}, ...(created && {eState:{line:2}})}); }
      catch (error) {
        if (!existing && target.view.getViewType() === 'empty') target.detach();
        throw error;
      }
    }
    if ((target.view as MarkdownView).file === note) this.panes.set(link.id,target);
  }
}
