import { assertNoBrokenTranslation, digestText } from './anchors';
import { articleTranslationParagraphs, planArticleSummary, sectionSource, type ArticleSummary, type SectionSummary } from './article-summary';
import { MODEL, requestJson, type Transport } from './provider';
import type { ResultCache } from './result-cache';

export interface ArticleProfile {
  overview: string;
  sections: SectionSummary[];
  terms: {term:string; translation:string; meaning:string; section:number}[];
  people: {name:string; description:string; section:number}[];
  outline: string[];
  style: string;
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
  const identity = ['article-profile-v1', MODEL, readPrompt, combinePrompt, sections];
  return {sections, groups, identity};
}

function invalid(): never { throw new Error('文章资料格式或段落编号异常。'); }
function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string,unknown>;
}
function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) invalid();
  return value.trim();
}
function list(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value;
}
function sectionId(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function checkedReport(value:unknown, source:SourceSection[]): Report {
  const data = record(value);
  const bodies = new Map(source.map(({id,paragraphs}) => [id,paragraphs.map(p => p.replace(/\s+/gu,' ').toLowerCase())]));
  // An ungrounded optional suggestion must not invalidate an otherwise useful, complete article summary.
  function supported(phrase:string, id:number) {
    const needle = phrase.replace(/\s+/gu,' ').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const expression = new RegExp('(?<![\\p{L}\\p{N}])' + needle + '(?![\\p{L}\\p{N}])','u');
    return bodies.get(id)?.some(text => expression.test(text));
  }
  const terms = list(data.terms,30).map(item => {
    const row = record(item);
    return {term:field(row.term,120), translation:field(row.translation,160), meaning:field(row.meaning,300), section:sectionId(row.section)};
  }).filter(({term,section}) => supported(term,section));
  const people = list(data.people,20).map(item => {
    const row = record(item);
    return {name:field(row.name,120), description:field(row.description,360), section:sectionId(row.section)};
  }).filter(({name,section}) => supported(name,section));
  const outline = list(data.outline,16).map(step => field(step,300));
  const overview = field(data.overview,2400);
  if (!outline.length || !/\p{Script=Han}/u.test(overview)) invalid();
  return {overview, terms, people, outline, style:field(data.style,600)};
}

function checkedProfile(value:unknown, source:SourceSection[]): IndexedProfile {
  const summaries = list(record(value).sections,source.length);
  if (summaries.length !== source.length) invalid();
  const sections = summaries.map(item => {
    const row = record(item);
    return {id:sectionId(row.id), title:field(row.title,100), summary:field(row.summary,500)};
  }).sort((a,b) => a.id - b.id);
  if (sections.some(({id},i) => id !== source[i].id)) invalid();
  return {...checkedReport(value,source), sections};
}

function publicProfile(profile:IndexedProfile):ArticleProfile {
  return {...profile, sections:profile.sections.map(({title,summary}) => ({title,summary}))};
}

/** Read-only lookups never start a request, even if the note is incomplete or a cached value is invalid. */
export async function cachedArticleProfile(article:ArticleSummary, cache:ResultCache):Promise<ArticleProfile|undefined> {
  let plan:ReturnType<typeof planProfile>;
  try { plan = planProfile(article); } catch { return; }
  const result = await cache.read(plan.identity,value => checkedProfile(value,plan.sections));
  return result && publicProfile(result);
}

export async function prepareArticleProfile(article:ArticleSummary, key:string, transport:Transport,
  options:ProfileRequest):Promise<ArticleProfile> {
  const {cache,checkCurrent,onProgress} = options;
  await checkCurrent();
  const {sections,groups,identity} = planProfile(article);
  const total = groups.length + Number(groups.length > 1);
  const result = await cache.run(identity, value => checkedProfile(value,sections), async () => {
    const summaries = new Map<number,SectionSummary & {id:number}>();
    const reports:Report[] = [];
    const scope = groups.length > 1 ? await digestText(JSON.stringify(identity)) : undefined;
    for (const [index,group] of groups.entries()) {
      const validate = (value:unknown) => checkedProfile(value,group);
      const read = async () => {
        // Cache lookup is asynchronous. Check the current note again before each actual network call.
        await checkCurrent();
        const profile = await requestJson(key,transport,readPrompt,{sections:group},validate);
        await checkCurrent();
        return profile;
      };
      // Only grouped articles need resumable intermediate results. Never reuse a group from a different article.
      const profile = scope ? await cache.run([scope,group[0].id,group.length],validate,read,options) : await read();
      await checkCurrent();
      const {sections:rows,...report} = profile;
      for (const row of rows) summaries.set(row.id,row);
      reports.push(report);
      if (groups.length > 1) onProgress?.(index+1,total);
    }
    let report = reports[0];
    if (groups.length > 1) {
      await checkCurrent();
      report = await requestJson(key,transport,combinePrompt,{groups:reports},value => checkedReport(value,sections));
      await checkCurrent();
    }
    const rows = sections.map(({id,paragraphs}) => paragraphs.length ? summaries.get(id) ?? invalid() :
      {id,title:'无正文',summary:'本节没有可供预读的文字。'});
    return {...report,sections:rows};
  },options);
  await checkCurrent();
  onProgress?.(total,total);
  return publicProfile(result);
}
