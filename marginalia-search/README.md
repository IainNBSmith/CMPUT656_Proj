# Marginalia

Academic article search. You describe a question in plain language, an AI turns it into a plain-text
AND / OR query, and the papers come from [OpenAlex](https://openalex.org). Each page of results also
carries a marked amber block: a separate **counterfactual** search, written to take the other side of your
question, with its own results. "Use as main search" opens that query as the main search in a new tab, and fills that tab's "Describe your search" box with the counterfactual question that was generated for it.

- `server.js` is the Express backend (API, OpenAlex, OpenAI/Ollama, static files).
- `src/App.jsx` is the React front end; `src/App.css` holds the styles.
- `prompts/` holds the instructions sent to the AI, one text file each.

## Quick start

```bash
npm install
cp .env.example .env        # then add your keys (see below)
npm run dev                 # http://localhost:3000  (Vite + API on one port)
```

For production: `npm run build`, then `npm start`.

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server with hot reload |
| `npm run dev:demo` | Same, in demo mode |
| `npm run build` | Builds the front end into `dist/` |
| `npm start` | Serves the built app and the API |
| `npm run demo` | Serves the built app in demo mode |
| `npm run lint` | ESLint, zero warnings allowed |

Node 22 or newer is required (the scripts use `--env-file-if-exists`).

## Configuration

**Branding** (`src/config.js`)

- `DISPLAY_NAME`: the name in the header and browser tab. Default `"Marginalia"`.
- `DISPLAY_LOGO`: optional image path or URL. When set it replaces the name and the default mark.
  Put a file in a `public/` folder and use `'/your-logo.svg'`.
- `REVEAL_COMPLEX_FEATURES`: `true` (default) shows the Save and Cite buttons on result cards.
  Set to `false` to hide both buttons and the green "Open access" label. The "Open access only" filter stays.

- `DO_COUNTERFACTUAL_QUERIES`: `true` (default) shows the amber counterfactual block on every page. `false` hides it.
- `ALWAYS_RUN_COUNTERFACTUAL_QUERIES`: only matters when `DO_COUNTERFACTUAL_QUERIES` is `false`. `true` (default)
  still runs the counterfactual AI calls and search on every page, without showing them, so both settings wait on
  the same work. `false` runs none of it, and results appear as soon as the main search returns.

**Backend** (constants at the top of `server.js`)

- `USE_REMOTE_PROVIDER`: `true` calls OpenAI (`OPENAI_MODEL`, default `gpt-5.5`, key in `OPENAI_API_KEY`).
  `false` calls a local Ollama server (`OLLAMA_MODEL`, default `gemma4`, at `OLLAMA_BASE_URL`).
  For Ollama, run `ollama pull gemma4` first.
- `ABSTRACT_UNAVAILABLE_TEXT`: shown when OpenAlex has no abstract for a paper.
- `MAX_PAGES`: how many pages of results can be opened (currently `10`). The server enforces it and tells the
  front end through `/api/config`, so this is the only place to change it. OpenAlex itself stops at 10,000
  results, so values above `1000` (at 10 results per page) will be rejected by OpenAlex.

**Prompts** (`prompts/`): every instruction sent to the AI is a plain text file here. Edit and save; no restart
is needed. See `prompts/README.md` for what each file does and which `{{placeholders}}` it may use.

**Environment** (`.env`): `PORT`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL`, `OPENALEX_API_KEY` (optional but
recommended), `OPENALEX_MAILTO` (optional), `LOG_DIR` (optional, see below).

## How the AI calls work

Three separate calls, each returning one line of plain text:

1. `POST /api/query/main` takes your question and returns the main query.
2. `POST /api/query/counterfactual-question` takes your question and the main query and returns an example
   counterfactual question, for instance "What helps first-year students stay enrolled?". This is the text shown
   in the amber block.
3. `POST /api/query/counterfactual` takes your question, the main query, **that counterfactual question** and the
   counterfactual queries used so far, and returns new search terms that differ from all of them.

Calls 2 and 3 run one after the other for each page, so the question is written first and used in the request
for the search terms.

The client asks for a fresh counterfactual question and query for each page you open, passing the earlier pages'
questions and queries so the new ones are different. Pages you have already visited keep theirs. Results already shown in the main list are left out of the amber block.

A page is only shown once everything for it has arrived: the main results, the counterfactual question and query,
and their results. Until then you see a loading notice. If the main search fails, its error appears immediately and the
amber block is not shown. If only the counterfactual fails, the main results appear with an error and a
"Try again" button in the amber block.

The query text is sent to OpenAlex exactly as written. Nothing is translated.
**OpenAlex rejects `*` wildcards in its default search**, so the AI is told not to use them; if you type one by
hand you will see OpenAlex's error.
Search results are limited to works with an abstract whose language is English.

## Rate limits and caching

OpenAlex limits queries with more than 5 AND / OR / NOT operators to 5 requests per second, and nearly every
AI-written query is over that. Each page needs two OpenAlex searches (the main results and the counterfactual
results), so the server protects itself:

- **Cache:** every OpenAlex search is remembered in server memory for 15 minutes, keyed by query, page, filters
  and sort. Going back to a page you have seen sends nothing to OpenAlex. Identical searches that arrive at the
  same moment are merged into one request. Failures are never cached.
- **Spacing:** requests to OpenAlex start at least 250 ms apart (at most 4 per second), across all visitors.
- **Retry:** a 429 is retried up to twice after a pause (OpenAlex's `Retry-After`, otherwise 1 second). If it still
  fails you see a plain message asking you to wait a few seconds.

The AI-written question and query for each page are also kept in the browser, so revisiting a page makes no AI
calls either. The numbers are constants at the top of `server.js` (`OPENALEX_MIN_GAP_MS`, `OPENALEX_RETRIES`,
`SEARCH_CACHE_TTL_MS`, `SEARCH_CACHE_MAX_ENTRIES`). The cache is cleared when the server restarts.

## Interaction logging

Set `LOG_DIR` in `.env` to a folder outside this project, then start each session at `/?pid=P01` (letters,
digits, `_` and `-`). Events are appended to `LOG_DIR/P01.jsonl`, one JSON object per line. The ID is remembered
by the browser until another `?pid=` is opened, so always start the next participant with their own link. Without
one, events go to `unassigned.jsonl`. The server prints the log folder, or `OFF`, when it starts.

| Event | Recorded |
| --- | --- |
| `build_submitted` | The question, before the AI is called |
| `search` | `trigger` (`build`, `manual`, `filter`, `sort`, `page`, `retry`, `url`, `demo`), query, question, page, filters, sort. `url` searches also have `source` and `navigation` (`reload` marks a refresh) |
| `results_shown` | Paper IDs in order, and the counterfactual question, query and IDs |
| `result_clicked` | Paper, list (`main` or `counterfactual`), page, rank, title or button link |
| `new_tab_opened` | Which control (`build-tab`, `search-tab`, `counterfactual`), query, question |
| `search_error` | Stage (`build`, `main`, `counterfactual`) and message. `hidden` marks a counterfactual the participant was never shown |

`searchId` counts within a tab, so identify a search by `tabId` and `searchId` together. Sort a tab's events by
`seq`: requests can reach the server out of order. Links opened from the right-click menu are not recorded.

## Demo mode

`npm run demo` (or `--demo`) serves canned queries and five sample papers with no AI or network calls. The
abstracts in demo mode are written for the demo and are not the papers' real abstracts. Demo mode is switched on
only by that flag. It is never a fallback: if OpenAlex or the AI is unreachable, regular users see an error.

## Notes

- ESLint is pinned to version 9 because `eslint-plugin-react` does not support ESLint 10 yet.
- The OpenAI model id `gpt-5.5` and the Ollama tag `gemma4` were confirmed from secondary sources only.
  If either is wrong for your account, change the constant in `server.js`.
