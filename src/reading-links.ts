type Label = '阅读笔记' | '返回原文';

/** Only the plugin's complete, tagged navigation paragraph is outside the reading scope.
 * Ordinary wikilinks, including ones with the same label, remain the author's text. */
export function readingLinkRanges(source:string) {
  const block = /^<!-- note-digest:reading-link:v1 ([a-f0-9]{32}) -->[ \t]*\r?\n(?:[ \t]*\r?\n)*\[\[([^\[\]|#^\r\n]+)\|(阅读笔记|返回原文)\]\][ \t]*(?:\r?\n|$)/gm;
  const bom = Number(source.startsWith('\uFEFF'));
  return [...source.slice(bom).matchAll(block)].map(match=>({
    start:bom+match.index, end:bom+match.index+match[0].length, id:match[1],
    target:match[2], label:match[3] as Label,
  }));
}

export function withReadingLink(source:string, offset:number, id:string, targetPath:string, label:Label):string {
  const target = targetPath.slice(0,-3);
  if (!/^[a-f0-9]{32}$/.test(id) || !/\.md$/i.test(targetPath) || !target || target !== target.trim() ||
      /[\[\]|#^\\:\p{C}]/u.test(target) || target.split('/').some(part=>!part || part==='.' || part==='..') ||
      !Number.isInteger(offset) || offset < 0 || offset > source.length) {
    throw new Error('文件路径或位置不适合建立阅读笔记双链，请先检查文件名。');
  }
  const nl = source.match(/\r?\n/)?.[0] ?? '\n';
  const prefix = source.slice(0,offset);
  const gap = !prefix || prefix==='\uFEFF' ? '' : prefix.endsWith('\n') ? nl : nl+nl;
  return prefix + gap + `<!-- note-digest:reading-link:v1 ${id} -->` + nl+nl +
    `[[${target}|${label}]]` + nl+nl + source.slice(offset);
}
