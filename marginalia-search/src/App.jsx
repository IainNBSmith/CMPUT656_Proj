import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ALWAYS_RUN_COUNTERFACTUAL_QUERIES,
  DISPLAY_LOGO,
  DISPLAY_NAME,
  DO_COUNTERFACTUAL_QUERIES,
  REVEAL_COMPLEX_FEATURES,
  STUDY_MODE,
} from './config.js';
import { linkLogging, logEvent, NAVIGATION_TYPE, PARTICIPANT_ID } from './log.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PER_PAGE = 10; // main results per page
const CF_FETCH = 8; // counterfactual results requested, so duplicates can be dropped
const CF_SHOW = 2; // counterfactual results shown per page
const ABSTRACT_PREVIEW_LIMIT = 240; // shorter abstracts need no "See more"

const EXAMPLE_PROMPT = 'why do students drop-out primarily in their first year of post-secondary studies?';
const PROMPT_PLACEHOLDER = 'what are the best practices for underwater basket weaving?';

const TYPE_OPTIONS = [
  { key: 'article', label: 'Research articles' },
  { key: 'conference-paper', label: 'Conference papers' },
  { key: 'review', label: 'Review articles' },
  { key: 'preprint', label: 'Preprints' },
  { key: 'dissertation', label: 'Theses' },
];

const DEFAULT_FILTERS = {
  range: 'any',
  from: '',
  to: '',
  types: { article: true, 'conference-paper': true, review: true, preprint: false, dissertation: false },
  oa: false,
};

const ORIGIN_LABELS = {
  ai: 'AI-built query',
  url: 'Query from a previous search',
  manual: 'Your query',
};

// A search handed over from another tab ("Use as main search") arrives as ?q=...&prompt=...
// where q is the query and prompt is the counterfactual question that produced it.
const URL_PARAMS = new URLSearchParams(window.location.search);
const URL_QUERY = URL_PARAMS.get('q')?.trim() ?? '';
const URL_PROMPT = (URL_PARAMS.get('prompt')?.trim() ?? '').slice(0, 1000);
const URL_BUILD = (URL_PARAMS.get('build')?.trim() ?? '').slice(0, 1000);
// Which control opened this tab, for the log: "build-tab", "search-tab" or "counterfactual".
const URL_SOURCE = (URL_PARAMS.get('src') ?? '').slice(0, 32);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function api(url, options) {
  let response;
  try {
    response = await fetch(
      url,
      options && {
        method: options.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options.body),
      },
    );
  } catch {
    throw new Error('Could not reach the server.');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // The body was not JSON; the status code is reported instead.
  }
  if (!response.ok) throw new Error(data?.error || `The server returned ${response.status}.`);
  return data;
}

function filterParams(filters) {
  const params = {};
  if (filters.range === '2025') params.from = '2025';
  if (filters.range === '2022') params.from = '2022';
  if (filters.range === 'custom') {
    if (filters.from) params.from = filters.from;
    if (filters.to) params.to = filters.to;
  }
  const types = TYPE_OPTIONS.filter((option) => filters.types[option.key]).map((option) => option.key);
  if (types.length > 0) params.types = types.join(',');
  if (filters.oa) params.oa = 'true';
  return params;
}

function searchUrl({ query, page, perPage, sort, filters }) {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    perPage: String(perPage),
    sort,
    ...filterParams(filters),
  });
  return `/api/search?${params}`;
}

// Splits a plain-text AND / OR query into pieces the chips can be drawn from.
function tokenizeQuery(text) {
  const tokens = [];
  for (const [piece] of text.matchAll(/"[^"]*"|[()]|[^\s()"]+/g)) {
    if (piece === '(') tokens.push({ kind: 'open', text: piece });
    else if (piece === ')') tokens.push({ kind: 'close', text: piece });
    else if (piece === 'AND' || piece === 'OR' || piece === 'NOT') tokens.push({ kind: piece.toLowerCase(), text: piece });
    else tokens.push({ kind: 'term', text: piece });
  }
  return tokens;
}

function citationText(result) {
  const authors = result.authors ? `${result.authors}${result.year ? ` (${result.year})` : ''}.` : '';
  return [authors, `${result.title}.`, result.venue ? `${result.venue}.` : '', result.url ?? '']
    .filter(Boolean)
    .join(' ');
}

function pageWindow(current, total) {
  const wanted = new Set([1, total]);
  for (let page = current - 2; page <= current + 2; page += 1) {
    if (page >= 1 && page <= total) wanted.add(page);
  }
  const sorted = [...wanted].sort((a, b) => a - b);
  const items = [];
  sorted.forEach((page, index) => {
    if (index > 0 && page - sorted[index - 1] > 1) items.push('gap');
    items.push(page);
  });
  return items;
}

function readSaved() {
  try {
    return new Set(JSON.parse(window.localStorage.getItem('saved-articles') ?? '[]'));
  } catch {
    return new Set();
  }
}

function writeSaved(ids) {
  try {
    window.localStorage.setItem('saved-articles', JSON.stringify([...ids]));
  } catch {
    // Storage can be unavailable (private windows, blocked site data); saving is a convenience.
  }
}

// ---------------------------------------------------------------------------
// Small presentational components
// ---------------------------------------------------------------------------

function SearchIcon({ color }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </svg>
  );
}

function SparkIcon({ size = 18, color = '#14202B' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </svg>
  );
}

function Brand({ demo }) {
  return (
    <div className="brand">
      {DISPLAY_LOGO ? (
        <img className="brand-logo" src={DISPLAY_LOGO} alt={DISPLAY_NAME} />
      ) : (
        <>
          <svg width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <rect x="3" y="3" width="26" height="26" rx="6" fill="#0F4C81" />
            <path d="M10 11h12M10 16h12M10 21h7" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span className="brand-name">{DISPLAY_NAME}</span>
        </>
      )}
      {/*<span className="brand-tag">Scholar search</span>*/}
      {demo && <span className="demo-pill">Demo data</span>}
    </div>
  );
}

// Draws a plain-text AND / OR query as chips.
function QueryChips({ query }) {
  return tokenizeQuery(query).map((token, index) => {
    const key = `${index}-${token.text}`;
    if (token.kind === 'open' || token.kind === 'close') return <span key={key} className="par">{token.text}</span>;
    if (token.kind === 'term') return <span key={key} className="tok">{token.text}</span>;
    return <span key={key} className={`op op-${token.kind}`}>{token.text}</span>;
  });
}

function QueryStrip({ label, query }) {
  return (
    <div className="query-strip">
      <span className="query-strip-label">{label}</span>
      <QueryChips query={query} />
      <span className="query-strip-hint">Applied to the search bar below. Edit it by hand any time.</span>
    </div>
  );
}

function AiBand({ prompt, onPromptChange, onBuild, onBuildInTab, building, error, activeQuery, origin }) {
  return (
    <section className="ai-band" aria-labelledby="ai-title">
      <div className="container">
        <div className="ai-heading">
          <SparkIcon size={20} color="#FFD27A" />
          <h2 id="ai-title">Describe your search or ask a questions</h2>
          <span>AI turns it into an AND / OR query and fills the search bar below.</span>
        </div>
        <form className="ai-form" onSubmit={onBuild}>
          <label className="visually-hidden" htmlFor="ai-prompt">Describe what you are looking for</label>
          <input
            id="ai-prompt"
            type="text"
            value={prompt}
            placeholder={PROMPT_PLACEHOLDER}
            onChange={(event) => onPromptChange(event.target.value)}
          />
          <span className="split-button">
  <button type="submit" disabled={building || prompt.trim().length < 3}>
    <SparkIcon />
    {building ? 'Building…' : 'Build query'}
  </button>
  <button
    type="button"
    className="open-tab"
    aria-label="Build query in a new tab"
    title="Build query in a new tab"
    disabled={prompt.trim().length < 3}
    onClick={onBuildInTab}
  >
    ↗
  </button>
</span>
        </form>
        {error && <p className="ai-error" role="alert">{error}</p>}
        {activeQuery && <QueryStrip label={ORIGIN_LABELS[origin]} query={activeQuery} />}
      </div>
    </section>
  );
}

function Filters({ filters, onChange }) {
  const [draft, setDraft] = useState({ from: filters.from, to: filters.to });

  const applyRange = (event) => {
    event.preventDefault();
    const valid = (value) => value === '' || (Number(value) >= 1000 && Number(value) <= 2100);
    if (!valid(draft.from) || !valid(draft.to)) return;
    onChange({ ...filters, range: 'custom', from: draft.from, to: draft.to });
  };

  const rangeOption = (value, label) => (
    <label className="filter-option">
      <input
        type="radio"
        name="range"
        checked={filters.range === value}
        onChange={() => onChange({ ...filters, range: value })}
      />
      {label}
    </label>
  );

  return (
    <aside className="filters" aria-label="Filters">
      <fieldset className="filter-group">
        <legend className="visually-hidden">Published</legend>
        <h2 aria-hidden="true">Published</h2>
        {rangeOption('any', 'Any time')}
        {rangeOption('2025', 'Since 2025')}
        {rangeOption('2022', 'Since 2022')}
        {rangeOption('custom', 'Custom range')}
        {filters.range === 'custom' && (
          <form className="range-fields" onSubmit={applyRange}>
            <label className="visually-hidden" htmlFor="range-from">From year</label>
            <input id="range-from" type="number" placeholder="From" value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
            <label className="visually-hidden" htmlFor="range-to">To year</label>
            <input id="range-to" type="number" placeholder="To" value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
            <button type="submit">Apply</button>
          </form>
        )}
      </fieldset>

      <fieldset className="filter-group">
        <legend className="visually-hidden">Article type</legend>
        <h2 aria-hidden="true">Article type</h2>
        {TYPE_OPTIONS.map((option) => (
          <label className="filter-option" key={option.key}>
            <input
              type="checkbox"
              checked={filters.types[option.key]}
              onChange={(event) => onChange({ ...filters, types: { ...filters.types, [option.key]: event.target.checked } })}
            />
            {option.label}
          </label>
        ))}
      </fieldset>

      <fieldset className="filter-group">
        <legend className="visually-hidden">Access</legend>
        <h2 aria-hidden="true">Access</h2>
        <label className="filter-option">
          <input type="checkbox" checked={filters.oa} onChange={(event) => onChange({ ...filters, oa: event.target.checked })} />
          Open access only
        </label>
      </fieldset>
    </aside>
  );
}

function ResultCard({ result, alt, saved, onToggleSave, onOpen }) {
  const [expanded, setExpanded] = useState(false);
  const [citeLabel, setCiteLabel] = useState('Cite');

  useEffect(() => {
    if (citeLabel === 'Cite') return undefined;
    const timer = window.setTimeout(() => setCiteLabel('Cite'), 1800);
    return () => window.clearTimeout(timer);
  }, [citeLabel]);

  const copyCitation = async () => {
    try {
      await navigator.clipboard.writeText(citationText(result));
      setCiteLabel('Copied');
    } catch {
      setCiteLabel('Copy failed');
    }
  };

  const longAbstract = result.abstractAvailable && result.abstract.length > ABSTRACT_PREVIEW_LIMIT;
  const abstractClass = [
    'abstract',
    result.abstractAvailable ? '' : 'abstract-missing',
    longAbstract && !expanded ? 'abstract-clamped' : '',
  ].filter(Boolean).join(' ');

  return (
    <article className={alt ? 'card card-alt' : 'card'}>
      <div className="card-meta">
        <span>{result.type}</span>
        {result.year && (
          <>
            <span aria-hidden="true">·</span>
            <span>{result.year}</span>
          </>
        )}
        {REVEAL_COMPLEX_FEATURES && result.open && <span className="pill-open">Open access</span>}
      </div>
      <h3 className="card-title">
        {result.url ? (
          <a href={result.url} target="_blank" rel="noopener noreferrer" {...linkLogging(() => onOpen('title'))}>{result.title}</a>
        ) : (
          result.title
        )}
      </h3>
      {(result.authors || result.venue) && (
        <p className="card-byline">
          {result.authors}
          {result.authors && result.venue && ' '}
          {result.venue && <span>· {result.venue}</span>}
        </p>
      )}
      <p className={abstractClass}>{result.abstract}</p>
      {longAbstract && (
        <button type="button" className="see-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'See less' : 'See more'}
        </button>
      )}
      {result.keywords?.length > 0 && (
        <div className="card-keywords">
          <span className="card-keywords-label">Keywords</span>
          {result.keywords.map((keyword) => (
            <span key={keyword} className="tok">{keyword}</span>
          ))}
        </div>
      )}
      <div className="card-actions">
        {result.url && (
          <a className="primary-link" href={result.url} target="_blank" rel="noopener noreferrer" {...linkLogging(() => onOpen('button'))}>{result.linkLabel}</a>
        )}
        {REVEAL_COMPLEX_FEATURES && (
          <>
            <button type="button" onClick={copyCitation}>{citeLabel}</button>
            <button type="button" aria-pressed={saved} onClick={() => onToggleSave(result.id)}>{saved ? 'Saved' : 'Save'}</button>
          </>
        )}
      </div>
    </article>
  );
}

// The amber block: results found with a separate, counterfactual search.
function CounterfactualGroup({ cf, savedIds, onToggleSave, onRetry, onOpenSearch, onOpenResult }) {
  // The new tab gets the query and the counterfactual question, which fills its description box.
  const openParams = new URLSearchParams({ q: cf.query, src: 'counterfactual' });
  if (cf.question) openParams.set('prompt', cf.question);
  const openHref = `${window.location.pathname}?${openParams}`;

  return (
    <section className="alt-group" aria-labelledby="alt-term">
      <div className="alt-head">
        <div className="alt-title">
          <SearchIcon color="#FFFFFF" />
          <span id="alt-term">{cf.query ? `Also searched: ${cf.query}` : 'Also searched: an alternative query'}</span>
        </div>
        {cf.query && (
          <a className="alt-open" href={openHref} target="_blank" rel="noopener noreferrer" {...linkLogging(onOpenSearch)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B3A03" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 17L17 7M9 7h8v8" />
            </svg>
            Use as main search
          </a>
        )}
      </div>
      {cf.question && (
        <p className="alt-note">
          <strong>Alternative question:</strong> {cf.question}
        </p>
      )}
      {cf.status === 'error' && (
        <>
          <p className="alt-note" role="alert">{cf.error}</p>
          <button type="button" className="alt-retry" onClick={onRetry}>Try again</button>
        </>
      )}
      {cf.status === 'done' && cf.results.length === 0 && (
        <p className="alt-note">This search found no additional papers.</p>
      )}
      {cf.status === 'done' && cf.results.map((result, index) => (
        <ResultCard
          key={result.id}
          result={result}
          alt
          saved={savedIds.has(result.id)}
          onToggleSave={onToggleSave}
          onOpen={(link) => onOpenResult(result, index + 1, link)}
        />
      ))}
    </section>
  );
}

function Pagination({ page, total, onPage }) {
  if (total <= 1) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      {page > 1 && <button type="button" onClick={() => onPage(page - 1)}>Previous</button>}
      {pageWindow(page, total).map((item, index) => (
        item === 'gap' ? (
          <span key={`gap-${index}`} className="gap" aria-hidden="true">…</span>
        ) : (
          <button key={item} type="button" aria-current={item === page ? 'page' : undefined} onClick={() => onPage(item)}>
            {item}
          </button>
        )
      ))}
      {page < total && <button type="button" onClick={() => onPage(page + 1)}>Next</button>}
    </nav>
  );
}

const openInNewTab = (params) => {
  window.open(`${window.location.pathname}?${new URLSearchParams(params)}`, '_blank', 'noopener');
};

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export default function App() {
  const [demo, setDemo] = useState(false);
  const [prompt, setPrompt] = useState(URL_PROMPT);
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState('');

  const [searchInput, setSearchInput] = useState(URL_QUERY);
  const [activeQuery, setActiveQuery] = useState('');
  const [origin, setOrigin] = useState(URL_QUERY ? 'url' : 'ai');

  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [sort, setSort] = useState('relevance');
  const [page, setPage] = useState(1);

  const [main, setMain] = useState({ status: URL_QUERY ? 'loading' : 'idle', results: [], total: 0, error: '' });
  const [cf, setCf] = useState({ status: 'idle', query: '', question: '', results: [], error: '' });
  // The page limit comes from the server (MAX_PAGES in server.js); 1 until it is known.
  const [maxPages, setMaxPages] = useState(1);
  const [savedIds, setSavedIds] = useState(readSaved);
  // STUDY_MODE: the page stays hidden until this participant's condition is known.
  const [study, setStudy] = useState({ status: STUDY_MODE ? 'checking' : 'ready', message: '' });

  // Whether counterfactuals are shown: from config.js, or the participant list in STUDY_MODE.
  const showCounterfactuals = useRef(DO_COUNTERFACTUAL_QUERIES);
  const started = useRef(false);
  const requestId = useRef(0);
  const contextPrompt = useRef('');
  const cfEntries = useRef(new Map()); // page -> { question, query } counterfactual for that page
  const cfShown = useRef(new Map()); // page -> ids of counterfactual results shown there

  useEffect(() => {
    document.title = DISPLAY_NAME;
  }, []);

  useEffect(() => {
    writeSaved(savedIds);
  }, [savedIds]);

  const runSearch = useCallback(async ({ query, page: nextPage, filters: nextFilters, sort: nextSort, prompt: promptText, resetCf, trigger, source }) => {
    requestId.current += 1;
    const id = requestId.current;
    const isCurrent = () => id === requestId.current;

    if (resetCf) {
      cfEntries.current.clear();
      cfShown.current.clear();
      contextPrompt.current = promptText;
    }
    logEvent('search', {
      searchId: id,
      trigger,
      // Only searches started by the page's own address have these.
      ...(source !== undefined && { source, navigation: NAVIGATION_TYPE }),
      query,
      prompt: contextPrompt.current,
      page: nextPage,
      filters: filterParams(nextFilters),
      sort: nextSort,
    });
    setActiveQuery(query);
    setPage(nextPage);
    // Nothing is shown for a page until everything for it has arrived: the
    // main results and the counterfactual query with its results.
    setMain({ status: 'loading', results: [], total: 0, error: '' });
    setCf({ status: 'idle', query: '', question: '', results: [], error: '' });

    const mainPromise = api(searchUrl({ query, page: nextPage, perPage: PER_PAGE, sort: nextSort, filters: nextFilters }));

    // The counterfactual runs alongside. Each page gets its own: first an example
    // counterfactual question, then search terms written with that question in the
    // request. The earlier pages' questions and queries are sent along so the new
    // ones are different.
    const cfPromise = (async () => {
      if (!showCounterfactuals.current && !ALWAYS_RUN_COUNTERFACTUAL_QUERIES) return { ok: true };
      let entry = cfEntries.current.get(nextPage);
      if (!entry) {
        const earlier = [...cfEntries.current.entries()].sort((a, b) => a[0] - b[0]).map((item) => item[1]);
        const context = { prompt: contextPrompt.current, query };
        const asked = await api('/api/query/counterfactual-question', {
          method: 'POST',
          body: { ...context, previous: earlier.map((item) => item.question) },
        });
        const generated = await api('/api/query/counterfactual', {
          method: 'POST',
          body: { ...context, question: asked.question, previous: earlier.map((item) => item.query) },
        });
        entry = { question: asked.question, query: generated.query };
        cfEntries.current.set(nextPage, entry);
      }
      const found = await api(searchUrl({ query: entry.query, page: 1, perPage: CF_FETCH, sort: 'relevance', filters: nextFilters }));
      return { ok: true, ...entry, found };
    })().catch((error) => ({ ok: false, query: '', question: '', message: error.message }));

    // If the main search fails there is nothing to show beside it, so its error
    // appears straight away and the counterfactual block stays hidden.
    let mainData;
    try {
      mainData = await mainPromise;
    } catch (error) {
      logEvent('search_error', { searchId: id, stage: 'main', message: error.message });
      if (isCurrent()) setMain({ status: 'error', results: [], total: 0, error: error.message });
      return;
    }

    const cfOutcome = await cfPromise;
    if (!isCurrent()) return;

    setMain({ status: 'done', results: mainData.results, total: mainData.total, error: '' });
    const shown = { searchId: id, total: mainData.total, mainIds: mainData.results.map((result) => result.id) };
    if (!showCounterfactuals.current) {
      // Nothing more to show. With ALWAYS_RUN_COUNTERFACTUAL_QUERIES the search ran only so that
      // the wait matches; a failure is logged because it can change that wait.
      if (!cfOutcome.ok) logEvent('search_error', { searchId: id, stage: 'counterfactual', hidden: true, message: cfOutcome.message });
      logEvent('results_shown', { ...shown, counterfactual: null });
    } else if (cfOutcome.ok) {
      // Leave out papers already in the main list or shown in another page's block.
      const exclude = new Set(mainData.results.map((result) => result.id));
      for (const [shownPage, ids] of cfShown.current) {
        if (shownPage !== nextPage) ids.forEach((shownId) => exclude.add(shownId));
      }
      const results = cfOutcome.found.results.filter((result) => !exclude.has(result.id)).slice(0, CF_SHOW);
      cfShown.current.set(nextPage, results.map((result) => result.id));
      setCf({ status: 'done', query: cfOutcome.query, question: cfOutcome.question, results, error: '' });
      logEvent('results_shown', {
        ...shown,
        counterfactual: {
          question: cfOutcome.question,
          query: cfOutcome.query,
          ids: results.map((result) => result.id),
        },
      });
    } else {
      // A search failure keeps the question and query that were already written for this page.
      const saved = cfEntries.current.get(nextPage);
      setCf({ status: 'error', query: saved?.query ?? '', question: saved?.question ?? '', results: [], error: cfOutcome.message });
      logEvent('search_error', { searchId: id, stage: 'counterfactual', message: cfOutcome.message });
      logEvent('results_shown', { ...shown, counterfactual: null });
    }
  }, []);

  const buildAndSearch = useCallback(async (text, nextFilters, nextSort, trigger, source) => {
    // Logged before the AI call, so questions whose build fails are recorded too.
    logEvent('build_submitted', { trigger, ...(source !== undefined && { source, navigation: NAVIGATION_TYPE }), question: text });
    setBuilding(true);
    setBuildError('');
    try {
      const data = await api('/api/query/main', { method: 'POST', body: { prompt: text } });
      setSearchInput(data.query);
      setOrigin('ai');
      // Not awaited: the button only waits for the query itself; the page shows its own loading notice.
      runSearch({ query: data.query, page: 1, filters: nextFilters, sort: nextSort, prompt: text, resetCf: true, trigger, source });
    } catch (error) {
      logEvent('search_error', { stage: 'build', message: error.message });
      setBuildError(error.message);
    } finally {
      setBuilding(false);
    }
  }, [runSearch]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      let isDemo = false;
      try {
        const config = await api('/api/config');
        isDemo = Boolean(config.demo);
        setDemo(isDemo);
        if (Number.isInteger(config.maxPages)) setMaxPages(config.maxPages);
      } catch {
        // The config only labels demo mode and sets the page limit.
      }
      if (STUDY_MODE) {
        // Settled before any search, including the one a new tab starts with.
        try {
          if (PARTICIPANT_ID === 'unassigned') throw new Error('This link has no participant ID.');
          const participant = await api(`/api/participant?${new URLSearchParams({ pid: PARTICIPANT_ID })}`);
          showCounterfactuals.current = participant.counterfactual;
          setStudy({ status: 'ready', message: '' });
        } catch (error) {
          console.error('Participant check failed:', error.message);
          setStudy({ status: 'error', message: error.message });
          return;
        }
      }
      if (URL_BUILD) {
        setPrompt(URL_BUILD);
        await buildAndSearch(URL_BUILD, DEFAULT_FILTERS, 'relevance', 'url', URL_SOURCE);
      } else if (URL_QUERY) {
        await runSearch({ query: URL_QUERY, page: 1, filters: DEFAULT_FILTERS, sort: 'relevance', prompt: URL_PROMPT, resetCf: true, trigger: 'url', source: URL_SOURCE });
      } else if (isDemo) {
        setPrompt(EXAMPLE_PROMPT);
        await buildAndSearch(EXAMPLE_PROMPT, DEFAULT_FILTERS, 'relevance', 'demo');
      }
    })();
  }, [runSearch, buildAndSearch]);

  const handleBuild = (event) => {
    event.preventDefault();
    const text = prompt.trim();
    if (text.length >= 3 && !building) buildAndSearch(text, filters, sort, 'build');
  };

  const handleSearch = (event) => {
    event.preventDefault();
    const query = searchInput.trim();
    if (query === '') return;
    setOrigin('manual');
    runSearch({ query, page: 1, filters, sort, prompt: prompt.trim(), resetCf: true, trigger: 'manual' });
  };

  const handleSettings = (nextFilters, nextSort, trigger) => {
    setFilters(nextFilters);
    setSort(nextSort);
    if (activeQuery) {
      runSearch({ query: activeQuery, page: 1, filters: nextFilters, sort: nextSort, prompt: contextPrompt.current, resetCf: false, trigger });
    }
  };

  const handlePage = (nextPage) => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    runSearch({ query: activeQuery, page: nextPage, filters, sort, prompt: contextPrompt.current, resetCf: false, trigger: 'page' });
  };

  const handleRetry = () => {
    runSearch({ query: activeQuery, page, filters, sort, prompt: contextPrompt.current, resetCf: false, trigger: 'retry' });
  };

  const handleBuildInTab = () => {
    const question = prompt.trim();
    logEvent('new_tab_opened', { source: 'build-tab', question });
    openInNewTab({ build: question, src: 'build-tab' });
  };

  const handleSearchInTab = () => {
    const query = searchInput.trim();
    const question = prompt.trim();
    logEvent('new_tab_opened', { source: 'search-tab', query, question });
    openInNewTab({ q: query, ...(question && { prompt: question }), src: 'search-tab' });
  };

  const handleOpenCounterfactual = () => {
    logEvent('new_tab_opened', { source: 'counterfactual', query: cf.query, question: cf.question });
  };

  // Results are cleared as soon as a new search starts, so the ones on screen always
  // belong to the latest search.
  const handleOpenResult = (list, result, rank, link) => {
    logEvent('result_clicked', { searchId: requestId.current, list, page, rank, link, id: result.id, title: result.title });
  };
  const firstRank = (page - 1) * PER_PAGE + 1; // main ranks count on across pages

  const toggleSaved = (id) => {
    setSavedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const totalPages = Math.min(Math.ceil(main.total / PER_PAGE), maxPages);
  const [firstResult, ...otherResults] = main.results;
  const showCf = cf.status !== 'idle';

  const countText = (() => {
    if (main.status !== 'done') return '';
    if (main.total === 0) return 'No results';
    return `${main.total.toLocaleString('en-US')} ${main.total === 1 ? 'result' : 'results'}`;
  })();

  if (study.status !== 'ready') {
    return (
      <div className="page">
        <main className="study-gate">
          {study.status === 'checking' ? (
            <p className="notice" role="status">Loading…</p>
          ) : (
            <p className="notice notice-error" role="alert">
              This link could not be matched to a study participant. Please ask the researcher for your link.
            </p>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="page">
      <AiBand
        prompt={prompt}
        onPromptChange={setPrompt}
        onBuild={handleBuild}
        onBuildInTab={handleBuildInTab}
        building={building}
        error={buildError}
        activeQuery={activeQuery}
        origin={origin}
      />

      <header className="site-header">
        <div className="container">
          <Brand demo={demo} />
          <form className="search-form" onSubmit={handleSearch}>
            <label className="visually-hidden" htmlFor="q">Search academic articles</label>
            <input
              id="q"
              type="text"
              value={searchInput}
              placeholder={'("underwater" OR submerged) AND "basket weaving" ...'}
              onChange={(event) => setSearchInput(event.target.value)}
            />
            <span className="split-button">
  <button type="submit">
              <SearchIcon color="#FFFFFF" />
              Search
            </button>
  <button
              type="button"
              className="open-tab"
              aria-label="Search in a new tab"
              title="Search in a new tab"
              disabled={searchInput.trim() === ''}
              onClick={handleSearchInTab}
            >
              ↗
            </button>
</span>
          </form>
        </div>
      </header>

      <div className="body">
        <Filters filters={filters} onChange={(next) => handleSettings(next, sort, 'filter')} />

        <main className="results">
          <div className="results-bar">
            <p className="results-count" role="status">{countText}</p>
            <div className="sort">
              <label htmlFor="sort">Sort by</label>
              <select id="sort" value={sort} onChange={(event) => handleSettings(filters, event.target.value, 'sort')}>
                <option value="relevance">Relevance</option>
                <option value="date">Date</option>
                {/*<option value="citations">Citations</option>*/}
              </select>
            </div>
          </div>

          {main.status === 'idle' && (
            <p className="notice">
              Describe your question in the box above and choose Build query, or type a Boolean query into the search bar
              using AND, OR, NOT, parentheses and quotation marks.
            </p>
          )}
          {main.status === 'loading' && (
            <p className="notice" role="status">Searching…</p>
          )}
          {main.status === 'error' && <p className="notice notice-error" role="alert">{main.error}</p>}
          {main.status === 'done' && main.results.length === 0 && (
            <p className="notice">No papers matched this query. Try fewer terms or remove a filter.</p>
          )}

          {firstResult && (
            <ResultCard
              result={firstResult}
              saved={savedIds.has(firstResult.id)}
              onToggleSave={toggleSaved}
              onOpen={(link) => handleOpenResult('main', firstResult, firstRank, link)}
            />
          )}

          {showCf && !(cf.status === 'done' && cf.results.length === 0) && (
            <CounterfactualGroup
              cf={cf}
              savedIds={savedIds}
              onToggleSave={toggleSaved}
              onRetry={handleRetry}
              onOpenSearch={handleOpenCounterfactual}
              onOpenResult={(result, rank, link) => handleOpenResult('counterfactual', result, rank, link)}
            />
          )}

          {otherResults.map((result, index) => (
            <ResultCard
              key={result.id}
              result={result}
              saved={savedIds.has(result.id)}
              onToggleSave={toggleSaved}
              onOpen={(link) => handleOpenResult('main', result, firstRank + index + 1, link)}
            />
          ))}

          <Pagination page={page} total={totalPages} onPage={handlePage} />
        </main>
      </div>
    </div>
  );
}
