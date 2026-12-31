import { FileView, ItemView, MarkdownView, MarkdownRenderChild, Notice, Plugin, TFile, requestUrl, type Editor, type WorkspaceLeaf } from 'obsidian';
import { canCollectSelection, normalizeWordLookup, readingSnapshot, samePdfVersion, snapshot, translationInsertion, wordAnnotationRemoval, type DigestSelection, type InsertionReceipt, type PdfSelection, type SelectionSnapshot, type SidebarSelection, type Action } from './core';
import { cachedArticleOverview, digest, requestDeepSeekCalloutTitle, summarizeArticle, translateParagraphs, translatePdfPage } from './provider';
import { articleFileSource, articleFinished, overviewInsertion, planArticleSummary, planSelectedSummary, readerSourceShift, rebaseAfterOverview, sectionAt, selectDigestBatch, translationChunks, type ArticlePart, type ArticleSummary } from './article-summary';
import { isLongSelection, type ParagraphTranslation } from './reading-layout';
import { DigestSettings } from './settings';
import { DigestView, VIEW_TYPE } from './view';
import { collectionFeedback, CollectionStore, loadCollection, type Kind, type LearningRecord, type SaveTarget, type SaveUndo, type StoragePort } from './collection';
import { vaultStorage } from './vault-storage';
import { applyHighlights, clearHighlights, highlightRanges, tableHighlightRanges } from './highlights';
import { articleBody, locateAnchor, SECTION_TRANSLATION_CALLOUT, SUMMARY_CALLOUT } from './anchors';
import type { DigestResult } from './core';
import { articleRange, isSelectionControl, readingShortcut, sidebarSelection } from './reading-actions';
import type { RenderedSection, TableCellPosition } from './markdown-source';
import { appendClaudianCalloutToWordNote, CLAUDIAN_VIEW, insertClaudianCallout, insertClaudianCalloutInWordNote, readClaudianCodexModel, readClaudianNote, watchClaudian, type ClaudianCalloutPosition, type ClaudianSaveMode } from './claudian-callout';
import { appendClaudianDraft, getClaudian } from './claudian-draft';
import { resolveCalloutTitle, type CalloutTitleInput } from './claudian-title';
import { requestCodexCalloutTitle } from './codex-callout-title';
import { cachedArticleProfile, prepareArticleProfile } from './article-profile';
import { articleMaterialMarkdown, MATERIAL_LABELS, type ArticlePane } from './article-material';
import { createMarkdownNote, siblingMarkdownPath } from './markdown-export';
import { articleForReading, rememberArticleInline, restoreOverview } from './article-scope';
import { reviewArticleScope } from './article-scope-dialog';
import { ResultCache } from './result-cache';
import { planArticleTranslation, selectTranslationVolume, translateArticle, type ArticleTranslation, type TranslationPlan } from './article-translation';
import { currentReaderLookup, readArticleLocally, type ArticleReading } from './article-reader';
import { ReadingNotes, isReadingNoteText } from './reading-notes';
import { ReaderReturn } from './reader-return';
import { TranslationReader, READER_TYPE, firstTranslation } from './translation-reader';
import { TranslationLibrary } from './translation-library';
import { createTranslationNote, getTranslationRows, translationExport, type TranslationSource } from './translation-export';
import { TranslationFolds } from './translation-folds';
import { changeArticleTranslation, changeSectionTranslation } from './section-translation';
import { WORD_NOTE_FOLDER } from './word-vocabulary';
import { isPdfTextRange, locatePdfRange, parsePdfSourceLink, pdfSelection, waitForPdfTextLayer } from './pdf-selection';
import { flashPdfRange, watchPdfHighlights } from './pdf-highlights';
import { currentPdfPage, pdfPageParagraphs, type PdfPageSource, type PdfPageTranslation } from './pdf-page';

type CodeMirrorEditor = Editor & {cm?: {posAtDOM(node: Node, offset?: number): number}};
type SelectionAction = {label: string; activate: () => void};
type ResultNavigation = 'new' | {view: DigestView; region: HTMLElement};
type SelectionRead<T extends DigestSelection = DigestSelection> = {selection: T; navigation?: ResultNavigation};
type PanelSelection = SelectionRead<SidebarSelection | SelectionSnapshot>;

export default class NoteDigestPlugin extends Plugin {
  collection!: CollectionStore;
  private storage!: StoragePort;
  resultCache!: ResultCache;
  get secretName(): string { return this.collection.secretName; }
  private generation = 0;
  private readingNotes!: ReadingNotes;
  private readonly readerReturn = new ReaderReturn();
  private readerOpenVersion = 0;
  private readonly readerRefresh = new WeakMap<TranslationReader, number>();
  get actionVersion(): number { return this.generation; }
  private readonly exporting = new Set<string>();
  readonly translationLibrary = new TranslationLibrary();
  private readonly translationFolds = new TranslationFolds();
  private stopped = false;
  private quoteBusy = false;
  private articleJob?: {generation: number; path: string; full: boolean; stop: () => void};
  private summaryJob?: { generation: number; path: string; selection?: DigestSelection; batchIndex?: number; cancelled: boolean };
  private renderedSections = new WeakMap<HTMLElement, RenderedSection & {path: string}>();
  private selectionActions?: HTMLElement;
  private pdfJump?: AbortController;
  private pdfPageJob?: {target: Pick<PdfPageSource,'path'|'page'>; controller: AbortController; generation: number};
  private clearPdfFlash?: () => void;
  private pdfHighlights = new Map<FileView, {file: TFile; overlay: ReturnType<typeof watchPdfHighlights>}>();
  private calloutSource?: {view: MarkdownView; file: TFile; position: Promise<ClaudianCalloutPosition | undefined>};
  private calloutBusy = false;
  private calloutTitleRequest?: AbortController;
  private claudianPanes = new Map<HTMLElement, () => void>();
  private recentClaudianLeaf?: WorkspaceLeaf;
  async onload(): Promise<void> {
    this.stopped = false;
    this.resultCache = new ResultCache({
      load: key => this.app.loadLocalStorage(key),
      save: (key, value) => this.app.saveLocalStorage(key, value),
    });
    const data = await this.loadData();
    this.readingNotes = new ReadingNotes(this.app);
    this.storage = vaultStorage(this.app, value => this.saveData(value));
    this.collection = new CollectionStore(loadCollection(data), this.storage);
    this.registerView(VIEW_TYPE, leaf => new DigestView(leaf, this));
    this.registerView(READER_TYPE, leaf => new TranslationReader(leaf, this));
    this.addSettingTab(new DigestSettings(this.app, this));
    this.addRibbonIcon('book-open-text', '打开 Note Digest', () => { void this.openPanel(); });
    this.addCommand({ id: 'open-learning-panel', name: '打开学习侧栏', callback: () => { void this.openPanel(); } });
    this.addCommand({ id: 'digest-selection', name: 'Digest 选中内容', callback: () => { void this.capture(); } });
    this.addCommand({id:'read-article', name:'阅读本文', checkCallback:checking=>{
      const file = this.currentSourceFile();
      if (!file || file.extension !== 'md' || this.collection.isLearningNote(file.path)) return false;
      if (!checking) void this.openCurrentReader();
      return true;
    }});
    this.addCommand({id:'link-reading-note',name:'补上阅读笔记双链',checkCallback:checking=>{
      const file = this.currentSourceFile();
      if (!file || file.extension !== 'md' || this.collection.isLearningNote(file.path)) return false;
      if (!checking) void this.linkReadingNote(file.path);
      return true;
    }});
    this.addCommand({id:'translate-article', name:'翻译全文', checkCallback: checking => {
      const file = this.currentSourceFile();
      if (!file || file.extension !== 'md' || this.collection.isLearningNote(file.path)) return false;
      if (!checking) void this.translateCurrentArticle();
      return true;
    }});
    this.addCommand({ id:'open-article-profile', name:'查看本地文章资料', callback: () => { void this.openArticleProfile(); } });
    this.addCommand({ id:'review-article-scope', name:'核对文章正文与中文批注', callback: () => { void this.checkReadingScope(); } });
    this.addCommand({ id: 'summarize-article', name: 'Digest 全文', callback: () => { void this.summarizeCurrentArticle(); } });
    for (const expanded of [true, false]) {
      this.addCommand({
        id: expanded ? 'expand-translations' : 'collapse-translations',
        name: expanded ? '展开本文所有译文' : '收起本文所有译文',
        checkCallback: checking => {
          if (this.currentSourceFile()?.extension !== 'md') return false;
          if (!checking) this.setTranslationFolds(expanded);
          return true;
        },
      });
    }
    this.addCommand({ id:'translate-pdf-page', name:'翻译 PDF 本页', checkCallback:checking => {
      if (!this.activePdfView()) return false;
      if (!checking) void this.translateCurrentPdfPage();
      return true;
    }});
    this.addCommand({ id: 'save-quote-selection', name: '收藏选中金句到末尾及独立笔记', callback: () => { void this.capture('quote'); } });
    this.addCommand({ id: 'index-word-families', name: '更新旧单词笔记的同族词列', callback: () => {
      const paths = this.app.vault.getMarkdownFiles().filter(file => file.path.startsWith(WORD_NOTE_FOLDER)).map(file => file.path);
      void this.collection.indexExistingWordFamilies(paths).then(({updated, failed}) => {
        const pending = failed.length ? `\n未能更新 ${failed.length} 篇，可保存编辑后重试。\n${failed.join('\n')}` : '';
        new Notice(`已更新 ${updated} 篇单词笔记的同族词列。${pending}`);
      });
    } });
    this.addCommand({ id: 'split-word-notes', name: '将旧独立学习笔记拆为单词笔记', callback: () => {
      void this.collection.splitWordNotes().then(async ({moved, notes, failures}) => {
        const pending = failures.length ? `\n另有 ${failures.length} 张需要检查，可再运行此命令。${failures.map(failure => '\n' + failure.message).join('')}` : '';
        const sidebar = await this.collection.copyLegacySidebarWords();
        const copied = sidebar?.cards ? `\n已核对 ${sidebar.cards} 张旧侧栏词卡的新副本。` : '';
        new Notice(`已将 ${moved} 张文章词卡移入 ${notes} 篇单词笔记。${pending}${copied}`);
      }).catch(error => new Notice(error instanceof Error ? error.message : '无法拆分独立学习笔记。'));
    } });
    this.app.workspace.onLayoutReady(() => {
      if (this.stopped) return;
      this.watchClaudianPanes();
      this.syncTranslationFolds();
      this.refreshHighlights();
    });
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      this.refreshReadingTools();
      this.watchClaudianPanes();
      this.syncTranslationFolds();
      this.syncPdfHighlights();
    }));
    this.registerDomEvent(document, 'keyup', event => {
      const extendsSelection = event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key);
      if (extendsSelection || (event.target instanceof Element && event.target.closest('.cm-content'))) {
        this.rememberCalloutSource(event.target);
      }
      if (!extendsSelection) return;
      this.removeSelectionActions();
      const selection = window.getSelection();
      if (selection && !this.offerResultActions(selection) && this.pdfViewForSelection(selection)) this.offerPdfAction(selection);
    });
    this.registerDomEvent(document, 'keydown', event => {
      if (!/^[dn]$/i.test(event.key)) return;
      const selection = window.getSelection();
      const view = this.articleViewForSelection(selection);
      const pdf = this.pdfViewForSelection(selection);
      const sidebar = pdf ? undefined : this.readSidebarSelection(selection, false);
      const target = event.target instanceof Element ? event.target : null;
      const action = readingShortcut(event, {
        reading: !!pdf || !!sidebar || view?.getMode() === 'preview',
        selectionInside: !!pdf || !!sidebar || !!view,
        editable: isSelectionControl(target) || !!document.querySelector('.modal-container'),
      });
      if (!action || ((sidebar || pdf) && action === 'quote')) return;
      event.preventDefault(); event.stopPropagation(); this.removeSelectionActions();
      void this.capture(action);
    });
    this.registerDomEvent(document, 'mouseup', event => {
      if (this.selectionActions?.contains(event.target as Node)) return;
      this.rememberCalloutSource(event.target);
      this.removeSelectionActions();
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount) return;
      if (this.offerResultActions(selection)) return;
      if (this.pdfViewForSelection(selection)) { this.offerPdfAction(selection); return; }
      if (!this.readSidebarSelection(selection, false) && !this.articleViewForSelection(selection)) return;
      this.showSelectionActions(selection.getRangeAt(0), [{label:'Digest', activate: () => { void this.capture(); }}]);
    });
    this.registerDomEvent(document, 'scroll', event => {
      if (this.selectionActions?.classList.contains('note-digest-pdf-selection') && event.target instanceof Element &&
          event.target.closest('.workspace-leaf-content[data-type="pdf"]')) this.removeSelectionActions();
    }, {capture:true, passive:true});
    this.registerDomEvent(document, 'click', event => this.openPdfSourceLink(event), true);
    this.registerMarkdownPostProcessor(async (element, context) => {
      if (this.collection.isLearningNote(context.sourcePath)) {
        for (const link of element.querySelectorAll<HTMLAnchorElement>('a.internal-link')) {
          const href = link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';
          if (parsePdfSourceLink(href, true)) link.dataset.noteDigestPdfSource = context.sourcePath;
        }
      }
      const section = context.getSectionInfo(element);
      if (section) this.renderedSections.set(element, {path: context.sourcePath, lineStart: section.lineStart, lineEnd: section.lineEnd, text: section.text});
      const records = this.collection.recordsFor(context.sourcePath);
      if (!records.length) return;
      const file = this.app.vault.getAbstractFileByPath(context.sourcePath);
      if (!(file instanceof TFile)) return;
      const source = await this.app.vault.cachedRead(file);
      if (this.stopped) return;
      const info = context.getSectionInfo(element);
      if (!info) return;
      const tables = element.matches('table') ? [element as HTMLTableElement] : Array.from(element.querySelectorAll('table'));
      const tableHighlights = tables.length === 1 ? await tableHighlightRanges(source, info, tables[0], records) : undefined;
      if (this.stopped) return;
      const child = new MarkdownRenderChild(element);
      child.register(() => clearHighlights(element)); context.addChild(child);
      if (tableHighlights) for (const [cell, ranges] of tableHighlights) applyHighlights(cell, ranges);
      const candidates = element.matches('p') ? [element] : Array.from(element.querySelectorAll('p'));
      for (const paragraph of candidates) {
        if (paragraph.closest('pre, code, .internal-embed')) continue;
        if (candidates.filter(other => other.textContent === paragraph.textContent).length !== 1) continue;
        applyHighlights(paragraph, highlightRanges(source, info.lineStart, info.lineEnd, paragraph.textContent ?? '', records));
      }
    });
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.readingNotes.rename(oldPath,file.path);
      this.refreshReadingTools();
      this.markReadersChanged(oldPath);
      void this.collection.rename(oldPath, file.path).then(() => this.refreshHighlights()).catch(() => new Notice('收藏来源路径更新失败，请重新加载后检查。'));
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      this.readingNotes.delete(file.path);
      this.refreshReadingTools();
      this.markReadersChanged(file.path);
      void this.collection.rename(file.path, null).then(() => this.refreshHighlights()).catch(() => new Notice('收藏来源状态更新失败。'));
    }));
    this.registerEvent(this.app.vault.on('modify', file => {
      this.markReadersChanged(file.path);
      if (file instanceof TFile && file.extension.toLowerCase() === 'pdf') this.syncPdfHighlights(source => source === file);
    }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      this.removeSelectionActions();
      if (leaf?.view.getViewType() === CLAUDIAN_VIEW) this.recentClaudianLeaf = leaf;
      this.refreshReadingTools();
      if (leaf?.view instanceof MarkdownView || leaf?.view instanceof TranslationReader) {
        this.stopIfSourceChanged();
      }
      if (leaf?.view instanceof MarkdownView && leaf.view !== this.calloutSource?.view) this.calloutSource = undefined;
    }));
    this.registerEvent(this.app.workspace.on('file-open', file => {
      this.syncTranslationFolds();
      this.syncPdfHighlights();
      this.refreshReadingTools();
      this.stopIfSourceChanged();
      if (file && file !== this.calloutSource?.file) this.calloutSource = undefined;
    }));
  }
  onunload(): void {
    this.readerReturn.destroy();
    this.stopped = true; this.generation++; this.removeSelectionActions();
    this.pdfJump?.abort(); this.clearPdfFlash?.();
    this.stopPdfPageTranslation();
    for (const {overlay} of this.pdfHighlights.values()) overlay.dispose();
    this.pdfHighlights.clear();
    this.translationFolds.destroy();
    this.translationLibrary.clear();
    this.calloutTitleRequest?.abort();
    for (const cleanup of this.claudianPanes.values()) cleanup();
    this.claudianPanes.clear();
    this.calloutSource = undefined;
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) if (leaf.view instanceof MarkdownView) clearHighlights(leaf.view.contentEl);
  }
  private syncTranslationFolds(): void {
    const roots: HTMLElement[] = [];
    for (const {view} of this.app.workspace.getLeavesOfType('markdown')) {
      if (!(view instanceof MarkdownView) || !view.file) continue;
      roots.push(view.contentEl);
      this.translationFolds.refresh(view.contentEl, view.file.path);
    }
    this.translationFolds.prune(roots);
  }
  setTranslationFolds(expanded: boolean): void {
    const file = this.currentSourceFile();
    if (!file || file.extension !== 'md') return;
    for (const {view} of this.app.workspace.getLeavesOfType('markdown')) {
      if (view instanceof MarkdownView && view.file === file) {
        this.translationFolds.setAll(view.contentEl, file.path, expanded);
      }
    }
  }
  refreshHighlights(path?: string): void {
    this.syncPdfHighlights(file => !path || file.path === path);
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      // A Markdown view can reuse its existing preview when returning from edit mode.
      if (leaf.view instanceof MarkdownView && (!path || leaf.view.file?.path === path)) leaf.view.previewMode.rerender(true);
    }
  }
  private syncPdfHighlights(refresh?: (file: TFile) => boolean): void {
    if (this.stopped) return;
    const views = new Map<FileView, TFile>();
    for (const {view} of this.app.workspace.getLeavesOfType('pdf')) {
      if (view instanceof FileView && view.file?.extension.toLowerCase() === 'pdf') views.set(view, view.file);
    }
    for (const [view, {file, overlay}] of this.pdfHighlights) {
      if (views.get(view) === file) continue;
      overlay.dispose();
      this.pdfHighlights.delete(view);
    }
    for (const [view, file] of views) {
      const current = this.pdfHighlights.get(view);
      if (current && !refresh?.(file)) continue;
      const cards = this.collection.recordsFor(file.path).flatMap(({anchor, pdf}) => pdf ? [{anchor,pdf}] : []);
      if (!cards.length) {
        current?.overlay.dispose();
        this.pdfHighlights.delete(view);
      } else if (current) current.overlay.refresh(file.stat, cards);
      else this.pdfHighlights.set(view, {file, overlay:watchPdfHighlights(view.contentEl, file.stat, cards)});
    }
  }
  async collect(selection: SelectionSnapshot | PdfSelection, result: DigestResult, kind: Kind, target: SaveTarget) {
    const report = await this.collection.save(selection, result, kind, target);
    this.refreshHighlights(selection.path);
    return {...collectionFeedback(report), undo: report.undo};
  }
  async undoCollectionSave(undo: SaveUndo | string): Promise<{text: string; complete: boolean}> {
    try {
      const report = await this.collection.undoSave(undo);
      if (!report) return {text: '这次保存已无法撤销。', complete: true};
      if (report.complete) return {text: '已撤销本次保存。', complete: true};
      const details = report.targets.filter(target => !target.ok).map(target => `${target.path}：${target.message}`);
      return {text: ['撤销尚未完成，可重试。', ...details].join('\n'), complete: false};
    } finally { this.refreshHighlights(); }
  }
  async removeHighlight(id: string): Promise<void> {
    await this.collection.deactivate(id); this.refreshHighlights();
    new Notice('已取消收藏高亮；已写入的笔记保留，避免删除你的编辑。');
  }
  async removeNotes(id: string): Promise<string> {
    try {
      const report=await this.collection.removeNotes(id);
      return report.targets.map(target=>`${target.ok?'✓':'未完成'} ${target.path}：${target.message}`).join('\n');
    } finally { this.refreshHighlights(); }
  }
  async revealRecord(path: string, id: string): Promise<void> {
    const record = this.collection.recordsFor(path,true).find(record => record.id === id);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (record?.pdf && file instanceof TFile) {
      await this.revealPdfRecord(file, record);
      return;
    }
    if (!record || record.unlocated || !(file instanceof TFile)) { new Notice('原文位置不可用。'); return; }
    const source = await this.app.vault.read(file);
    const offset = locateAnchor(source, record.anchor);
    if (offset === null) { new Notice('原段落已变化或有重复，无法准确定位；收藏快照仍保留。'); return; }
    const line = source.slice(0, offset).split('\n').length - 1;
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file, {eState: {line}});
    const view = leaf.view;
    if (record.kind === 'expression' && view instanceof MarkdownView && view.file === file && view.getMode() === 'source' &&
        view.editor.getValue() === source) {
      const from = view.editor.offsetToPos(offset);
      const to = view.editor.offsetToPos(offset + record.anchor.text.length);
      view.editor.setSelection(from, to);
      view.editor.scrollIntoView({from, to}, true);
    }
  }
  private openPdfSourceLink(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    const link = this.pdfSourceLinkAt(event.target);
    if (!link) return;
    const {source, notePath, label} = link;
    if (!source.id && label !== `返回 PDF 第 ${source.page} 页`) return;
    const record = this.collection.pdfRecordForLink(notePath, source.path, source.page, source.id);
    const file = record && this.app.vault.getFileByPath(source.path);
    if (!file || !record) return;
    event.preventDefault(); event.stopPropagation();
    void this.revealPdfRecord(file, record, event.metaKey || event.ctrlKey);
  }
  private pdfSourceLinkAt(target: Element) {
    const rendered = target.closest<HTMLAnchorElement>('a[data-note-digest-pdf-source]');
    if (rendered) {
      const source = parsePdfSourceLink(rendered.getAttribute('data-href') ?? rendered.getAttribute('href') ?? '', true);
      const notePath = rendered.dataset.noteDigestPdfSource;
      if (source && notePath) return {source, notePath, label:rendered.textContent?.trim()};
      return;
    }
    const editorLink = target.closest('.cm-link .cm-underline');
    if (!editorLink) return;
    const view = this.articleViewContaining(editorLink);
    if (!view?.file || view.getMode() !== 'source' || !this.collection.isLearningNote(view.file.path)) return;
    const editor = view.editor as CodeMirrorEditor;
    try {
      const offset = editor.cm?.posAtDOM(editorLink);
      if (offset === undefined) return;
      const line = editor.getLine(editor.offsetToPos(offset).line);
      const match = /^\[(返回 PDF [^\]]+)\]\((\/[^)]+)\)$/.exec(line.trim());
      if (!match) return;
      const source = parsePdfSourceLink(match[2]);
      if (source) return {source, notePath:view.file.path, label:match[1]};
    } catch { /* Let Obsidian handle links outside a generated source line. */ }
  }
  private async revealPdfRecord(file: TFile, record: LearningRecord, newTab = false): Promise<void> {
    const position = record.pdf;
    if (!position) return;
    this.pdfJump?.abort(); this.clearPdfFlash?.();
    const job = new AbortController();
    this.pdfJump = job;
    const version = {...file.stat};
    const {workspace} = this.app;
    const leaf = workspace.getLeaf(newTab ? 'tab' : false);
    try {
      await leaf.openFile(file, {active:true, eState:{subpath:`#page=${position.page}`}});
      const view = leaf.view;
      if (job.signal.aborted || !(view instanceof FileView) || view.file !== file || view.getViewType() !== 'pdf') return;
      const layer = await waitForPdfTextLayer(view.contentEl, position.page, job.signal);
      if (job.signal.aborted || leaf.view !== view || view.file !== file || workspace.getMostRecentLeaf() !== leaf) return;
      const range = layer && samePdfVersion(version, file.stat) ? locatePdfRange(layer, record.anchor, position.offset,
        !!position.version && samePdfVersion(position.version, version)) : undefined;
      if (range) this.clearPdfFlash = flashPdfRange(range);
      else new Notice('已打开来源页。原词或原句的位置无法确认，收藏仍保留。');
    } catch {
      if (!job.signal.aborted) new Notice('无法打开 PDF 来源，请检查文件是否仍在仓库中。');
    } finally {
      if (this.pdfJump === job) this.pdfJump = undefined;
    }
  }
  private removeSelectionActions(): void { this.selectionActions?.remove(); this.selectionActions = undefined; }
  private showSelectionActions(range: Range, actions: SelectionAction[], pdf = false): void {
    this.removeSelectionActions();
    const rect = range.getBoundingClientRect();
    const group = document.body.createDiv({cls:'note-digest-selection', attr:{role:'group','aria-label':'选区操作'}});
    if (pdf) group.classList.add('note-digest-pdf-selection');
    for (const {label, activate} of actions) {
      const button = group.createEl('button', {text:label});
      button.onmousedown = event => event.preventDefault();
      button.onclick = () => {
        this.removeSelectionActions();
        activate();
      };
    }
    const maxLeft = window.innerWidth - group.offsetWidth - 8;
    const maxTop = window.innerHeight - group.offsetHeight - 8;
    let left = rect.left;
    let top = rect.bottom + 6;
    if (pdf && (top > maxTop || rect.top < 56)) {
      // Other PDF toolbars can occupy the space above the selection or flip below it near the top.
      const right = rect.right + 8;
      const before = rect.left - group.offsetWidth - 8;
      if (right <= maxLeft || before >= 8) {
        left = right <= maxLeft ? right : before;
        top = rect.top;
      } else {
        top = top > maxTop ? rect.top - group.offsetHeight - 58 : rect.bottom + 54;
      }
    }
    group.style.left = Math.max(8, Math.min(left, maxLeft)) + 'px';
    group.style.top = Math.max(8, Math.min(top, maxTop)) + 'px';
    this.selectionActions = group;
  }
  private offerPdfAction(selection: Selection): void {
    this.showSelectionActions(selection.getRangeAt(0), [{label:'Digest', activate: () => { void this.capture(); }}], true);
  }
  private offerResultActions(selection: Selection): boolean {
    if (selection.isCollapsed) return false;
    for (const {view} of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (!(view instanceof DigestView)) continue;
      const result = view.resultExcerpt(selection);
      if (!result) continue;
      const {region, digest, excerpt} = result;
      const actions: SelectionAction[] = [];
      if (digest) actions.push({label:'Digest', activate: () => {
        if (region.isConnected) void this.capture('digest', {selection:digest, navigation:{view, region}});
      }});
      if (getClaudian(this.app)) actions.push({label:'问 Claudian', activate: () => {
        if (!region.isConnected) return;
        void appendClaudianDraft(this.app, excerpt, this.recentClaudianLeaf)
          .catch(error => new Notice(error instanceof Error ? error.message : '无法把选段加入 Claudian 草稿。'));
      }});
      if (!actions.length) return false;
      this.showSelectionActions(selection.getRangeAt(0), actions);
      return true;
    }
    return false;
  }
  private watchClaudianPanes(): void {
    const leaves = this.app.workspace.getLeavesOfType(CLAUDIAN_VIEW);
    const roots = new Set(leaves.map(leaf => leaf.view.containerEl));
    for (const [root, cleanup] of this.claudianPanes) {
      if (roots.has(root)) continue;
      cleanup();
      this.claudianPanes.delete(root);
    }
    for (const {view} of leaves) {
      if (this.claudianPanes.has(view.containerEl)) continue;
      const cleanup = watchClaudian(view.containerEl, (message, mode) => {
        void this.saveClaudianCallout(view, message, mode);
      });
      this.claudianPanes.set(view.containerEl, cleanup);
    }
  }
  private rememberCalloutSource(target: EventTarget | null): void {
    if (target instanceof Node) this.setCalloutSource(this.articleViewContaining(target), window.getSelection());
  }
  private setCalloutSource(view: MarkdownView | undefined, selection: Selection | null): void {
    const file = view?.file;
    if (!view || !file) return;
    const editor = view.getMode() === 'source' ? view.editor : undefined;
    const wordNote = this.collection.isWordNote(file.path);
    if (wordNote && !editor?.hasFocus() && this.articleViewForSelection(selection) !== view) {
      if (this.calloutSource?.file === file) this.calloutSource = undefined;
      return;
    }
    const focusedEditor = editor?.hasFocus() ? editor : undefined;
    const singleCursor = focusedEditor?.listSelections().length === 1;
    let position: Promise<ClaudianCalloutPosition | undefined>;
    if (wordNote && focusedEditor && !singleCursor) position = Promise.resolve(undefined);
    else if (focusedEditor && singleCursor && !selection?.toString().trim() && !focusedEditor.getSelection() &&
        (wordNote || !this.collection.isLearningNote(file.path))) {
      position = Promise.resolve({path: file.path, source: focusedEditor.getValue(), offset: focusedEditor.posToOffset(focusedEditor.getCursor())});
    } else position = this.readArticleSelection(selection, view, false, wordNote).catch(() => undefined);
    this.calloutSource = {view, file, position};
  }
  private async saveClaudianCallout(view: object, message: HTMLElement, mode: ClaudianSaveMode): Promise<void> {
    if (this.calloutBusy) return;
    this.calloutBusy = true;
    const label = mode === 'exchange' ? '问答' : '答案';
    try {
      const activeFile = this.app.workspace.getActiveFile();
      const note = readClaudianNote(view, message, mode);
      if (!note) throw new Error(mode === 'exchange'
        ? '无法读取这轮完整问答。请确认回复已完成，并在对话中显示对应提问。'
        : '无法读取这条答案。请确认回复已完成。');
      const titleSettings = this.collection.calloutTitles;
      const model = titleSettings.codex ? readClaudianCodexModel(view) : undefined;
      const codex = model && getClaudian(this.app);
      const wordNote = !!activeFile && this.collection.isWordNote(activeFile.path);
      // The sidebar may take focus before save, so keep the last position captured in the note.
      const live = window.getSelection();
      const selectionView = this.articleViewForSelection(live);
      const focused = document.activeElement;
      const editorView = focused?.closest('.cm-content') ? this.articleViewContaining(focused) : undefined;
      if (selectionView && (!wordNote || selectionView.file === activeFile)) this.setCalloutSource(selectionView, live);
      else if (editorView?.getMode() === 'source' && editorView.editor.hasFocus() &&
          (!wordNote || (editorView.file === activeFile && editorView.editor.getSelection()))) {
        this.setCalloutSource(editorView, live);
      }
      const locate = '请先在原文中选中一句话，或在编辑模式放置光标。';
      const anchor = this.calloutSource;
      const target = wordNote && anchor?.file !== activeFile ? undefined : anchor;
      const file = wordNote ? activeFile : target?.file;
      if (!file) throw new Error(locate);
      const path = file.path;
      const position = await target?.position;
      if ((!wordNote || target) && (!position || ('text' in position && !canCollectSelection(position)))) {
        throw new Error(wordNote ? '无法确认词卡上的位置，请重新选中例句或放置光标。' : locate);
      }
      const cursor = position && 'offset' in position;
      const verifySource = () => {
        if (this.stopped || this.app.workspace.getActiveFile() !== file || file.path !== path ||
            (target && (this.calloutSource !== target || target.view.file !== file || position?.path !== path ||
              (cursor && target.view.getMode() !== 'source')))) {
          throw new Error(wordNote ? '词卡上的批注位置已变化，请重新选择。' : '批注位置已变化，请重新选择原句或放置光标。');
        }
      };
      verifySource();
      const insert = (current: string) => {
        if (wordNote) return position ? insertClaudianCalloutInWordNote(current, position, note) : appendClaudianCalloutToWordNote(current, note);
        if (!position) throw new Error(locate);
        return insertClaudianCallout(current, position, note);
      };
      const question = note.question ?? note.titleQuestion;
      let titleSource = '';
      if ((codex || titleSettings.deepSeek) && (question?.length ?? 0) + note.answer.length <= 40_000) {
        // Avoid a request for a duplicate, invalid, or stale insertion. Verify again at the atomic write.
        const source = await this.storage.read(path);
        verifySource();
        if (source === null) throw new Error('批注目标文件已不存在。');
        insert(source);
        const input: CalloutTitleInput = {mode, question, answer: note.answer};
        const operation = new AbortController();
        this.calloutTitleRequest = operation;
        const status = new Notice('正在生成批注标题…', 0);
        try {
          const result = await resolveCalloutTitle(input,
            codex ? data => requestCodexCalloutTitle(data, codex, model.model, operation.signal) : undefined,
            titleSettings.deepSeek ? data => {
              verifySource();
              operation.signal.throwIfAborted();
              const key = this.collection.calloutTitles.deepSeek && this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
              return key ? requestDeepSeekCalloutTitle(data, key, requestUrl) : Promise.resolve(undefined);
            } : undefined);
          note.generatedTitle = result.title;
          titleSource = result.provider ? `（${result.provider} 标题）` : '（本地标题）';
        } finally {
          status.hide();
          this.calloutTitleRequest = undefined;
        }
      }
      verifySource();
      await this.storage.update(path, current => {
        verifySource();
        if (current === null) throw new Error('原文文件已不存在。');
        return insert(current);
      });
      if (!wordNote && this.calloutSource === anchor) this.calloutSource = undefined;
      new Notice(wordNote ? `已将折叠${label}保存到「${file.basename}」${position ? '选定位置' : '笔记末尾'}${titleSource}。`
        : `已在${cursor ? '光标对应位置' : '原句下方'}插入折叠${label}${titleSource}。`);
    } catch (error) { new Notice(error instanceof Error ? error.message : `写入${label}失败。`); }
    finally { this.calloutBusy = false; }
  }
  async openPanel(): Promise<DigestView> {
    const leaf = await this.app.workspace.ensureSideLeaf(VIEW_TYPE, 'right', {active: false});
    if (!(leaf?.view instanceof DigestView)) throw new Error('无法打开右侧栏。');
    return leaf.view;
  }
  private activePdfView(): FileView | undefined {
    const view = this.app.workspace.getMostRecentLeaf()?.view;
    if (view instanceof FileView && view.getViewType() === 'pdf' && view.file?.extension.toLowerCase() === 'pdf') return view;
  }
  async translateCurrentPdfPage(): Promise<void> {
    const view = this.activePdfView();
    const file = view?.file;
    const page = view && currentPdfPage(view.contentEl);
    if (!file || !view || page === undefined) { new Notice('请先打开要翻译的 PDF 页面。'); return; }
    const path = file.path;
    const version = {mtime:file.stat.mtime, size:file.stat.size};
    await this.showPdfPage({path,page}, async signal => {
      const layer = await waitForPdfTextLayer(view.contentEl, page, signal);
      if (view.file !== file || file.path !== path || !samePdfVersion(version, file.stat)) {
        throw new Error('PDF 已修改或移动，请重新打开要翻译的页面。');
      }
      if (!layer) throw new Error('原页文字尚未加载，请回到该页后重试。');
      return {path,page,version,paragraphs:pdfPageParagraphs(layer)};
    });
  }
  async retryPdfPage(state: PdfPageTranslation, index?: number): Promise<void> {
    if (index !== undefined && !state.failures[index]) return;
    await this.showPdfPage(state.source, () => state.source, {state,index});
  }
  stopPdfPageTranslation(): void { this.pdfPageJob?.controller.abort(); }

  private async showPdfPage(target: Pick<PdfPageSource,'path'|'page'>,
    read: (signal: AbortSignal) => PdfPageSource | Promise<PdfPageSource>, retry?: {state: PdfPageTranslation; index?: number}): Promise<void> {
    const pending = this.pdfPageJob;
    if (pending?.generation === this.generation && !pending.controller.signal.aborted &&
        pending.target.path === target.path && pending.target.page === target.page) return;
    this.stopPdfPageTranslation();
    const job = {target, controller:new AbortController(), generation:++this.generation};
    this.pdfPageJob = job;
    const {signal} = job.controller;
    const current = () => job.generation === this.generation && !this.stopped && !signal.aborted;
    let panel: DigestView | undefined;
    let state = retry?.state;
    try {
      panel = await this.openPanel();
      if (!current()) return;
      panel.clearResultHistory();
      panel.renderPdfPage(target, state, state ? '' : '正在读取本页…', true);
      const source = await read(signal);
      if (!current()) return;
      const checkCurrent = () => {
        if (!current()) throw new Error('操作已取消。');
        if (!samePdfVersion(source.version, this.storage.pdfVersion?.(source.path))) {
          throw new Error('PDF 已修改或移动，请重新打开要翻译的页面。');
        }
      };
      const key = this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
      await translatePdfPage(source, key ?? '', requestUrl, {cache:this.resultCache, checkCurrent, retry, onProgress: next => {
        state = next;
        panel!.renderPdfPage(target, next, '', true);
      }});
      if (current()) panel.renderPdfPage(target, state);
    } catch (error) {
      if (current()) {
        const message = error instanceof Error ? error.message : '本页翻译失败，请重试。';
        if (panel) panel.renderPdfPage(target, state, message);
        else new Notice(message);
      }
    } finally {
      if (this.pdfPageJob === job) this.pdfPageJob = undefined;
    }
  }
  private resultPanel(navigation?: ResultNavigation): Promise<DigestView> {
    return navigation && navigation !== 'new' ? Promise.resolve(navigation.view) : this.openPanel();
  }
  private prepareResult(panel: DigestView, navigation?: ResultNavigation): boolean {
    if (navigation === 'new') panel.clearResultHistory();
    return !navigation || navigation === 'new' || panel.rememberResult(navigation.region);
  }
  private markReadersChanged(path: string): void {
    let pending: Promise<string | null> | undefined;
    const read = () => pending ??= this.storage.read(path);
    for (const {view} of this.app.workspace.getLeavesOfType(READER_TYPE)) {
      if (view instanceof TranslationReader) view.sourceChanged(path,read);
    }
  }

  /** A sidebar can keep focus while a reader or its companion editor owns the document. */
  private documentLeaf(): WorkspaceLeaf | undefined {
    const w = this.app.workspace;
    const active = w.activeLeaf;
    if (active?.view instanceof TranslationReader || active?.view instanceof MarkdownView) return active;
    return w.getMostRecentLeaf?.() ?? undefined;
  }
  private sourceLeaf(path: string): WorkspaceLeaf | undefined {
    const w = this.app.workspace;
    const isSource = ({view}:WorkspaceLeaf) => view instanceof TranslationReader
      ? view.article?.path === path : view instanceof MarkdownView && view.file?.path === path;
    const recent = this.documentLeaf();
    if (recent && isSource(recent)) return recent;
    return [...w.getLeavesOfType(READER_TYPE),...w.getLeavesOfType('markdown')].find(leaf=>
      isSource(leaf) && leaf.view.containerEl.checkVisibility?.() !== false);
  }
  currentSourceFile(): TFile | null {
    const view = this.documentLeaf()?.view;
    if (view instanceof TranslationReader) {
      const path = view.article?.path;
      return path && !this.readingNotes?.isNote(path) ? this.app.vault.getFileByPath(path) : null;
    }
    const file = view instanceof MarkdownView ? view.file : this.app.workspace.getActiveFile();
    if (!file || !this.readingNotes?.isNote(file.path)) return file;
    const path = this.readingNotes.sourceFor(file.path);
    return path && this.sourceLeaf(path) ? this.app.vault.getFileByPath(path) : null;
  }
  private assertArticleText(source: string): void {
    if (isReadingNoteText(source)) throw new Error('这是个人阅读笔记，请从原文打开 Note Digest。');
  }
  private stopIfSourceChanged(): void {
    if (!this.articleJob && !this.summaryJob) return;
    const view = this.documentLeaf()?.view;
    if (view instanceof TranslationReader && !view.article) return;
    const path = this.currentSourceFile()?.path;
    if (this.articleJob?.path && this.articleJob.path !== path) this.stopArticleTranslation();
    if (this.summaryJob?.path && this.summaryJob.path !== path) this.stopArticleSummary();
  }
  private refreshReadingTools(): void {
    if (this.stopped) return;
    this.readerReturn.sync(this.app.workspace);
    const pdf = this.currentSourceFile()?.extension.toLowerCase() === 'pdf';
    for (const {view} of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (view instanceof DigestView) view.updatePdfPageAction(pdf);
    }
    for (const {view} of this.app.workspace.getLeavesOfType(READER_TYPE)) {
      if (view instanceof TranslationReader) view.refreshNotes();
    }
  }

  readingNoteLabel(path: string): string {
    return this.readingNotes.label(path);
  }
  private async linkReadingNote(path:string):Promise<void> {
    try {
      await this.readingNotes.ensureLinks(path);
      new Notice('已核对原文和阅读笔记的双链。');
    } catch (error) { new Notice(error instanceof Error ? error.message : '无法建立阅读笔记双链。'); }
    finally { this.refreshReadingTools(); }
  }
  async toggleReadingNotes(path: string, expectedLabel: string): Promise<void> {
    try {
      const leaf = this.sourceLeaf(path);
      const file = this.currentSourceFile();
      if (!leaf || !file || file.path !== path || file.extension !== 'md' || this.collection.isLearningNote(path)) {
        throw new Error('请先打开要记笔记的原文。');
      }
      const source = await this.storage.read(path);
      if (this.stopped || source == null || this.currentSourceFile() !== file || this.sourceLeaf(path) !== leaf) {
        throw new Error('原文已切换，未操作阅读笔记。');
      }
      this.assertArticleText(source);
      await this.readingNotes.toggle(path,leaf,expectedLabel);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '无法打开阅读笔记。');
    } finally { this.refreshReadingTools(); }
  }

  private async newReaderLeaf(path: string): Promise<WorkspaceLeaf> {
    const w = this.app.workspace;
    // Keep the companion editor visible by opening the tab in the source's tab group.
    const origin = path && this.sourceLeaf(path);
    if (origin && origin !== this.documentLeaf()) w.setActiveLeaf(origin,{focus:false});
    const leaf = w.getLeaf('tab');
    await leaf.setViewState({type:READER_TYPE,active:true});
    return leaf;
  }

  /** The reading page is a local operation. It has no provider or credential dependency. */
  async openCurrentReader(): Promise<void> {
    const version = ++this.readerOpenVersion;
    const current = () => version === this.readerOpenVersion && !this.stopped;
    try {
      const file = this.currentSourceFile();
      if (!file || file.extension !== 'md' || this.collection.isLearningNote(file.path)) throw new Error('请先打开 Markdown 原文。');
      const path = file.path;
      const source = await this.storage.read(path);
      if (source == null) throw new Error('未找到原文。');
      if (!current() || this.currentSourceFile() !== file || file.path !== path) return;
      this.assertArticleText(source);
      const plan = await articleForReading(path,source,this.resultCache,reviewArticleScope(this.app));
      if (!plan || !current() || this.currentSourceFile() !== file) return;
      const w = this.app.workspace;
      const reader = w.getLeavesOfType(READER_TYPE).find(({view})=>view instanceof TranslationReader &&
        view.wholeArticle && view.article?.path === path);
      const latest = reader?.view instanceof TranslationReader ? reader.view.completedArticle : undefined;
      const reading = await readArticleLocally(plan,this.resultCache,this.translationLibrary,latest);
      const verify = async () => {
        if (file.path !== path || await this.storage.read(path) !== source) throw new Error('原文已变化，请重新点击「阅读本文」。');
        return current();
      };
      if (!await verify() || this.currentSourceFile() !== file) return;
      const leaf = reader ?? w.getLeavesOfType(READER_TYPE).find(({view}) =>
        view instanceof TranslationReader && !view.article) ?? await this.newReaderLeaf(path);
      if (!current()) return;
      await w.revealLeaf(leaf);
      if (!(leaf.view instanceof TranslationReader) || !await verify()) return;
      this.presentReading(leaf.view,reading);
      this.refreshReadingTools();
    } catch (error) {
      if (current()) new Notice(error instanceof Error ? error.message : '无法打开阅读页。');
    }
  }
  private presentReading(reader: TranslationReader, reading: ArticleReading): void {
    for (const volume of reading.completedVolumes ?? []) this.translationLibrary.remember(volume);
    reader.presentArticle(reading);
  }
  async runReaderAction(reader: TranslationReader, action: 'digest'|'translate'|'profile'|'notes',
      expectedLabel?: string): Promise<void> {
    try {
      const article = reader.article;
      const w = this.app.workspace;
      const leaf = w.getLeavesOfType(READER_TYPE).find(item=>item.view === reader);
      if (!leaf || !article?.path || article.selection) throw new Error('请从整篇文章的阅读页操作。');
      if (this.documentLeaf() !== leaf) w.setActiveLeaf(leaf,{focus:false});
      const current = await this.storage.read(article.path);
      if (this.stopped || this.documentLeaf() !== leaf || reader.article !== article ||
          this.currentSourceFile()?.path !== article.path) return;
      if (current == null || readerSourceShift(article,current) === undefined) {
        throw new Error('原文已修改或移动，请从原文重新打开「阅读本文」。');
      }
      this.assertArticleText(current);
      if (action === 'notes') return await this.toggleReadingNotes(article.path, expectedLabel ?? this.readingNoteLabel(article.path));
      if (action === 'profile') return await this.openArticleProfile();
      if (action === 'digest') return await this.summarizeCurrentArticle();
      await this.translateCurrentArticle();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '无法读取当前文章。');
    }
  }

  /** Refresh an existing whole-article tab without replacing a single volume or stealing focus. */
  private async refreshArticleReaders(article: ArticleSummary, latest?: ArticleTranslation): Promise<void> {
    if (this.stopped || article.selection || !article.path) return;
    const w = this.app.workspace;
    const readers = (w.getLeavesOfType?.(READER_TYPE) ?? []).flatMap(({view})=>{
      if (!(view instanceof TranslationReader) || !view.wholeArticle || view.article?.path !== article.path) return [];
      const version = (this.readerRefresh.get(view) ?? 0) + 1;
      this.readerRefresh.set(view,version);
      return [{view,version,before:view.article}];
    });
    if (!readers.length) return;
    try {
      const whole = planArticleSummary(article.path,article.source,article.omitted);
      whole.inlineNotes = article.inlineNotes;
      const reading = await readArticleLocally(whole,this.resultCache,this.translationLibrary,latest);
      if (this.stopped || await this.storage.read(article.path) !== article.source) return;
      for (const {view,version,before} of readers) {
        if (!this.stopped && this.readerRefresh.get(view) === version && view.article === before) this.presentReading(view,reading);
      }
    } catch {
      if (!this.stopped) new Notice('阅读页未能刷新，可从原文重新打开「阅读本文」。');
    }
  }

  // A reading tab has no active Markdown file. Verify its own source, never a different active tab.
  private async verifyReadingSource(target: TranslationSource): Promise<void> {
    const {article} = firstTranslation(target);
    const expected = articleFileSource(article);
    if (expected !== undefined && readerSourceShift(article,await this.storage.read(article.path)) === undefined) {
      throw new Error('原文已修改或移动，请重新打开翻译。');
    }
    if (this.stopped) throw new Error('Note Digest 已关闭。');
  }

  async openTranslationReader(target: TranslationSource): Promise<void> {
    try {
      const rows = getTranslationRows(target);
      await this.verifyReadingSource(target);
      const workspace = this.app.workspace;
      let leaf = workspace.getLeavesOfType(READER_TYPE).find(({view}) =>
        view instanceof TranslationReader && view.accepts(target));
      if (!leaf) leaf = await this.newReaderLeaf(firstTranslation(target).article.path);
      await workspace.revealLeaf(leaf);
      if (!(leaf.view instanceof TranslationReader)) throw new Error('无法打开双语阅读。');
      await this.verifyReadingSource(target);
      leaf.view.present(target, rows);
      this.refreshReadingTools();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '无法打开双语阅读。');
    }
  }

  async openReaderSource(target: TranslationSource | ArticleSummary, offset?: number): Promise<void> {
    try {
      const article = 'parts' in target ? target : firstTranslation(target).article;
      const origin = this.documentLeaf();
      const reader = origin?.view instanceof TranslationReader && origin.view.article?.path === article.path ? origin :
        this.app.workspace.getLeavesOfType(READER_TYPE).find(({view})=>view instanceof TranslationReader && view.article === article);
      // Reading the current note is always safe. Only scroll to a paragraph we can still place.
      const current = await this.storage.read(article.path).catch(()=>null);
      if (this.stopped) return;
      const file = this.app.vault.getFileByPath(article.path);
      if (!file) throw new Error('未找到原文，文件可能已移动或删除。');
      const workspace = this.app.workspace;
      const existing = workspace.getLeavesOfType('markdown').find(({view}) => view instanceof MarkdownView && view.file === file);
      const shift = readerSourceShift(article,current);
      const line = current !== null && offset !== undefined && shift !== undefined
        ? current.slice(0,offset+shift).split('\n').length - 1 : undefined;
      const leaf = existing ?? workspace.getLeaf('tab');
      if (!existing || line !== undefined) {
        await leaf.openFile(file, {active:true, eState:line === undefined ? {} : {line}});
      }
      await workspace.revealLeaf(leaf);
      if (reader) this.readerReturn.remember(leaf,reader);
      if (shift === undefined) new Notice('已打开当前原文。内容有变化或尚未保存，未跳到旧段落。');
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '无法定位原文。');
    }
  }

  async copyTranslation(target: TranslationSource): Promise<void> {
    try {
      const {text} = translationExport(target);
      await this.verifyReadingSource(target);
      await navigator.clipboard.writeText(text);
      new Notice('已复制纯译文。');
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '无法复制译文。');
    }
  }

  async exportTranslation(target: TranslationSource): Promise<void> {
    const {path} = firstTranslation(target).article;
    if (this.exporting.has(path)) { new Notice('正在导出这篇笔记的译文。'); return; }
    this.exporting.add(path);
    try {
      const saved = await createTranslationNote(this.app.vault, target, () => this.verifyReadingSource(target));
      new Notice(`纯译文已保存到「${saved}」。`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '导出失败，原文未改动。');
    } finally { this.exporting.delete(path); }
  }

  private async checkReadingScope(): Promise<void> {
    try {
      const file=this.currentSourceFile();
      if (!file || file.extension!=='md' || this.collection.isLearningNote(file.path)) throw new Error('请先打开 Markdown 原文。');
      const path=file.path;
      const source=await this.storage.read(path);
      if (source==null) throw new Error('无法读取原文。');
      this.assertArticleText(source);
      const plan=await articleForReading(path,source,this.resultCache,reviewArticleScope(this.app),true);
      if (plan) new Notice('已在本机核对正文范围。再次打开全文操作即可使用，不会自动请求 AI。');
    } catch (error) { new Notice(error instanceof Error ? error.message : '无法核对正文。'); }
  }

  translateCurrentArticle(): Promise<void> {
    return this.showArticleTranslation({}, 'new');
  }
  translateVolume(plan: TranslationPlan, index: number): Promise<void> {
    return this.showArticleTranslation({state:selectTranslationVolume(plan, index)});
  }
  retryArticleTranslation(state: ArticleTranslation, retry?: number, regenerate = false): Promise<void> {
    return this.showArticleTranslation({state, retry, regenerate});
  }
  stopArticleTranslation(): void {
    if (this.articleJob?.generation === this.generation) this.articleJob.stop();
  }
  private async showArticleTranslation(options: {
    selection?: SelectionSnapshot | SidebarSelection; state?: ArticleTranslation; retry?: number; regenerate?: boolean;
  }, navigation?: ResultNavigation): Promise<void> {
    let {state} = options;
    const selection = state?.article.selection ?? options.selection;
    const file = selection && 'sidebar' in selection ? null : this.currentSourceFile();
    const path = state?.article.path ?? (selection && 'path' in selection ? selection.path : file?.path ?? '');
    if (!(selection && 'sidebar' in selection) && (!file || file.extension !== 'md' || file.path !== path || this.collection.isLearningNote(path))) {
      new Notice('请先打开要翻译的 Markdown 原文。');
      return;
    }
    if (!selection && !state && this.articleJob?.generation === this.generation && this.articleJob.full && this.articleJob.path === path) return;
    const generation = ++this.generation;
    let panel: DigestView | undefined;
    const current = () => !this.stopped && generation === this.generation;
    this.articleJob = {generation, path, full:!selection && !state, stop: () => {
      this.generation++;
      if (state && panel) {
        panel.renderArticleTranslation(state, '翻译已停止。');
        void this.refreshArticleReaders(state.article,state);
      }
    }};
    try {
      panel = await this.resultPanel(navigation);
      if (!current() || !this.prepareResult(panel, navigation)) return;
      const source = file ? await this.storage.read(path) : undefined;
      const expected = state ? articleFileSource(state.article) : selection && 'path' in selection ? selection.source : source;
      const verify = (content: string | null | undefined) => {
        if (!current()) throw new Error('翻译已停止。');
        if (file && (this.currentSourceFile() !== file || file.path !== path || content == null || content !== expected)) {
          throw new Error('原文已切换或修改，请从原文重新发起翻译。');
        }
      };
      verify(source);
      if (file) this.assertArticleText(source!);
      if (!state) {
        const article = selection ? planSelectedSummary(selection, 'translation') :
          await articleForReading(path,source!,this.resultCache,reviewArticleScope(this.app));
        if (!article || !current()) return;
        if (!selection) verify(await this.storage.read(path));
        const plan = planArticleTranslation(article);
        if (plan.volumes.length > 1) {
          panel.renderTranslationPlan(plan);
          return;
        }
        state = selectTranslationVolume(plan);
        const profile = !selection ? await cachedArticleProfile(article,this.resultCache) : undefined;
        const overview = profile?.overview ?? await cachedArticleOverview(article, this.resultCache);
        if (overview) state.article.overview = overview;
      }
      const checkCurrent = async () => {
        verify(source);
        if (file) verify(await this.storage.read(path));
      };
      if (!current()) return;
      const key = this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
      if (options.regenerate) this.translationLibrary.forget(state);
      state = await translateArticle(state, key ?? '', requestUrl, {
        cache:this.resultCache, checkCurrent, retry:options.retry, regenerate:options.regenerate,
        onProgress: next => {
          if (!current()) return;
          state = next;
          panel!.renderArticleTranslation(next, '', true);
        },
      });
      if (current()) {
        this.translationLibrary.remember(state);
        panel.renderArticleTranslation(state);
        await this.refreshArticleReaders(state.article,state);
      }
    } catch (error) {
      if (!current()) return;
      const message = error instanceof Error ? error.message : '翻译失败，请重新打开原文。';
      if (state && panel) panel.renderArticleTranslation(state, message);
      else new Notice(message);
    } finally {
      if (this.articleJob?.generation === generation) this.articleJob = undefined;
    }
  }
  stopArticleSummary(): void {
    if (this.summaryJob?.generation === this.generation) this.summaryJob.cancelled = true;
  }
  summarizeCurrentArticle(regenerate = false): Promise<void> {
    return this.showDigest(undefined, regenerate, undefined, 'new');
  }
  openArticleProfile(): Promise<void> {
    if (this.articleJob?.generation === this.generation || this.summaryJob?.generation === this.generation) {
      new Notice('请等当前操作结束，或先停止，再打开文章资料。');
      return Promise.resolve();
    }
    return this.showDigest(undefined, false, undefined, undefined, 'cached');
  }
  readWholeArticle(plan: ArticleSummary): Promise<void> {
    if (plan.selection || plan.batch || this.currentSourceFile()?.path !== plan.path) {
      new Notice('请先打开要通读的原文。');
      return Promise.resolve();
    }
    return this.showDigest(undefined, false, undefined, undefined, plan);
  }
  async summarizeSelection(fallback?: DigestSelection): Promise<void> {
    try {
      const {selection, navigation} = await this.latestSelection(fallback?.originalSelection ?? fallback);
      // A reader lookup is linked for collection only. Keep selected summaries scoped to visible text.
      const excerpt: DigestSelection = 'source' in selection && selection.fromReader ?
        {sidebar:true,text:selection.text,context:selection.context,contextOffset:selection.contextOffset ?? 0} : selection;
      await this.showDigest(excerpt, false, undefined, navigation);
    }
    catch (error) { new Notice(error instanceof Error ? error.message : '无法读取选区。'); }
  }
  retryDigest(article?: ArticleSummary, regenerate = false): Promise<void> {
    if (article?.batch) return this.openDigestBatch(article, article.batch.index, regenerate);
    return this.showDigest(article?.selection, regenerate, undefined, undefined, article?.selection ? undefined : article);
  }
  openDigestBatch(article: ArticleSummary, index: number, regenerate = false): Promise<void> {
    return this.showDigest(undefined, regenerate, {article, index});
  }
  private async showDigest(selection?: DigestSelection, regenerate = false, batch?: {article: ArticleSummary; index: number},
    navigation?: ResultNavigation, intent?: 'cached' | ArticleSummary): Promise<void> {
    if (selection && 'pdf' in selection) { new Notice('PDF 选区可使用「翻译」或「语境解释」。'); return; }
    const active = this.currentSourceFile();
    const file = selection && 'sidebar' in selection ? null : active;
    if ((!selection || 'path' in selection) && (!file || file.extension !== 'md' ||
        this.collection.isLearningNote(file.path) || (selection && selection.path !== file.path) ||
        (batch && batch.article.path !== file.path) || (intent && intent !== 'cached' && intent.path !== file.path))) {
      new Notice('请先打开要 Digest 的 Markdown 原文。');
      return;
    }
    const path = file?.path ?? '';
    if (this.summaryJob?.generation === this.generation && !this.summaryJob.cancelled &&
        this.summaryJob.path === path && this.summaryJob.selection === selection && this.summaryJob.batchIndex === batch?.index) return;
    const job = {generation: ++this.generation, path, selection, batchIndex:batch?.index, cancelled: false};
    this.summaryJob = job;
    const isCurrent = () => job.generation === this.generation && !this.stopped;
    let article: ArticleSummary | undefined;
    let panel: DigestView | undefined;
    let stale = false;
    const checkActive = () => {
      if (!isCurrent() || job.cancelled) throw new Error('摘要已停止。');
      if (file && this.currentSourceFile() !== file) throw new Error('已切换文章，摘要已停止。');
    };
    try {
      panel = await this.resultPanel(navigation);
      checkActive();
      if (!this.prepareResult(panel, navigation)) return;
      const source = file ? await this.storage.read(path) : null;
      checkActive();
      if (file && (source === null || (selection && 'path' in selection && selection.source !== source) ||
          (batch && batch.article.source !== source) || (intent && intent !== 'cached' && intent.source !== source))) {
        stale = true;
        throw new Error('原文已修改，请重新选择或打开 Digest。');
      }
      if (file) this.assertArticleText(source!);
      const plan = batch?.article.batches ? batch.article : selection ? planSelectedSummary(selection) :
        await articleForReading(path,source!,this.resultCache,reviewArticleScope(this.app));
      if (!plan) return;
      checkActive();
      // An explicit selection can happen to cover the whole note. Retries must stay in selection mode.
      if (selection && !plan.selection) plan.selection = selection;
      if (plan.batches && !batch && !intent) {
        panel.renderArticleBatchPlan(plan);
        return;
      }
      article = batch ? selectDigestBatch(plan, batch.index) : plan;
      if (batch) panel.contentEl.scrollTop = 0;
      const checkSource = async () => {
        checkActive();
        if (!file) return;
        const current = await this.storage.read(path);
        checkActive();
        if (current !== source) {
          stale = true;
          throw new Error('原文已修改，请重新打开 Digest。');
        }
      };
      if (!selection && !batch) {
        // Opening the reading notes has no network fallback. Digest is the explicit pre-read action.
        await checkSource();
        const cached = !regenerate && await cachedArticleProfile(plan,this.resultCache);
        await checkSource();
        if (cached) {
          panel.renderArticleSummary(path,{...plan,profile:cached,overview:cached.overview,sections:cached.sections},
            intent === 'cached' ? '' : '已读取本机文章资料。',false,undefined,intent==='cached');
          return;
        }
        if (intent==='cached') {
          new Notice('本机还没有这份正文的文章资料。点「Digest 全文」可通读正文并生成。');
          return;
        }
        panel.renderArticleSummary(path,plan,'正在通读正文，整理摘要、术语和人物关系…',true);
        const key=this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
        const profile=await prepareArticleProfile(plan,key ?? '',requestUrl,{
          cache:this.resultCache,checkCurrent:checkSource,regenerate,
          onProgress:(done,total)=>{
            if (isCurrent() && !job.cancelled && done<total) {
              panel!.renderArticleSummary(path,plan,done===total-1 ? '正在综合全文资料…' :
                `正在分组通读，已完成 ${done}/${total-1} 组…`,true);
            }
          },
        });
        checkActive();
        article={...plan,profile,overview:profile.overview,sections:profile.sections};
        panel.renderArticleSummary(path,article);
        return;
      }
      const renderRequest = () => {
        checkActive();
        if (!article) return;
        const done = article.sections.length;
        const total = article.parts.length;
        const status = done < total ? `正在总结第 ${done + 1}/${total} 节…` :
          article.batch ? '正在生成本篇概览…' : '正在生成全文概览…';
        panel!.renderArticleSummary(path, article, status, true);
      };
      const key = this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
      await summarizeArticle(article, key ?? '', requestUrl, checkSource, current => {
        article = current;
        if (articleFinished(current)) panel!.renderArticleSummary(path, current);
      }, {cache: this.resultCache, regenerate, onRequest: renderRequest});
    } catch (error) {
      if (!isCurrent() || job.cancelled) return;
      const message = error instanceof Error ? error.message : '摘要失败，请重试。';
      if (intent==='cached') new Notice(message);
      else if (panel) panel.renderArticleSummary(path, stale ? undefined : article, message, false, selection);
      else new Notice(message);
    } finally {
      if (this.summaryJob === job) this.summaryJob = undefined;
    }
  }
  private async checkArticleSource(article: ArticleSummary): Promise<void> {
    const expected = articleFileSource(article);
    if (expected !== undefined && (this.currentSourceFile()?.path !== article.path ||
        await this.storage.read(article.path) !== expected)) throw new Error('原文已切换或修改，请重新打开 Digest。');
  }
  async revealArticlePart(article: ArticleSummary, part: ArticlePart): Promise<void> {
    try {
      await this.checkArticleSource(article);
      const file = this.app.vault.getFileByPath(article.path);
      if (!file) throw new Error('无法定位原文。');
      const line = (articleFileSource(article) ?? article.source).slice(0, part.start).split('\n').length - 1;
      const leaf = this.app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view instanceof MarkdownView && leaf.view.file === file);
      await (leaf ?? this.app.workspace.getLeaf('tab')).openFile(file, {active: true, eState: {line}});
    } catch (error) { new Notice(error instanceof Error ? error.message : '无法定位原文。'); }
  }
  async translateSection(article: ArticleSummary, index: number, returnScroll: number, regenerate = false): Promise<void> {
    const generation = ++this.generation;
    const current = () => generation === this.generation && !this.stopped;
    const panel = await this.openPanel();
    try {
      if (!current()) return;
      await this.checkArticleSource(article);
      if (!current()) return;
      const key = this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
      const result: ParagraphTranslation[] = [];
      const chunks = translationChunks(article, sectionAt(article, index));
      const checkCurrent = async () => {
        if (!current()) throw new Error('操作已取消。');
        await this.checkArticleSource(article);
        if (!current()) throw new Error('操作已取消。');
      };
      for (const chunk of chunks) {
        // Use exactly the same saved-row and cache checks as full translation, within this section only.
        const plan = planArticleTranslation({...article, parts:[chunk]});
        const state = await translateArticle(selectTranslationVolume(plan), key ?? '', async input => {
          panel.renderSectionTranslation(article, index, returnScroll, [], '正在翻译本节…', true);
          return requestUrl(input);
        }, {cache:this.resultCache, checkCurrent, regenerate, onProgress:()=>{}});
        const rows = state.translations[0];
        if (!rows) throw new Error(state.failures[0] ?? '本节没有可翻译的文字。');
        result.push(...rows);
      }
      if (current()) {
        panel.renderSectionTranslation(article, index, returnScroll, result);
        if (!article.selection && index < article.parts.length) {
          const section = selectTranslationVolume(planArticleTranslation({...article,parts:[article.parts[index]]}));
          section.translations = [result];
          await this.refreshArticleReaders(article,section);
        }
      }
    } catch (error) {
      if (current()) panel.renderSectionTranslation(article, index, returnScroll, [], error instanceof Error ? error.message : '翻译失败。');
    }
  }
  async writeArticleTranslation(state: ArticleTranslation, undo: boolean) {
    const {article} = state;
    const generation = this.generation;
    await this.checkArticleSource(article);
    const change = await changeArticleTranslation(state, undo);
    await this.storage.update(article.path, current => {
      if (this.stopped || this.generation !== generation || this.currentSourceFile()?.path !== article.path ||
          current !== article.source) throw new Error('原文或当前操作已变化，未改动笔记。请重新打开翻译。');
      return change.state.article.source;
    });
    this.translationLibrary.rebase(state, change.state);
    await this.refreshArticleReaders(change.state.article, change.state);
    return change;
  }
  async writeSectionTranslation(article: ArticleSummary, index: number, paragraphs: ParagraphTranslation[], undo = false): Promise<ArticleSummary> {
    await this.checkArticleSource(article);
    const changed = await changeSectionTranslation(article, sectionAt(article, index), paragraphs, undo);
    await this.storage.update(article.path, current => {
      if (current !== article.source) throw new Error('原文已修改，请重新打开本节后操作。');
      return changed.source;
    });
    await this.refreshArticleReaders(changed);
    return changed;
  }
  async returnToDigest(panel: DigestView, article: ArticleSummary, scroll: number): Promise<void> {
    const generation = ++this.generation;
    try {
      await this.checkArticleSource(article);
      if (this.generation !== generation || this.stopped) return;
      panel.renderArticleSummary(article.path, article);
      panel.contentEl.scrollTop = scroll;
    } catch (error) {
      if (this.generation === generation && !this.stopped) panel.renderArticleSummary(article.path, undefined,
        error instanceof Error ? error.message : '无法打开摘要。', false, article.selection);
    }
  }
  async restoreResultFromHistory(source?: Pick<SelectionSnapshot, 'path' | 'source'> | Pick<PdfSelection, 'path' | 'pdf'>): Promise<boolean | undefined> {
    const generation = ++this.generation;
    this.removeSelectionActions();
    const current = () => generation === this.generation && !this.stopped;
    try {
      if (source && 'pdf' in source) this.checkPdfSource(source);
      if (source && 'source' in source && await this.storage.read(source.path) !== source.source) {
        throw new Error('原文已修改或移除，请重新选择后查询。');
      }
      if (current()) return true;
    } catch (error) {
      if (!current()) return;
      new Notice(error instanceof Error ? error.message : '无法读取这条结果的原文。');
      return false;
    }
  }
  async exportArticleMaterial(article: ArticleSummary, pane: ArticlePane): Promise<void> {
    const {path} = article;
    if (this.exporting.has(path)) { new Notice('正在导出这篇笔记的内容。'); return; }
    this.exporting.add(path);
    const generation = this.generation;
    try {
      const label = MATERIAL_LABELS[pane];
      const markdown = `# ${label}\n\n${articleMaterialMarkdown(article,pane)}\n`;
      const saved = await createMarkdownNote(this.app.vault, siblingMarkdownPath(path,label), markdown, async () => {
        await this.checkArticleSource(article);
        if (this.stopped || generation !== this.generation || this.currentSourceFile()?.path !== path) {
          throw new Error('已切换文章或操作，未导出资料。');
        }
      });
      new Notice(`${label}已保存到「${saved}」。`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : '导出资料失败，原文未改动。');
    } finally { this.exporting.delete(path); }
  }

  async saveOverview(article: ArticleSummary, pane?: ArticlePane): Promise<{article: ArticleSummary; receipt?: InsertionReceipt}> {
    const generation=this.generation;
    const path=article.path;
    const verify=()=>{
      if (this.stopped || generation!==this.generation || this.currentSourceFile()?.path!==path) {
        throw new Error('当前文章或操作已变化，未改动笔记。');
      }
    };
    verify();
    const source=await this.storage.read(path);
    verify();
    if (source==null) throw new Error('找不到原文。');
    if (source!==articleFileSource(article)) {
      if (article.selection) throw new Error('原文已修改，请重新选择。');
      this.assertArticleText(source);
      const fresh=await articleForReading(path,source,this.resultCache,reviewArticleScope(this.app));
      if (!fresh) throw new Error('已取消，未改动笔记。');
      article=restoreOverview(article,fresh);
    }
    let receipt: InsertionReceipt | undefined;
    await this.storage.update(path, current => {
      verify();
      if (current !== source) throw new Error('写入前原文再次变化，请重试。');
      receipt = overviewInsertion(current, article, pane);
      return receipt?.after ?? current;
    });
    if (receipt) this.translationLibrary.rebaseOverview(receipt);
    return {article: receipt ? rebaseAfterOverview(article, receipt) : article, receipt};
  }
  private readSidebarSelection(selection: Selection | null, includeContext = true): PanelSelection | undefined {
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
    const {workspace} = this.app;
    let selected: PanelSelection | undefined;
    workspace.iterateAllLeaves(leaf => {
      const {view} = leaf;
      const root = leaf.getRoot();
      if (view instanceof TranslationReader) {
        const english = view.selectedEnglish(selection, includeContext);
        if (english) selected = {selection:english, navigation:'new'};
        return !!selected;
      }
      if (!(view instanceof DigestView) && root !== workspace.leftSplit && root !== workspace.rightSplit) return;
      if (view instanceof MarkdownView || view.getViewType() === 'pdf' || view.containerEl.checkVisibility?.() === false) return;
      if (view instanceof DigestView) {
        const result = view.resultExcerpt(selection, includeContext);
        if (result?.digest) selected = {selection:result.digest, navigation:{view, region:result.region}};
      } else {
        const candidate = sidebarSelection(selection, view instanceof ItemView ? view.contentEl : view.containerEl, includeContext);
        if (candidate) selected = {selection:candidate, navigation:'new'};
      }
      return !!selected;
    });
    return selected;
  }
  private pdfViewForSelection(selection: Selection | null): FileView | undefined {
    if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!isPdfTextRange(range)) return;
    return this.app.workspace.getLeavesOfType('pdf').map(leaf => leaf.view).find((view): view is FileView =>
      view instanceof FileView && view.file?.extension.toLowerCase() === 'pdf' &&
      view.contentEl.contains(range.startContainer) && view.contentEl.contains(range.endContainer));
  }
  private readPdfSelection(view: FileView, selection: Selection, forLookup: boolean): PdfSelection {
    if (!view.file) throw new Error('找不到 PDF 原文。');
    const selected = pdfSelection(selection.getRangeAt(0), view.file.path, view.file.stat);
    return forLookup ? normalizeWordLookup(selected) : selected;
  }
  private checkPdfSource(source: Pick<PdfSelection, 'path' | 'pdf'>): void {
    if (!samePdfVersion(source.pdf, this.storage.pdfVersion?.(source.path))) throw new Error('PDF 已修改或移动，请重新选择。');
  }
  private articleViewForSelection(selection: Selection | null): MarkdownView | undefined {
    if (!selection?.anchorNode || !selection.focusNode || !selection.toString().trim()) return;
    return this.articleViewContaining(selection.anchorNode, selection.focusNode);
  }
  private articleViewContaining(...nodes: Node[]): MarkdownView | undefined {
    return this.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view).find(
      (view): view is MarkdownView => view instanceof MarkdownView && nodes.every(node => view.contentEl.contains(node)),
    );
  }
  private async readArticleSelection(selection = window.getSelection(), sourceView?: MarkdownView, forLookup = false, allowWordNote = false): Promise<SelectionSnapshot> {
    const selectionView = this.articleViewForSelection(selection);
    const view = sourceView ?? selectionView ?? this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file) throw new Error('请在 Markdown 文章或侧栏中选择英文。');
    const file = view.file;
    const path = file.path;
    if (this.readingNotes?.isNote(path) || (this.collection.isLearningNote(path) && !(allowWordNote && this.collection.isWordNote(path)))) {
      throw new Error('请从原文章选择内容。');
    }
    const domText = selection?.toString() ?? '';
    if (domText.trim() && selectionView !== view) throw new Error('请在同一个侧栏视图或 Markdown 原文中选择英文。');
    const nativeRange = selectionView === view && selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined;
    const capture = nativeRange && articleRange(nativeRange, view.contentEl, domText, allowWordNote);
    const block = capture?.block;
    const generated = `[data-callout="${SUMMARY_CALLOUT}"], [data-callout="${SECTION_TRANSLATION_CALLOUT}"]`;
    if (nativeRange && [...view.contentEl.querySelectorAll(generated)].some(el => nativeRange.intersectsNode(el))) {
      throw new Error('请在英文原文中选择内容。');
    }
    const widget = block?.closest<HTMLElement>('.cm-table-widget');
    const editing = view.getMode() === 'source';
    const cm = editing ? (view.editor as CodeMirrorEditor).cm : undefined;
    const source = editing ? view.editor.getValue() : undefined;
    if (source !== undefined) this.assertArticleText(source);
    if (source !== undefined && !widget) {
      const text = view.editor.getSelection();
      const offset = view.editor.posToOffset(view.editor.getCursor('from'));
      const captureEditor = () => {
        const selected = snapshot(path, source, text, offset);
        return forLookup ? normalizeWordLookup(selected) : selected;
      };
      if (!nativeRange || (text === domText && source.slice(offset, offset + text.length) === text)) {
        return captureEditor();
      }
      // Live Preview can hide Markdown delimiters. Compare editor coordinates when the visible text differs.
      if (cm && text && !block?.closest('.internal-embed, .markdown-embed')) {
        let matches = false;
        try {
          matches = cm.posAtDOM(nativeRange.startContainer, nativeRange.startOffset) === offset &&
            cm.posAtDOM(nativeRange.endContainer, nativeRange.endOffset) === offset + text.length;
        } catch { /* The selection may belong to a rendered widget. */ }
        if (matches) return captureEditor();
      }
    }
    if (!capture) throw new Error('请在原文中选择英文。');
    let rendered: Parameters<typeof readingSnapshot>[3];
    if (block && !block.closest('.internal-embed, .markdown-embed')) {
      const table = block.closest('table');
      let sectionElement = table ?? block;
      while (!this.renderedSections.has(sectionElement) && sectionElement.parentElement && sectionElement !== view.contentEl) {
        sectionElement = sectionElement.parentElement;
      }
      const section = this.renderedSections.get(sectionElement);
      const tag = block.localName;
      const row = table ? (block as HTMLTableCellElement).parentElement as HTMLTableRowElement | null : null;
      let cell: TableCellPosition | undefined;
      if (table && row && (tag === 'td' || tag === 'th') && table.rows[row.rowIndex] === row &&
          Array.from(table.rows).every(row => Array.from(row.cells).every(cell => cell.rowSpan === 1 && cell.colSpan === 1))) {
        cell = {row: row.rowIndex, column: (block as HTMLTableCellElement).cellIndex, rows: table.rows.length, columns: table.rows[0].cells.length};
        if (editing && widget) {
          // Live Preview uses a nested cell editor. Ask CodeMirror for the enclosing widget's source position.
          try { cell.widgetStart = cm?.posAtDOM(widget); } catch { /* The widget can be replaced by a render. */ }
        }
      }
      const singleTable = !table || sectionElement === table || sectionElement.querySelectorAll('table').length === 1;
      if ((section?.path === path || cell?.widgetStart !== undefined) && (!table || cell) && (singleTable || widget)) {
        rendered = {section: section?.path === path ? section : undefined, paragraph: capture.text, offset: capture.offset, tag, cell};
      }
    }
    const body = source ?? await this.app.vault.read(file);
    this.assertArticleText(body);
    const checkedSection = rendered?.section;
    if (checkedSection && checkedSection.lineStart >= articleBody(body).split('\n').length) {
      throw new Error('请从原文章选择内容，不要收藏生成的学习区。');
    }
    const result = readingSnapshot(path, body, domText, rendered, capture.context, forLookup);
    // A rendered example can hide Markdown escapes in the selected sentence.
    return allowWordNote && !result.readOnly
      ? snapshot(path, body, body.slice(result.start, result.end), result.start)
      : result;
  }
  private async latestSelection(fallback?: DigestSelection, forLookup = false): Promise<SelectionRead> {
    const live = window.getSelection();
    const pdf = this.pdfViewForSelection(live);
    if (pdf) return {selection:this.readPdfSelection(pdf, live!, forLookup), navigation:'new'};
    const sidebar = this.readSidebarSelection(live);
    if (sidebar) {
      if (sidebar.selection.text.length > 12000) throw new Error('请选择 1–12,000 字符的英文内容。');
      return {...sidebar, selection: forLookup ? normalizeWordLookup(sidebar.selection) : sidebar.selection};
    }
    const selectedView = this.articleViewForSelection(live);
    const active = this.app.workspace.getActiveViewOfType(MarkdownView) ?? undefined;
    const editor = active?.getMode() === 'source' ? active.editor : undefined;
    const captured = selectedView ? await this.readArticleSelection(live, selectedView, forLookup) :
      editor?.getSelection().trim() && (editor.hasFocus() || !fallback || 'path' in fallback) ?
        await this.readArticleSelection(null, active, forLookup) : undefined;
    if (captured) {
      if (captured.start >= 0 && fallback && 'source' in fallback && captured.path === fallback.path &&
          captured.source === fallback.source && captured.start === fallback.start &&
          captured.end === fallback.end && captured.text === fallback.text &&
          captured.originalSelection?.text === fallback.originalSelection?.text &&
          captured.originalSelection?.start === fallback.originalSelection?.start &&
          captured.originalSelection?.end === fallback.originalSelection?.end) return {selection:fallback};
      return {selection:captured, navigation:'new'};
    }
    if (fallback && ('sidebar' in fallback || fallback.path === ('source' in fallback && fallback.fromReader
      ? this.currentSourceFile() : this.app.workspace.getActiveFile())?.path)) {
      return {selection:forLookup ? normalizeWordLookup(fallback) : fallback};
    }
    throw new Error('请先在原文中划选英文。');
  }
  async runSelectionAction(action: 'translate' | 'explain', fallback?: DigestSelection): Promise<void> {
    try {
      const {selection, navigation} = await this.latestSelection(fallback, true);
      if (!('pdf' in selection) && isLongSelection(selection.text)) {
        if (action === 'explain') throw new Error('语境解释请选择词语、短语或短句。多段文字可直接翻译。');
        await this.showArticleTranslation({selection}, navigation);
        return;
      }
      await this.run(selection, action, false, navigation);
    } catch (error) { new Notice(error instanceof Error ? error.message : '无法读取选区。'); }
  }
  private async capture(action: 'digest' | 'quote' = 'digest', sidebar?: PanelSelection): Promise<void> {
    if (action === 'quote' && this.quoteBusy) return;
    if (action === 'quote') this.quoteBusy = true;
    try {
      const live = window.getSelection();
      const pdf = !sidebar && this.pdfViewForSelection(live);
      if (pdf && action === 'quote') throw new Error('请用 Digest 打开 PDF 选区，再收藏到独立学习笔记。');
      if (!pdf) sidebar ??= this.readSidebarSelection(live);
      if (sidebar && action === 'quote') throw new Error('侧栏词语可在「语境解释」中收藏到独立学习笔记。');
      if (sidebar && sidebar.selection.text.length > 12000) throw new Error('请选择 1–12,000 字符的英文内容。');
      const previousGeneration = this.generation;
      const selected = pdf ? this.readPdfSelection(pdf, live!, true) : sidebar ? normalizeWordLookup(sidebar.selection) :
        await this.readArticleSelection(live, undefined, action === 'digest');
      if (this.stopped || previousGeneration !== this.generation) return;
      const navigation = sidebar?.navigation ?? 'new';
      if (action === 'digest' && !pdf && isLongSelection(selected.text)) {
        const generation = ++this.generation; const panel = await this.resultPanel(navigation);
        if (generation === this.generation && !this.stopped && this.prepareResult(panel, navigation)) panel.render(selected,undefined,'','idle');
        return;
      }
      const quote = action === 'quote' && 'source' in selected ? selected : undefined;
      const requestGeneration = this.generation + 1;
      const result = await this.run(selected, 'translate', false, navigation);
      if (quote && result && requestGeneration === this.generation && !this.stopped) {
        const {text: status} = await this.collect(quote, result, 'quote', 'both');
        new Notice(status);
        if (requestGeneration === this.generation && !this.stopped) (await this.openPanel()).render(selected, result, status);
      }
    } catch (error) { new Notice(error instanceof Error ? error.message : '无法读取选区。'); }
    finally { if (action === 'quote') this.quoteBusy = false; }
  }
  async run(selection: DigestSelection, action: Action, regenerate = false, navigation?: ResultNavigation): Promise<DigestResult | undefined> {
    const generation = ++this.generation;
    const panel = await this.resultPanel(navigation);
    if (generation !== this.generation || this.stopped || !this.prepareResult(panel, navigation)) return;
    try {
      if ('source' in selection && selection.fromReader) {
        selection = currentReaderLookup(selection,await this.storage.read(selection.path));
        if (generation !== this.generation || this.stopped) return;
      }
      const article = 'source' in selection ? selection : undefined;
      if ('pdf' in selection) this.checkPdfSource(selection);
      const file = article ? this.app.vault.getFileByPath(article.path) : null;
      if (article) this.assertArticleText(article.source);
      if (article && (!file || (!article.fromReader && await this.app.vault.read(file) !== article.source))) throw new Error('原文已修改，请重新选择。');
      if (generation !== this.generation) return;
      const key = this.secretName ? this.app.secretStorage.getSecret(this.secretName) : null;
      const options = {cache: this.resultCache, regenerate, onRequest: () => {
        if (generation !== this.generation || this.stopped) throw new Error('操作已取消。');
        panel.render(selection, undefined, '正在请求…', action);
      }};
      const result = article && action === 'translate' && isLongSelection(article.text) && canCollectSelection(article)
        ? await translateParagraphs(article,key ?? '',requestUrl,()=>generation===this.generation && !this.stopped,
          (done,total)=>{ if(generation===this.generation) panel.render(selection,undefined,`正在翻译 ${done}/${total} 段…`,action); }, options)
        : await digest(selection, action, key ?? '', requestUrl, options);
      if (generation !== this.generation) return;
      if (article && file && await this.app.vault.read(file) !== article.source) throw new Error('原文已修改，请重新选择。');
      if ('pdf' in selection) this.checkPdfSource(selection);
      if (generation !== this.generation) return;
      panel.render(selection, result, '', action);
      return result;
    } catch (error) {
      if (generation === this.generation) panel.render(selection, undefined, error instanceof Error ? error.message : '请求失败。', action);
    }
  }
  async insert(selection: SelectionSnapshot, translation: string, mode: 'below' | 'inline'): Promise<InsertionReceipt | undefined> {
    const receipt=await this.writeSelection(selection, current => translationInsertion(current, selection, translation, mode), '已添加到原文。');
    if (receipt && mode==='inline') await this.afterAnnotation(selection,receipt.after,receipt);
    return receipt;
  }
  async undoWordAnnotation(selection: SelectionSnapshot, original: SelectionSnapshot, removed: InsertionReceipt,
    kept?: {text: string; receipt: InsertionReceipt}) {
    const result=await this.writeSelection(selection, current => wordAnnotationRemoval(current, original, removed, kept), '已撤销括号标注。');
    if (result) await this.afterAnnotation(selection,result.after,result.remaining);
    return result;
  }
  private async afterAnnotation(selection:SelectionSnapshot,after:string,receipt?:InsertionReceipt):Promise<void> {
    const {path,source}=selection;
    try {
      if (receipt) await rememberArticleInline(this.resultCache,receipt);
      const readers=this.app.workspace.getLeavesOfType(READER_TYPE).flatMap(({view})=>
        view instanceof TranslationReader && view.article?.path===path && !view.article.selection ? [view] : []);
      if (!readers.length) return;
      // A verified write can refresh the open pages locally. Never ask for another
      // review, retranslate, or use a different document that happens to have focus.
      const fresh=await articleForReading(path,after,this.resultCache,async()=>undefined);
      const file=this.app.vault.getFileByPath(path);
      if (!fresh || !file || await this.app.vault.read(file)!==after || this.stopped) return;
      this.translationLibrary.rebaseAnnotations(source,fresh);
      for (const reader of readers) reader.refreshAnnotations(source,fresh);
    } catch {
      new Notice('原文已保存。阅读页未能同步，请从原文重新打开「阅读本文」。');
    }
  }
  private async writeSelection<T extends {after: string}>(selection: SelectionSnapshot, change: (current: string) => T,
    success: string): Promise<T | undefined> {
    try {
      const file = this.app.vault.getAbstractFileByPath(selection.path);
      if (!(file instanceof TFile)) throw new Error('原文已移动或删除，请重新选择。');
      let receipt: T | undefined;
      await this.app.vault.process(file, current => {
        const hasUnsavedEdits = this.app.workspace.getLeavesOfType('markdown').some(({view}) =>
          view instanceof MarkdownView && view.file?.path === selection.path && view.getMode() === 'source' &&
          view.editor.getValue() !== selection.source);
        if (hasUnsavedEdits) throw new Error('编辑器中的原文已改变，请重新选择。');
        receipt = change(current);
        return receipt.after;
      });
      if (!receipt || await this.app.vault.read(file) !== receipt.after) throw new Error('操作后原文又有变化，请重新选择。');
      this.generation++;
      new Notice(success);
      return receipt;
    } catch (error) { new Notice(error instanceof Error ? error.message : '写入失败。'); }
  }
}
