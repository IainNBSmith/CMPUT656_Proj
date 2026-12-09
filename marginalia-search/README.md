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

- `DISPLAY_NAME`: the name in the header and browser tab. Currently `"Article Search"`.
- `DISPLAY_LOGO`: optional image path or URL. When set it replaces the name and the default mark.
  Put a file in a `public/` folder and use `'/your-logo.svg'`.
- `REVEAL_COMPLEX_FEATURES`: `true` shows the Save and Cite buttons and the green "Open access" label on result
  cards. `false` (current) hides all three. The "Open access only" filter stays either way.
- `DO_COUNTERFACTUAL_QUERIES`: `true` (default) shows the amber counterfactual block on every page. `false` hides it.
- `STUDY_MODE`: `false` (current) uses `DO_COUNTERFACTUAL_QUERIES`. `true` ignores it and takes each participant's
  condition from the participant list instead (see "Running a participant study").
- `ALWAYS_RUN_COUNTERFACTUAL_QUERIES`: only matters when `DO_COUNTERFACTUAL_QUERIES` is `false`. `true` (default)
  still runs the counterfactual AI calls and search on every page, without showing them, so both settings wait on
  the same work. `false` runs none of it, and results appear as soon as the main search returns.

**Backend** (constants at the top of `server.js`)

- `USE_REMOTE_PROVIDER`: `true` calls OpenAI (`OPENAI_MODEL`, currently `gpt-6-luna`, key in `OPENAI_API_KEY`).
  `false` calls a local Ollama server (`OLLAMA_MODEL`, default `gemma4`, at `OLLAMA_BASE_URL`).
  For Ollama, run `ollama pull gemma4` first.
- `ABSTRACT_UNAVAILABLE_TEXT`: shown when OpenAlex has no abstract for a paper.
- `MAX_PAGES`: how many pages of results can be opened (currently `10`). The server enforces it and tells the
  front end through `/api/config`, so this is the only place to change it. OpenAlex itself stops at 10,000
  results, so values above `1000` (at 10 results per page) will be rejected by OpenAlex.

**Prompts** (`prompts/`): every instruction sent to the AI is a plain text file here. Edit and save; no restart
is needed. See `prompts/README.md` for what each file does and which `{{placeholders}}` it may use.

**Environment** (`.env`): `PORT`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL`, `OPENALEX_API_KEY` (optional but
recommended), `OPENALEX_MAILTO` (optional), `LOG_DIR` (optional, see below), `PARTICIPANTS_CSV` (optional, see below).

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

Set `LOG_DIR` in `.env` to a folder outside this git repository, then start each session at `/?pid=P01` (letters,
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

## Running a participant study

### One-time setup

1. Run `npm ci`.
2. In `.env`, set a working `OPENAI_API_KEY` and an absolute `LOG_DIR` **outside the git repository**, for example
   `LOG_DIR=G:/study-logs`. The server only rejects folders inside `marginalia-search`, so another folder in the
   repository is accepted, and could be committed.
3. Give each participant a pseudonymous ID. Keep the list linking names to IDs somewhere else. IDs that differ only
   in capitals share one file on Windows.

### Choosing the condition

**With a participant list (recommended).** Set `STUDY_MODE = true` in `src/config.js` and run `npm run build`.
Each participant's condition then comes from `participants.csv` in this folder, or from the file named by
`PARTICIPANTS_CSV` in `.env`:

```
participant_id,counterfactual
P-01,true
P-02,false
```

- `counterfactual` may be `true`/`false`, `yes`/`no` or `1`/`0`. IDs must match the `?pid=` exactly, including
  capitals. A file saved from Excel works.
- The list is read on every page load, so participants can be added during the study without a restart. The
  condition is fixed when a tab opens; tabs opened from it look the ID up again.
- A link with no ID, an ID not in the list, or a broken list shows "This link could not be matched to a study
  participant" instead of the search page. The server says what is wrong when it starts and in the browser console.
- Both conditions can run on one server at the same time.
- The list is the record of each participant's condition: the logs do not include it. Keep a copy with the logs.
- The included `participants.csv` holds two test IDs. Replace it, or point `PARTICIPANTS_CSV` at your own list.
  In `npm run dev`, files in this folder can be downloaded, including the list, so run sessions with `npm start`.

**Without a list.** With `STUDY_MODE = false`, the whole build uses one condition:

| Condition | `DO_COUNTERFACTUAL_QUERIES` | `ALWAYS_RUN_COUNTERFACTUAL_QUERIES` |
| --- | --- | --- |
| Counterfactuals shown | `true` | either |
| Control, with matching waits | `false` | `true` |
| Control, without matching waits | `false` | `false` |

Change these, run `npm run build` and refresh any open page. Do not rebuild during a session. The logs do not
record the condition, so write it down for each participant. To run both conditions at once, use two copies of the
project with different `PORT` values. They do not share the OpenAlex limit (4 requests per second each), so
OpenAlex may return more 429 errors.

**Either way:**

- `ALWAYS_RUN_COUNTERFACTUAL_QUERIES` applies to every participant without counterfactuals.
- A hidden counterfactual that fails can change the wait. It is logged as a `search_error` with `hidden: true`.
- Keep the AI model and the files in `prompts/` unchanged for the whole study, or record what each participant used.

### Before each session

1. Run `npm start`, not `npm run dev`. Check that it prints the log folder rather than `Interaction logs: OFF`:
   with logging off, the app looks normal but nothing is saved.
2. Open `/?pid=TEST`, build a query and click a result. This also checks the OpenAI key. With `STUDY_MODE`, check
   that the server printed the number of participants, and add a `TEST` row to the list (or test with a real ID).
3. Check that `TEST.jsonl` in the log folder has new lines, then delete that file.

### During a session

- Start every participant with their own link, such as `http://localhost:3000/?pid=P01`.
- Ask participants not to use "Open in new tab" from the right-click menu on results: those openings are not logged.
- Afterwards, check that the participant's file has events and that `unassigned.jsonl` has no new ones.

### Two participants at once

One server process can handle both. Each participant needs a separate device or a separate browser profile. Two
windows of one profile, including two incognito windows, share the stored ID, so new tabs can be logged under the
wrong participant. Run a single server process (no cluster mode): each has its own cache and OpenAlex limit.

**On a lab network:**

1. Allow Node through the firewall, on private networks only.
2. Find the computer's address (`ipconfig` on Windows).
3. Open `http://<address>:3000/?pid=P01` and `http://<address>:3000/?pid=P02` on the two devices.

This is unencrypted and has no password. Anyone on the network could use your OpenAI credit or write log entries,
so use a network you control.

**Over the internet:** put HTTPS and a password in front of the app, which has neither. For example, with Caddy:

```
study.example.ca {
  basic_auth {
    participant <output of: caddy hash-password>
  }
  reverse_proxy localhost:3000
}
```

The app listens on every network interface, so also block port 3000 from outside. Random IDs (`k7Qm2x`) are harder
to guess or mistype than `P01`.

### Participant data

- The app does not log IP addresses or browser details, but **a proxy or hosting provider might**. Queries and `pid`
  are in the addresses, so an ordinary access log stores them beside the IP address. Caddy keeps no access log
  unless told to.
- Participants' text can identify them. Questions and queries go to OpenAI (unless you use Ollama) and queries go to
  OpenAlex, in the control condition too. Check that your ethics approval and consent form cover this, and where
  the logs are stored.
- Limit who can open the log folder, and back it up securely.

### Analysing the logs

- All times are UTC. Compare participants by `serverTime`; measure time within a tab by `clientTime`.
- `prompt` is whatever was in the question box, so it may not match a typed query.
- "Use as main search" opens a new tab with its own `tabId`, default filters and sort, and the **AI-written**
  counterfactual question as its `prompt`. Building from it unedited logs that text in `build_submitted`.
- Count these hand-offs from `search` events with source `counterfactual` and navigation `navigate`. This includes
  links opened from the right-click menu, which have no `new_tab_opened`. The log does not say which tab opened
  which, so match them by query and time.
- The amber papers usually reappear near the top of the new tab's results.
- `results_shown` has `counterfactual: null` when counterfactuals are hidden and also when one failed. A failure has
  a `search_error` as well.
- A `search` with no `results_shown` failed, was replaced by a newer search, or was left before it finished.

Wait time for each search, with pandas:

```python
import pandas as pd

log = pd.read_json('P01.jsonl', lines=True)
log['time'] = pd.to_datetime(log['clientTime'])
log['searchId'] = log['data'].map(lambda data: data.get('searchId'))
key = ['pid', 'tabId', 'searchId']
start = log[log['event'] == 'search'].set_index(key)['time']
shown = log[log['event'] == 'results_shown'].set_index(key)['time']
wait_seconds = (shown - start).dt.total_seconds()
```

This starts when the search does, so it leaves out the AI call made by "Build query". Measure from `build_submitted`
to include it.

## Demo mode

`npm run demo` (or `--demo`) serves canned queries and five sample papers with no AI or network calls. The
abstracts in demo mode are written for the demo and are not the papers' real abstracts. Demo mode is switched on
only by that flag. It is never a fallback: if OpenAlex or the AI is unreachable, regular users see an error.

## Notes

- ESLint is pinned to version 9 because `eslint-plugin-react` does not support ESLint 10 yet.
- If the OpenAI model id or the Ollama tag is not available to you, change the constant in `server.js`.
