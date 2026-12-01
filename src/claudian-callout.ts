import { canCollectSelection, escapeMarkdown, type SelectionSnapshot } from './core';
import { claudianTitle } from './claudian-title';
import { cursorInsertionTarget, insertionTarget, markdownBody, markdownStructure, outsideObsidianBlocks, parseMarkdown } from './markdown-source';
import { generatedWordNoteBody } from './word-vocabulary';
import { insertWordNoteCalloutMarkup, wordNoteCallouts } from './word-note-callouts';
import type { List, Nodes, Root } from 'mdast';

export const CLAUDIAN_VIEW = 'claudian-view';
const saveButtonClass = 'note-digest-save-claudian';
const responseSelector = '.claudian-message[data-role="assistant"][data-message-id]';
const saveActions = [
  ['exchange', '将问答存为批注'],
  ['answer', '仅答案存为批注'],
] as const;
export type ClaudianSaveMode = typeof saveActions[number][0];

interface ChatMessage {
  id: string;
  role: string;
  content: string;
  displayContent?: string;
  contentBlocks?: {type: string; content?: string}[];
  turnId?: string;
  isInterrupt?: boolean;
  isRebuiltContext?: boolean;
  isAutomaticResponse?: boolean;
}

interface ClaudianView {
  getActiveTab?(): {
    dom?: {messagesEl?: HTMLElement}; state?: {messages?: ChatMessage[]}; providerId?: string;
    ui?: {modelSelector?: {callbacks?: {getSettings?(): {model?: string}}}};
  } | null;
}

export interface ClaudianNote { question?: string; answer: string; titleQuestion?: string; generatedTitle?: string }
export type ClaudianCalloutPosition = SelectionSnapshot | {path: string; source: string; offset: number};

function responseActions(message: Element): Element | null {
  const actions = message.querySelector(':scope > .claudian-message-actions');
  return actions?.querySelector(':scope > .claudian-text-copy-btn') ? actions : null;
}

/** Claudian's public API only reads the latest reply. Match the clicked, finished
 * response to the active transcript of its own view using Claudian's message ID. */
export function readClaudianNote(view: object, message: HTMLElement, mode: ClaudianSaveMode): ClaudianNote | undefined {
  const tab = (view as ClaudianView).getActiveTab?.();
  if (!responseActions(message) || message.closest('.claudian-messages') !== tab?.dom?.messagesEl) return;
  const messages = tab?.state?.messages;
  if (!Array.isArray(messages)) return;
  const index = messages.findIndex(entry => entry.id === message.dataset.messageId);
  const response = messages[index];
  if (response?.role !== 'assistant' || response.isInterrupt || response.isAutomaticResponse) return;
  // An interrupted turn can have a response row before its interrupt marker.
  if (messages[index + 1]?.isInterrupt) return;
  const blocks = response.contentBlocks;
  let answer = response.content;
  if (Array.isArray(blocks) && blocks.length) {
    let start = blocks.length;
    while (start > 0 && ['text', 'citations'].includes(blocks[start - 1].type)) start--;
    answer = blocks.slice(start).filter(block => block.type === 'text').map(block => block.content ?? '').join('\n\n');
  }
  if (typeof answer !== 'string' || !answer.trim()) return;
  let question: ChatMessage | undefined;
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && !messages[i].isRebuiltContext) {
      question = messages[i];
      break;
    }
  }
  const questionText = question && !question.isInterrupt &&
    !(question.turnId && response.turnId && question.turnId !== response.turnId)
    ? (typeof question.displayContent === 'string' ? question.displayContent : visibleQuestion(message, question.id))
    : undefined;
  if (mode === 'answer') return questionText?.trim() ? {answer, titleQuestion: questionText} : {answer};
  if (questionText?.trim()) return {question: questionText, answer};
}

function visibleQuestion(response: HTMLElement, id: string): string | undefined {
  for (let row = response.previousElementSibling; row; row = row.previousElementSibling) {
    if (!row.matches('.claudian-message[data-role="user"]')) continue;
    if (row.getAttribute('data-message-id') !== id) return;
    return row.querySelector<HTMLElement>(':scope > .claudian-message-content > .claudian-text-block')?.innerText;
  }
}

export function readClaudianCodexModel(view: object): {model?: string} | undefined {
  const tab = (view as ClaudianView).getActiveTab?.();
  if (tab?.providerId !== 'codex') return;
  try { return {model: tab.ui?.modelSelector?.callbacks?.getSettings?.().model}; }
  catch { return {}; }
}

/** Observe only Claudian's pane. Its own final copy action signals a completed reply. */
export function watchClaudian(root: HTMLElement, save: (message: HTMLElement, mode: ClaudianSaveMode) => void): () => void {
  const addButtons = (message: HTMLElement) => {
    const actions = responseActions(message);
    if (!actions || actions.querySelector('.' + saveButtonClass)) return;
    for (const [mode, label] of saveActions) {
      const button = root.ownerDocument.createElement('button');
      button.type = 'button';
      button.className = saveButtonClass;
      button.textContent = label;
      button.title = '在笔记中选中例句或放置光标后保存。词卡没有选定位置时存到笔记末尾。';
      button.onmousedown = event => event.preventDefault();
      button.onclick = event => {
        event.stopPropagation();
        save(message, mode);
      };
      actions.append(button);
    }
  };
  root.querySelectorAll<HTMLElement>(responseSelector).forEach(addButtons);
  const Observer = root.ownerDocument.defaultView?.MutationObserver ?? MutationObserver;
  const observer = new Observer(records => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (node.nodeType !== 1 || !root.contains(node)) continue;
        const element = node as HTMLElement;
        if (element.classList.contains(saveButtonClass)) continue;
        const message = element.closest<HTMLElement>(responseSelector);
        if (message) addButtons(message);
        else element.querySelectorAll<HTMLElement>(responseSelector).forEach(addButtons);
      }
    }
  });
  observer.observe(root, {childList: true, subtree: true});
  return () => {
    observer.disconnect();
    root.querySelectorAll('.' + saveButtonClass).forEach(button => button.remove());
  };
}

function quoteLines(text: string, newline: string): string {
  // Keep ordinary emphasis and lists. Escape HTML, embeds, footnotes, and
  // special Markdown that could activate another plugin in the saved note.
  const escapes: Record<string, string> = {'<': '&lt;', '>': '&gt;', '&': '&amp;'};
  return text.trim().split(/\r\n|\r|\n/).map(line => {
    const safe = line.replace(/[^\S\r\n]+$/g, '')
      .replace(/[^\S\r\n]/g, ' ')
      .replace(/[<>&\[\]`%$~]/g, char => escapes[char] ?? `&#${char.charCodeAt(0)};`);
    return safe ? '> ' + safe : '>';
  }).join(newline);
}

function formatClaudianCallout(note: ClaudianNote, sourceText: string, newline: string) {
  const {question, answer} = note;
  const label = question === undefined ? '答案' : '问答';
  if (question?.trim() === '' || !answer.trim() || (question?.length ?? 0) + answer.length > 40_000) {
    throw new Error(`${label}为空或过长，无法插入。`);
  }
  const title = escapeMarkdown(note.generatedTitle ?? claudianTitle(note, sourceText)).replace(/[%$^]/g, char => `&#${char.charCodeAt(0)};`);
  const header = question === undefined ? '> [!note]- ' : '> [!question]- ';
  const body = (question === undefined ? [
    quoteLines(answer, newline),
  ] : [
    '> **我的提问**',
    '>',
    quoteLines(question, newline),
    '>',
    '> **Claudian 回答**',
    '>',
    quoteLines(answer, newline),
  ]).join(newline);
  return {label, header, body, block: header + title + newline + body};
}

export function insertClaudianCallout(current: string, position: ClaudianCalloutPosition, note: ClaudianNote): string {
  const cursor = 'offset' in position;
  if (current !== position.source || (!cursor && !canCollectSelection(position))) {
    throw new Error(cursor ? '原文已修改，请重新放置光标。' : '原文选区已变化，请重新选中原句。');
  }
  const target = cursor ? cursorInsertionTarget(current, position.offset) : insertionTarget(current, position, 'below');
  if (!target) throw new Error(cursor ? '请将光标放在普通正文段落或段间空行。' : '请在正文的普通段落内选中原句。');
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  const {label, header, body, block} = formatClaudianCallout(note, cursor ? '' : position.text, newline);
  const following = current.slice(target.offset);
  const adjacent = following.trimStart();
  const firstBreak = adjacent.indexOf(newline);
  const adjacentBody = adjacent.slice(firstBreak + newline.length);
  // Recognize the same saved text even if the previous title is fixed or was edited.
  if (adjacent.startsWith(header) && firstBreak >= 0 && (adjacentBody === body || adjacentBody.startsWith(body + newline))) {
    throw new Error(cursor ? `这个位置已保存相同${label}。` : `${label}已在原句下方。`);
  }
  const before = current.slice(0, target.offset);
  const blankLine = 'blankLine' in target && target.blankLine;
  const breakBefore = blankLine ? (/(?:^|\n)[ \t]*\r?\n$/.test(before) ? '' : newline) : newline + newline;
  // Keep the existing blank line after a callout inserted at its start.
  const breakAfter = blankLine ? newline :
    following.trim() && !/^(?:[ \t]*\r?\n){2}/.test(following) ? newline + newline : '';
  const updated = before + breakBefore + block + breakAfter + following;
  const parsed = markdownBody(updated);
  const [inserted] = parsed.children.splice(target.index + 1, 1);
  if (inserted?.type !== 'blockquote' || markdownStructure(parsed) !== markdownStructure(target.tree)) {
    throw new Error('这个位置的 Markdown 结构无法安全插入，请换一个普通段落。');
  }
  return updated;
}

export function appendClaudianCalloutToWordNote(current: string, note: ClaudianNote): string {
  const source = generatedWordNoteBody(current);
  if (source === undefined) throw new Error('无法确认当前笔记是 Note Digest 生成的词卡。');
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  const {label, header, body, block} = formatClaudianCallout(note, '', newline);
  const tree = parseMarkdown(source);
  if (wordNoteCallouts(source).some(saved => matchesCallout(saved.block, header, body, newline))) {
    throw new Error(`当前词卡已保存相同${label}。`);
  }
  for (const node of tree.children) {
    if (node.type !== 'blockquote' || !node.position) continue;
    const saved = source.slice(node.position.start.offset, node.position.end.offset);
    if (matchesCallout(saved, header, body, newline)) {
      throw new Error(`当前词卡已保存相同${label}。`);
    }
  }
  // Append beyond the generated records so collection updates and removals leave the callout in place.
  const separator = /\n[ \t]*\r?\n$/.test(source) ? '' : source.endsWith('\n') ? newline : newline + newline;
  const suffix = separator + block + newline;
  const parsed = parseMarkdown(source + suffix);
  if (parsed.children.pop()?.type !== 'blockquote' || markdownStructure(parsed) !== markdownStructure(tree) ||
      !outsideObsidianBlocks(source, source.length)) {
    throw new Error('当前词卡的 Markdown 结构无法在末尾安全添加批注。');
  }
  return current + suffix;
}

function matchesCallout(saved: string, header: string, body: string, newline: string): boolean {
  const firstBreak = saved.indexOf(newline);
  return saved.startsWith(header) && firstBreak >= 0 && saved.slice(firstBreak + newline.length) === body;
}

function wordNoteTarget(source: string, tree: Root, from: number, to: number) {
  const contains = (node: Nodes) =>
    node.position && node.position.start.offset! <= from && node.position.end.offset! >= to;
  const listTarget = (list: List): {offset: number; indent: string} | undefined => {
    const item = list.children.find(contains);
    if (!item) return;
    const paragraph = item.children[0];
    const itemStart = item.position?.start.offset;
    if (itemStart === undefined || paragraph?.type !== 'paragraph' || !paragraph.position) return;
    if (paragraph.position.end.offset! < to) {
      const nested = item.children.find(node => node.type === 'list' && contains(node));
      return nested?.type === 'list' ? listTarget(nested) : undefined;
    }
    const lineStart = source.lastIndexOf('\n', itemStart - 1) + 1;
    const marker = /^ *(?:[-+*]|\d{1,9}[.)]) {1,4}(?=\S)/.exec(source.slice(lineStart));
    if (marker) return {offset: paragraph.position.end.offset!, indent: ' '.repeat(marker[0].length)};
  };
  const node = tree.children.find(contains);
  if (!node?.position) return;
  if (node.type === 'list') return listTarget(node);
  if (node.type === 'paragraph' || node.type === 'heading' ||
      (node.type === 'blockquote' && !/^>\s*\[!/.test(source.slice(node.position.start.offset)))) {
    return {offset: node.position.end.offset!, indent: ''};
  }
}

export function insertClaudianCalloutInWordNote(current: string, position: ClaudianCalloutPosition, note: ClaudianNote): string {
  const source = generatedWordNoteBody(current);
  if (source === undefined) throw new Error('无法确认当前笔记是 Note Digest 生成的词卡。');
  const cursor = 'offset' in position;
  if (current !== position.source || (!cursor && !canCollectSelection(position))) {
    throw new Error('词卡内容或选区已变化，请重新选择位置。');
  }
  const bodyStart = current.length - source.length;
  const from = (cursor ? position.offset : position.start) - bodyStart;
  const to = cursor ? from : position.end - bodyStart;
  const tree = parseMarkdown(source);
  const blank = cursor ? cursorInsertionTarget(current, position.offset) : undefined;
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  const selectedTarget = blank && 'blankLine' in blank && blank.blankLine
    ? {offset: blank.offset - bodyStart - newline.length, indent: ''}
    : wordNoteTarget(source, tree, from, to);
  if (!selectedTarget) throw new Error('请选择一个段落、一条例句，或在词卡正文中放置光标。');
  const lineEnd = source.indexOf('\n', selectedTarget.offset);
  const offset = lineEnd === -1 ? source.length : lineEnd - Number(source[lineEnd - 1] === '\r');
  // Only attach inside a generated record when its matching end is still present.
  const boundaries = [...source.matchAll(/^<!-- note-digest:record(-end)?:([a-zA-Z0-9-]+) -->\r?$/gm)];
  const preceding = boundaries.findLastIndex(boundary => boundary.index < offset);
  const record = boundaries[preceding];
  if (record && !record[1] && (boundaries[preceding + 1]?.[1] !== '-end' || boundaries[preceding + 1][2] !== record[2])) {
    throw new Error('这张旧卡片的边界不完整，请在卡片外选位置。');
  }
  const {label, header, body, block} = formatClaudianCallout(note, cursor ? '' : position.text, newline);
  let after = 0;
  for (const saved of wordNoteCallouts(source.slice(offset))) {
    if (saved.start !== after) break;
    if (matchesCallout(saved.block, header, body, newline)) throw new Error(`这个位置已保存相同${label}。`);
    after = saved.end;
  }
  return current.slice(0, bodyStart) + insertWordNoteCalloutMarkup(source, tree, offset, selectedTarget.indent, block, newline);
}
