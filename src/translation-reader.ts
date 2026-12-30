import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type NoteDigestPlugin from './main';
import type { TranslationSource } from './translation-export';
import type { ArticleTranslation } from './article-translation';
import { articlePartIsLocated, readerSourceShift } from './article-summary';
import type { ParagraphTranslation } from './reading-layout';
import { sidebarSelection } from './reading-actions';

export const READER_TYPE = 'note-digest-reader';
export type ReaderMode = 'columns' | 'stacked' | 'chinese';
const modes = [['columns','左右对照'],['stacked','上下对照'],['chinese','仅看译文']] as const;

export function firstTranslation(target: TranslationSource): ArticleTranslation {
  return 'article' in target ? target : target[0];
}

function scope(target: TranslationSource): string {
  const {selection, batch} = firstTranslation(target).article;
  if (!('article' in target)) return '全文';
  if (batch) return `第 ${batch.index+1} / ${batch.total} 篇`;
  return selection ? '选区' : '全文';
}

/** Use the first visible paragraph as the anchor, rather than preserving a page percentage. */
function visiblePair(scroll: HTMLElement) {
  const top = scroll.getBoundingClientRect().top;
  for (const pair of scroll.querySelectorAll<HTMLElement>('.note-digest-reader-pair')) {
    const rect = pair.getBoundingClientRect();
    if (rect.bottom > top) return {pair, gap:rect.top - top};
  }
}

export class TranslationReader extends ItemView {
  private target?: TranslationSource;
  private mode?: ReaderMode;
  private scroll?: HTMLElement;
  private status?: HTMLElement;
  private revision = 0;
  private buttons = new Map<ReaderMode,HTMLButtonElement>();
  constructor(leaf: WorkspaceLeaf, private plugin: NoteDigestPlugin) { super(leaf); }
  getViewType(): string { return READER_TYPE; }
  getIcon(): string { return 'languages'; }
  getDisplayText(): string { return '双语阅读'; }
  async onOpen(): Promise<void> {
    this.contentEl.addClass('note-digest-reader');
    this.contentEl.createEl('p', {cls:'note-digest-muted', text:'在 Note Digest 已完成的翻译中点击「双语阅读」，即可在这里对照原文。'});
  }
  async onClose(): Promise<void> {
    this.target = undefined;
    this.scroll = this.status = undefined;
    this.buttons.clear();
    this.contentEl.empty();
  }
  accepts(target: TranslationSource): boolean {
    if (!this.target) return true;
    const current = firstTranslation(this.target).article;
    const next = firstTranslation(target).article;
    return !!current.path && current.path === next.path && scope(this.target) === scope(target) &&
      (!current.selection || current.selection === next.selection);
  }
  sourceChanged(path: string, read?:()=>Promise<string|null>): void {
    if (!this.target || firstTranslation(this.target).article.path !== path || !this.status) return;
    const {article} = firstTranslation(this.target);
    const revision = ++this.revision;
    const status = this.status;
    const update = (current:string|null) => {
      if (revision !== this.revision || this.status !== status) return;
      status.textContent = readerSourceShift(article,current) !== undefined ? '' :
        '原文有变化。仍可回到原文，复制和导出前会重新核对。';
    };
    if (read) void read().then(update,()=>update(null));
    else update(null);
  }

  /** Query only an English paragraph. Adjacent Chinese and controls are outside its selection context. */
  selectedEnglish(selection: Selection, includeContext: boolean) {
    if (!this.scroll || !selection.rangeCount || selection.isCollapsed) return;
    const {startContainer} = selection.getRangeAt(0);
    const element = startContainer.nodeType === 1 ? startContainer as Element : startContainer.parentElement;
    const paragraph = element?.closest<HTMLElement>('.note-digest-reader-original');
    if (!paragraph || paragraph.hidden || !this.scroll.contains(paragraph)) return;
    return sidebarSelection(selection, paragraph, includeContext);
  }

  present(target: TranslationSource, rows: ParagraphTranslation[]): void {
    if (target === this.target) return;
    const {article} = firstTranslation(target);
    const el = this.contentEl;
    this.target = target;
    this.buttons.clear();
    el.empty();
    const toolbar = el.createDiv({cls:'note-digest-reader-bar'});
    const choices = toolbar.createDiv({cls:'note-digest-reader-modes',attr:{role:'group','aria-label':'阅读版式'}});
    for (const [mode, label] of modes) {
      const button = choices.createEl('button',{text:label});
      button.onclick = () => this.switchMode(mode);
      this.buttons.set(mode,button);
    }
    const tools = toolbar.createDiv({cls:'note-digest-reader-tools'});
    if (article.path) {
      const back = tools.createEl('button',{text:'回到原文'});
      back.onclick = () => {
        const index = Number(this.scroll && visiblePair(this.scroll)?.pair.dataset.index) || 0;
        void this.plugin.openReaderSource(target, articlePartIsLocated(article) ? rows[index]?.start : undefined);
      };
    }
    const copy = tools.createEl('button',{text:'复制译文'});
    copy.onclick = () => this.withButton(copy, () => this.plugin.copyTranslation(target));
    if (article.path) {
      const save = tools.createEl('button',{text:'article' in target && article.batch ? '导出本篇译文' : '导出纯译文',cls:'mod-cta',
        attr:{title:'在原文所在文件夹新建一篇仅含译文的 Markdown 笔记'}});
      save.onclick = () => this.withButton(save, () => this.plugin.exportTranslation(target));
    }
    this.status = el.createDiv({cls:'note-digest-reader-status',attr:{role:'status','aria-live':'polite'}});
    const scroll = this.scroll = el.createDiv({cls:'note-digest-reader-scroll',attr:{tabindex:'0','aria-label':'阅读正文'}});
    const body = scroll.createDiv({cls:'note-digest-reader-body'});
    body.createEl('h2',{text:article.path.split('/').at(-1)!.replace(/\.md$/i,'') || '选中内容'});
    body.createDiv({cls:'note-digest-reader-meta',text:`${scope(target)} · ${rows.length} 段`});
    rows.forEach(({source,translation},index) => {
      const pair = body.createDiv({cls:'note-digest-reader-pair'});
      pair.dataset.index = String(index);
      pair.createEl('p',{cls:'note-digest-reader-original',text:source,attr:{lang:'en'}});
      pair.createEl('p',{cls:'note-digest-reader-translation',text:translation,attr:{lang:'zh-CN'}});
    });
    this.switchMode(this.mode ?? (el.clientWidth > 0 && el.clientWidth < 640 ? 'stacked' : 'columns'), true);
  }
  private async withButton(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
    if (button.disabled) return;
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
    if (anchor) {
      const now = anchor.pair.getBoundingClientRect();
      const gap = Math.max(anchor.gap, -Math.max(0, now.height - 30));
      scroll.scrollTop += now.top - scroll.getBoundingClientRect().top - gap;
    }
  }
}
