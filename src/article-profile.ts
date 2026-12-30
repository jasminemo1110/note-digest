import { assertNoBrokenTranslation, digestText } from './anchors';
import { articleTranslationParagraphs, planArticleSummary, sectionSource, type ArticleSummary, type SectionSummary } from './article-summary';
import { MODEL, requestProfileJson, type Transport } from './provider';
import type { ResultCache } from './result-cache';

export interface ArticleProfile {
  overview: string;
  sections: SectionSummary[];
  terms: {term:string; translation:string; meaning:string; section:number}[];
  people: {name:string; description:string; section:number}[];
  outline: string[];
  style: string;
  partial?: boolean;
}

interface ProfileRequest {
  cache: ResultCache;
  checkCurrent: () => void | Promise<void>;
  regenerate?: boolean;
  onProgress?: (done:number, total:number) => void;
}
interface SourceSection { id: number; paragraphs: string[] }
type Report = Omit<ArticleProfile,'sections'>;
type IndexedProfile = Report & {sections: (SectionSummary & {id:number})[]};

// Leave room for one summary per input section and the reading notes in the provider's output budget.
const GROUP_SIZE = 32;
const GROUP_CHARACTERS = 72_000;
const MAX_GROUPS = 20;
const sharedRules = ' Write in Simplified Chinese, retaining verbatim source terms and names. Return a JSON object with ' +
  'overview (a coherent account of the central argument, reasoning, qualifications and conclusion in up to 500 Chinese characters), ' +
  'outline (one to eight short strings describing the argument in order), style (a brief description of the author’s voice and translation guidance), ' +
  'terms (up to 15 important recurring or technical concepts as {term,translation,meaning,section}, distinguishing different senses), ' +
  'people (up to 10 named people or organizations as {name,description,section}, describing roles and relationships supported by the text). ' +
  'Use [] for absent terms or people. For each term/name copy the exact expression from the original text, with its original integer section id. ' +
  'Preserve uncertainty and differences in viewpoint. Do not infer people, connections, or definitions that are not stated.';
const readPrompt = 'Read the supplied numbered English sections together. Also return sections as an array with exactly one ' +
  '{id,title,summary} per supplied id, copying each integer id unchanged. Give each a short title and a concise summary of its contribution ' +
  'to the argument (up to 100 Chinese characters). Cover all supplied sections, even when headings or passages repeat.' + sharedRules;
const combinePrompt = 'Synthesize the ordered reports from successive parts of one article into a whole-article reading guide. ' +
  'Resolve duplicate terminology, preserve distinctions, keep source section ids from the reports. Do not return the individual summaries.' + sharedRules;

// The first two prompts also identify already verified 0.3.73 cache entries.
const formatGuide = ' Output only a JSON object, without commentary or Markdown fences. ' +
  'Use the exact keys in the example. Never copy the example content. Keep section numbers as integers without renumbering. ' +
  'Prioritize a complete overview and all requested summaries. Use concise optional notes and empty arrays when absent. ';
const example = {
  overview:'作者以修桥为例，说明当地居民如何共同作出决定。', outline:['提出交通问题','比较两个方案'],
  style:'用实例说明观点，保留作者的不确定语气。',
  terms:[{term:'footbridge',translation:'人行桥',meaning:'供行人过河的桥',section:0}],
  people:[{name:'Lee',description:'提出修桥方案的人',section:0}],
};
const exampleSection = {id:0,title:'过河的难题',summary:'居民讨论是否需要一座人行桥。'};
const exampleGuide = formatGuide + 'Example JSON shape for an unrelated article: ';
const groupPrompt = readPrompt + exampleGuide + JSON.stringify({...example, sections:[exampleSection]});
const synthesisPrompt = combinePrompt + exampleGuide + JSON.stringify(example);

function planProfile(article: ArticleSummary) {
  if (!article.path || article.selection || article.batch) throw new Error('请从完整的 Markdown 原文发起全文预读。');
  const plan = planArticleSummary(article.path, article.source, article.omitted);
  if (plan.parts.length !== article.parts.length || plan.parts.some(({start,end},i) =>
    start !== article.parts[i].start || end !== article.parts[i].end)) throw new Error('预读范围不完整，请重新打开原文。');
  const groups: SourceSection[][] = [];
  let size = 0;
  const sections = plan.parts.map((part,id) => {
    assertNoBrokenTranslation(sectionSource(plan,part).text);
    const section = {id, paragraphs:articleTranslationParagraphs(plan,part).map(row => row.source)};
    if (!section.paragraphs.length) return section;
    const length = JSON.stringify(section).length;
    if (!groups.length || groups.at(-1)!.length >= GROUP_SIZE || size + length > GROUP_CHARACTERS) {
      if (groups.length >= MAX_GROUPS || length > GROUP_CHARACTERS) throw new Error('文章超出本次预读范围，请拆成较小的 Markdown 文章。');
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(section);
    size += length;
    return section;
  });
  if (!groups.length) throw new Error('没有可预读的正文。');
  // The cache hashes the complete reading input. File names, absolute offsets and notes are not model input.
  const identity = ['article-profile-v2', MODEL, groupPrompt, synthesisPrompt, sections];
  const previousIdentity = ['article-profile-v1', MODEL, readPrompt, combinePrompt, sections];
  return {sections, groups, identity, previousIdentity};
}

function record(value: unknown): Record<string,unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string,unknown>;
}

function field(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) return;
  return value.trim();
}

function sectionId(value: unknown): number | undefined {
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value.trim())) value = Number(value.trim());
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
}

function checkedReport(value:unknown, source:SourceSection[]): Report {
  const data = record(value);
  if (!data) throw new Error('文章资料应为一份 JSON 对象。');
  const overview = field(data.overview,2400);
  if (!overview || !/\p{Script=Han}/u.test(overview)) throw new Error('未收到有效的中文概览。');
  const bodies = new Map(source.map(({id,paragraphs}) => [id,paragraphs.map(p => p.replace(/\s+/gu,' ').toLowerCase())]));
  function supported(phrase:string, id:number) {
    const needle = phrase.replace(/\s+/gu,' ').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const expression = new RegExp('(?<![\\p{L}\\p{N}])' + needle + '(?![\\p{L}\\p{N}])','u');
    return bodies.get(id)?.some(text => expression.test(text));
  }

  // Never let a malformed auxiliary row discard a complete, correctly aligned set of summaries.
  let partial = data.partial === true;
  function optionalRows<T>(raw:unknown, limit:number, parse:(item:unknown)=>T|undefined):T[] {
    if (!Array.isArray(raw)) {
      if (raw != null) partial = true;
      return [];
    }
    const rows:T[] = [];
    if (raw.length > limit) partial = true;
    for (const item of raw.slice(0,limit)) {
      const row = parse(item);
      if (row === undefined) partial = true;
      else rows.push(row);
    }
    return rows;
  }
  const terms = optionalRows(data.terms,30,item=>{
    const row = record(item);
    const term = field(row?.term,120), translation = field(row?.translation,160);
    const meaning = field(row?.meaning,300), section = sectionId(row?.section);
    if (term && translation && meaning && section !== undefined && supported(term,section)) {
      return {term,translation,meaning,section};
    }
  });
  const people = optionalRows(data.people,20,item=>{
    const row = record(item);
    const name = field(row?.name,120), description = field(row?.description,360), section = sectionId(row?.section);
    if (name && description && section !== undefined && supported(name,section)) return {name,description,section};
  });
  const outline = optionalRows(typeof data.outline === 'string' ? [data.outline] : data.outline,16,item=>field(item,300));
  const style = field(data.style,600) ?? '';
  if (!outline.length || !style) partial = true;
  return {overview, terms, people, outline, style, ...(partial && {partial:true})};
}

function checkedProfile(value:unknown, source:SourceSection[]): IndexedProfile {
  const report = checkedReport(value,source);
  const summaries = record(value)?.sections;
  if (!Array.isArray(summaries) || summaries.length !== source.length) {
    throw new Error(`需要 ${source.length} 节摘要，收到 ${Array.isArray(summaries) ? summaries.length : 0} 节。`);
  }
  const expected = new Set(source.map(section=>section.id));
  const sections = summaries.map(item => {
    const row = record(item);
    const id = sectionId(row?.id);
    if (id === undefined || !expected.delete(id)) throw new Error('分节编号缺失、重复或与原文不符。');
    const summary = field(row?.summary,500);
    if (!summary) throw new Error(`第 ${id+1} 节的摘要为空或格式不正确。`);
    const title = field(row?.title,100) ?? '本节摘要';
    return {id, title, summary};
  }).sort((a,b) => a.id - b.id);
  return {...report, sections};
}

function publicProfile(profile:IndexedProfile):ArticleProfile {
  return {...profile, sections:profile.sections.map(({title,summary}) => ({title,summary}))};
}

/** Read-only lookups never start a request, even if the note is incomplete or a cached value is invalid. */
export async function cachedArticleProfile(article:ArticleSummary, cache:ResultCache):Promise<ArticleProfile|undefined> {
  let plan:ReturnType<typeof planProfile>;
  try { plan = planProfile(article); } catch { return; }
  const validate = (value:unknown) => checkedProfile(value,plan.sections);
  const result = await cache.read(plan.identity,validate) ?? await cache.read(plan.previousIdentity,validate);
  return result && publicProfile(result);
}

export async function prepareArticleProfile(article:ArticleSummary, key:string, transport:Transport,
  options:ProfileRequest):Promise<ArticleProfile> {
  const {cache,checkCurrent,onProgress} = options;
  await checkCurrent();
  const {sections,groups,identity,previousIdentity} = planProfile(article);
  const total = groups.length + Number(groups.length > 1);
  const validateAll = (value:unknown) => checkedProfile(value,sections);
  const result = await cache.run(identity, validateAll, async () => {
    const previous = !options.regenerate && await cache.read(previousIdentity,validateAll);
    if (previous) return previous;
    const summaries = new Map<number,SectionSummary & {id:number}>();
    const reports:Report[] = [];
    let partialNotes = false;
    const scope = groups.length > 1 ? await digestText(JSON.stringify(identity)) : undefined;
    const previousScope = scope && !options.regenerate ? await digestText(JSON.stringify(previousIdentity)) : undefined;
    async function readOnce<T>(stage:string, prompt:string, input:object, validate:(value:unknown)=>T) {
      await checkCurrent();
      try {
        return validate(await requestProfileJson(key,transport,prompt,input));
      } catch (error) {
        await checkCurrent();
        const detail = error instanceof Error ? error.message : '未能生成摘要。';
        throw new Error(stage + '未完成。' + detail);
      }
    }
    for (const [index,group] of groups.entries()) {
      const validate = (value:unknown) => checkedProfile(value,group);
      const read = async () => {
        const previous = previousScope && await cache.read([previousScope,group[0].id,group.length],validate);
        if (previous) return previous;
        const ids = group.map(row=>row.id);
        const stage = groups.length > 1 ? `第 ${index+1}/${groups.length} 组通读` : '全文通读';
        const prompt = groupPrompt + ` Return exactly ${group.length} section summaries with these ids: ${JSON.stringify(ids)}.`;
        const profile = await readOnce(stage,prompt,{sections:group},validate);
        await checkCurrent();
        return profile;
      };
      const profile = scope ? await cache.run([scope,group[0].id,group.length],validate,read,options) : await read();
      await checkCurrent();
      const {sections:rows,partial,...report} = profile;
      for (const row of rows) summaries.set(row.id,row);
      reports.push(report);
      if (groups.length > 1) onProgress?.(index+1,total);
      if (partial) partialNotes = true;
    }
    let report = reports[0];
    if (groups.length > 1) {
      report = await readOnce('全文综合',synthesisPrompt,{groups:reports},value=>checkedReport(value,sections));
      await checkCurrent();
    }
    const rows = sections.map(({id,paragraphs}) => {
      if (!paragraphs.length) return {id,title:'无正文',summary:'本节没有可供预读的文字。'};
      const row = summaries.get(id);
      if (!row) throw new Error(`第 ${id+1} 节缺少摘要。`);
      return row;
    });
    return {...report,...(partialNotes && {partial:true}),sections:rows};
  },options);
  await checkCurrent();
  onProgress?.(total,total);
  return publicProfile(result);
}
