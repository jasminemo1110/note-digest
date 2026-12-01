import { parseMarkdown } from './markdown-source';

const maxTitleLength = 48;
const maxComparisonTitleLength = 80;
const explicitComparison = /\bdifference between\b|\b(?:vs\.?|versus)\s/i;
const comparison = /辨析|区别|差别|差异|对比|相似|类似|\b(?:compare|similar)\b/i;
const englishPhrase = /[a-z]+(?:[-'’][a-z]+)*(?: [a-z]+(?:[-'’][a-z]+)*)*/gi;
const termConnector = /^(?:这个词|这个短语)?\s*(?:[,，、/]|和|与|跟|以及|及)$/;
const grammar = /句[型式]|句子结构|主干|语法|从句|宾语|并列|倒装|时态|介词|物主/;
const vocabulary = /单词|这个词|词义|词性|名词|动词|形容词|副词|发音|拼写|怎么说|什么意思|意思是/;

function plainText(text: string): string {
  return text.replace(/!?\[\[([^\]\n]+)\]\]/g, (_, target: string) => target.split('|').at(-1) ?? '')
    .replace(/!?\[([^\]\n]+)\]\([^\n)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s。，；]+|<[^>\n]+>/g, '')
    .replace(/[*_`]/g, '')
    .replace(/^(?:[\s>#-]|\d+[.)]\s)+/, '')
    .replace(/\s+/g, ' ').trim();
}

function openingLines(text: string): string[] {
  return text.slice(0, 1600).split(/\r?\n/).map(plainText).filter(Boolean).slice(0, 5);
}

function englishWords(text: string): string[] {
  return [...new Set((text.match(/[a-z]{2,}(?:[-'][a-z]+)*/gi) ?? []).map(word => word.toLowerCase()))];
}

function concise(title: string): string {
  const characters = Array.from(title.trim().replace(/[。！？!?；;]+$/, ''));
  if (characters.length <= maxTitleLength) return characters.join('');
  const prefix = characters.slice(0, maxTitleLength - 1).join('');
  // Prefer the last full English word to a truncated one.
  const atWordEnd = /[a-z]/i.test(characters[maxTitleLength - 1]) ? prefix.replace(/\s+[a-z'-]+$/i, '') : prefix;
  return atWordEnd.trimEnd() + '…';
}

function isComparison(text: string): boolean {
  return comparison.test(text) || explicitComparison.test(text);
}

function comparisonTerms(text: string): string[] | undefined {
  const topic = text
    .replace(/^(?:(?:what(?:['’]s| is) the )?difference between|(?:can you )?compare)\s+/i, '')
    .replace(/\s*[,，:：.]\s*(?:what(?:['’]s| is) the difference|are they similar|how do they differ)[?？]?$/i, '')
    .replace(/([,，、])\s*(?:and|or)\s+/gi, '$1')
    .replace(/\s+(?:and|or|vs\.?|versus)\s+/gi, '、');
  const phrases = [...topic.matchAll(englishPhrase)];
  if (phrases.length < 2 || phrases.some(([phrase]) => phrase.split(' ').length > 5)) return;
  for (let index = 1; index < phrases.length; index++) {
    const previous = phrases[index - 1];
    const between = topic.slice(previous.index + previous[0].length, phrases[index].index).replace(/["“”‘’「」『』]/g, '').trim();
    if (!termConnector.test(between)) return;
  }
  const terms = [...new Set(phrases.map(([phrase]) => phrase.toLowerCase()))];
  if (terms.length >= 2) return terms;
}

function answerComparisonTerms(answer: string): string[] | undefined {
  // Use a whole list of labeled terms. Words within one label are one subject.
  for (const block of parseMarkdown(answer).children) {
    if ((block.position?.start.offset ?? 1600) >= 1600) break;
    if (block.type !== 'list' || block.children.length < 2) continue;
    const terms = block.children.map(item => {
      const start = item.children[0]?.position?.start.offset;
      if (item.children[0]?.type !== 'paragraph' || start === undefined) return;
      const line = plainText(answer.slice(start, start + 160).split(/\r?\n/, 1)[0]);
      const label = /^([a-z][a-z '’-]*)\s*(?:[：:]|[（(][^）)]+[）)]\s*[：:]?)/i.exec(line);
      return label?.[1].trim().toLowerCase();
    });
    if (terms.every((term): term is string => Boolean(term)) && new Set(terms).size === terms.length) return terms;
  }
}

function comparisonTitle(prompt: string, replies: string[], answer: string): string | undefined {
  if (!isComparison([prompt, ...replies].join(' '))) return;
  const terms = comparisonTerms(prompt) ?? answerComparisonTerms(answer) ??
    replies.filter(line => explicitComparison.test(line)).map(comparisonTerms).find(Boolean);
  if (!terms) return;
  const title = `词义辨析：${terms.join(terms.length === 2 ? ' vs. ' : ' / ')}`;
  return Array.from(title).length <= maxComparisonTitleLength ? title : '词义辨析';
}

function structureTitle(prompt: string, replies: string[]): string | undefined {
  const lead = [...replies, prompt].join(' ');
  if (!grammar.test(lead)) return;
  const pattern = lead.match(/\b(?:[a-z]+ A,? (?:not just|but not|rather than|and|or) B|not only A but also B)\b/);
  if (pattern) return `句子结构：${pattern[0]}`;
  for (const line of [prompt, ...replies]) {
    const clause = line.match(/\b([a-z]{2,})\s*引导的\s*((?:宾语|主语|表语|同位语|定语|状语|名词性)?从句)/i);
    if (clause) return `句子结构：${clause[1]} 引导的${clause[2]}`;
  }
}

function vocabularyTitle(prompt: string, replies: string[], hasQuestion: boolean): string | undefined {
  const label = hasQuestion ? '单词问答' : '单词笔记';
  const wordAsked = prompt.match(/\bwhat does ([a-z][a-z'-]+) mean\b/i);
  if (wordAsked) return `${label}：${wordAsked[1].toLowerCase()}`;
  if (!vocabulary.test([prompt, ...replies].join(' '))) return;
  for (const line of replies) {
    const direct = line.match(/(?:就是|英文是|可以用|可以说|可译为)\s*([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*){0,3})(?=[\s，、。；！!?（(]|$)/i);
    if (direct) return `${label}：${direct[1].toLowerCase()}`;
  }
  for (const line of [prompt, ...replies]) {
    if (!vocabulary.test(line)) continue;
    const words = englishWords(line);
    if (words.length === 1) return `${label}：${words[0]}`;
  }
}

/** Derive a short title from saved text without another model request. */
export function claudianTitle(note: {question?: string; answer: string; titleQuestion?: string}, sourceText: string): string {
  const prompt = openingLines(note.question ?? note.titleQuestion ?? '').join(' ');
  const replies = openingLines(note.answer);
  const compared = comparisonTitle(prompt, replies, note.answer);
  if (compared && isComparison(prompt)) return compared;
  const structure = structureTitle(prompt, replies);
  if (structure) return concise(structure);
  if (compared) return compared;
  const title = vocabularyTitle(prompt, replies, note.question !== undefined);
  if (title) return concise(title);

  for (const line of replies) {
    const topic = line.replace(/^(?:对|好的?|可以|没错|是的|当然|简单来说|核心(?:区别|要点))[、，。！!：:\s]+/, '');
    const opening = topic.split(/[。！？!?；;](?:\s*|$)/)[0].trim();
    if (opening.length >= 3 && !/^(?:已(?:补充|添加|更新|保存|写入)|可以的|没问题|这就|下面是)/.test(opening)) {
      return concise(opening);
    }
  }
  return concise((note.question && prompt) || plainText(sourceText) || replies[0] || '学习批注');
}
