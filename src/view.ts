import { ItemView, WorkspaceLeaf } from 'obsidian';
import type NoteDigestPlugin from './main';
import { hasArticleMaterial, MATERIAL_LABELS, type ArticlePane } from './article-material';
import { articleFileSource, articleFinished, articlePartIsLocated, MAX_SECTIONS, planArticleSummary, planSelectedSummary, savedOverviewRange, sectionAt, sectionSource, type ArticleSummary } from './article-summary';
import { COLLECTION_LABELS, learningCardTitle, type Kind, type SaveTarget, type SaveUndo } from './collection';
import { shortContext, sidebarSelection } from './reading-actions';
import type { ClaudianExcerpt } from './claudian-draft';
import { makeAnchor } from './anchors';
import { isLongSelection, resultMode, showAssessment, type ParagraphTranslation } from './reading-layout';
import { articleTranslationFinished, planArticleTranslation, MAX_TRANSLATION_WORDS, MAX_TRANSLATION_BATCHES, type ArticleTranslation, type TranslationPlan } from './article-translation';
import { savedSectionTranslation, savedTranslationGroup } from './section-translation';
import type { TranslationSource } from './translation-export';
import type { PdfPageSource, PdfPageTranslation } from './pdf-page';
import { explanationHeadword, canCollectSelection, contextExpressionSelection, isEnglishWord, translationInsertion, ASSESSMENT_LABELS, rebaseSelectionAfterInsertion, type InsertionReceipt, type Action, type ContextExpression, type DigestResult, type DigestSelection, type PdfSelection, type SelectionSnapshot, type SidebarSelection } from './core';
export const VIEW_TYPE = 'note-digest-learning';
interface WordAnnotation {
  label: '音标' | '含义';
  text: string;
  receipt: InsertionReceipt;
}
interface WordAnnotations {
  original: SelectionSnapshot;
  added: WordAnnotation[];
}
type ResultPage = {
  source?: Pick<SelectionSnapshot, 'path' | 'source'> | Pick<PdfSelection, 'path' | 'pdf'>;
  restore: () => void;
};
type ResultHistoryEntry = {page: ResultPage; scroll: number};
interface ArticleDisplay {
  pane?: ArticlePane;
  status?: string;
  running?: boolean;
  requestedSelection?: DigestSelection;
}
export class DigestView extends ItemView {
  private renderRevision = 0;
  private resultBody!: HTMLElement;
  private articleResult = false;
  private lastArticle?: ResultHistoryEntry;
  private modeChoice?: {version: number; article: boolean};
  private resultScroll = 0;
  private syncToolbar?: (pdf: boolean) => void;
  private pdfPageDisplay?: string;
  private translationDisplay?: {
    state: ArticleTranslation; progress: HTMLElement; actions: HTMLElement;
    sections: HTMLElement[]; errors: HTMLElement[];
  };
  private selectionView?: DigestSelection;
  private currentResult?: ResultPage;
  private pendingParent?: ResultHistoryEntry;
  private previousResults: ResultHistoryEntry[] = [];
  private nextResults: ResultHistoryEntry[] = [];
  private claudianContexts = new WeakMap<HTMLElement, Omit<ClaudianExcerpt, 'text'>>();
  constructor(leaf: WorkspaceLeaf, private plugin: NoteDigestPlugin) { super(leaf); }
  getViewType(): string { return VIEW_TYPE; }
  getDisplayText(): string { return 'Note Digest'; }
  getIcon(): string { return 'book-open-text'; }
  async onOpen(): Promise<void> { this.render(); }
  async onClose(): Promise<void> {
    this.syncToolbar = undefined;
    this.lastArticle = this.modeChoice = undefined;
    this.plugin.stopArticleTranslation();
    this.clearResultHistory();
    this.currentResult = undefined;
    this.plugin.stopArticleSummary();
    this.plugin.stopPdfPageTranslation();
  }
  rememberResult(region: HTMLElement): boolean {
    const page = this.currentResult;
    if (!page || !region.isConnected || !this.contentEl.contains(region)) return false;
    this.pendingParent = {page, scroll:this.contentEl.scrollTop};
    return true;
  }
  clearResultHistory(): void {
    this.pendingParent = undefined;
    this.previousResults.length = 0;
    this.nextResults.length = 0;
    this.contentEl.querySelector('.note-digest-history')?.remove();
  }
  private startRender(): HTMLElement {
    if (this.articleResult && this.currentResult?.source) {
      this.lastArticle = {page:this.currentResult, scroll:this.resultBody.hidden ? this.resultScroll : this.contentEl.scrollTop};
    }
    this.renderRevision++;
    this.pdfPageDisplay = undefined;
    this.translationDisplay = undefined;
    const el = this.contentEl;
    this.currentResult = undefined;
    el.empty(); el.addClass('note-digest-panel');
    if (this.pendingParent) {
      this.previousResults.push(this.pendingParent);
      this.pendingParent = undefined;
      this.nextResults.length = 0;
      this.contentEl.scrollTop = 0;
    }
    el.createEl('h2', {text: 'Note Digest'});
    this.resultBody = el.createDiv({cls:'note-digest-result-body'});
    return this.resultBody;
  }
  resultExcerpt(selection: Selection, includeContext = true): {
    region: HTMLElement; digest?: SidebarSelection; excerpt: ClaudianExcerpt;
  } | undefined {
    if (selection.rangeCount !== 1 || selection.isCollapsed) return;
    const {startContainer} = selection.getRangeAt(0);
    let region = startContainer.nodeType === 1 ? startContainer as HTMLElement : startContainer.parentElement;
    while (region && region !== this.contentEl) {
      const context = this.claudianContexts.get(region);
      if (context) {
        const selected = sidebarSelection(selection, region, includeContext);
        if (!selected) return;
        return {
          region,
          digest: /\p{Script=Latin}/u.test(selected.text) ? selected : undefined,
          excerpt: {...context, text: selected.text.trim()},
        };
      }
      region = region.parentElement;
    }
  }
  private sourceContext(selection: DigestSelection): string {
    if (selection.contextOffset !== undefined) {
      return shortContext({block:selection.context,offset:selection.contextOffset,text:selection.text});
    }
    if ('source' in selection) {
      try { return shortContext(makeAnchor(selection.source,selection.start,selection.text)); }
      catch { /* The selection itself is available even when the paragraph cannot be located. */ }
    }
    return selection.text;
  }
  private renderToolbar(body: HTMLElement, mode?: Action | 'idle' | 'full' | 'profile' | 'pdf-page' | 'article-translation', pdf = false): void {
    const el = this.contentEl.createDiv();
    this.contentEl.insertBefore(el, body);
    const actions = el.createDiv({cls:'note-digest-actions note-digest-toolbar', attr:{'aria-label':'阅读操作'}});
    const modes = actions.createDiv({cls:'note-digest-modes',attr:{role:'group','aria-label':'使用场景'}});
    const study = modes.createEl('button', {text:'英语学习'});
    const article = modes.createEl('button', {text:'文章阅读'});
    const resultIsArticle = this.articleResult = mode === 'full' || mode === 'profile' || mode === 'article-translation';
    // A later progress update from the same action must not pull the user back to the other tab.
    if (this.modeChoice?.version !== this.plugin.actionVersion) this.modeChoice = undefined;
    let articleMode = this.modeChoice?.article ?? resultIsArticle;
    const home = this.contentEl.createDiv({cls:'note-digest-mode-home'});
    const originalPath = this.plugin.currentSourceFile()?.path ?? this.currentResult?.source?.path;
    let homePath: string | undefined;
    let lastShowArticle: boolean | undefined;
    for (const button of [study, article]) {
      button.onmousedown = event => event.preventDefault();
      button.onclick = async () => {
        if (button.hidden || !button.isConnected || articleMode === (button === article)) return;
        if (typeof this.plugin.actionVersion === 'number') {
          this.modeChoice = {version:this.plugin.actionVersion, article:button === article};
        }
        articleMode = button === article;
        this.updatePdfPageAction(false);
        const previous = this.lastArticle;
        if (articleMode && !resultIsArticle && previous?.page.source &&
            previous.page.source.path === this.plugin.currentSourceFile()?.path) {
          const valid = await this.plugin.restoreResultFromHistory(previous.page.source);
          if (valid === false) this.lastArticle = undefined;
          if (!valid || !button.isConnected || !articleMode ||
              previous.page.source.path !== this.plugin.currentSourceFile()?.path) return;
          previous.page.restore();
          this.contentEl.scrollTop = previous.scroll;
        }
      };
    }
    const entry = actions.createDiv({cls:'note-digest-reader-entry'});
    const read = entry.createEl('button',{text:'阅读本文',cls:'mod-cta',attr:{title:'先读原文，自动显示已有译文。不调用 AI。'}});
    read.onclick = async () => {
      if (read.disabled || read.hidden) return;
      read.disabled = true;
      try { await this.plugin.openCurrentReader(); } finally { read.disabled = false; }
    };
    const notes = entry.createEl('button',{attr:{title:'在右侧编辑单独的 Markdown 阅读笔记'}});
    let noteSource: string | undefined;
    notes.onclick = async () => {
      if (notes.disabled || notes.hidden || !noteSource) return;
      notes.disabled = true;
      try { await this.plugin.toggleReadingNotes(noteSource,notes.textContent ?? ''); }
      finally { notes.disabled = false; }
    };
    this.renderResultNavigation(actions);
    const choices = [
      ['翻译', 'translate', 'study', () => this.plugin.runSelectionAction('translate', this.selectionView)],
      ['语境解释', 'explain', 'study', () => this.plugin.runSelectionAction('explain', this.selectionView)],
      ['Digest 选中段落', 'summarize', 'study', () => this.plugin.summarizeSelection(this.selectionView)],
      ['Digest 全文', 'full', 'article', () => this.plugin.summarizeCurrentArticle()],
      ['翻译全文', 'article-translation', 'article', () => this.plugin.translateCurrentArticle()],
      ['文章资料', 'profile', 'article', () => this.plugin.openArticleProfile()],
    ] as const;
    const tools = choices.map(([label, action, group, run]) => {
      const button = actions.createEl('button', {text:label, attr:{'aria-pressed':String(action === mode)}});
      // Keep the text selection alive until the handler captures its current range.
      button.onmousedown = event => event.preventDefault();
      button.onclick = () => { if (!button.hidden) void run(); };
      return {button, action, group};
    });
    const page = actions.createEl('button', {text:'翻译本页', cls:'note-digest-translate-pdf-page', attr:{'aria-pressed':String(mode === 'pdf-page')}});
    page.onclick = () => { if (!page.hidden) void this.plugin.translateCurrentPdfPage(); };
    const folds = el.createDiv({cls:'note-digest-fold-actions'});
    for (const expanded of [true, false]) {
      const button = folds.createEl('button', {text:expanded ? '展开本文译文' : '收起本文译文'});
      button.onclick = () => { if (!folds.hidden) this.plugin.setTranslationFolds(expanded); };
    }
    const hint = el.createEl('p', {cls:'note-digest-muted note-digest-mode-hint'});
    const studyHint = !mode ? '选中 Markdown、PDF 或侧栏里的英文，再点击 Digest 或按 D。' :
      mode === 'idle' ? '已选中较长文字。点「翻译」查看选区的逐段对照，或点「Digest 选中段落」查看摘要。' : '';
    const articleHint = '直接阅读或翻译，无需先点「Digest 全文」。阅读本文和查看文章资料只用本机结果。';
    this.syncToolbar = activePdf => {
      const showArticle = articleMode && !activePdf;
      modes.hidden = study.hidden = article.hidden = activePdf;
      study.setAttribute('aria-pressed', String(!showArticle));
      article.setAttribute('aria-pressed', String(showArticle));
      const visibleGroup = showArticle ? 'article' : 'study';
      for (const {button, action, group} of tools) {
        button.hidden = group !== visibleGroup || (activePdf && action === 'summarize');
      }
      page.hidden = !activePdf;
      folds.hidden = !showArticle;
      const file = this.plugin.currentSourceFile();
      const path = file?.path ?? originalPath;
      noteSource = file?.extension === 'md' ? file.path : undefined;
      entry.hidden = read.hidden = !showArticle;
      notes.hidden = !showArticle || !noteSource;
      if (!notes.hidden && noteSource) notes.textContent = this.plugin.readingNoteLabel(noteSource);
      const otherFile = !!path && !!originalPath && originalPath !== path;
      const showResult = showArticle === resultIsArticle && !otherFile;
      const history = actions.querySelector<HTMLElement>('.note-digest-history');
      if (history) history.hidden = !showResult;
      if (showArticle) hint.textContent = showResult ? '' : articleHint;
      else if (!showResult) hint.textContent = '选中单词或句子，点击「翻译」或「语境解释」。';
      else hint.textContent = activePdf && mode === 'idle' ? '' : studyHint;
      hint.hidden = !hint.textContent;
      if (lastShowArticle === showArticle && homePath === path) return;
      if (lastShowArticle !== undefined && !body.hidden) this.resultScroll = this.contentEl.scrollTop;
      body.hidden = !showResult;
      home.hidden = showResult;
      home.empty();
      if (!showResult && !showArticle && path) this.renderCollection(path,home);
      if (lastShowArticle !== undefined) this.contentEl.scrollTop = showResult ? this.resultScroll : 0;
      lastShowArticle = showArticle;
      homePath = path;
    };
    const extension = this.plugin.currentSourceFile()?.extension?.toLowerCase();
    this.updatePdfPageAction(extension ? extension === 'pdf' : pdf);
  }
  updatePdfPageAction(active: boolean): void {
    this.syncToolbar?.(active);
  }
  private renderResultNavigation(actions: HTMLElement): void {
    if (!this.previousResults.length && !this.nextResults.length) return;
    const group = actions.createDiv({cls:'note-digest-history', attr:{role:'group','aria-label':'结果导航'}});
    const back = group.createEl('button', {text:'← 返回上一条', cls:'note-digest-back'});
    const forward = group.createEl('button', {text:'→', cls:'note-digest-forward', attr:{'aria-label':'回到下一条'}});
    const updateButtons = () => {
      back.disabled = !this.previousResults.length;
      forward.disabled = !this.nextResults.length;
      if (back.disabled && forward.disabled) group.remove();
    };
    const navigate = async (button: HTMLButtonElement, from: ResultHistoryEntry[], to: ResultHistoryEntry[]) => {
      const entry = from.at(-1);
      if (!entry || button.disabled || !group.isConnected) return;
      back.disabled = forward.disabled = true;
      try {
        const available = await this.plugin.restoreResultFromHistory(entry.page.source);
        if (available === undefined || !group.isConnected || from.at(-1) !== entry) return;
        this.pendingParent = undefined;
        from.pop();
        if (available) {
          if (this.currentResult) to.push({page:this.currentResult, scroll:this.contentEl.scrollTop});
          entry.page.restore();
          this.contentEl.scrollTop = entry.scroll;
        } else if (!this.currentResult) this.render();
      } finally { updateButtons(); }
    };
    back.onclick = () => navigate(back, this.previousResults, this.nextResults);
    forward.onclick = () => navigate(forward, this.nextResults, this.previousResults);
    updateButtons();
  }
  render(selection?: DigestSelection, result?: DigestResult, status = '', mode: Action | 'idle' = resultMode(result),
    wordAnnotations?: WordAnnotations): void {
    this.selectionView = selection;
    const el = this.startRender();
    const revision = this.renderRevision;
    if (selection && result) {
      this.currentResult = {
        source: 'path' in selection ? selection : undefined,
        restore: () => this.render(selection, result, status, mode, wordAnnotations),
      };
    }
    const pdf = selection && 'pdf' in selection ? selection : undefined;
    const active = this.plugin.currentSourceFile();
    this.renderToolbar(el, selection ? mode : undefined, !!pdf || (!selection && active?.extension?.toLowerCase() === 'pdf'));
    if (!selection) {
      if (active) this.renderCollection(active.path); return;
    }
    const article = 'source' in selection ? selection : undefined;
    const savedSource = article ?? pdf;
    if (pdf) el.createEl('p', {text:`${pdf.path.split('/').at(-1)} · 第 ${pdf.pdf.page} 页`, cls:'note-digest-muted'});
    else if (!article) el.createEl('p', {text: '侧栏 · 临时选区', cls:'note-digest-muted'});
    if (mode === 'idle') return;
    if (status) el.createEl('p',{text:status,cls:'note-digest-result',attr:{role:'status','aria-live':'polite'}});
    if (selection.originalSelection && (mode === 'translate' || mode === 'explain')) {
      el.createEl('p', {text:`选区已调整：原选「${selection.originalSelection.text}」，按「${selection.text}」查词。`,
        cls:'note-digest-muted note-digest-selection-adjustment'});
    }
    if (!result) {
      if (pdf || !isLongSelection(selection.text)) el.createEl('p',{text:selection.text,cls:'note-digest-original'});
      if (status && !status.startsWith('正在')) this.regenerateSelection(el, selection, mode, '重试');
      return;
    }
    if (mode === 'summarize') {
      el.createEl('h3',{text:'所选内容摘要'});
      const summary = el.createEl('p',{text:result.summary ?? '',cls:'note-digest-result'});
      this.claudianContexts.set(summary, {source:selection.text});
      return;
    }
    if (mode === 'translate' && !result.paragraphs && isEnglishWord(selection.text)) {
      this.renderWordTranslation(el, selection, result, revision, wordAnnotations);
    } else if (mode === 'translate') {
      const paragraphs = result.paragraphs ?? [{source:selection.text,translation:result.translation}];
      for (const paragraph of paragraphs) {
        const pair = el.createDiv({cls:'note-digest-paragraph'});
        const bilingual = pair.createDiv();
        bilingual.createEl('p',{text:paragraph.source,cls:'note-digest-original'});
        bilingual.createEl('p',{text:paragraph.translation,cls:'note-digest-result'});
        this.claudianContexts.set(bilingual, {source:result.paragraphs ? paragraph.source : this.sourceContext(selection)});
        if (!article || (article.fromReader && (article.fromReader==='excerpt' || !canCollectSelection(article) || result.paragraphs))) continue;
        const insertRange = 'start' in paragraph ? {...article,text:paragraph.source,start:paragraph.start,end:paragraph.end} : article;
        this.renderInsertButtons(pair,insertRange,paragraph.translation,revision,receipt=>{
          const updated=rebaseSelectionAfterInsertion(article,receipt);
          if(updated) this.render(updated,result,'译文已添加，可以直接继续语境解释。',mode);
          else this.render(selection,result,'译文已添加；此多段选区包含新插入内容，请重新选择后继续。',mode);
        });
      }
    } else {
      const explanation = el.createDiv();
      const context = this.sourceContext(selection);
      this.claudianContexts.set(explanation, {source:context});
      const headword = explanationHeadword(selection.text, result);
      explanation.createEl('h3',{text:headword,cls:'note-digest-original'});
      explanation.createEl('p',{text:result.pronunciation ?? '音标：不适用或无法可靠确定',cls:'note-digest-muted'});
      explanation.createEl('p',{text:result.translation,cls:'note-digest-result'});
      if (headword !== selection.text) explanation.createEl('p',{text:'原文词形：' + selection.text,cls:'note-digest-muted'});
      if (article || selection.context) {
        explanation.createEl('h3',{text:'原始语境'}); explanation.createEl('blockquote',{text:context});
      }
      for (const [key,label] of [['meaning','语境含义'],['usage','用法'],['example','例句']] as const) {
        if (result[key]) { explanation.createEl('h3',{text:label}); explanation.createEl('p',{text:result[key],cls:'note-digest-result'}); }
        if (key === 'usage' && savedSource && result.contextExpression) {
          this.renderContextExpression(explanation, savedSource, result.contextExpression);
        }
      }
      if (result.assessment && showAssessment(result.assessment)) {
        explanation.createEl('h3',{text:result.assessment.status === 'uncertain' ? '语境提示' : '表达问题 · '+ASSESSMENT_LABELS[result.assessment.status]});
        explanation.createEl('p',{text:result.assessment.explanation,cls:'note-digest-result'});
        if (result.assessment.correction) {
          explanation.createEl('h3',{text:'建议改法'}); explanation.createEl('p',{text:result.assessment.correction,cls:'note-digest-result'});
        }
      }
      if (result.commonUsages?.length) {
        explanation.createEl('h3', {text:'其他常见用法'});
        const usages = explanation.createEl('ul');
        for (const {partOfSpeech, meaning, example} of result.commonUsages) {
          const item = usages.createEl('li', {cls:'note-digest-result'});
          item.createEl('strong', {text:`${partOfSpeech} · ${meaning}`});
          item.createEl('div', {text:example});
        }
      }
      if (result.wordFamily?.length) {
        explanation.createEl('h3', {text:'同族词'});
        const family = explanation.createEl('ul');
        for (const {word, pronunciation, partOfSpeech, meaning} of result.wordFamily) {
          family.createEl('li', {text:[word, pronunciation, partOfSpeech, meaning].filter(Boolean).join(' · '), cls:'note-digest-result'});
        }
      }
    }
    this.regenerateSelection(el, selection, mode);
    if (savedSource) {
      this.renderSave(savedSource,result,mode);
      this.renderCollection(savedSource.path);
    } else if ('sidebar' in selection && mode === 'explain') {
      this.renderSidebarSave(selection, result);
    }
  }
  private renderWordTranslation(el: HTMLElement, selection: DigestSelection, result: DigestResult, revision: number,
    wordAnnotations?: WordAnnotations): void {
    const word = selection.text.trim();
    const lookup = el.createDiv({cls:'note-digest-word-translation'});
    const context = {source:this.sourceContext(selection)};
    const original = lookup.createEl('h3', {text:word, cls:'note-digest-original'});
    this.claudianContexts.set(original, context);
    let target: SelectionSnapshot | undefined;
    if ('source' in selection && (!selection.fromReader || (selection.fromReader===true && canCollectSelection(selection)))) {
      const raw = selection.source.slice(selection.start, selection.end);
      if (raw.trim() === word) {
        const start = selection.start + raw.length - raw.trimStart().length;
        const contextOffset = selection.contextOffset === undefined ? undefined :
          selection.contextOffset + selection.text.length - selection.text.trimStart().length;
        target = {...selection, text:word, start, end:start + word.length, contextOffset};
      } else {
        target = {...selection, readOnly:true};
      }
    }
    const renderRow = (label: WordAnnotation['label'], text: string) => {
      const row = lookup.createDiv({cls:'note-digest-word-row'});
      const value = row.createEl('p', {text, cls:'note-digest-result', attr:{'aria-label':label}});
      this.claudianContexts.set(value, context);
      const range = target;
      if (!range) return;
      const annotation = wordAnnotations?.added.find(entry => entry.label === label);
      if (wordAnnotations && annotation) {
        const button = row.createEl('button', {text:`撤销${label}`});
        const kept = wordAnnotations.added.find(entry => entry !== annotation);
        this.bindSourceWrite(button, revision,
          () => this.plugin.undoWordAnnotation(range, wordAnnotations.original, annotation.receipt, kept),
          ({selection, remaining}) => {
            const annotations = kept && remaining
              ? {...wordAnnotations, added:[{...kept, receipt:remaining}]}
              : undefined;
            this.render(selection, result, `已撤销${label}。`, 'translate', annotations);
          });
        return;
      }
      const action = range.fromReader ? '在原文加括号' : '在选区后加括号';
      const button = row.createEl('button', {text:action, attr:{'aria-label':`${action}（${label}）`}});
      try { translationInsertion(range.source, range, text, 'inline'); }
      catch (error) {
        button.disabled = true;
        if (error instanceof Error) button.title = error.message;
        return;
      }
      this.bindSourceWrite(button, revision, () => this.plugin.insert(range, text, 'inline'), receipt => {
        const updated = rebaseSelectionAfterInsertion(range, receipt);
        const annotations = updated && {
          original: wordAnnotations?.original ?? range,
          added: [...(wordAnnotations?.added ?? []), {label, text, receipt}],
        };
        this.render(updated ?? range, result, updated ? `已添加${label}。` : `已添加${label}，请重新选择原词后继续。`,
          'translate', annotations ?? undefined);
      });
    };
    const pronunciation = result.wordPronunciation;
    if (pronunciation) {
      const {uk, us} = pronunciation;
      renderRow('音标', uk === us ? uk : `英 ${uk} · 美 ${us}`);
    } else {
      lookup.createEl('p', {text:'音标暂不可用', cls:'note-digest-muted'});
    }
    renderRow('含义', result.translation);
  }
  private renderSidebarSave(selection: SidebarSelection, result: DigestResult): void {
    const section = this.resultBody.createDiv({cls:'note-digest-save'});
    const actions = section.createDiv({cls:'note-digest-actions'});
    const save = actions.createEl('button', {text:'收藏到单词笔记', cls:'mod-cta'});
    let open: HTMLButtonElement | undefined;
    const status = section.createEl('p', {cls:'note-digest-result', attr:{role:'status','aria-live':'polite'}});
    save.onclick = async () => {
      if (save.disabled) return;
      save.disabled = true;
      status.textContent = '正在收藏…';
      status.classList.remove('note-digest-save-duplicate');
      try {
        const feedback = await this.plugin.collection.saveSidebarWord(selection, result);
        status.textContent = feedback.text;
        status.classList.toggle('note-digest-save-duplicate', feedback.duplicate);
        open ??= actions.createEl('button', {text:'打开单词笔记'});
        open.onclick = () => { void this.app.workspace.openLinkText(feedback.path, '', false); };
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : '收藏失败，请重试。';
      } finally {
        save.disabled = false;
      }
    };
  }
  private regenerateSelection(el: HTMLElement, selection: DigestSelection, mode: Action, text = '重新生成'): void {
    if (mode === 'summarize') return;
    const actions = el.createDiv({cls:'note-digest-actions'});
    const button = actions.createEl('button', {text});
    button.onclick = () => { void this.plugin.run(selection, mode, text === '重新生成'); };
  }
  renderTranslationPlan(plan: TranslationPlan): void {
    this.selectionView = plan.article.selection;
    const el = this.startRender();
    this.contentEl.scrollTop = 0;
    this.currentResult = {source:plan.article, restore:()=>this.renderTranslationPlan(plan)};
    this.renderToolbar(el, 'article-translation');
    el.createEl('h3', {text:'分篇翻译'});
    el.createEl('p', {text:`正文约 ${plan.words.toLocaleString()} 个英文词，按原文顺序分为 ${plan.volumes.length} 篇。每篇最多 ${MAX_TRANSLATION_WORDS.toLocaleString()} 词或 ${MAX_TRANSLATION_BATCHES} 批，只翻译你选择的篇目。`});
    for (const [index, volume] of plan.volumes.entries()) {
      const row = el.createDiv({cls:'note-digest-paragraph'});
      const saved = this.plugin.translationLibrary.savedVolume(plan, index);
      const button = row.createEl('button', {text:`${saved ? '查看' : '翻译'}第 ${index + 1} 篇`});
      button.onclick = async () => {
        if (!saved) return this.plugin.translateVolume(plan, index);
        if (await this.plugin.restoreResultFromHistory(saved.article) && button.isConnected) {
          this.renderArticleTranslation(saved);
        }
      };
      row.createEl('p', {text:`${volume.words.toLocaleString()} 词 · ${volume.batches.length} 批 · ${volume.label}`, cls:'note-digest-muted'});
    }
  }

  private beginArticleTranslation(state: ArticleTranslation) {
    const {article} = state;
    const {path, batch, selection} = article;
    if (selection || !this.selectionView || !('path' in this.selectionView) || this.selectionView.path !== path) {
      this.selectionView = selection;
    }
    const el = this.startRender();
    this.contentEl.scrollTop = 0;
    this.renderToolbar(el, selection ? 'translate' : 'article-translation');
    const scope = selection ? '选区翻译' : batch ? `第 ${batch.index + 1} / ${batch.total} 篇` : '全文翻译';
    el.createEl('h3', {text:path ? `${path.split('/').at(-1)!.replace(/\.md$/, '')} · ${scope}` : scope});
    if (article.overview) {
      const summary = el.createEl('details');
      summary.createEl('summary', {text:'全文概览'});
      const content = summary.createEl('p', {text:article.overview, cls:'note-digest-result'});
      this.claudianContexts.set(content, {title:path.split('/').at(-1)});
    }
    const progress = el.createEl('p', {cls:'note-digest-muted',attr:{role:'status','aria-live':'polite'}});
    const actions = el.createDiv({cls:'note-digest-actions'});
    const sections: HTMLElement[] = [];
    const errors = state.batches.map(({first, count}) => {
      const error = el.createDiv();
      for (let i = first; i < first + count; i++) sections[i] = el.createDiv();
      return error;
    });
    return {state, progress, actions, sections, errors};
  }

  renderArticleTranslation(state: ArticleTranslation, status = '', busy = false): void {
    const {article, translations, failures} = state;
    const previous = this.translationDisplay?.state.article === article ? this.translationDisplay : undefined;
    const display = previous ?? this.beginArticleTranslation(state);
    const {progress, actions, sections, errors} = display;
    const done = translations.reduce((sum, rows) => sum + (rows?.length ?? 0), 0);
    const total = state.paragraphCounts.reduce((sum, count) => sum + count, 0);
    const failed = Object.keys(failures).length;
    const complete = articleTranslationFinished(state);
    const source = articleFileSource(article);
    this.currentResult = {
      source:source === undefined ? undefined : {path:article.path, source},
      restore:() => this.renderArticleTranslation(state, busy && !complete ? '翻译已停止。' : status),
    };
    progress.textContent = [
      status, `约 ${state.words.toLocaleString()} 词 · ${state.batches.length} 批`,
      `${busy ? '正在翻译' : '已翻译'} ${done}/${total} 段`, failed ? `${failed} 批失败` : '',
    ].filter(Boolean).join(' · ');
    actions.empty();
    if (busy) {
      actions.createEl('button', {text:'停止翻译'}).onclick = () => this.plugin.stopArticleTranslation();
    } else {
      if (article.batch && !article.selection) {
        const library = this.plugin.translationLibrary;
        const count = library.progress(state);
        progress.textContent += complete && !count ? ' · 请单篇导出，本次未保留合并所需的结果' :
          ` · 本次已完成 ${count}/${article.batch.total} 篇`;
        const all = library.completed(state);
        if (all) this.renderReadingActions(actions.createDiv({cls:'note-digest-full-translation'}), all);
      }
      if (complete) this.renderReadingActions(actions, state);
      if (articlePartIsLocated(article)) {
        const undo = !!savedTranslationGroup(article);
        if (undo || complete) this.renderWriteArticle(actions, state, undo);
      }
      if (!complete) {
        const label = failed && state.batches.every(({first}, i) => failures[i] || translations[first]) ? '重试失败批次' : '继续翻译';
        actions.createEl('button', {text:label}).onclick = () => { void this.plugin.retryArticleTranslation(state); };
      } else {
        actions.createEl('button', {text:'重新生成'}).onclick = () => {
          void this.plugin.retryArticleTranslation(state, undefined, true);
        };
      }
      if (article.batch) {
        const plan = () => {
          const whole = article.selection ? planSelectedSummary(article.selection, 'translation') : planArticleSummary(article.path, article.source, article.omitted);
          return planArticleTranslation(whole);
        };
        const next = complete && !article.selection ? this.plugin.translationLibrary.nextMissing(state) : undefined;
        if (next !== undefined) actions.createEl('button', {text:`翻译第 ${next + 1} 篇`}).onclick = () => {
          void this.plugin.translateVolume(plan(), next);
        };
        actions.createEl('button', {text:'查看分篇'}).onclick = () => this.renderTranslationPlan(plan());
      }
    }
    errors.forEach((error, index) => {
      error.empty();
      if (!failures[index]) return;
      error.createEl('p', {text:`第 ${index + 1} 批 · ${failures[index]}`, cls:'note-digest-muted'});
      if (!busy) error.createEl('button', {text:'重试本批'}).onclick = () => {
        void this.plugin.retryArticleTranslation(state, index);
      };
    });
    // Keep already visible pairs mounted while later batches arrive, including active text selections.
    translations.forEach((rows, index) => {
      if (previous?.state.translations[index] === rows) return;
      const section = sections[index];
      section.empty();
      if (!rows) return;
      for (const {source,translation} of rows) {
        const pair = section.createDiv({cls:'note-digest-paragraph'});
        pair.createEl('p',{text:source, cls:'note-digest-original'});
        pair.createEl('p',{text:translation, cls:'note-digest-result'});
        this.claudianContexts.set(pair, {source});
      }
    });
    display.state = state;
    this.translationDisplay = display;
  }
  private renderReadingActions(actions: HTMLElement, target: TranslationSource): void {
    const merged = !('article' in target);
    const article = merged ? target[0].article : target.article;
    const read = actions.createEl('button', {text:merged ? '通读全文' : article.batch ? '阅读本篇' : '双语阅读',
      cls:article.batch && !merged ? '' : 'mod-cta', attr:{title:'在新标签页切换左右对照、上下对照或仅看译文'}});
    read.onclick = async () => {
      read.disabled = true;
      try { await this.plugin.openTranslationReader(target); } finally { read.disabled = false; }
    };
    const label = merged ? '导出全文译文' : !article.path ? '复制译文' : article.batch ? '导出本篇译文' : '导出纯译文';
    const save = actions.createEl('button', {text:label, attr:{title:article.path ? '在原文目录新建仅含译文的 Markdown 笔记' : '复制中文段落'}});
    save.onclick = async () => {
      save.disabled = true;
      try {
        if (article.path) await this.plugin.exportTranslation(target);
        else await this.plugin.copyTranslation(target);
      } finally { save.disabled = false; }
    };
  }
  private renderWriteArticle(actions: HTMLElement, state: ArticleTranslation, undo: boolean): void {
    const scope = state.article.selection ? '选区' : state.article.batch ? '本篇' : '全文';
    const button = actions.createEl('button', {text:undo ? `撤销${scope}译文` : `将${scope}译文加入原文`});
    const revision = this.renderRevision;
    button.onclick = async () => {
      for (const control of actions.querySelectorAll('button')) control.disabled = true;
      try {
        const result = await this.plugin.writeArticleTranslation(state, undo);
        if (revision !== this.renderRevision) return;
        this.selectionView = result.state.article.selection;
        const feedback = undo ? `已撤销本次加入的 ${result.changed} 段译文。` :
          `已加入 ${result.changed} 段译文。` + (result.skipped ? `另有 ${result.skipped} 段保留了原有译文。` : '');
        this.renderArticleTranslation(result.state, feedback);
      } catch (error) {
        if (revision !== this.renderRevision) return;
        this.renderArticleTranslation(state, error instanceof Error ? error.message : '未能写入笔记。');
      }
    };
  }
  renderArticleBatchPlan(article: ArticleSummary): void {
    const batches = article.batches;
    if (!batches?.length) return;
    if (this.selectionView && (!('path' in this.selectionView) || this.selectionView.path !== article.path)) this.selectionView = undefined;
    const el = this.startRender();
    this.contentEl.scrollTop = 0;
    this.currentResult = {source:article, restore:()=>this.renderArticleBatchPlan(article)};
    this.renderToolbar(el, 'full');
    el.createEl('h3', {text:article.path.split('/').at(-1)!.replace(/\.md$/, '')});
    el.createEl('p', {text:`正文共 ${article.parts.length} 节，已按原文顺序分为 ${batches.length} 篇。每篇最多处理 ${MAX_SECTIONS} 节。`});
    const actions = el.createDiv({cls:'note-digest-actions'});
    if (!article.selection) {
      actions.createEl('button',{text:'通读全部并生成文章资料',cls:'mod-cta'}).onclick =
        () => { void this.plugin.readWholeArticle(article); };
    }
    const first = actions.createEl('button', {text:'从第 1 篇开始'});
    first.onclick = () => { void this.plugin.openDigestBatch(article, 0); };
    const details = el.createEl('details');
    details.createEl('summary', {text:'查看分篇范围'});
    const list = details.createEl('ul');
    batches.forEach(({parts, label}, index) => {
      const row = list.createEl('li');
      const caption = `第 ${index + 1} 篇${label ? ` · ${label}` : ''}（${parts.length} 节）`;
      const open = row.createEl('button', {text:caption, cls:'note-digest-batch-choice'});
      open.onclick = () => { void this.plugin.openDigestBatch(article, index); };
    });
  }
  private renderBatchNavigation(el: HTMLElement, article: ArticleSummary): void {
    const {batch} = article;
    if (!batch) return;
    const actions = el.createDiv({cls:'note-digest-actions', attr:{'aria-label':'分篇导航'}});
    if (batch.index > 0) {
      const previous = actions.createEl('button', {text:'上一篇'});
      previous.onclick = () => { void this.plugin.openDigestBatch(article, batch.index - 1); };
    }
    if (batch.index + 1 < batch.total) {
      const next = actions.createEl('button', {text:'下一篇'});
      next.onclick = () => { void this.plugin.openDigestBatch(article, batch.index + 1); };
    }
    const ranges = actions.createEl('button', {text:'查看分篇'});
    ranges.onclick = () => { void this.plugin.summarizeCurrentArticle(); };
  }
  private renderProfileSource(row: HTMLElement, article: ArticleSummary, section: number): void {
    const part = article.parts[section];
    if (!part || !articlePartIsLocated(article)) return;
    const locate = row.createEl('button', {text:`原文 · 第 ${section + 1} 节`, cls:'note-digest-profile-source',
      attr:{title:article.sections[section]?.title ?? '定位原文'}});
    locate.onclick = () => { void this.plugin.revealArticlePart(article, part); };
  }
  private renderProfile(el: HTMLElement, article: ArticleSummary, pane: 'terms' | 'other'): void {
    const profile = article.profile;
    if (!profile) return;
    const box = el.createDiv({cls:'note-digest-profile'});
    if (pane === 'terms') {
      if (!profile.terms.length) {
        box.createEl('p', {text:'本次通读没有可与原文核对的术语。', cls:'note-digest-muted'});
        return;
      }
      const list = box.createEl('ul', {cls:'note-digest-profile-list', attr:{'aria-label':'本文术语与建议译法'}});
      for (const item of profile.terms) {
        const row = list.createEl('li', {cls:'note-digest-profile-entry'});
        row.createEl('strong', {text:item.term, attr:{lang:'en'}});
        row.createEl('span', {text:' · ' + item.translation});
        row.createDiv({text:item.meaning});
        this.renderProfileSource(row, article, item.section);
      }
      return;
    }
    if (!profile.outline.length && !profile.people.length && !profile.style) {
      box.createEl('p', {text:'本次通读没有可展示的其他资料。', cls:'note-digest-muted'});
    }
    if (profile.outline.length) {
      box.createEl('h5',{text:'论证与结构'});
      const outline=box.createEl('ol');
      for (const step of profile.outline) outline.createEl('li',{text:step});
    }
    if (profile.people.length) {
      box.createEl('h5',{text:'人物与机构关系'});
      for (const item of profile.people) {
        const row=box.createDiv({cls:'note-digest-profile-entry'});
        row.createEl('strong',{text:item.name});
        row.createEl('div',{text:item.description});
        this.renderProfileSource(row, article, item.section);
      }
    }
    if (profile.style) {
      box.createEl('h5',{text:'文风与翻译建议'});
      box.createEl('p',{text:profile.style});
    }
  }
  renderArticleSummary(path: string, article?: ArticleSummary, status = '', running = false, requestedSelection?: DigestSelection,
      expandProfile = false): void {
    this.renderArticlePane(path, article, {status, running, requestedSelection, pane:expandProfile ? 'terms' : 'summary'});
  }
  private renderArticlePane(path: string, article: ArticleSummary | undefined,
      {status = '', running = false, requestedSelection, pane = 'summary'}: ArticleDisplay): void {
    const selection = article?.selection ?? requestedSelection;
    const profile = !selection && !running && !article?.batch && article?.overview ? article.profile : undefined;
    if (!profile) pane = 'summary';
    if (selection) this.selectionView = selection;
    else if (this.selectionView && (!('path' in this.selectionView) || this.selectionView.path !== path)) this.selectionView = undefined;
    const el = this.startRender();
    if (article && (article.overview || article.sections.length)) {
      const rememberedSelection = this.selectionView;
      const source = articleFileSource(article);
      this.currentResult = {
        source: source === undefined ? undefined : {path:article.path, source},
        restore: () => {
          this.selectionView = rememberedSelection;
          this.renderArticlePane(path, article, {status:running ? '摘要已停止。' : status, requestedSelection, pane});
        },
      };
    }
    this.renderToolbar(el, selection ? 'summarize' : pane === 'summary' ? 'full' : 'profile');
    const title = path ? path.split('/').at(-1)!.replace(/\.md$/, '') : '侧栏选区';
    el.createEl('h3', {text:title, cls:'note-digest-original'});
    let savedPage = false;
    if (profile && article) {
      if (!el.hidden) this.contentEl.scrollTop = 0;
      const tabs = el.createDiv({cls:'note-digest-profile-tabs', attr:{role:'group','aria-label':'通读结果'}});
      const choices = [['summary','摘要'], ['terms',`术语表 (${profile.terms.length})`], ['other','其他资料']] as const;
      for (const [next, label] of choices) {
        const button = tabs.createEl('button', {text:label, attr:{'aria-pressed':String(pane === next)}});
        button.onclick = () => {
          if (pane === next || !button.isConnected) return;
          this.renderArticlePane(path, article, {pane:next});
          el.querySelector<HTMLButtonElement>('.note-digest-profile-tabs [aria-pressed="true"]')?.focus({preventScroll:true});
        };
      }
      if (hasArticleMaterial(article,pane)) savedPage = this.renderHeaderActions(el,article,pane);
      if (profile.partial && pane !== 'summary') {
        el.createEl('p', {cls:'note-digest-muted', text:'未提供或无法核对的补充资料已略过。'});
      }
    }
    const batch = article?.batch;
    if (article && batch) {
      el.createEl('p', {text:`第 ${batch.index + 1} / ${batch.total} 篇${batch.label ? ` · ${batch.label}` : ''}`});
      if (!running) this.renderBatchNavigation(el, article);
    }
    if (status) el.createEl('p', {text:status, cls:'note-digest-result', attr:{role:'status','aria-live':'polite'}});
    if (article && pane !== 'summary') {
      this.renderProfile(el, article, pane);
      return;
    }
    const finished = article && articleFinished(article);
    if (running || !finished) {
      const actions = el.createDiv({cls:'note-digest-actions', attr:{'aria-label':'摘要进度'}});
      if (running) {
        const stop = actions.createEl('button', {text:'停止摘要'});
        stop.onclick = () => {
          this.plugin.stopArticleSummary();
          this.renderArticleSummary(path, article, '摘要已停止。', false, selection);
        };
      } else {
        const retry = actions.createEl('button', {text:article?.sections.length ? '继续摘要' : '重试摘要'});
        retry.onclick = () => {
          if (article) void this.plugin.retryDigest(article);
          else if (selection) void this.plugin.summarizeSelection(selection);
          else void this.plugin.summarizeCurrentArticle();
        };
      }
    }
    if (article?.overview) {
      el.createEl('h4', {text:batch ? '本篇概览' : selection ? '选区概览' : '全文概览'});
      const overview = el.createEl('p', {text:article.overview, cls:'note-digest-result'});
      this.claudianContexts.set(overview, batch ? {title:`${title} · 第 ${batch.index + 1} 篇`} :
        selection ? {title, source:selection.text} : {title});
      if (path && !savedPage) this.renderHeaderActions(el,article);
      if (article.parts.length === 1) this.renderSectionActions(el, article, 0);
    }
    if (article?.sections.length && article.parts.length > 1) {
      const heading = finished ? '分节摘要' : `部分摘要 · 已完成 ${article.sections.length}/${article.parts.length} 节`;
      el.createEl('h4', {text:heading});
      article.sections.forEach((section, index) => {
        const row = el.createDiv({cls:'note-digest-paragraph'});
        row.createEl('h5', {text:article.profile ? `第 ${index+1} 节 · ${section.title}` : section.title, cls:'note-digest-original'});
        const part = article.parts[index];
        const summary = row.createEl('p', {text:section.summary, cls:'note-digest-result'});
        this.claudianContexts.set(summary, {title:`${title} · ${section.title}`, source:sectionSource(article, part).text.trim()});
        this.renderSectionActions(row, article, index);
      });
    }
    if (article?.supplements?.length && !running) {
      el.createEl('h4', {text:'文末补充'});
      article.supplements.forEach((supplement, index) => {
        const row = el.createDiv({cls:'note-digest-supplement'});
        row.createEl('h5', {text:supplement.label});
        this.renderSectionActions(row, article, article.parts.length + index);
      });
    }
    if (article && finished) {
      if (article.parts.length > 1) this.renderBatchNavigation(el, article);
      const actions = el.createDiv({cls:'note-digest-actions'});
      const regenerate = actions.createEl('button', {text:'重新生成'});
      regenerate.onclick = () => { void this.plugin.retryDigest(article, true); };
    }
    if (selection && path && !running) this.renderCollection(path);
  }
  private renderSectionActions(parent: HTMLElement, article: ArticleSummary, index: number): void {
    const actions = parent.createDiv({cls:'note-digest-actions'});
    this.renderLocateSection(actions, article, index);
    const translate = actions.createEl('button', {text:'翻译本节'});
    translate.onclick = () => { void this.plugin.translateSection(article, index, this.contentEl.scrollTop); };
  }
  private renderLocateSection(actions: HTMLElement, article: ArticleSummary, index: number): void {
    if (articlePartIsLocated(article)) {
      const locate = actions.createEl('button', {text:'定位原文'});
      locate.onclick = () => { void this.plugin.revealArticlePart(article, sectionAt(article, index)); };
    }
  }
  renderPdfPage(target: Pick<PdfPageSource,'path'|'page'>, state?: PdfPageTranslation, status = '', busy = false): void {
    const identity = `${target.path}#${target.page}`;
    const scroll = this.pdfPageDisplay === identity ? this.contentEl.scrollTop : 0;
    this.selectionView = undefined;
    const el = this.startRender();
    this.pdfPageDisplay = identity;
    this.renderToolbar(el, 'pdf-page', true);
    el.createEl('h3', {text:`${target.path.split('/').at(-1)} · 第 ${target.page} 页`});
    const done = state?.translations.filter(text => text !== null).length ?? 0;
    const total = state?.source.paragraphs.length ?? 0;
    const failed = state ? Object.keys(state.failures).length : 0;
    const progress = total ? `${busy ? '正在翻译 · ' : ''}已翻译 ${done}/${total} 段${failed ? ` · ${failed} 段失败` : ''}` : '';
    if (status || progress) el.createEl('p', {text:status || progress, cls:'note-digest-muted', attr:{role:'status','aria-live':'polite'}});
    if (state) {
      if (failed && !busy) {
        const retry = el.createEl('button', {text:'重试失败段落'});
        retry.onclick = () => { void this.plugin.retryPdfPage(state); };
      }
      for (const [index, source] of state.source.paragraphs.entries()) {
        const pair = el.createDiv({cls:'note-digest-paragraph'});
        pair.createEl('p', {text:source, cls:'note-digest-original'});
        const translation = state.translations[index];
        if (translation) pair.createEl('p', {text:translation, cls:'note-digest-result'});
        else if (state.failures[index]) {
          pair.createEl('p', {text:state.failures[index], cls:'note-digest-muted'});
          if (!busy) {
            const retry = pair.createEl('button', {text:'重试本段'});
            retry.onclick = () => { void this.plugin.retryPdfPage(state, index); };
          }
        }
      }
      if (!busy) this.renderCollection(target.path);
    }
    this.contentEl.scrollTop = scroll;
  }

  renderSectionTranslation(article: ArticleSummary, index: number, scroll: number, paragraphs: ParagraphTranslation[],
    status = '', running = false): void {
    const el = this.startRender();
    this.contentEl.scrollTop = 0;
    if (paragraphs.length) {
      const rememberedSelection = this.selectionView;
      const source = articleFileSource(article);
      this.currentResult = {
        source: source === undefined ? undefined : {path:article.path, source},
        restore: () => {
          this.selectionView = rememberedSelection;
          this.renderSectionTranslation(article, index, scroll, paragraphs, status, running);
        },
      };
    }
    this.renderToolbar(el, article.selection ? 'summarize' : 'full');
    const actions = el.createDiv({cls:'note-digest-actions'});
    const back = actions.createEl('button', {text:'返回摘要'});
    back.onclick = () => { void this.plugin.returnToDigest(this, article, scroll); };
    this.renderLocateSection(actions, article, index);
    if (!running) {
      if (articlePartIsLocated(article)) {
        const undo = savedSectionTranslation(article, sectionAt(article, index));
        if (undo || paragraphs.length) this.renderWriteSection(actions, article, index, scroll, paragraphs, undo);
      }
      const regenerate = actions.createEl('button', {text:paragraphs.length ? '重新生成' : '重试翻译'});
      regenerate.onclick = () => { void this.plugin.translateSection(article, index, scroll, !!paragraphs.length); };
    }
    const title = article.sections[index]?.title ?? article.supplements?.[index - article.parts.length]?.label;
    el.createEl('h3', {text:title || '本节翻译'});
    if (status) el.createEl('p', {text:status, cls:'note-digest-result', attr:{role:'status','aria-live':'polite'}});
    for (const {source, translation} of paragraphs) {
      const pair = el.createDiv({cls:'note-digest-paragraph'});
      pair.createEl('p', {text:source, cls:'note-digest-original'});
      pair.createEl('p', {text:translation, cls:'note-digest-result'});
      this.claudianContexts.set(pair, {source});
    }
  }
  private renderWriteSection(actions: HTMLElement, article: ArticleSummary, index: number, scroll: number,
    paragraphs: ParagraphTranslation[], undo: boolean): void {
    const button = actions.createEl('button', {text:undo ? '撤销加入译文' : '将本节译文加入原文'});
    const revision = this.renderRevision;
    button.onclick = async () => {
      const controls = [...actions.querySelectorAll('button')];
      controls.forEach(control => { control.disabled = true; });
      try {
        const changed = await this.plugin.writeSectionTranslation(article, index, paragraphs, undo);
        if (revision !== this.renderRevision) return;
        if (changed.selection) this.selectionView = changed.selection;
        else if (this.selectionView && 'path' in this.selectionView && this.selectionView.path === article.path) this.selectionView = undefined;
        this.renderSectionTranslation(changed, index, scroll, paragraphs, undo ? '已撤销本节译文。' : '已逐段加入本节译文。');
      } catch (error) {
        if (revision === this.renderRevision) this.renderSectionTranslation(article, index, scroll, paragraphs,
          error instanceof Error ? error.message : '写入失败。');
      }
    };
  }
  private renderHeaderActions(el: HTMLElement, article: ArticleSummary, pane?: ArticlePane): boolean {
    const actions = el.createDiv({cls:'note-digest-actions note-digest-header-actions'});
    const label = pane ? MATERIAL_LABELS[pane] : '概览';
    if (pane) {
      const save = actions.createEl('button',{text:`导出${label}`,attr:{title:`在原文目录新建一份${label} Markdown 笔记`}});
      save.onclick = async () => {
        save.disabled = true;
        try { await this.plugin.exportArticleMaterial(article,pane); } finally { save.disabled = false; }
      };
    }
    const saved = savedOverviewRange(article,pane);
    if (saved) {
      actions.createEl('button', {text:pane ? `查看已存${label}` : '查看文首'}).onclick = () => {
        void this.plugin.revealArticlePart(article, saved);
      };
      return true;
    }
    const button = actions.createEl('button', {
      text:pane ? '加入原文' : article.profile ? '仅添加概览' : '添加到文首',
      attr:{title:pane ? `将${pane === 'summary' ? '全文概览和分节摘要' : label}作为折叠框加入文首，保留已有内容` : '将概览添加到文首'},
    });
    const revision = this.renderRevision;
    button.onclick = async () => {
      if (button.disabled || revision !== this.renderRevision) return;
      for (const control of el.querySelectorAll<HTMLButtonElement>('.note-digest-header-actions button, .note-digest-profile-tabs button')) {
        control.disabled = true;
      }
      try {
        const saved = await this.plugin.saveOverview(article,pane);
        if (revision !== this.renderRevision) return;
        if (this.selectionView && 'source' in this.selectionView &&
            this.selectionView.source !== (saved.receipt?.before ?? saved.article.source)) this.selectionView = undefined;
        if (saved.receipt && this.selectionView && 'source' in this.selectionView) {
          this.selectionView = rebaseSelectionAfterInsertion(this.selectionView, saved.receipt) ?? this.selectionView;
        }
        this.renderArticlePane(article.path, saved.article, {
          pane, status:saved.receipt ? `${label}已添加到文首。` : `文首已有这份${label}。`,
        });
      } catch (error) {
        if (revision !== this.renderRevision) return;
        this.renderArticlePane(article.path, article, {pane, status:error instanceof Error ? error.message : '写入失败。'});
      }
    };
    return false;
  }
  private renderInsertButtons(parent: HTMLElement, selection: SelectionSnapshot, translation: string, revision: number, onInserted: (receipt: InsertionReceipt) => void): void {
    let writes: HTMLElement | undefined;
    for (const [label,mode] of [['添加到原文下方','below'],['在选区后加括号','inline']] as const) {
      if (selection.fromReader && mode==='below') continue;
      try { translationInsertion(selection.source, selection, translation, mode); }
      catch { continue; }
      writes ??= parent.createDiv({cls:'note-digest-actions note-digest-insert'});
      const button = writes.createEl('button', {text:selection.fromReader?'在原文加括号':label});
      this.bindSourceWrite(button, revision, () => this.plugin.insert(selection, translation, mode), onInserted);
    }
    if (!writes) parent.createEl('p',{text:'无法安全插入，译文保留在侧栏。',cls:'note-digest-muted'});
  }
  private bindSourceWrite<T>(button: HTMLButtonElement, revision: number, write: () => Promise<T | undefined>,
    onWritten: (result: T) => void): void {
    button.onclick = async () => {
      if (button.disabled || revision !== this.renderRevision) return;
      const controls = [...this.contentEl.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button:not(:disabled), select:not(:disabled)')];
      controls.forEach(control => { control.disabled = true; });
      try {
        const result = await write();
        if (result !== undefined && revision === this.renderRevision) onWritten(result);
      } finally {
        if (revision === this.renderRevision) controls.forEach(control => { control.disabled = false; });
      }
    };
  }
  private renderContextExpression(el: HTMLElement, selection: SelectionSnapshot | PdfSelection, expression: ContextExpression): void {
    const source = contextExpressionSelection(selection, expression.sourceText);
    if (!source) return;
    const card = el.createDiv({cls:'note-digest-context-expression'});
    card.createEl('h3',{text:'本句表达'});
    card.createEl('strong',{text:expression.title,cls:'note-digest-result'});
    card.createEl('p',{text:expression.meaning,cls:'note-digest-result'});
    card.createEl('blockquote',{text:expression.sourceText});
    const save = card.createEl('button',{text:'收藏此表达'});
    this.renderSaveAction(card, save,
      () => this.plugin.collect(source, {translation:expression.meaning, headword:expression.title}, 'expression', 'note'),
      () => { if (card.isConnected) this.renderCollection(source.path); });
  }

  private renderSaveAction(el: HTMLElement, save: HTMLButtonElement, collect: () => ReturnType<NoteDigestPlugin['collect']>,
    refresh: () => void) {
    const feedbackArea=el.createDiv({cls:'note-digest-save-feedback'});
    const message=feedbackArea.createEl('p',{cls:'note-digest-result',attr:{role:'status','aria-live':'polite'}});
    const undo=feedbackArea.createEl('button',{text:'撤销',attr:{'aria-label':'撤销本次保存'}});
    let receipt: SaveUndo | undefined;
    const setUndo = (next?: SaveUndo) => { receipt = next; undo.hidden = !next; };
    setUndo();
    save.onclick=async()=>{
      if (save.disabled) return;
      setUndo();
      save.disabled=true;message.textContent='正在保存…';
      message.classList.remove('note-digest-save-duplicate');
      try {
        const feedback = await collect();
        message.classList.toggle('note-digest-save-duplicate', feedback.duplicate);
        message.textContent = feedback.text;
        setUndo(feedback.undo);
      }
      catch(error) { message.textContent=error instanceof Error ? error.message : '保存失败，请重试。'; }
      finally {
        save.disabled=false;
        refresh();
      }
    };
    undo.onclick=async()=>{
      if (!receipt || save.disabled) return;
      save.disabled = undo.disabled = true;
      message.textContent = '正在撤销…';
      try {
        const report = await this.plugin.undoCollectionSave(receipt);
        message.textContent = report.text;
        if (report.complete) setUndo();
      } catch (error) {
        message.textContent = error instanceof Error ? error.message : '撤销失败，请重试。';
      } finally {
        save.disabled = undo.disabled = false;
        refresh();
      }
    };
    return {message, setUndo};
  }

  private renderSave(selection: SelectionSnapshot | PdfSelection, result: DigestResult, mode: Action): void {
    const located = 'source' in selection && canCollectSelection(selection) ? selection : undefined;
    const el=this.resultBody.createDiv({cls:'note-digest-save'});
    el.createEl('h3',{text:'收藏到学习笔记'});
    let target: HTMLSelectElement | undefined;
    if ('source' in selection) {
      if (selection.fromReader) el.createEl('p',{text:`原文 · ${selection.path.split('/').at(-1)}`,cls:'note-digest-muted'});
      const targetLabel=el.createEl('label',{text:'保存位置 '});
      target=targetLabel.createEl('select',{attr:{'aria-label':'收藏保存位置'}});
      if (located) {
        target.createEl('option',{value:'both',text:'末尾及独立笔记'});
        target.createEl('option',{value:'source',text:'只有末尾'});
      } else {
        el.createEl('p',{text:'无法确认选区在原文中的位置，仍可保存到独立学习笔记。',cls:'note-digest-muted'});
      }
      target.createEl('option',{value:'note',text:'只有独立学习笔记'});
      target.value=located ? 'both' : 'note';
    }
    const label=el.createEl('label',{text:'分类 '});
    const category=label.createEl('select',{attr:{'aria-label':'收藏分类'}});
    if (mode==='explain') {
      category.createEl('option',{value:'word',text:'单词（完整解释）'});
    }
    category.createEl('option',{value:'expression',text:COLLECTION_LABELS.expression});
    category.createEl('option',{value:'quote',text:'金句与译文'});
    category.value = mode === 'explain' ? (isEnglishWord(selection.text) ? 'word' : 'expression') : 'quote';
    const save=el.createEl('button',{text:'保存',cls:'mod-cta'});
    let refreshUpdate = () => {};
    const refreshCollection = () => {
      if (el.isConnected) { this.renderCollection(selection.path); refreshUpdate(); }
    };
    const {message, setUndo} = this.renderSaveAction(el, save,
      () => this.plugin.collect(selection,result,category.value as Kind,(target?.value ?? 'note') as SaveTarget), refreshCollection);
    if (mode === 'explain' && located) {
      const updateArea = el.createDiv({cls:'note-digest-actions'});
      const showWordUpdate = () => { updateArea.style.display = category.value === 'word' ? '' : 'none'; };
      category.onchange = showWordUpdate;
      showWordUpdate();
      const showUpdate = async () => {
        const matches = await this.plugin.collection.matchingWords(located);
        if (!el.isConnected) return;
        updateArea.replaceChildren();
        if (!matches.length) return;
        let choose: HTMLSelectElement | undefined;
        if (matches.length > 1) {
          choose = updateArea.createEl('select', {attr:{'aria-label':'选择要更新的单词卡'}});
          choose.createEl('option', {value:'',text:'选择要更新的单词卡'});
          for (const record of matches) {
            choose.createEl('option', {value:record.id,text:`${record.anchor.text.trim()} · ${record.result.translation}`});
          }
        }
        const update = updateArea.createEl('button',{text:'用本次解释更新'});
        const selectedCard = () => matches.find(record => record.id === (choose ? choose.value : matches[0].id));
        const updateLabel = () => {
          const card = selectedCard();
          update.textContent = card?.pendingExplanation ? '继续上次更新' : '用本次解释更新';
          update.disabled = !card || save.disabled;
        };
        if (choose) choose.onchange = updateLabel;
        updateLabel();
        update.onclick = async () => {
          const card = selectedCard();
          if (!card || save.disabled) return;
          setUndo();
          save.disabled = update.disabled = true;
          if (choose) choose.disabled = true;
          message.classList.remove('note-digest-save-duplicate');
          message.textContent = '正在更新…';
          try { message.textContent = await this.plugin.collection.updateExplanation(located,card.id,result); }
          catch (error) { message.textContent = error instanceof Error ? error.message : '更新失败，请重试。'; }
          finally {
            save.disabled = false;
            if (choose) choose.disabled = false;
            updateLabel();
            refreshCollection();
          }
        };
      };
      refreshUpdate = () => { void showUpdate().catch(() => {}); };
      refreshUpdate();
    }
  }
  private showCollectionChange(path: string, text: string, parent: HTMLElement): void {
    this.renderCollection(path,parent);
    parent.querySelector('[data-note-digest-deletion]')?.remove();
    const notice=parent.createEl('p',{text,cls:'note-digest-result',attr:{role:'status'}});
    notice.dataset.noteDigestDeletion='true';
  }
  private renderCollection(path: string, parent = this.resultBody): void {
    parent.querySelector('.note-digest-collection')?.remove();
    const records=this.plugin.collection.recordsFor(path,true);if(!records.length)return;
    const list=parent.createDiv({cls:'note-digest-collection'});
    list.createEl('h3',{text:`本文收藏（${records.length}）`});
    if (/\.md$/.test(path)) {
      const compact=list.createEl('button',{text:'整理旧版卡片并分组'});
      const status=list.createEl('p',{cls:'note-digest-result',attr:{role:'status'}});
      compact.onclick=async()=>{
        compact.disabled=true;
        try { status.textContent=await this.plugin.collection.compact(path); }
        catch { status.textContent='整理失败，请稍后重试。'; }
        finally { compact.disabled=false; }
      };
    }
    const notePath=this.plugin.collection.notePathFor(path);
    if(notePath && this.app.vault.getAbstractFileByPath(notePath)) {
      const open=list.createEl('button',{text:'打开独立学习笔记'});
      open.onclick=()=>{void this.app.workspace.openLinkText(notePath,'',false);};
    }
    for(const [kind,title] of Object.entries(COLLECTION_LABELS)) {
      const items=records.filter(record=>record.kind===kind);if(!items.length)continue;
      list.createEl('h4',{text:title});
      for(const record of items) {
        const row=list.createDiv({cls:'note-digest-saved-row'});
        row.createEl('p',{text:learningCardTitle(record)});
        row.createEl('p',{text:record.result.translation,cls:'note-digest-saved-translation'});
        const wordNote = record.wordNote?.path;
        if (wordNote && record.savedTo.includes(wordNote) && this.app.vault.getAbstractFileByPath(wordNote)) {
          const open=row.createEl('button',{text:`打开${title}笔记`});
          open.onclick=()=>{void this.app.workspace.openLinkText(wordNote,'',false);};
        }
        let remove: HTMLButtonElement | undefined;
        if (record.pdf) {
          const locate=row.createEl('button',{text:'返回 PDF 原文', attr:{'aria-label':`返回 PDF 第 ${record.pdf.page} 页的原文`}});
          locate.onclick=()=>{void this.plugin.revealRecord(path,record.id);};
        } else if (!record.unlocated) {
          const locate=row.createEl('button',{text:'定位原文'});
          locate.onclick=()=>{void this.plugin.revealRecord(path,record.id);};
        }
        if (record.pdf || !record.unlocated) {
          const cancel=row.createEl('button',{text:'取消收藏高亮'});
          cancel.disabled=!record.active;
          cancel.onclick=async()=>{
            cancel.disabled=true;
            try { await this.plugin.removeHighlight(record.id);if (row.isConnected) this.renderCollection(path,parent); }
            catch { cancel.disabled=false;cancel.textContent='取消失败，点击重试'; }
          };
          remove=cancel;
        }
        if (record.pendingUndo) row.createEl('p',{text:'撤销保存尚未完成，可重试。',cls:'note-digest-muted'});
        else if (!record.active) row.createEl('p',{text:record.deletionPending?'删除尚未完成，可重试':'已取消高亮，学习笔记保留',cls:'note-digest-muted'});
        const erase=row.createEl('button',{text:record.unlocated && !record.pdf ? '删除学习卡片' : '取消高亮并删除笔记'});
        const message=row.createEl('p',{cls:'note-digest-result',attr:{role:'status','aria-live':'polite'}});
        if (record.pendingUndo) {
          const retry=row.createEl('button',{text:'重试撤销保存'});
          row.insertBefore(retry, erase);
          retry.onclick=async()=>{
            if (retry.disabled || erase.disabled) return;
            retry.disabled=erase.disabled=true;
            message.textContent='正在撤销…';
            try {
              const report=await this.plugin.undoCollectionSave(record.id);
              if (report.complete && row.isConnected) this.showCollectionChange(path, report.text,parent);
              else message.textContent=report.text;
            } catch(error) {
              message.textContent=error instanceof Error?error.message:'撤销失败，请重试。';
            } finally { retry.disabled=erase.disabled=false; }
          };
        }
        erase.onclick=async()=>{
          if (erase.disabled) return;
          erase.disabled=true;if(remove) remove.disabled=true;message.textContent='正在检查并删除对应卡片…';
          try {
            const report=await this.plugin.removeNotes(record.id);
            if (row.isConnected) this.showCollectionChange(path, report,parent);
          } catch(error) {
            message.textContent=error instanceof Error?error.message:'删除失败，请重试';erase.disabled=false;
          }
        };
      }
    }
  }
}
