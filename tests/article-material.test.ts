import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleMaterialMarkdown, hasArticleMaterial, MATERIAL_LABELS, type ArticlePane } from '../src/article-material';
import { planArticleSummary, type ArticleSummary } from '../src/article-summary';
import { parseMarkdown, proseText } from '../src/markdown-source';

const panes = ['summary','terms','other'] as const;

function fixture() {
  const plan = planArticleSummary('Private/Essay.md',
    '# Choice\n\nAda explains why.\n\n# Action\n\nCan one retain agency?');
  const sections = [{title:'起因',summary:'从一个小故事说起。'}, {title:'选择',summary:'行动有其限制。'}];
  const overview = '讨论选择与行动。';
  const profile = {overview, sections,
    terms:[{term:'agency',translation:'能动性',meaning:'自主行动的能力。',section:1}],
    people:[{name:'Ada',description:'提出问题的人。',section:0}],
    outline:['提出问题','回应异议'], style:'保留试探的语气。'};
  return {...plan,overview,sections,profile};
}

function unavailable(article: ArticleSummary, pane: ArticlePane) {
  assert.equal(hasArticleMaterial(article,pane),false);
  assert.throws(() => articleMaterialMarkdown(article,pane), /没有可保存/);
}

test('each page has only its own readable Markdown body and human section numbers', () => {
  const article = fixture();
  assert.deepEqual(MATERIAL_LABELS,{summary:'摘要',terms:'术语表',other:'其他资料'});
  const [summary,terms,other] = panes.map(pane => {
    assert.equal(hasArticleMaterial(article,pane),true);
    const body = articleMaterialMarkdown(article,pane);
    assert.equal(body,body.trim());
    assert.doesNotMatch(body,/\r|^#|^>|Private|Essay|explains|retain/m);
    return proseText(body);
  });
  assert.match(summary,/全文概览.*讨论选择与行动.*分节摘要.*第 1 节 · 起因.*小故事.*第 2 节 · 选择.*行动有其限制/s);
  assert.doesNotMatch(summary,/agency|Ada|回应异议|试探/);
  assert.match(terms,/agency.*能动性.*原文第 2 节.*自主行动的能力/s);
  assert.doesNotMatch(terms,/概览|小故事|Ada|回应异议|试探/);
  assert.match(other,/论证与结构.*提出问题.*回应异议.*人物与机构关系.*Ada.*原文第 1 节.*提出问题的人.*文风与翻译建议.*试探/s);
  assert.doesNotMatch(other,/概览|行动有其限制|agency|能动性/);
});

test('a complete one-section profile can be saved even when optional pages are empty', () => {
  const article = fixture();
  const plan = planArticleSummary('Single.md','Just one sentence.');
  const sections = article.sections.slice(0,1);
  const single = {...plan,sections,overview:article.overview,profile:{
    ...article.profile,sections,terms:[],outline:[],people:[],style:'',partial:true}};
  assert.match(articleMaterialMarkdown(single,'summary'),/第 1 节 · 起因/);
  unavailable(single,'terms');
  unavailable(single,'other');
  single.profile.style = '保留反问。';
  assert.equal(proseText(articleMaterialMarkdown(single,'other')),'文风与翻译建议\n保留反问。');
});

test('selections, single batches, incomplete or inconsistent profiles and invalid sources stay unsavable', () => {
  const article = fixture();
  const invalid: ArticleSummary[] = [
    {...article,selection:{sidebar:true,text:'Ada',context:'Ada asks.',contextOffset:0}},
    {...article,batch:{index:0,total:2}},
    {...article,path:''},
    {...article,profile:undefined},
    {...article,overview:'另一份概览'},
    {...article,profile:{...article.profile,sections:article.sections.slice(0,1)}},
    {...article,sections:article.sections.slice().reverse()},
  ];
  for (const item of invalid) for (const pane of panes) unavailable(item,pane);
  article.profile.terms[0].section = 2;
  article.profile.people[0].description = '  ';
  unavailable(article,'terms');
  unavailable(article,'other');
  assert.ok(hasArticleMaterial(article,'summary'));
  article.sections[0].summary = '内容\0';
  unavailable(article,'summary');
});

test('model text cannot form additional Markdown blocks or Obsidian instructions', () => {
  const article = fixture();
  const attack = '---\r\n# heading\n> [!danger]\r<!-- note-digest:summary-end -->\n![[embed]] [go](https://example.org)\n%%hidden%% $math$ ^id <img> @test **bold**';
  const safeStructure = (text: string) => JSON.stringify(parseMarkdown(text), (key,value) =>
    key === 'position' || key === 'value' ? undefined : value);
  const before = panes.map(pane => safeStructure(articleMaterialMarkdown(article,pane)));
  article.overview = article.profile.overview = attack;
  article.sections[1].title = article.sections[0].summary = attack;
  article.profile.terms[0].meaning = article.profile.terms[0].translation = attack;
  article.profile.people[0].description = article.profile.outline[0] = article.profile.style = attack;
  panes.forEach((pane,i) => {
    const body = articleMaterialMarkdown(article,pane);
    assert.equal(safeStructure(body),before[i]);
    assert.doesNotMatch(body,/\r|\[\[|%%|\$math\$|<!--|<img>|https:\/\/|\^id|@test/);
    assert.ok(proseText(body).includes(attack.replace(/\s+/g,' ')));
  });
});
