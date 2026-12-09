import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { appendClaudianCalloutToWordNote, insertClaudianCallout, insertClaudianCalloutInWordNote, readClaudianCodexModel, readClaudianNote, watchClaudian } from '../src/claudian-callout';
import { calloutTitlePrompt, claudianTitle, resolveCalloutTitle, validateGeneratedCalloutTitle, type CalloutTitleInput } from '../src/claudian-title';
import { snapshot } from '../src/core';
import { separateWordNoteCallouts } from '../src/word-note-callouts';
import { parseMarkdown } from '../src/markdown-source';

const exchange = {question: 'A 和 B 都对应 consider 吗？', answer: '**是的。**\n\n- A 是名词短语。\n- B 是从句。'};

test('inserts a native collapsed Q&A after the selected occurrence, preserving the source', () => {
  const phrase = 'Researchers should consider A, not just B.';
  const paragraph = `*${phrase}*`;
  const source = ['# Note', '', paragraph, '', 'Translation one', '', paragraph, '', 'Translation two', ''].join('\r\n');
  const selection = snapshot('Article.md', source, phrase, source.lastIndexOf(phrase));
  const changed = insertClaudianCallout(source, selection, exchange);
  const start = changed.indexOf('> [!question]-');
  const block = changed.slice(start, changed.indexOf('\r\n\r\nTranslation two'));
  assert.ok(changed.startsWith(source.slice(0, source.indexOf('Translation two'))));
  assert.ok(block.includes('\r\n> - B 是从句。'));
  assert.equal(changed.replace(block + '\r\n\r\n', ''), source);
  assert.throws(() => insertClaudianCallout(changed, selection, exchange), /原文选区已变化/);
  const fresh = snapshot('Article.md', changed, phrase, source.lastIndexOf(phrase));
  assert.throws(() => insertClaudianCallout(changed, fresh, exchange), /已在原句下方/);
  const previouslySaved = changed.replace(/> \[!question\]- [^\r\n]+/, '> [!question]- Claudian 问答');
  const oldSelection = snapshot('Article.md', previouslySaved, phrase, source.lastIndexOf(phrase));
  assert.throws(() => insertClaudianCallout(previouslySaved, oldSelection, exchange), /已在原句下方/);
});

test('a cursor between words inserts after the whole paragraph and uses the exact occurrence', () => {
  const paragraph = 'Read these\nwords together.';
  const source = `${paragraph}\n\n${paragraph}\n\nNext paragraph.`;
  const position = {path: 'Article.md', source, offset: source.lastIndexOf(' together')};
  const answer = {answer: 'These words belong together.'};
  const changed = insertClaudianCallout(source, position, answer);
  const block = '\n\n> [!note]- These words belong together\\.\n> These words belong together.';
  assert.equal(changed, source.replace('\n\nNext paragraph.', block + '\n\nNext paragraph.'));
  assert.throws(() => insertClaudianCallout(changed, position, answer), /原文已修改/);
  assert.throws(() => insertClaudianCallout(changed, {...position, source: changed}, answer), /已保存相同答案/);
});

test('a cursor on a blank line saves between blocks at the chosen line, including CRLF and indentation', () => {
  const source = 'First paragraph.\r\n\r\n \t\r\n\r\nSecond paragraph.';
  const lineStart = source.indexOf(' \t');
  const position = {path: 'Article.md', source, offset: lineStart + 1};
  const changed = insertClaudianCallout(source, position, exchange);
  const end = changed.indexOf(' \t');
  assert.match(changed.slice(lineStart, end), /^> \[!question\]- .*\r\n>[\s\S]*> - B 是从句。\r\n$/);
  assert.equal(changed.slice(0, lineStart) + changed.slice(end), source);

  const tight = 'First paragraph.\n\nSecond paragraph.';
  const firstBlank = {...position, source: tight, offset: tight.indexOf('\n') + 1};
  const inserted = insertClaudianCallout(tight, firstBlank, exchange);
  assert.match(inserted, /^First paragraph\.\n\n> \[!question\]- /);
  assert.ok(inserted.endsWith('\n\nSecond paragraph.'));
  assert.throws(() => insertClaudianCallout(inserted, {...firstBlank, source: inserted}, exchange), /已保存相同问答/);
});

test('a blank line inside Markdown syntax, Obsidian blocks, or a learning section is not an insertion point', () => {
  for (const marked of [
    '---\ntitle: Example\n|\nauthor: Me\n---\n\nBody.',
    'Paragraph.\n\n```\nCode\n|\nMore code\n```\n\nOther.',
    'Paragraph.\n\n- One\n|\n- Two\n\nOther.',
    'Paragraph.\n\n%% Start comment.\n|\nMore. %%\n\nOther.',
    'Paragraph.\n\n$$\nx\n|\ny\n$$\n\nOther.',
    'Paragraph.\n\n<!-- note-digest:learning -->\n## Note Digest 学习笔记\n|\nSaved note.',
  ]) {
    const offset = marked.indexOf('|');
    const source = marked.replace('|', '');
    assert.throws(() => insertClaudianCallout(source, {path: 'Article.md', source, offset}, exchange), /普通正文段落或段间空行/);
  }
});

test('both save modes append to a generated word note and detect duplicates anywhere in the note', () => {
  const source = [
    '---', 'digest_word: "appeal"', '---',
    `<!-- note-digest:word-note:${'a'.repeat(64)} -->`, '# appeal', '',
    '<!-- note-digest:group:word -->', '### 单词', '',
    '<!-- note-digest:record:word-1 -->', '#### appeal', '', '- They filed an appeal.',
    '<!-- note-digest:record-end:word-1 -->', '', '<!-- note-digest:end:word -->', '', '手写笔记。', '',
  ].join('\r\n');
  const saved = appendClaudianCalloutToWordNote(source, exchange);
  assert.ok(saved.startsWith(source + '\r\n> [!question]- '));
  assert.ok(saved.includes('\r\n> **我的提问**\r\n'));
  assert.ok(saved.endsWith('\r\n> - B 是从句。\r\n'));

  const answer = {answer: exchange.answer};
  const both = appendClaudianCalloutToWordNote(saved, answer);
  assert.ok(both.startsWith(saved + '\r\n> [!note]- '));
  assert.doesNotMatch(both.slice(saved.length), /我的提问/);
  const editedTitle = both.replace(/> \[!question\]- [^\r\n]+/, '> [!question]- 我的标题');
  assert.throws(() => appendClaudianCalloutToWordNote(editedTitle, exchange), /已保存相同问答/);
  assert.throws(() => appendClaudianCalloutToWordNote(both, answer), /已保存相同答案/);
});

test('appending to a word note requires its generated header and a valid Markdown end', () => {
  const wordNote = `<!-- note-digest:word-note:${'b'.repeat(64)} -->\n# appeal`;
  assert.throws(() => appendClaudianCalloutToWordNote('# appeal\n\n' + wordNote, exchange), /无法确认/);
  for (const openBlock of ['```md', '<!--', '%%', '$$']) {
    const unclosed = `${wordNote}\n\n${openBlock}\n`;
    assert.throws(() => appendClaudianCalloutToWordNote(unclosed, exchange), /无法在末尾安全添加/);
  }
});

test('a selected word-note example gets the callout in its exact list item, including repeated and nested examples', () => {
  const path = 'Digest/单词学习/appeal.md';
  const phrase = 'They filed an appeal against the ruling\\.';
  const source = ['---', 'digest_word: "appeal"', '---', `<!-- note-digest:word-note:${'d'.repeat(64)} -->`,
    '# appeal', '', '<!-- note-digest:record:word-1 -->', '#### appeal', '',
    `- **First** — ${phrase}`, '- One meaning', `  - **Third** — ${phrase}`, '- Last usage', '',
    '<!-- note-digest:record-end:word-1 -->', ''].join('\r\n');
  const selected = snapshot(path, source, phrase, source.lastIndexOf(phrase));
  const updated = insertClaudianCalloutInWordNote(source, selected, exchange);
  assert.match(updated, /Third[^\r\n]*\r\n {4}<!-- note-digest:claudian-inline -->\r\n {4}> \[!question\]- /);
  assert.ok(!updated.includes(`First** — ${phrase}\r\n  <!--`));
  assert.equal(separateWordNoteCallouts(updated).text, source);
  const currentSelection = snapshot(path, updated, phrase, selected.start);
  assert.throws(() => insertClaudianCalloutInWordNote(updated, currentSelection, exchange), /已保存相同问答/);
  assert.throws(() => appendClaudianCalloutToWordNote(updated, exchange), /已保存相同问答/);
  const another = insertClaudianCalloutInWordNote(updated, currentSelection, {answer:'另一条回答。'});
  assert.equal(separateWordNoteCallouts(another).callouts.length, 2);
  assert.throws(() => insertClaudianCalloutInWordNote(updated, selected, exchange), /已变化/);
});

test('word note cursors can place a callout after a quotation or in a gap and unsafe selections are rejected', () => {
  const path = 'Digest/单词学习/appeal.md';
  const source = `<!-- note-digest:word-note:${'e'.repeat(64)} -->\n# appeal\n\n> An example.\n\nAnother paragraph.\n\n- One\n- Two\n\n\`\`\`\nCode\n\`\`\`\n`;
  const quote = insertClaudianCalloutInWordNote(source, {path, source, offset: source.indexOf('example')}, exchange);
  assert.match(quote, /An example\.\n<!-- note-digest:claudian-inline -->\n> \[!question\]- /);
  const gap = insertClaudianCalloutInWordNote(source, {path, source, offset: source.indexOf('\n\n- One') + 1}, exchange);
  const tree = parseMarkdown(gap);
  const block = tree.children.findIndex(node => node.type === 'blockquote' && node.children.some(child =>
    child.type === 'paragraph' && child.children.some(part => part.type === 'text' && part.value.startsWith('[!question]- '))));
  assert.equal(tree.children[block - 2]?.type, 'paragraph');
  assert.equal(tree.children[block + 2]?.type, 'list');
  assert.throws(() => insertClaudianCalloutInWordNote(source, snapshot(path, source, 'One\n- Two'), exchange), /请选择/);
  assert.throws(() => insertClaudianCalloutInWordNote(source, {path, source, offset: source.indexOf('Code')}, exchange), /请选择/);
  const legacy = source + '\n<!-- note-digest:record:old -->\n\nLegacy card without an end marker.';
  assert.throws(() => insertClaudianCalloutInWordNote(legacy, snapshot(path, legacy, 'Legacy card'), exchange), /旧卡片的边界不完整/);
});

test('titles use the vocabulary, comparison, or sentence structure in the saved chat', () => {
  const vocab = {question: '英语里面“潜力”这个名词怎么说？', answer: '“潜力”就是 **potential**，它也可以作**不可数名词**。'};
  assert.equal(claudianTitle(vocab, ''), '单词问答：potential');
  assert.equal(claudianTitle({answer: vocab.answer}, ''), '“潜力”就是 potential，它也可以作不可数名词');
  assert.equal(claudianTitle({
    question: '“Plausible” 这个词和 “reasonable” 有什么区别？',
    answer: '**核心区别：** plausible 偏“可信”，reasonable 偏“合理”。',
  }, ''), '词义辨析：plausible vs. reasonable');
  assert.equal(claudianTitle({
    question: '这两个是并列关系，对不对？也就是说，这句话的主干是 Researchers should consider A, not just B。',
    answer: '对，你抓住主干了：**Researchers should consider A, not just B.**',
  }, ''), '句子结构：consider A, not just B');
});

test('comparison Q&A titles preserve complete terms and answer-only fallback uses the reply', () => {
  const question = 'Cognitive load, cognitive burden, cognitive demand, 是不是比较类似？';
  const answer = [
    '对，三个词都跟「费脑」有关。可以这样抓住区别：**demand 是任务提出的要求，load 是这些要求占用了多少脑力，burden 则强调这份负担让人吃力。**',
    '',
    '拿刚才学日语的 **は** 和 **が** 来说：',
    '',
    '- **cognitive demands（认知要求）**：学生得同时留意句子的主题、上下文和说话者想强调什么。',
    '- **cognitive load（认知负荷）**：同时处理这些信息会占用工作记忆。',
    '- **cognitive burden（认知负担）**：如果还得来回翻页，就更费劲了。',
  ].join('\n');
  const dom = new JSDOM('<div class="claudian-messages"><div class="claudian-message" data-role="assistant" data-message-id="a"><div class="claudian-message-actions"><button class="claudian-text-copy-btn"></button></div></div></div>');
  const messagesEl = dom.window.document.querySelector<HTMLElement>('.claudian-messages')!;
  const row = messagesEl.querySelector<HTMLElement>('[data-message-id="a"]')!;
  const messages = [
    {id: 'q', role: 'user', content: 'Private context', displayContent: question, turnId: 'first'},
    {id: 'a', role: 'assistant', content: answer, turnId: 'first'},
  ];
  const view = {getActiveTab: () => ({dom: {messagesEl}, state: {messages}})};
  const source = 'One paragraph.';
  const position = {path: 'Article.md', source, offset: 0};
  const title = '词义辨析：cognitive load / cognitive burden / cognitive demand';

  const exchangeCallout = insertClaudianCallout(source, position, readClaudianNote(view, row, 'exchange')!);
  const answerCallout = insertClaudianCallout(source, position, readClaudianNote(view, row, 'answer')!);
  assert.equal(exchangeCallout.split('\n')[2], `> [!question]- ${title}`);
  assert.equal(answerCallout.split('\n')[2], '> [!note]- 三个词都跟「费脑」有关');
  assert.ok(exchangeCallout.includes(question));
  assert.ok(!answerCallout.includes(question));

  messages[0].turnId = 'different';
  const answerWithoutQuestion = readClaudianNote(view, row, 'answer')!;
  assert.deepEqual(answerWithoutQuestion, {answer});
  assert.equal(claudianTitle(answerWithoutQuestion, ''), '三个词都跟「费脑」有关');
});

test('a comparison uses explicit phrase boundaries rather than two words in the same label', () => {
  assert.equal(claudianTitle({
    question: 'What is the difference between working memory and long-term memory?',
    answer: '它们的区别主要在存储时间。',
  }, ''), '词义辨析：working memory vs. long-term memory');
  assert.equal(claudianTitle({answer: '**Working memory vs. long-term memory**\n\n两者的区别主要在存储时间。'}, ''),
    '两者的区别主要在存储时间');
  assert.equal(claudianTitle({
    question: 'Working memory, short-term memory, and long-term memory, are they similar?',
    answer: 'They refer to different functions.',
  }, ''), '词义辨析：working memory / short-term memory / long-term memory');
  assert.equal(claudianTitle({answer: '可以从下面的区别入手。\n\n- **cognitive demands（认知要求）**：任务要求处理的信息。'}, ''),
    '可以从下面的区别入手');
});

test('generated titles preserve clearly enumerated or quoted comparison subjects', () => {
  const input: CalloutTitleInput = {mode: 'exchange', question: 'Cognitive load, cognitive burden, cognitive demand, 是不是类似？', answer: '三者有区别。'};
  assert.throws(() => validateGeneratedCalloutTitle({title: 'cognitive load 与 cognitive demand 的区别'}, input), /缺少/);
  assert.throws(() => validateGeneratedCalloutTitle({title: '词义辨析\n> [!note]'}, input), /格式/);
  assert.throws(() => validateGeneratedCalloutTitle({title: '中'.repeat(81)}, input), /格式/);
  assert.equal(validateGeneratedCalloutTitle({title: 'cognitive load、cognitive burden 与 cognitive demand 的区别'}, input),
    'cognitive load、cognitive burden 与 cognitive demand 的区别');

  const quoted = {mode: 'answer', question: '`pros and cons` 和 “cost-benefit analysis” 有什么区别？', answer: '它们比较的内容和处理方式不同。'} satisfies CalloutTitleInput;
  assert.equal(claudianTitle(quoted, ''), '词义辨析：pros and cons vs. cost-benefit analysis');
  assert.throws(() => validateGeneratedCalloutTitle({title: 'pros / cons / cost-benefit analysis'}, quoted), /缺少/);
  const generatedTitle = validateGeneratedCalloutTitle({title: 'pros and cons 与 cost-benefit analysis 比较的内容不同'}, quoted);
  const source = 'One paragraph.';
  const result = insertClaudianCallout(source, {path: 'Article.md', source, offset: 0}, {answer: quoted.answer, generatedTitle});
  assert.equal(result.split('\n')[2], '> [!note]- pros and cons 与 cost\\-benefit analysis 比较的内容不同');
  assert.ok(!result.includes(quoted.question));
});

test('answer-only titles state the conclusion while Q&A titles can ask the question', async () => {
  const question = 'everywhere 和 anywhere 能引导地点状语从句吗？';
  const conclusion = 'everywhere 和 anywhere 可以接从句表示地点';
  const answer = `对，**${conclusion}**。也可以单独作地点副词。`;
  const input: CalloutTitleInput = {mode: 'answer', question, answer};
  assert.match(calloutTitlePrompt('answer'), /declarative sentence that states the answer’s main conclusion/);
  assert.match(calloutTitlePrompt('exchange'), /Condense the learner’s question/);
  assert.equal(validateGeneratedCalloutTitle({title: question}, {...input, mode: 'exchange'}), question);
  assert.throws(() => validateGeneratedCalloutTitle({title: question.slice(0, -1)}, input), /陈述句/);
  const embeddedQuestion = 'what to do 表示该做什么';
  assert.equal(validateGeneratedCalloutTitle({title: embeddedQuestion}, {mode:'answer', answer: embeddedQuestion}), embeddedQuestion);
  const askAgain = async () => validateGeneratedCalloutTitle({title: question}, input);
  const backup = async () => validateGeneratedCalloutTitle({title: conclusion}, input);
  assert.deepEqual(await resolveCalloutTitle(input, askAgain, backup), {title: conclusion, provider: 'DeepSeek'});
  assert.deepEqual(await resolveCalloutTitle(input, askAgain, askAgain), {});

  const source = 'The rabbit sees a carrot everywhere it goes.';
  const position = {path: 'Article.md', source, offset: 0};
  const savedAnswer = insertClaudianCallout(source, position, {answer, titleQuestion: question});
  assert.equal(savedAnswer.split('\n')[2], `> [!note]- ${conclusion}`);
  assert.ok(!savedAnswer.includes(question));
  const savedExchange = insertClaudianCallout(source, position, {question, answer});
  assert.equal(savedExchange.split('\n')[2], `> [!question]- ${question}`);
  assert.ok(savedExchange.includes(`> ${question}`));

  assert.equal(claudianTitle({answer: `为什么能这样用？${conclusion}。`}, ''), conclusion);
  assert.equal(claudianTitle({answer: '不能省略 that。这里是主语从句。'}, ''), '不能省略 that');
  assert.equal(claudianTitle({answer: question}, question), '学习批注');
});

test('use the selected Codex model and call the DeepSeek backup only when enabled and needed', async () => {
  const selected = {getActiveTab: () => ({providerId: 'codex', ui: {modelSelector: {callbacks: {getSettings: () => ({model: 'openai-codex/gpt-6.2-sol'})}}}})};
  assert.deepEqual(readClaudianCodexModel(selected), {model: 'openai-codex/gpt-6.2-sol'});
  assert.equal(readClaudianCodexModel({getActiveTab: () => ({providerId: 'claude'})}), undefined);
  const input: CalloutTitleInput = {mode: 'answer', answer: '这里用了现在分词。'};
  const requests: string[] = [];
  const deepSeek = async () => { requests.push('DeepSeek'); return '现在分词的用法'; };
  const failedCodex = async () => { requests.push('Codex'); throw new Error('命令超时'); };
  assert.deepEqual(await resolveCalloutTitle(input, async () => '现在分词', deepSeek), {title: '现在分词', provider: 'Codex'});
  assert.deepEqual(requests, []);
  assert.deepEqual(await resolveCalloutTitle(input, failedCodex), {});
  assert.deepEqual(await resolveCalloutTitle(input, failedCodex, deepSeek), {title: '现在分词的用法', provider: 'DeepSeek'});
  assert.deepEqual(requests, ['Codex', 'Codex', 'DeepSeek']);
});

test('an unfamiliar topic uses a short one-line title and keeps its full reply', () => {
  const source = 'One paragraph.';
  const selection = snapshot('Article.md', source, source);
  const topic = '先通过一个具体例子了解微型课程的设计要求，再把同一个设计思路用于学生的阅读活动，并比较课堂上的实际效果与预期目标';
  const answer = `${topic}。\n\n下一步是记录反馈。`;
  const result = insertClaudianCallout(source, selection, {answer});
  const header = result.split('\n')[2];
  assert.match(header, /^> \[!note\]- 先通过一个具体例子.*…$/);
  assert.ok(Array.from(header.slice('> [!note]- '.length)).length <= 48);
  assert.ok(result.includes(`> ${topic}。\n>\n> 下一步是记录反馈。`));
});

test('keeps embeds, code queries, and HTML in a reply inert', () => {
  const source = 'One paragraph.';
  const answer = '<img src="remote">\n![[secret]]\n```dataviewjs\n```';
  const changed = insertClaudianCallout(source, snapshot('Article.md', source, source), {...exchange, answer});
  assert.ok(changed.includes('&lt;img'));
  assert.ok(changed.includes('!&#91;&#91;secret&#93;&#93;'));
  assert.ok(changed.includes('&#96;&#96;&#96;dataviewjs'));
});

test('both buttons use the clicked historical reply and only the Q&A body includes the question', async () => {
  const dom = new JSDOM('<div class="claudian-messages"><div class="claudian-message" data-role="assistant" data-message-id="a1"><div class="claudian-message-actions"></div></div></div>');
  const messagesEl = dom.window.document.querySelector<HTMLElement>('.claudian-messages')!;
  const row = messagesEl.querySelector<HTMLElement>('[data-message-id="a1"]')!;
  const messages = [
    {id: 'q1', role: 'user', content: 'Private context', displayContent: exchange.question, turnId: 'first'},
    {id: 'a1', role: 'assistant', content: 'progress text', turnId: 'first', contentBlocks: [
      {type: 'text', content: 'Progress'}, {type: 'tool_use'}, {type: 'text', content: exchange.answer},
    ]},
    {id: 'q2', role: 'user', content: 'Second question', displayContent: 'Second question', turnId: 'second'},
    {id: 'a2', role: 'assistant', content: 'Second answer', turnId: 'second'},
  ];
  const view = {getActiveTab: () => ({dom: {messagesEl}, state: {messages}})};
  const saved: unknown[] = [];
  const cleanup = watchClaudian(messagesEl, (message, mode) => saved.push(readClaudianNote(view, message, mode)));
  const selector = 'button.note-digest-save-claudian';
  assert.equal(readClaudianNote(view, row, 'answer'), undefined);
  assert.equal(row.querySelector(selector), null);
  const copy = dom.window.document.createElement('button');
  copy.className = 'claudian-text-copy-btn';
  row.firstElementChild!.append(copy);
  await new Promise<void>(resolve => queueMicrotask(resolve));
  const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>(selector));
  assert.deepEqual(buttons.map(button => button.textContent), ['将问答存为批注', '仅答案存为批注']);
  buttons.forEach(button => button.click());
  assert.deepEqual(saved, [exchange, {answer: exchange.answer, titleQuestion: exchange.question}]);
  assert.equal(readClaudianNote({getActiveTab: () => ({dom: {messagesEl: messagesEl.cloneNode()}})}, row, 'answer'), undefined);

  messages[0].displayContent = '很长的提问'.repeat(10_000);
  const source = 'One paragraph.\n\nTranslation.';
  const selection = snapshot('Article.md', source, 'One paragraph.');
  const contents = readClaudianNote(view, row, 'answer')!;
  assert.deepEqual(contents, {answer: exchange.answer, titleQuestion: messages[0].displayContent});
  const result = insertClaudianCallout(source, selection, contents);
  assert.match(result, /^One paragraph\.\n\n> \[!note\]- A 是名词短语\n> \*\*是的。\*\*/);
  assert.doesNotMatch(result, /很长的提问|我的提问/);
  assert.ok(result.endsWith('\n\nTranslation.'));

  messages.shift();
  assert.deepEqual(readClaudianNote(view, row, 'answer'), {answer: exchange.answer});
  assert.equal(readClaudianNote(view, row, 'exchange'), undefined);
  cleanup();
  assert.equal(row.querySelector(selector), null);
});
