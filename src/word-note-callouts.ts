import type { Nodes, Root } from 'mdast';
import { markdownStructure, outsideObsidianBlocks, parseMarkdown } from './markdown-source';

const start = '<!-- note-digest:claudian-inline -->';
const end = '<!-- note-digest:claudian-inline-end -->';
const markedCallout = /(?<newline>\r?\n)(?<indent> *)<!-- note-digest:claudian-inline -->\k<newline>(?<block>\k<indent>> \[!(?:note|question)\][+-]? [^\r\n]+(?:\k<newline>\k<indent>>[^\r\n]*)*)\k<newline>\k<indent><!-- note-digest:claudian-inline-end -->(?=\r?\n|$)/g;

export function wordNoteCallouts(source: string) {
  return Array.from(source.matchAll(markedCallout), match => {
    const {indent, block} = match.groups!;
    return {start: match.index, end: match.index + match[0].length, markup: match[0],
      block: block.replace(new RegExp(`^${indent}`, 'gm'), '')};
  });
}

export function separateWordNoteCallouts(source: string) {
  let text = '';
  let cursor = 0;
  const callouts = wordNoteCallouts(source).map(callout => {
    text += source.slice(cursor, callout.start);
    cursor = callout.end;
    return {...callout, offset: text.length};
  });
  text += source.slice(cursor);
  if (text.includes(start) || text.includes(end)) throw new Error('词卡批注的边界已改动，请先检查批注，内容已保留。');
  return {text, callouts};
}

export function reattachWordNoteCallouts(previous: ReturnType<typeof separateWordNoteCallouts>, updated: string) {
  const patches = new Map<number, string>();
  const detached: string[] = [];
  const priorCounts = new Map<string, number>();
  for (const line of previous.text.split(/\r?\n/)) priorCounts.set(line, (priorCounts.get(line) ?? 0) + 1);
  const lineEnds = new Map<string, number[]>();
  for (const match of updated.matchAll(/^[^\r\n]+/gm)) {
    const line = match[0];
    const ends = lineEnds.get(line) ?? [];
    ends.push(match.index + line.length);
    lineEnds.set(line, ends);
  }
  for (const callout of previous.callouts) {
    const line = previous.text.slice(previous.text.lastIndexOf('\n', callout.offset - 1) + 1, callout.offset);
    const ends = lineEnds.get(line);
    const offset = previous.text === updated ? callout.offset : ends?.length === 1 && priorCounts.get(line) === 1 ? ends[0] : undefined;
    if (offset !== undefined) {
      patches.set(offset, (patches.get(offset) ?? '') + callout.markup);
    } else detached.push(callout.block);
  }
  const withCallouts = [...patches].sort(([left], [right]) => right - left).reduce(
    (text, [offset, markup]) => text.slice(0, offset) + markup + text.slice(offset), updated,
  );
  return {text: withCallouts, detached};
}

function removeInsertedNodes(parent: Root | Nodes, from: number, to: number): boolean {
  if (parent.type !== 'root' && parent.type !== 'list' && parent.type !== 'listItem') return false;
  const children: Nodes[] = parent.children;
  const index = children.findIndex(node => (node.position?.start.offset ?? -1) > from);
  if (index >= 0 && children[index].type === 'html' && children[index + 1]?.type === 'blockquote' &&
      children[index + 2]?.type === 'html' && children[index + 2].position?.end.offset === to) {
    children.splice(index, 3);
    return true;
  }
  return children.some(child => removeInsertedNodes(child, from, to));
}

export function insertWordNoteCalloutMarkup(source: string, tree: Root, offset: number, indent: string, block: string, newline: string) {
  const markup = newline + [start, ...block.split(newline), end].map(line => indent + line).join(newline);
  const updated = source.slice(0, offset) + markup + source.slice(offset);
  const parsed = parseMarkdown(updated);
  if (!outsideObsidianBlocks(source, offset) || !removeInsertedNodes(parsed, offset, offset + markup.length) ||
      markdownStructure(parsed) !== markdownStructure(tree)) {
    throw new Error('这个位置的 Markdown 结构无法安全插入批注，请换一个段落或列表项。');
  }
  return updated;
}
