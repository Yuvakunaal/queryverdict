# QueryVerdict

**Your query passed. Did your data?**

[![CI](https://github.com/Yuvakunaal/queryverdict/actions/workflows/ci.yml/badge.svg)](https://github.com/Yuvakunaal/queryverdict/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
![Version 1.1.0](https://img.shields.io/badge/version-1.1.0-informational.svg)
![Runs in the browser](https://img.shields.io/badge/backend-none-success.svg)

QueryVerdict is a SQL workspace that runs entirely in your browser tab and measures what your query did to your rows. A query can run without an error and still be wrong: a join copies some rows and drops others, a total counts a payment twice, one NULL makes `NOT IN` return nothing. QueryVerdict counts each step with DuckDB and shows you the evidence.

No backend. No account. Your files are never uploaded.

[Quick start](#quick-start) · [What it finds](#what-it-finds) · [Features](#features) · [Limits](#what-it-does-not-do) · [User guide](docs/USER_GUIDE.md) · [Privacy](docs/PRIVACY.md)

![Query checks on a revenue query: the row journey shows a join growing 200 purchases to 206 rows, and a finding shows the total counting purchases twice](docs/images/checks.png)

## The problem, in one query

```sql
SELECT p.channel, sum(p.total) AS revenue
FROM purchases AS p
JOIN payments AS m ON m.purchase_id = p.purchase_id
GROUP BY p.channel;
```

It runs. It returns three tidy rows. But some purchases were paid in two parts, so the join repeats them before `SUM` adds them up. On the bundled practice data, QueryVerdict measures the query at **11134.00** where counting each purchase once gives **9004.00**.

You can open this exact example, and its fix, from **Practice traps** in the app.

## Quick start

You need [Node.js 24](.nvmrc) and npm.

```bash
git clone https://github.com/Yuvakunaal/queryverdict.git
cd queryverdict
npm ci
npm run build && npm run preview
```

Open <http://127.0.0.1:4173/queryverdict/>, then try one of these:

- **Try the demo:** two small tables and a join whose row count looks right and is not. It is run and analyzed for you: 8 rows in, 8 rows out, 2 duplicated, 2 dropped.
- **Try the broken revenue query:** a split-payment join that reports 11,134 where 9,004 is expected, with the duplicated purchases and the corrected query one click away.
- **Practice traps:** eleven common mistakes, each as a broken query beside its fix.
- **+ Import:** your own CSV, TSV, JSON, NDJSON or Parquet files, or pasted rows.

The first build downloads two DuckDB extensions (`parquet`, `json`) and checks them against recorded SHA-256 hashes. At run time the app loads everything from its own origin.

> **Status:** version 1.1.0, with Query checks and the features around them added since ([changelog](CHANGELOG.md)). It runs locally and is not deployed yet. A public site follows once browser support and dataset limits are confirmed by measurement.

## What it finds

QueryVerdict has two analyses. Both start from **Analyze**. When Verdict does not support a query but the checks can measure it, the Checks tab opens and says that no join was measured.

| | **Verdict** | **Query checks** |
|---|---|---|
| Looks at | One join between two tables | The whole query, step by step |
| Gives | Exact, cross-validated counts and a check of the rules you declare | Suspicious patterns and observations, each with measured evidence |
| Accepts | `SELECT` of columns from two tables, `INNER` or `LEFT JOIN` on same-typed integer keys | CTEs, subqueries in `FROM`, any number of joins, `WHERE`, grouping, `HAVING`, `QUALIFY`, `DISTINCT`, set operations, `LIMIT` |
| Otherwise | Says the query is unsupported and why | Lists what it did not check |

Query checks look for, among others:

| Area | Examples |
|---|---|
| Joins | Totals inflated by repeated rows, many-to-many matches, repeated identifiers in a lookup table, rows silently dropped, keys that differ only by spaces or case, text joined to numbers |
| Filters and NULLs | `WHERE` undoing a `LEFT JOIN`, `NOT IN` meeting a NULL, `= NULL`, rows whose condition is unknown |
| Results | `LIMIT` without `ORDER BY`, `DISTINCT` hiding copies, `AVG` skipping NULLs, one value grouped under several spellings, `TRY_CAST` failures, the step where an empty result lost its rows |

Neither analysis proves a query correct. Findings are something to look at, and a report always says what was not checked. An unsupported or unanalysed query is never reported as passing.

## Features

### Verdict: what one join did

![A Verdict showing an expectation violated: the result has as many rows as the input, but two rows appear twice and two are missing](docs/images/verdict.png)

- Exact counts of matched, multiplied and dropped rows on each side, NULL and duplicate keys, and sample keys behind each number.
- **Expectations** you declare (relationship, no row loss, no fan-out, output row count) are held, violated with evidence, or unchecked with a reason.
- A report becomes **historical** as soon as the statement, the data or the expectations change.
- Copy a summary or a diagnostic SQL script after previewing it; export as Markdown or JSON.

### Query Flow: the join as a picture

![Query Flow drawing the two inputs, the join and the output with measured row counts on each](docs/images/query-flow.png)

### Row tracing: where a result row came from

![A traced result row listing its source rows, with repeated purchases highlighted](docs/images/trace.png)

Trace a result row back to its source rows and see which ones are repeated. Where the data cannot say which row it was, the rows are labelled candidates; where a row cannot be attributed reliably, tracing refuses and says why.

### Practice traps: learn the mistakes

![The practice gallery of broken queries and their fixes](docs/images/practice-traps.png)

### The workspace

- **Editor:** DuckDB SQL (DuckDB 1.5.4 compiled to WebAssembly) in worksheets, with suggestions, Format SQL, a command palette (Ctrl/Cmd K) and query history.
- **Folders:** keep each project's tables apart, like schemas in Snowflake. Queries can read only the active folder. Folders can be renamed and tables moved; anything a copy would lose is refused.
- **Results:** sortable grid with column statistics and highlighted stray spaces, bar and line charts, CSV, TSV and JSON export, copy as TSV or Markdown, cancellation and recovery after an engine restart.
- **Data:** import files or pasted text, see why each column got its type, find likely relationships between tables, see them as a map and write the join.
- **Profiler and rules:** NULLs, distinct values, ranges, common values, histograms and data-quality flags; rules such as unique or not null, checked against the data.
- **CaseLink:** share a query with chosen tables, or a Verdict investigation, as a link or a `.qvcase` file. You review the exact contents first. The recipient opens it in an isolated folder, runs nothing until asked, and can reproduce the finding.
- **Comfort:** light and dark themes, accent colours, density and font settings, animations you can turn off, full keyboard use and narrow-screen layouts.

## Your data stays yours

- Files and results are processed in the tab. There is no server, account, cookie, analytics or tracking.
- Before any SQL runs, the engine is locked down: no network access, and only the files you imported can be read.
- A few conveniences are kept in the browser (theme, settings, folder names, worksheet SQL, query history, and imported files only if you turn that on). Results and reports are never stored.
- The one way data leaves the tab is a CaseLink or case file that you create and share yourself.

Every stored item is listed in [Privacy](docs/PRIVACY.md). How the guarantees are enforced and tested is in the [security policy](SECURITY.md).

## What it does not do

- It does not prove a query correct, check business metrics or rewrite your SQL.
- Verdict covers one join of the shape above. Query checks refuse queries they cannot repeat faithfully, such as those using random samples, volatile functions or views.
- Analyze reads one statement at a time.
- Current limits include 50 MiB of imported files, 1,000 rows shown per result and a 30-second analysis time. They are provisional until measured; see [Limits](docs/USER_GUIDE.md#limits).
- Not yet verified: native Safari, screen readers and real 200 % zoom.

## How it works

```mermaid
flowchart LR
  F[Your files or pasted rows] --> E
  Q[Your SQL] --> E
  subgraph Tab[Your browser tab]
    E[DuckDB-WASM in a worker<br/>locked down] --> R[Results, charts, profiles]
    E --> P[DuckDB parse tree]
    P --> V[Verdict<br/>one join, cross-validated]
    P --> C[Query checks<br/>read-only probes per step]
  end
  R -. only if you choose .-> S[CaseLink or .qvcase]
  V -. only if you choose .-> S
```

QueryVerdict does not guess from the text of your SQL. It reads DuckDB's own parse tree, builds read-only measurements from it, and lets DuckDB count. The application is React and TypeScript, built with Vite; the engine, analyses and storage logic in `src/core` do not depend on React.

## Development

```bash
npm run dev               # development server: http://127.0.0.1:5173/queryverdict/
npm run typecheck         # strict TypeScript (app and tooling configs)
npm run lint              # ESLint and the import-boundary check
npm run check:repo        # forbidden files, oversized files, known credential formats
npm test                  # unit tests, including real-engine tests (Vitest)
npm run build             # type-check, notices, extensions, production build, artifact check
npm run preview           # serve dist/ at http://127.0.0.1:4173/queryverdict/
npm run test:e2e          # browser tests in Chromium, Firefox and WebKit (Playwright)
python3 -m unittest discover -s tests/oracle   # brute-force oracle for Verdict and demo fixtures
python3 scripts/fixtures/make_demo.py --check  # demo files match their generator
```

Browser tests need Playwright's browsers: `npx playwright install chromium firefox webkit`. Locally the Chromium project uses an installed Google Chrome; CI installs Playwright's Chromium. The full browser suite takes about 40 minutes on a laptop.

Maintenance scripts: `npm run vendor` (download and verify the DuckDB extensions), `npm run build:harness` (test-only build, never deployed), `npm run notices`, `notices:write` and `notices:fetch` (licence inventory and texts).

### Hosting it

`npm run build` writes a static site to `dist/`. It is built for one path, and opens blank if served from another:

| Where | Build with |
|---|---|
| GitHub Pages project site, `…/queryverdict/` | `npm run build` (the default) |
| Vercel | `npm run build` (it uses `/` there) |
| Any other domain root | `QV_BASE_PATH=/ npm run build` |

After deploying, check the real address:

```bash
node scripts/check-host.mjs https://your-site.example/
```

It reads the page, its scripts and styles, both engine WebAssembly files and workers, the four pinned extensions, the licence, the notices and the favicon. It fails when one is missing or answered with an HTML fallback page, has the wrong content type, an extension differs from its pinned hash, or a script, style or engine file is sent uncompressed. It reads files only: **it does not run the app**, so also run both examples in a browser on the deployed site.

The engine is about 36 MB, or 8 MB compressed, so compression decides how long a first visit takes.

For social previews, give the public address at build time: `QV_PUBLIC_URL=https://your-site.example/ npm run build` (its path must be the base path). Without it, no absolute social image address is written. The card is drawn by `node scripts/social-card.mjs`.

## Project structure

```text
src/
  app/          bootstrap, App shell, wiring, settings, links
  core/         no React: engine session, datasets, query runner, verdict, insight (Query checks),
                profiling, quality rules, cases (CaseLink)
  features/     UI by feature: workspace, editor, explorer, results, verdict, checks, practice,
                profiler, quality, cases, export, studio, landing, docs, demo, settings
  stores/       small observable stores
  ui/           shared components
  styles/       design tokens and CSS per area
  demo/         synthetic demo and practice data
tests/          unit (Vitest), e2e (Playwright), oracle (Python), fixtures
harness/        test-only build that exposes stores to browser tests (never deployed)
scripts/        build checks: artifact, boundaries, repository, notices, extension vendoring
licenses/       upstream engine licence texts, pinned and hash-verified
docs/           user guide, privacy, architecture, specifications and project records
spikes/         early feasibility research, separate from the application
test_datasets/  small synthetic CSVs for trying Verdict by hand
```

## Documentation

| For | Read |
|---|---|
| Using the app (also inside it, under **Docs**) | [User guide](docs/USER_GUIDE.md) · [Privacy](docs/PRIVACY.md) |
| Contributing | [Contributing](CONTRIBUTING.md) · [Agent and contributor rules](AGENTS.md) · [Security policy](SECURITY.md) |
| Releases | [Changelog](CHANGELOG.md) · [Release checklist](docs/RELEASE_CHECKLIST.md) |
| How it is built | [Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md) · [Testing strategy](docs/TESTING_STRATEGY.md) · [All documents](docs/README.md) |

## Demo data

The [demo files](src/demo/orders.csv) and the practice shop are original synthetic data made for this project. Every value is invented and describes no real person or organisation. The demo generator, [`make_demo.py`](scripts/fixtures/make_demo.py), is deterministic and also writes independently computed answers that the tests compare against. The practice shop is generated inside the engine by [`practice.ts`](src/demo/practice.ts).

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Correctness comes before features: findings follow a strict taxonomy, an unanalysed query is never reported as passing, and every change comes with tests.

## Licence

[MIT](LICENSE) © 2026 Yuvakunaal.

QueryVerdict redistributes third-party software, each part under its own licence: the DuckDB engine and its bundled components, Apache Arrow, RapidJSON and the JavaScript packages in the bundle. Their texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), which ships with the site. The engine's texts come from the upstream repositories at pinned versions ([sources](licenses/upstream/sources.json)).

The interface animations come from [Animate UI](https://github.com/imskyleen/animate-ui), which is licensed *MIT with Commons Clause*: it may be used as part of an application, but its components may not be sold or redistributed on their own. That condition applies to those components, not to QueryVerdict's own code.

Diagrams are drawn with [React Flow](https://reactflow.dev/) (MIT).
