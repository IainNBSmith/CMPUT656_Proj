// Marginalia server: serves the React app and the JSON API behind it.
//
//   node server.js            production: serves the built app from dist/
//   node server.js --dev      development: mounts Vite as middleware (hot reload)
//   node server.js --demo     demo mode: canned queries and sample papers, no AI or network calls
//
// Flags combine, e.g. `node server.js --dev --demo`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import OpenAI from 'openai';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

// Which AI writes the search queries.
//   true  -> OpenAI's API (needs OPENAI_API_KEY)
//   false -> a local Ollama server (needs `ollama pull gemma4`)
const USE_REMOTE_PROVIDER = true;

const OPENAI_MODEL = 'gpt-6-luna';
const OLLAMA_MODEL = 'gemma4';
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';

// Shown on a card when OpenAlex has no abstract for a paper.
const ABSTRACT_UNAVAILABLE_TEXT = 'The abstract could not be retrieved.';

// Demo mode is switched on only by the --demo flag. It is never used as a
// fallback: if OpenAlex or the AI is unreachable, regular users get an error.
const DEMO_MODE = process.argv.includes('--demo');
const DEV_MODE = process.argv.includes('--dev');

const PORT = Number(process.env.PORT) || 3000;
const OPENALEX_URL = process.env.OPENALEX_URL || 'https://api.openalex.org/works';

const MAX_PROMPT_LENGTH = 1000;
const MAX_QUERY_LENGTH = 800;
const MAX_QUESTION_LENGTH = 300;
const MAX_PREVIOUS_QUERIES = 50;

// How many pages of results can be opened. The front end reads this from /api/config.
// OpenAlex itself only pages through the first 10,000 results.
const MAX_PAGES = 10;
const OPENALEX_PAGING_LIMIT = 10000;

// OpenAlex limits queries with more than 5 AND / OR / NOT operators to 5 requests per
// second, and nearly every AI-written query has more than that. So requests are spaced
// out, repeated searches are served from a cache, and a 429 is retried after a pause.
const OPENALEX_MIN_GAP_MS = 250; // minimum time between request starts (max 4 per second)
const OPENALEX_RETRIES = 2; // extra attempts after a 429
const OPENALEX_RETRY_WAIT_MS = 1000; // pause before a retry when OpenAlex gives no Retry-After
const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000; // how long a search result is reused
const SEARCH_CACHE_MAX_ENTRIES = 300;

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');
const PROMPT_DIR = path.join(ROOT, 'prompts');

// Where interaction logs are written, one .jsonl file per participant. Empty means no logging.
// It must be outside this folder: Vite serves files from here in --dev mode.
const LOG_DIR = process.env.LOG_DIR ? path.resolve(process.env.LOG_DIR) : '';

// Which participants see counterfactuals, used when STUDY_MODE is true in src/config.js.
// A CSV with the columns participant_id and counterfactual (true or false). It is read on
// every request, so edits apply without a restart.
const PARTICIPANTS_CSV = path.resolve(process.env.PARTICIPANTS_CSV || path.join(ROOT, 'participants.csv'));

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

const normalise = (text) => text.toLowerCase().replace(/\s+/g, ' ').trim();

function singleValue(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `"${name}" must be a single value.`);
  return value;
}

function optionalYear(value, name) {
  const text = singleValue(value, name);
  if (text === undefined || text === '') return undefined;
  const year = Number(text);
  if (!Number.isInteger(year) || year < 1000 || year > 2100) {
    throw new HttpError(400, `"${name}" must be a four-digit year.`);
  }
  return year;
}

function safeUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

const stripTags = (text) => text.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// AI query builder (OpenAI or Ollama, both through the OpenAI client)
// ---------------------------------------------------------------------------

let llm = null;

function getLlm() {
  if (llm) return llm;
  if (USE_REMOTE_PROVIDER) {
    if (!process.env.OPENAI_API_KEY) {
      throw new HttpError(503, 'OPENAI_API_KEY is not set. Add it to .env, or set USE_REMOTE_PROVIDER to false in server.js to use a local Ollama server.');
    }
    llm = {
      label: 'OpenAI',
      model: OPENAI_MODEL,
      client: new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 60_000 }),
    };
  } else {
    llm = {
      label: 'Ollama',
      model: OLLAMA_MODEL,
      // Ollama serves an OpenAI-compatible API under /v1. It ignores the key.
      client: new OpenAI({ baseURL: `${OLLAMA_BASE_URL}/v1`, apiKey: 'ollama', timeout: 180_000 }),
    };
  }
  return llm;
}

async function askModel(system, user) {
  const { client, model, label } = getLlm();
  try {
    const response = await client.chat.completions.create({
      model,
      reasoning_effort: 'low' ,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ]
    });
    return response.choices?.[0]?.message?.content ?? '';
  } catch (error) {
    console.error(`${label} request failed:`, error.message);
    const hint = USE_REMOTE_PROVIDER
      ? ''
      : ` Is Ollama running at ${OLLAMA_BASE_URL}, and has "${OLLAMA_MODEL}" been pulled (ollama pull ${OLLAMA_MODEL})?`;
    throw new HttpError(502, `The ${label} request failed.${hint}`);
  }
}

// All instructions sent to the AI live in the prompts/ folder as plain text.
// They are read on every request, so edits apply without restarting the server.
// Placeholders look like {{name}}; see prompts/README.md.
const PROMPT_VARIABLES = {
  'format-rules.txt': [],
  'main-system.txt': ['format_rules'],
  'main-user.txt': ['question'],
  'counterfactual-system.txt': ['format_rules'],
  'counterfactual-question-system.txt': [],
  'counterfactual-question-user.txt': ['question', 'main_query', 'earlier_questions'],
  'counterfactual-user.txt': ['question', 'main_query', 'counterfactual_question', 'earlier_queries'],
  'no-question.txt': [],
  'no-earlier-questions.txt': [],
  'no-earlier-queries.txt': [],
  'retry-feedback.txt': ['problem'],
};

async function loadPrompt(name, variables = {}) {
  let text;
  try {
    text = await fs.promises.readFile(path.join(PROMPT_DIR, name), 'utf8');
  } catch {
    throw new HttpError(500, `Could not read prompts/${name}.`);
  }
  // One pass, so text inserted for a placeholder is never expanded again.
  return text
    .replace(/\{\{(\w+)\}\}/g, (_match, key) => {
      if (!(key in variables)) throw new HttpError(500, `prompts/${name} uses {{${key}}}, which is not available there.`);
      return variables[key];
    })
    .trim();
}

// Keeps the first non-empty line of the AI's reply and strips labels and fences.
function cleanLine(raw) {
  const firstLine = raw
    .replace(/```[a-z]*/gi, '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (firstLine ?? '')
    .replace(/^(counterfactual |main |search )?(query|question)\s*:\s*/i, '')
    .replace(/^`+|`+$/g, '')
    .trim();
}

// Returns a short reason when the query is unusable, otherwise null.
function queryProblem(query) {
  if (query.length < 3 || query.length > MAX_QUERY_LENGTH) return 'It is empty or too long.';
  if (!/[a-z]/i.test(query)) return 'It has no search words.';
  let depth = 0;
  let inQuote = false;
  for (const character of query) {
    if (character === '"') inQuote = !inQuote;
    else if (!inQuote && character === '(') depth += 1;
    else if (!inQuote && character === ')') depth -= 1;
    if (depth < 0) return 'Its parentheses do not match.';
  }
  if (inQuote) return 'It has an unclosed quotation mark.';
  if (depth !== 0) return 'Its parentheses do not match.';
  return null;
}

function questionProblem(question) {
  if (question.length < 10 || question.length > MAX_QUESTION_LENGTH) return 'It is empty or too long.';
  if (!/[a-z]/i.test(question)) return 'It has no words.';
  return null;
}

// Asks the model for one line, retrying once with feedback if it is unusable or a repeat.
async function generateLine(system, user, problemWith, alreadyUsed = []) {
  const seen = new Set(alreadyUsed.map(normalise));
  let feedback = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const line = cleanLine(await askModel(system, user + feedback));
    const problem = problemWith(line) ?? (seen.has(normalise(line)) ? 'It repeats an earlier one.' : null);
    if (!problem) return line;
    feedback = `\n\n${await loadPrompt('retry-feedback.txt', { problem })}`;
  }
  throw new HttpError(502, 'The AI did not return a usable answer. Please try again.');
}

async function buildMainQuery(prompt) {
  const system = await loadPrompt('main-system.txt', { format_rules: await loadPrompt('format-rules.txt') });
  const user = await loadPrompt('main-user.txt', { question: prompt });
  return generateLine(system, user, queryProblem);
}

const numbered = (items) => items.map((item, index) => `${index + 1}. ${item}`).join('\n');

// Step 1 of the counterfactual: an example question that looks at the other side.
async function buildCounterfactualQuestion({ prompt, query, previous }) {
  const system = await loadPrompt('counterfactual-question-system.txt');
  const user = await loadPrompt('counterfactual-question-user.txt', {
    question: prompt || (await loadPrompt('no-question.txt')),
    main_query: query,
    earlier_questions: previous.length > 0 ? numbered(previous) : await loadPrompt('no-earlier-questions.txt'),
  });
  return generateLine(system, user, questionProblem, previous);
}

// Step 2: the search terms, written with that question as part of the request.
async function buildCounterfactualQuery({ prompt, query, question, previous }) {
  const system = await loadPrompt('counterfactual-system.txt', { format_rules: await loadPrompt('format-rules.txt') });
  const user = await loadPrompt('counterfactual-user.txt', {
    question: prompt || (await loadPrompt('no-question.txt')),
    main_query: query,
    counterfactual_question: question,
    earlier_queries: previous.length > 0 ? numbered(previous) : await loadPrompt('no-earlier-queries.txt'),
  });
  return generateLine(system, user, queryProblem, [query, ...previous]);
}

// ---------------------------------------------------------------------------
// Article search (OpenAlex)
// ---------------------------------------------------------------------------

const SORTS = {
  relevance: 'relevance_score:desc',
  date: 'publication_date:desc',
  citations: 'cited_by_count:desc',
};

// The article types the filter sidebar can ask for (OpenAlex "type" values).
const ALLOWED_TYPES = ['article', 'review', 'preprint', 'dissertation', 'conference-paper'];

const TYPE_LABELS = {
  article: 'Research article',
  review: 'Review article',
  preprint: 'Preprint',
  dissertation: 'Thesis',
  'conference-paper': 'Conference paper',
  book: 'Book',
  'book-chapter': 'Book chapter',
  report: 'Report',
  dataset: 'Dataset',
};

const SELECT_FIELDS = [
  'id',
  'doi',
  'display_name',
  'publication_year',
  'type',
  'open_access',
  'primary_location',
  'best_oa_location',
  'authorships',
  'biblio',
  'cited_by_count',
  'keywords',
  'abstract_inverted_index',
].join(',');

function parseSearchParams(query) {
  const q = (singleValue(query.q, 'q') ?? '').trim();
  if (q.length === 0 || q.length > MAX_QUERY_LENGTH) {
    throw new HttpError(400, `"q" must be between 1 and ${MAX_QUERY_LENGTH} characters.`);
  }

  const page = Number(singleValue(query.page, 'page') ?? 1);
  const perPage = Number(singleValue(query.perPage, 'perPage') ?? 10);
  if (!Number.isInteger(page) || page < 1) throw new HttpError(400, '"page" must be a positive whole number.');
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > 25) {
    throw new HttpError(400, '"perPage" must be between 1 and 25.');
  }
  if (page > MAX_PAGES) throw new HttpError(400, `Only the first ${MAX_PAGES} pages of results are available.`);
  if (page * perPage > OPENALEX_PAGING_LIMIT) {
    throw new HttpError(400, `OpenAlex only pages through the first ${OPENALEX_PAGING_LIMIT.toLocaleString('en-US')} results.`);
  }

  const sort = singleValue(query.sort, 'sort') ?? 'relevance';
  if (!(sort in SORTS)) throw new HttpError(400, '"sort" must be relevance, date or citations.');

  const from = optionalYear(query.from, 'from');
  const to = optionalYear(query.to, 'to');

  const typeText = singleValue(query.types, 'types') ?? '';
  const types = typeText === '' ? [] : typeText.split(',');
  if (types.some((type) => !ALLOWED_TYPES.includes(type))) {
    throw new HttpError(400, `"types" may only contain: ${ALLOWED_TYPES.join(', ')}.`);
  }

  return { q, page, perPage, sort, from, to, types, openAccess: singleValue(query.oa, 'oa') === 'true' };
}

function rebuildAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return null;
  const words = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) words[position] = word;
  }
  const text = stripTags(words.filter((word) => typeof word === 'string').join(' '));
  return text.length > 0 ? text : null;
}

function normaliseWork(work) {
  const names = (work.authorships ?? []).map((entry) => entry.author?.display_name).filter(Boolean);
  const authors = names.length > 4 ? `${names.slice(0, 4).join(', ')} et al.` : names.join(', ');

  const source = work.primary_location?.source?.display_name;
  const { volume, issue } = work.biblio ?? {};
  let venue = source ?? '';
  if (venue && volume) venue += `, ${volume}${issue ? `(${issue})` : ''}`;

  const pdf = safeUrl(work.best_oa_location?.pdf_url) ?? safeUrl(work.primary_location?.pdf_url);
  const landing = safeUrl(work.primary_location?.landing_page_url) ?? safeUrl(work.doi) ?? safeUrl(work.id);

  const abstract = rebuildAbstract(work.abstract_inverted_index);

  return {
    id: String(work.id ?? work.doi ?? work.display_name),
    title: stripTags(work.display_name ?? 'Untitled'),
    authors,
    venue,
    year: work.publication_year ?? null,
    type: TYPE_LABELS[work.type] ?? (work.type ? work.type.replace(/-/g, ' ') : 'Article'),
    open: Boolean(work.open_access?.is_oa),
    url: pdf ?? landing,
    linkLabel: pdf ? 'Read PDF' : 'View article',
    abstract: abstract ?? ABSTRACT_UNAVAILABLE_TEXT,
    abstractAvailable: abstract !== null,
    keywords: (work.keywords ?? []).map((keyword) => keyword.display_name).filter(Boolean),
  };
}

async function searchOpenAlex({ q, page, perPage, sort, from, to, types, openAccess }) {
  const url = new URL(OPENALEX_URL);
  // The query is sent exactly as written: no translation of AND / OR syntax.
  url.searchParams.set('search.title_abstract_keywords', q);  // changed to title abstract keywords

  const filters = ['has_abstract:true', 'language:en'];
  if (from !== undefined && to !== undefined) filters.push(`publication_year:${from}-${to}`);
  else if (from !== undefined) filters.push(`publication_year:>${from - 1}`);
  else if (to !== undefined) filters.push(`publication_year:<${to + 1}`);
  if (types.length > 0) filters.push(`type:${types.join('|')}`);
  if (openAccess) filters.push('is_oa:true');
  if (filters.length > 0) url.searchParams.set('filter', filters.join(','));

  url.searchParams.set('sort', SORTS[sort]);
  url.searchParams.set('per_page', String(perPage));
  url.searchParams.set('page', String(page));
  url.searchParams.set('select', SELECT_FIELDS);
  if (process.env.OPENALEX_MAILTO) url.searchParams.set('mailto', process.env.OPENALEX_MAILTO);

  const headers = { Accept: 'application/json' };
  if (process.env.OPENALEX_API_KEY) headers.Authorization = `Bearer ${process.env.OPENALEX_API_KEY}`;

  // The same search (query, page, filters, sort) is only sent to OpenAlex once per
  // cache lifetime. Storing the promise also merges identical searches that are in flight.
  const key = url.href;
  const cached = searchCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;

  const promise = requestOpenAlex(url, headers, page, perPage);
  searchCache.delete(key);
  searchCache.set(key, { expires: Date.now() + SEARCH_CACHE_TTL_MS, promise });
  promise.catch(() => {
    // Failures are never kept, so the next attempt asks OpenAlex again.
    if (searchCache.get(key)?.promise === promise) searchCache.delete(key);
  });
  while (searchCache.size > SEARCH_CACHE_MAX_ENTRIES) searchCache.delete(searchCache.keys().next().value);
  return promise;
}

const searchCache = new Map(); // request URL -> { expires, promise }
let nextRequestSlot = 0;

const sleep = (milliseconds) => new Promise((resolve) => {
  setTimeout(resolve, milliseconds);
});

// Hands out start times at least OPENALEX_MIN_GAP_MS apart, across all visitors.
async function waitForRequestSlot() {
  const now = Date.now();
  const start = Math.max(now, nextRequestSlot);
  nextRequestSlot = start + OPENALEX_MIN_GAP_MS;
  if (start > now) await sleep(start - now);
}

async function fetchOpenAlex(url, headers) {
  for (let attempt = 0; ; attempt += 1) {
    await waitForRequestSlot();
    let response;
    try {
      response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      console.error('OpenAlex request failed:', error.message);
      throw new HttpError(502, 'Could not reach OpenAlex. Check your connection and try again.');
    }
    if (response.status !== 429 || attempt >= OPENALEX_RETRIES) return response;

    const retryAfter = Number(response.headers.get('retry-after'));
    const pause = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : OPENALEX_RETRY_WAIT_MS;
    console.warn(`OpenAlex returned 429; retrying in ${pause} ms (attempt ${attempt + 1} of ${OPENALEX_RETRIES}).`);
    await sleep(pause);
  }
}

async function requestOpenAlex(url, headers, page, perPage) {
  const response = await fetchOpenAlex(url, headers);

  if (!response.ok) {
    if (response.status === 429) {
      throw new HttpError(429, 'OpenAlex is limiting how fast searches can run right now. Wait a few seconds and try again. Fewer AND / OR / NOT terms in the query also helps.');
    }
    let detail = '';
    try {
      const body = await response.json();
      detail = body.message || body.error || '';
    } catch {
      // The error body was not JSON; the status code alone will do.
    }
    const status = response.status === 400 ? 400 : 502;
    throw new HttpError(status, `OpenAlex could not run this search (${response.status})${detail ? `: ${detail}` : '.'}`);
  }

  const data = await response.json();
  return {
    total: data.meta?.count ?? 0,
    page,
    perPage,
    results: (data.results ?? []).map(normaliseWork),
  };
}

// ---------------------------------------------------------------------------
// Demo mode (only with --demo): canned queries and sample papers.
// The abstracts below are written for the demo; they are not the papers' real abstracts.
// ---------------------------------------------------------------------------

const DEMO_MAIN_QUERY = '("student attrition" OR dropout OR "student withdrawal") AND ("first year" OR "first-year" OR freshman) AND ("post-secondary" OR "higher education" OR college OR university) AND (reasons OR causes OR factors)';
const DEMO_COUNTERFACTUAL_QUERY = '(persistence OR retention OR "stay in school") AND ("first year" OR "first-year" OR freshman) AND ("protective factors" OR supports OR promoters)';

const DEMO_WORKS_MAIN = [
  {
    id: 'demo-tinto-1975',
    title: 'Dropout from Higher Education: A Theoretical Synthesis of Recent Research',
    authors: 'Vincent Tinto',
    venue: 'Review of Educational Research, 45(1)',
    year: 1975,
    type: 'Review article',
    open: false,
    url: 'https://journals.sagepub.com/doi/10.3102/00346543045001089',
    linkLabel: 'Publisher site',
    abstract: 'Student departure from college is often discussed as a single event, but it is better understood as the end of a longer process. This paper draws together earlier studies to propose a model in which students arrive with their own backgrounds, goals and commitments. How these develop depends on the academic and social experiences they have once enrolled. When a student feels poorly integrated into either part of campus life, the commitment to staying weakens. The model also separates leaving for academic reasons from leaving voluntarily, and it suggests where institutions might look when trying to explain withdrawal.',
    abstractAvailable: true,
  },
  {
    id: 'demo-samoila-2023',
    title: "First-year seminars through the lens of Vincent Tinto's theories of student departure. A systematic review",
    authors: 'Mihaela E. Samoila, Tudor Vrabie',
    venue: 'Frontiers in Education',
    year: 2023,
    type: 'Systematic review',
    open: true,
    url: 'https://www.frontiersin.org/articles/10.3389/feduc.2023.1205667',
    linkLabel: 'Read article',
    abstract: 'First-year seminars are widely used to help new students settle into higher education, yet their link to retention is rarely tested against theory. This systematic review examines the literature on these programs through the lens of a well-known theory of student departure. Departure is treated as a gradual process that depends on how well students become part of their institution. The reviewed studies point to three groups of influences: personal and psychological traits, academic and counselling support, and social relationships and belonging. The review closes with suggestions for how seminars could be designed to address each group.',
    abstractAvailable: true,
  },
  {
    id: 'demo-kirby-2001',
    title: "Student Attrition from Newfoundland and Labrador's Public College",
    authors: 'Dale Kirby, Dennis Sharpe',
    venue: 'The Alberta Journal of Educational Research, 47(4)',
    year: 2001,
    type: 'Research article',
    open: true,
    url: 'https://journalhosting.ucalgary.ca/index.php/ajer/article/view/54890/41947',
    linkLabel: 'Read PDF',
    abstract: 'Student attrition is a concern for colleges and the communities they serve. This study follows students entering engineering technology programs at one campus and tracks who remained after their first semester. About one in four left before the next term. Those who stayed tended to arrive with stronger high school averages and more advanced mathematics preparation. The authors discuss what these patterns mean for admissions, early academic support and further research on student withdrawal.',
    abstractAvailable: true,
  },
];

const DEMO_WORKS_COUNTERFACTUAL = [
  {
    id: 'demo-daniels-2021',
    title: "Students' Views of the Promoters and Barriers to First Year College Persistence in Ireland: A Partnership Study",
    authors: 'Natasha Daniels, Pádraig MacNeela',
    venue: 'Student Success, 12(1)',
    year: 2021,
    type: 'Research article',
    open: true,
    url: 'https://studentsuccessjournal.org/index.php/studentsuccess/article/download/1211/1041/6931',
    linkLabel: 'Read PDF',
    abstract: 'Many students who begin college do not complete their first year, but little is known about how students themselves explain staying on. This partnership study worked with second-year students at an Irish university to explore what helped and what hindered their persistence. Participants described being on a suitable course, becoming independent, getting academic help, making friends and keeping in touch with home as supports. Barriers included being on the wrong course, anxiety, low motivation, money and housing pressures, and difficulty adjusting. The authors propose a timeline of support that starts before college and continues throughout the first year.',
    abstractAvailable: true,
  },
  {
    id: 'demo-harvey-2006',
    title: 'The First-Year Experience: A Review of Literature for the Higher Education Academy',
    authors: 'Lee Harvey, Sue Drew, Maria Smith',
    venue: 'Higher Education Academy',
    year: 2006,
    type: 'Literature review',
    open: false,
    url: 'https://cdn.southampton.ac.uk/assets/imported/transforms/content-block/UsefulDownloads_Download/35F3BEBCD5994C0390AAB1D04AFDD8F6/HEA_literature_review_firstyearexperience.pdf',
    linkLabel: 'Read PDF',
    abstract: "This review was prepared for the Higher Education Academy to summarize what is known about students' first year in higher education. It looks at transition, expectations, engagement and the reasons students withdraw. Withdrawal is shown to result from a mix of student characteristics, outside pressures and institutional factors, so no single explanation or model is enough. The review also questions treating retention as a simple measure of quality, since some students who leave later return. It recommends approaches that build on students' strengths rather than focusing on their deficits.",
    abstractAvailable: true,
  },
];

const DEMO_COUNTERFACTUAL_QUESTION = 'What helps first-year students stay enrolled in their post-secondary studies?';
const DEMO_MAIN_QUESTION = 'Why do first-year students leave their post-secondary studies?';

function demoCounterfactualQuestion({ query, previous }) {
  const candidate = normalise(query) === normalise(DEMO_MAIN_QUERY) ? DEMO_COUNTERFACTUAL_QUESTION : DEMO_MAIN_QUESTION;
  if (previous.map(normalise).includes(normalise(candidate))) {
    throw new HttpError(409, 'Demo mode has no further counterfactual questions.');
  }
  return candidate;
}

function demoCounterfactualQuery({ query, previous }) {
  const candidate = normalise(query) === normalise(DEMO_MAIN_QUERY) ? DEMO_COUNTERFACTUAL_QUERY : DEMO_MAIN_QUERY;
  if (previous.map(normalise).includes(normalise(candidate))) {
    throw new HttpError(409, 'Demo mode has no further counterfactual queries.');
  }
  return candidate;
}

function demoSearch({ q, page, perPage }) {
  let works = [];
  if (normalise(q) === normalise(DEMO_MAIN_QUERY)) works = DEMO_WORKS_MAIN;
  else if (normalise(q) === normalise(DEMO_COUNTERFACTUAL_QUERY)) works = DEMO_WORKS_COUNTERFACTUAL;
  const start = (page - 1) * perPage;
  return { total: works.length, page, perPage, results: works.slice(start, start + perPage) };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function readPrompt(value, { required }) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') throw new HttpError(400, '"prompt" must be text.');
  const prompt = value.trim();
  if (required && prompt.length < 3) throw new HttpError(400, 'Describe what you are looking for in a few words.');
  if (prompt.length > MAX_PROMPT_LENGTH) throw new HttpError(400, `"prompt" must be at most ${MAX_PROMPT_LENGTH} characters.`);
  return prompt;
}

function readQuestion(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_QUESTION_LENGTH) {
    throw new HttpError(400, `"${name}" must be a question of at most ${MAX_QUESTION_LENGTH} characters.`);
  }
  return value.trim();
}

function readList(value, name, readItem) {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length > MAX_PREVIOUS_QUERIES) {
    throw new HttpError(400, `"${name}" must be a list of at most ${MAX_PREVIOUS_QUERIES} items.`);
  }
  return list.map((item) => readItem(item, name));
}

function readQuery(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_QUERY_LENGTH) {
    throw new HttpError(400, `"${name}" must be a query of at most ${MAX_QUERY_LENGTH} characters.`);
  }
  return value.trim();
}

if (!DEMO_MODE) {
  try {
    await Promise.all(
      Object.entries(PROMPT_VARIABLES).map(([name, keys]) => loadPrompt(name, Object.fromEntries(keys.map((key) => [key, ''])))),
    );
  } catch (error) {
    console.error(`Prompt problem: ${error.message}`);
    process.exit(1);
  }
}

if (LOG_DIR) {
  const relative = path.relative(ROOT, LOG_DIR);
  if (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative)) {
    console.error('LOG_DIR must be outside the project folder, because --dev mode can serve files from it.');
    process.exit(1);
  }
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

const CONDITION_VALUES = { true: true, yes: true, 1: true, false: false, no: false, 0: false };

// Returns a Map of participant ID -> whether they see counterfactuals.
async function readParticipants() {
  let text;
  try {
    text = await fs.promises.readFile(PARTICIPANTS_CSV, 'utf8');
  } catch {
    throw new HttpError(503, `Could not read the participant list (${PARTICIPANTS_CSV}).`);
  }
  const name = path.basename(PARTICIPANTS_CSV);
  const rows = text
    .replace(/^\uFEFF/, '') // Excel adds a byte-order mark
    .split(/\r?\n/)
    .map((line, index) => ({ line: index + 1, cells: line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1')) }))
    .filter((row) => row.cells.some((cell) => cell !== ''));
  const header = rows.shift()?.cells.map((cell) => cell.toLowerCase()) ?? [];
  const idColumn = header.indexOf('participant_id');
  const conditionColumn = header.indexOf('counterfactual');
  if (idColumn < 0 || conditionColumn < 0) {
    throw new HttpError(500, `${name} needs the columns participant_id and counterfactual.`);
  }
  const participants = new Map();
  for (const { line, cells } of rows) {
    const id = cells[idColumn] ?? '';
    const condition = CONDITION_VALUES[(cells[conditionColumn] ?? '').toLowerCase()];
    if (id === '') throw new HttpError(500, `${name} line ${line}: participant_id is empty.`);
    if (participants.has(id)) throw new HttpError(500, `${name} line ${line}: ${id} is listed twice.`);
    if (condition === undefined) throw new HttpError(500, `${name} line ${line}: counterfactual must be true or false.`);
    participants.set(id, condition);
  }
  return participants;
}

try {
  const participants = await readParticipants();
  console.log(`Participant list: ${PARTICIPANTS_CSV} (${participants.size} participants)`);
} catch (error) {
  // Only needed with STUDY_MODE, so a missing or broken list is reported, not fatal.
  console.warn(`Participant list: ${error.message}`);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

app.get('/api/config', (_req, res) => {
  res.json({ demo: DEMO_MODE, maxPages: MAX_PAGES });
});

// STUDY_MODE: the condition for one participant. Only that participant's entry is sent.
app.get('/api/participant', async (req, res) => {
  const pid = singleValue(req.query.pid, 'pid') ?? '';
  const counterfactual = (await readParticipants()).get(pid);
  if (counterfactual === undefined) throw new HttpError(404, `${pid || 'This ID'} is not in the participant list.`);
  res.json({ pid, counterfactual });
});

// Call 1: the main search terms.
app.post('/api/query/main', async (req, res) => {
  const prompt = readPrompt(req.body?.prompt, { required: true });
  const query = DEMO_MODE ? DEMO_MAIN_QUERY : await buildMainQuery(prompt);
  res.json({ query });
});

// Call 2: an example counterfactual question, different from every one in `previous`.
app.post('/api/query/counterfactual-question', async (req, res) => {
  const prompt = readPrompt(req.body?.prompt, { required: false });
  const query = readQuery(req.body?.query, 'query');
  const previous = readList(req.body?.previous, 'previous', readQuestion);
  const question = DEMO_MODE
    ? demoCounterfactualQuestion({ query, previous })
    : await buildCounterfactualQuestion({ prompt, query, previous });
  res.json({ question });
});

// Call 3: counterfactual search terms, written with that question, distinct from every query in `previous`.
app.post('/api/query/counterfactual', async (req, res) => {
  const prompt = readPrompt(req.body?.prompt, { required: false });
  const query = readQuery(req.body?.query, 'query');
  const question = readQuestion(req.body?.question, 'question');
  const previous = readList(req.body?.previous, 'previous', readQuery);
  const counterfactual = DEMO_MODE
    ? demoCounterfactualQuery({ query, previous })
    : await buildCounterfactualQuery({ prompt, query, question, previous });
  res.json({ query: counterfactual });
});

app.get('/api/search', async (req, res) => {
  const params = parseSearchParams(req.query);
  res.json(DEMO_MODE ? demoSearch(params) : await searchOpenAlex(params));
});

// Interaction logging (src/log.js). No IP address or user agent is recorded.
app.post('/api/log', async (req, res) => {
  if (!LOG_DIR) throw new HttpError(503, 'LOG_DIR is not set, so nothing is being logged.');
  const { pid, tabId, seq, clientTime, event, data } = req.body ?? {};
  // The ID becomes a file name, so nothing but these characters is accepted.
  if (typeof pid !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(pid) || typeof event !== 'string') {
    throw new HttpError(400, 'Invalid log entry.');
  }
  const entry = { serverTime: new Date().toISOString(), pid, tabId, seq, clientTime, event, data };
  await fs.promises.appendFile(path.join(LOG_DIR, `${pid}.jsonl`), `${JSON.stringify(entry)}\n`);
  res.status(204).end();
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

if (DEV_MODE) {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('No build found. Run "npm run build" first, or use "npm run dev".');
    process.exit(1);
  }
  app.use(express.static(DIST));
  app.use((_req, res) => {
    res.sendFile(path.join(DIST, 'index.html'));
  });
}

app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error.status) && error.expose ? error.status : 500;
  if (status === 500) console.error(error);
  res.status(status).json({ error: error.expose ? error.message : 'Something went wrong on the server.' });
});

app.listen(PORT, () => {
  const provider = USE_REMOTE_PROVIDER ? `OpenAI (${OPENAI_MODEL})` : `Ollama (${OLLAMA_MODEL})`;
  console.log(`Marginalia running at http://localhost:${PORT}`);
  console.log(LOG_DIR ? `Interaction logs: ${LOG_DIR}` : 'Interaction logs: OFF (LOG_DIR is not set)');
  console.log(DEMO_MODE ? 'Mode: DEMO (sample papers, no AI or network calls)' : `Mode: live. AI provider: ${provider}`);
});
