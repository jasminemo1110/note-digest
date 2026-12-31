import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type NoteDigestPlugin from './main';
import type { TranslationSource } from './translation-export';
import type { ArticleTranslation } from './article-translation';
import type { ArticleReading } from './article-reader';
import { articlePartIsLocated, readerSourceShift, sectionSource, type ArticleSummary } from './article-summary';
import { isLongSelection, type ParagraphTranslation } from './reading-layout';
import { canCollectSelection, type SelectionSnapshot, type SidebarSelection } from './core';
import { mapProseRange } from './markdown-source';
import { sidebarSelection } from './reading-actions';
import { annotatedProse, rebindReading } from './reader-annotations';

export const READER_TYPE = 'note-digest-reader';
export type ReaderMode = 'original' | 'columns' | 'stacked' | 'chinese';
const modes = [['original','仅看原文'],['columns','左右对照'],['stacked','上下对照'],['chinese','仅看译文']] as const;

export function firstTranslation(target: TranslationSource): ArticleTranslation {
  return 'article' in target ? target : target[0];
}

function scope(target?: TranslationSource): string {
  if (!target) return '全文';
  const {selection, batch} = firstTranslation(target).article;
  if (!('article' in target)) return '全文';
  if (batch) return `第 ${batch.index+1} / ${batch.total} 篇`;
  return selection ? '选区' : '全文';
}

/** Keep the first visible paragraph anchored when the layout or translation coverage changes. */
function visiblePair(scroll: HTMLElement) {
  const top = scroll.getBoundingClientRect().top;
  for (const pair of scroll.querySelectorAll<HTMLElement>('.note-digest-reader-pair')) {
    const rect = pair.getBoundingClientRect();
    if (rect.bottom > top) return {pair, gap:rect.top - top};
  }
}

function alignPair(scroll: HTMLElement, pair: HTMLElement, gap: number): void {
  const now = pair.getBoundingClientRect();
  scroll.scrollTop += now.top - scroll.getBoundingClientRect().top - Math.max(gap, -Math.max(0, now.height - 30));
}

export class TranslationReader extends ItemView {
  private displayed?: ArticleSummary;
  private target?: TranslationSource;
  private mode?: ReaderMode;
  private scroll?: HTMLElement;
  private status?: HTMLElement;
  private notes?: HTMLButtonElement;
  private revision = 0;
  private buttons = new Map<ReaderMode,HTMLButtonElement>();
  private originals = new WeakMap<HTMLElement,ParagraphTranslation>();
  private rows:ParagraphTranslation[] = [];
  constructor(leaf: WorkspaceLeaf, private plugin: NoteDigestPlugin) { super(leaf); }
  get article(): ArticleSummary | undefined { return this.displayed; }
  get completedArticle(): ArticleTranslation | undefined {
    return this.wholeArticle && this.target && 'article' in this.target ? this.target : undefined;
  }
  get wholeArticle(): boolean {
    return !!this.displayed?.path && !this.displayed.selection && scope(this.target) === '全文';
  }
  getViewType(): string { return READER_TYPE; }
  getIcon(): string { return 'languages'; }
  getDisplayText(): string { return '双语阅读'; }
  async onOpen(): Promise<void> {
    this.contentEl.addClass('note-digest-reader');
    this.contentEl.createEl('p', {cls:'note-digest-muted', text:'打开 Markdown 原文，在「文章阅读」中点击「阅读本文」。'});
  }
  async onClose(): Promise<void> {
    this.target = this.displayed = this.notes = this.mode = undefined;
    this.scroll = this.status = undefined;
    this.rows = [];
    this.buttons.clear();
    this.contentEl.empty();
  }
  accepts(target: TranslationSource): boolean {
    const current = this.displayed;
    if (!current) return true;
    const next = firstTranslation(target).article;
    return !!current.path && current.path === next.path && scope(this.target) === scope(target) &&
      current.selection === next.selection;
  }
  sourceChanged(path: string, read?:()=>Promise<string|null>): void {
    const article = this.displayed;
    if (!article || article.path !== path || !this.status) return;
    const revision = ++this.revision;
    const status = this.status;
    const update = (current:string|null) => {
      if (revision !== this.revision || this.status !== status) return;
      status.textContent = readerSourceShift(article,current) !== undefined ? '' : this.target ?
        '原文有变化。仍可回到原文，复制和导出前会重新核对。' : '原文有变化。请回到原文，重新打开「阅读本文」。';
    };
    if (read) void read().then(update,()=>update(null));
    else update(null);
  }

  /** Query only an English paragraph. Adjacent Chinese and controls are outside its selection context. */
  selectedEnglish(selection: Selection, includeContext: boolean): SidebarSelection | SelectionSnapshot | undefined {
    if (!this.scroll || !selection.rangeCount || selection.isCollapsed) return;
    const {startContainer} = selection.getRangeAt(0);
    const element = startContainer.nodeType === 1 ? startContainer as Element : startContainer.parentElement;
    const paragraph = element?.closest<HTMLElement>('.note-digest-reader-original');
    if (!paragraph || paragraph.hidden || !this.scroll.contains(paragraph)) return;
    const lookup = sidebarSelection(selection, paragraph, includeContext);
    const article = this.displayed;
    const row = this.originals.get(paragraph);
    if (!lookup || !includeContext || !article?.path || !row || !articlePartIsLocated(article) ||
        isLongSelection(lookup.text)) return lookup;

    // Context can be truncated to 1,200 characters. Locate the occurrence from the actual
    // DOM range and the original row, never from a search of the context or whole file.
    const range = selection.getRangeAt(0);
    const prefix = range.cloneRange();
    prefix.selectNodeContents(paragraph);
    prefix.setEnd(range.startContainer,range.startOffset);
    const offset = prefix.toString().length;
    const {text} = lookup;
    if (paragraph.textContent !== row.source || row.source.slice(offset,offset+text.length) !== text) return;
    const contextStart=Math.max(0,offset-1200);
    const result: SelectionSnapshot = {fromReader:article.selection?'excerpt':true, path:article.path, source:article.source,
      text, context:row.source.slice(contextStart,offset+text.length+1200), contextOffset:offset-contextStart, start:-1, end:-1};
    const projection = sectionSource(article,row);
    const span = mapProseRange(projection.text,row.source,offset,text);
    if (span) {
      const located = {...result, start:projection.sourceOffset(span.start,'start'), end:projection.sourceOffset(span.end,'end')};
      if (canCollectSelection(located)) return located;
    }
    return {...result, readOnly:true};
  }

  present(target: TranslationSource, rows: ParagraphTranslation[]): void {
    if (target === this.target) return;
    this.render(firstTranslation(target).article, rows, target);
  }
  presentArticle(reading: ArticleReading): void {
    this.render(reading.article, reading.rows, reading.complete);
  }
  refreshAnnotations(before:string,fresh:ArticleSummary):void {
    if (!this.displayed) return;
    const next=rebindReading({article:this.displayed,rows:this.rows,complete:this.target},before,fresh);
    if (next) this.render(next.article,next.rows,next.complete,true);
  }
  refreshNotes(): void {
    if (!this.notes || !this.displayed) return;
    const label = this.plugin.readingNoteLabel(this.displayed.path);
    if (this.notes.textContent !== label) this.notes.textContent = label;
  }
  private comparisonMode(): ReaderMode {
    const width = this.contentEl.clientWidth;
    return width > 0 && width < 640 ? 'stacked' : 'columns';
  }

  private render(article: ArticleSummary, rows: ParagraphTranslation[], complete?: TranslationSource, sameRows=false): void {
    const el = this.contentEl;
    const translated = rows.filter(row => row.translation.trim()).length;
    const target = translated && translated === rows.length ? complete : undefined;
    const sameScope = this.displayed?.path === article.path && scope(this.target) === scope(target);
    const shift = sameScope && this.displayed ? readerSourceShift(this.displayed,article.source) : undefined;
    const anchor = (sameRows || shift !== undefined) && this.scroll && this.scroll.scrollTop > 0 ? visiblePair(this.scroll) : undefined;
    const priorScroll = this.scroll?.scrollTop;
    const offset = anchor && shift !== undefined ? Number(anchor.pair.dataset.start) + shift : undefined;
    // Original-only articles open bilingually on first translation. Later updates retain a chosen layout.
    const keepMode = sameScope && this.buttons.size > 0 ? this.mode : undefined;
    this.target = target;
    this.rows = rows;
    this.displayed = article;
    this.notes = undefined;
    this.buttons.clear();
    el.empty();

    const toolbar = el.createDiv({cls:'note-digest-reader-bar'});
    const tools = toolbar.createDiv({cls:'note-digest-reader-tools'});
    if (article.path && !article.selection) this.renderActions(tools);
    if (article.path) {
      const back = tools.createEl('button',{text:'回到原文',cls:'note-digest-reader-back'});
      back.onclick = () => {
        const index = Number(this.scroll && visiblePair(this.scroll)?.pair.dataset.index) || 0;
        void this.plugin.openReaderSource(target ?? article, articlePartIsLocated(article) ? rows[index]?.start : undefined);
      };
    }
    if (translated) {
      const layout = toolbar.createDiv({cls:'note-digest-reader-layout'});
      const choices = layout.createDiv({cls:'note-digest-reader-modes',attr:{role:'group','aria-label':'阅读版式'}});
      for (const [mode, label] of modes) {
        const button = choices.createEl('button',{text:label});
        button.onclick = () => this.switchMode(mode);
        this.buttons.set(mode,button);
      }
      if (target) this.renderExport(layout,target);
    }
    this.status = el.createDiv({cls:'note-digest-reader-status',attr:{role:'status','aria-live':'polite'}});
    const scroll = this.scroll = el.createDiv({cls:'note-digest-reader-scroll',attr:{tabindex:'0','aria-label':'阅读正文'}});
    const body = scroll.createDiv({cls:'note-digest-reader-body'});
    body.createEl('h2',{text:article.path.split('/').at(-1)!.replace(/\.md$/i,'') || '选中内容'});
    const coverage = translated ? `已译 ${translated}/${rows.length} 段` : `${rows.length} 段 · 仅看原文`;
    body.createDiv({cls:'note-digest-reader-meta',text:`${scope(target)} · ${coverage}`});
    if (!translated && this.wholeArticle) {
      body.createEl('p',{cls:'note-digest-reader-hint',text:'可直接翻译全文，或用 Digest 全文查看摘要。「文章资料」只读取本机结果。'});
    }
    let anchored: HTMLElement | undefined;
    rows.forEach(({source,translation,start,end},index) => {
      const pair = body.createDiv({cls:'note-digest-reader-pair'});
      pair.dataset.index = String(index);
      pair.dataset.start = String(start);
      if (sameRows && anchor ? index===Number(anchor.pair.dataset.index) :
          offset !== undefined && start <= offset && offset < end) anchored = pair;
      const original = pair.createEl('p',{cls:'note-digest-reader-original',text:source,attr:{lang:'en'}});
      this.originals.set(original,rows[index]);
      const spans=annotatedProse(article,rows[index]);
      if (spans) {
        original.replaceChildren();
        for (const {text,annotation} of spans) {
          original.append(text);
          if (annotation) original.createEl('span',{cls:'note-digest-reader-annotation',
            attr:{'data-annotation':annotation,'aria-label':annotation}});
        }
      }
      if (translation.trim()) {
        pair.createEl('p',{cls:'note-digest-reader-translation',text:translation,attr:{lang:'zh-CN'}});
      } else if (translated) {
        pair.createEl('span',{cls:'note-digest-reader-missing',text:`第 ${index+1} 段未译`});
      }
    });
    this.switchMode(translated ? keepMode ?? this.comparisonMode() : 'original', true);
    if (anchor && anchored) alignPair(scroll,anchored,anchor.gap);
    else if (sameRows && priorScroll) scroll.scrollTop=priorScroll;
  }

  private renderActions(tools: HTMLElement): void {
    for (const [action,label] of [['digest','Digest 全文'],['translate','翻译全文'],['profile','文章资料']] as const) {
      const button = tools.createEl('button',{text:label});
      button.onclick = () => this.withButton(button, () => {
        if (action === 'translate' && this.mode === 'original' && this.buttons.size) this.switchMode(this.comparisonMode());
        return this.plugin.runReaderAction(this,action);
      });
    }
    const notes = this.notes = tools.createEl('button',{cls:'note-digest-reader-notes'});
    this.refreshNotes();
    notes.onclick = () => this.withButton(notes,async()=>{
      await this.plugin.runReaderAction(this,'notes',notes.textContent ?? '');
      this.refreshNotes();
    });
  }
  private renderExport(layout: HTMLElement, target: TranslationSource): void {
    const {article} = firstTranslation(target);
    const tools = layout.createDiv({cls:'note-digest-reader-export'});
    const copy = tools.createEl('button',{text:'复制译文'});
    copy.onclick = () => this.withButton(copy, () => this.plugin.copyTranslation(target));
    if (article.path) {
      const save = tools.createEl('button',{text:'article' in target && article.batch ? '导出本篇译文' : '导出纯译文',
        attr:{title:'在原文所在文件夹新建一篇仅含译文的 Markdown 笔记'}});
      save.onclick = () => this.withButton(save, () => this.plugin.exportTranslation(target));
    }
  }
  private async withButton(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
    if (button.disabled || !this.contentEl.contains(button)) return;
    button.disabled = true;
    try { await action(); } finally { button.disabled = false; }
  }
  private switchMode(mode:ReaderMode, initial = false): void {
    const scroll = this.scroll;
    if (!scroll || (!initial && mode === this.mode)) return;
    const anchor = !initial && scroll.scrollTop > 0 ? visiblePair(scroll) : undefined;
    this.mode = mode;
    this.contentEl.dataset.mode = mode;
    for (const [key, button] of this.buttons) button.setAttribute('aria-pressed',String(key === mode));
    for (const english of scroll.querySelectorAll<HTMLElement>('.note-digest-reader-original')) english.hidden = mode === 'chinese';
    for (const chinese of scroll.querySelectorAll<HTMLElement>('.note-digest-reader-translation, .note-digest-reader-missing')) {
      chinese.hidden = mode === 'original';
    }
    if (anchor) alignPair(scroll,anchor.pair,anchor.gap);
  }
}
