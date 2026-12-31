import { MarkdownView, Notice, type TFile, type Workspace, type WorkspaceLeaf } from 'obsidian';
import { READER_TYPE, TranslationReader } from './translation-reader';

interface ReturnAction {
  view: MarkdownView;
  file: TFile;
  button: HTMLElement;
  preferred?: TranslationReader;
  target: WorkspaceLeaf;
}

/** One route per source pane. Revealing the existing tab preserves its layout and reading position. */
export class ReaderReturn {
  private actions = new Map<WorkspaceLeaf, ReturnAction>();
  private stopped = false;

  remember(source: WorkspaceLeaf, reader: WorkspaceLeaf): void {
    if (!(source.view instanceof MarkdownView) || !(reader.view instanceof TranslationReader) ||
        !source.view.file || reader.view.article?.path !== source.view.file.path) return;
    // The source may have just been opened in a new tab.
    if (source.view.app?.workspace) this.sync(source.view.app.workspace);
    const action = this.actions.get(source);
    if (action && action.view === source.view && action.file === source.view.file) {
      action.preferred = reader.view;
    }
  }

  sync(workspace: Workspace): void {
    if (this.stopped) return;
    const readers = workspace.getLeavesOfType?.(READER_TYPE) ?? [];
    const stale = new Set(this.actions.keys());
    for (const source of workspace.getLeavesOfType?.('markdown') ?? []) {
      const {view} = source;
      if (!(view instanceof MarkdownView) || !view.file || typeof view.addAction !== 'function') continue;
      const file = view.file;
      const matching = readers.filter(leaf => leaf.view instanceof TranslationReader && leaf.view.article?.path === file.path);
      if (!matching.length) continue;
      stale.delete(source);
      const previous = this.actions.get(source);
      const sameSource = previous?.view === view && previous.file === file;
      const remembered = sameSource && matching.find(leaf => leaf.view === previous.preferred);
      const target = remembered || matching.find(leaf => leaf.view instanceof TranslationReader && leaf.view.wholeArticle) || matching[0];
      if (sameSource && view.containerEl.contains(previous.button)) {
        previous.target = target;
        if (!remembered) previous.preferred = undefined;
        continue;
      }
      previous?.button.remove();
      const button = view.addAction('book-open-text', '回到阅读页', async () => {
        // A click can arrive before a file-open or layout event, or after the old action was removed.
        if (this.actions.get(source)?.button !== button) return;
        this.sync(workspace);
        const action = this.actions.get(source);
        if (action?.button !== button) return;
        try { await workspace.revealLeaf(action.target); }
        catch { new Notice('无法切回阅读页，请从原文重新打开「阅读本文」。'); }
      });
      button.classList.add('note-digest-reader-return');
      button.append('回到阅读页');
      this.actions.set(source,{view,file,button,target,preferred:remembered ? previous.preferred : undefined});
    }
    for (const source of stale) {
      this.actions.get(source)?.button.remove();
      this.actions.delete(source);
    }
  }

  destroy(): void {
    this.stopped = true;
    for (const {button} of this.actions.values()) button.remove();
    this.actions.clear();
  }
}
