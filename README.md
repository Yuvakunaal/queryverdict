# QueryVerdict

**Your query passed. Did your data?**

[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE) ![Version 1.1.0](https://img.shields.io/badge/version-1.1.0-informational.svg)

> **Status: version 1.1.0, runs locally, not deployed yet.** The application is complete for its first scope and runs on your machine (see [Run it locally](#run-it-locally)). Licence and third-party notices are in place for distribution; a public site follows once browser support and dataset limits are confirmed by measurement.

Run, explore, debug, verify and share SQL, entirely in your browser. QueryVerdict is a browser-native SQL workspace for investigating joins. A join can run without an error and keep the row count you expected while some rows were copied and others dropped. QueryVerdict measures what one join did, key by key, and checks it against the join rules you declare. Your files are read in your browser tab: no backend, no account, no install.

## What works today

**Verdict, the join check**

- **Analyze** checks the statement at the cursor (or the selection), the same SQL Run SQL runs. For a supported join it reports exact counts of matched, multiplied and dropped rows on each side (validated against the engine), NULL keys, duplicate keys, sample keys (at most five per kind), and checks your declared expectations: relationship, no row loss, no fan-out and output row count.
- The Verdict tab shows what Run SQL did beside what Analyze found, then tabs for Overview, Findings (filter chips with counts), Join, Expectations, Witnesses and Coverage. **Query Flow** draws the analysed join (inputs, join, output) with the measured counts.
- A report stays current while the analysed statement, the data and the expectations are unchanged; anything else marks it historical, and a historical report never shows a current violation.
- **Evidence:** a privacy-conscious summary and a version-stamped diagnostic SQL script, copied only after a preview; the report exports as Markdown or JSON.

**Query checks (the whole query)**

- After Analyze, the **Checks** tab counts every step of the query (CTEs, joins, WHERE, grouping, DISTINCT, LIMIT and more) and flags suspicious patterns such as totals inflated by a join, WHERE undoing a LEFT JOIN, NOT IN with NULLs, dirty keys and arbitrary LIMITs, each with measured evidence. It is not proof a result is right: Coverage lists what was checked.
- Row journey and row flow, tracing a result row to its source rows, and a practice gallery of eleven traps.

**The SQL workspace**

- **Folders:** keep each project's tables apart, like Snowflake schemas. Only the active folder's tables can be queried, analysed or suggested; reaching another folder is refused before anything runs.
- **Datasets:** import CSV, TSV, JSON, NDJSON and Parquet files, or paste or type CSV-like text or JSON, as tables of the active folder; inspect schema and a bounded preview. JSON numbers with a fraction or exponent are read as DOUBLE (about 15–17 significant digits); the import dialog says so.
- **Editor:** DuckDB SQL (DuckDB 1.5.4 compiled to WebAssembly) in worksheets (tabs that keep drafts across reloads), Run SQL on the statement at the cursor or the selection, suggestions for tables (with row counts) and columns (with types, also after an alias), Format SQL, command palette (Ctrl/Cmd K), query history.
- **Results:** bounded result grid, bar and line charts, CSV, TSV and JSON export, Execution Details and Messages, cancellation and recovery after an engine restart.
- **Profiler:** NULLs, distinct values, minimum, maximum, common values and a histogram per column, computed when you choose Profile.
- **Data quality rules:** declare a column unique, not null, non-negative or within a range, and check it against the data.
- **Settings:** editor, results, export and behaviour choices, kept only when changed.
- **CaseLink sharing:** share a workspace (SQL, chosen tables, the last result) or a Verdict investigation as a link or a `.qvcase` file. Each table is shared as schema only, an exact snapshot, a reduced case that keeps the finding, or with values replaced; you see the exact contents before anything is created. The recipient opens it in an isolated folder, runs nothing until asked, and can reproduce an investigation independently. No server is involved: the case lives in the link fragment or the file.
- **Beyond one query:** likely relationships between tables, column data-quality flags, an import column-type report, folder rename and table moves, sortable results, and copy as TSV or Markdown.
- **Locked-down engine:** statements that change engine settings or reach the network or files you did not import are refused.
- **Demo:** two small synthetic tables and an example query, loaded with one action.

**Supported for Verdict:** a single SELECT of columns (or `*`) from two tables in the session, with an INNER or LEFT JOIN on equality between key columns of the same integer type (one or more columns, `ON` or `USING`). Anything else (WHERE, GROUP BY, ORDER BY, CTEs, subqueries, several joins, RIGHT/FULL joins, text keys, views) is reported as unsupported with the reason, never as passing; Run SQL can still run such queries, within the engine lockdown and result limits.

**Limitations:** Verdict measures one join and the rules you declare; it does not prove a query correct, check business metrics or rewrite SQL. Analyze reads one statement at a time. Results and reports are never stored. Kept in the browser: your theme, worksheet SQL (drafts and saved) and query history, which can be turned off in Settings, and, only if you turn on **Keep imported datasets in this browser**, copies of imported files in the browser's private file storage (OPFS), restored after a reload. Nothing is uploaded. Dataset size limits are provisional until measured (M15).

## Demo

Open the app and choose **Try the demo** (or **Load demo** in an empty workspace). It imports two bundled files as session tables, `orders` (8 rows) and `customers` (9 rows), puts an example query in the editor and declares one example expectation (no left fan-out). Run SQL and Analyze stay separate actions. The example join returns 8 rows from 8 orders, but two orders appear twice (customers 102 and 105 each have two rows) while two orders are dropped (customer 107 has no customer row, and one order has a NULL key); customer 109 has no order. The example expectation is violated. If the workspace already has SQL, expectations or datasets, the demo asks before replacing anything and never removes your datasets.

**Demo data.** The files [`src/demo/orders.csv`](src/demo/orders.csv) and [`src/demo/customers.csv`](src/demo/customers.csv) are original synthetic data made for this project by [`scripts/fixtures/make_demo.py`](scripts/fixtures/make_demo.py); every value is invented and describes no real customer, order or organisation. The generator is deterministic (`python3 scripts/fixtures/make_demo.py --check` verifies the committed files) and also writes the independently computed answers to [`tests/fixtures/demo/expected.json`](tests/fixtures/demo/expected.json). The demo data is distributed under the same MIT licence as the rest of the repository (see [Licence](#licence)).

## Documentation

**Using it:** [User guide](docs/USER_GUIDE.md) · [Privacy](docs/PRIVACY.md). Both are also inside the app: open **Docs** on the landing page, or the book icon in the workspace.

**Contributing:** [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md) · [Release checklist](docs/RELEASE_CHECKLIST.md) · [Agent and contributor rules](AGENTS.md)

**How it is built:** [Architecture](docs/ARCHITECTURE.md) · [UI specification](docs/UI_SPECIFICATION.md) · [Design system](docs/DESIGN_SYSTEM.md) · [Testing strategy](docs/TESTING_STRATEGY.md) · [All documents](docs/README.md)

## Run it locally

The production application is at the repository root (the research spike in `spikes/` is separate and excluded).

```bash
npm ci
npm run build && npm run preview   # http://127.0.0.1:4173/queryverdict/ (landing page; the workspace is #/workspace)
```

## Development

Requirements: Node.js 24 (see `.nvmrc`) and npm.

```bash
npm ci                    # install exact, locked dependencies
npm run dev               # development server: http://127.0.0.1:5173/queryverdict/
npm run typecheck         # strict TypeScript (app and tooling configs)
npm run lint              # ESLint + resolved import-boundary check
npm run check:repo        # forbidden files, oversized files, known credential formats
npm test                  # unit tests (Vitest)
npm run vendor            # download + SHA-256-verify DuckDB extensions into public/duckdb-ext/ (build time only)
npm run build             # type-check, vendor extensions, production build to dist/, artifact check
npm run preview           # serve dist/ at http://127.0.0.1:4173/queryverdict/
npm run build:harness     # test-only harness build to dist-harness/ (never deployed)
npm run test:e2e          # browser tests (Playwright: Chromium, Firefox, WebKit)
npm run notices           # licence inventory to build/notices.json (--release fails on anything unresolved)
npm run notices:write     # regenerate THIRD_PARTY_NOTICES.md (npm packages + pinned upstream engine texts)
npm run notices:fetch     # re-fetch the upstream engine licence texts and verify their SHA-256
python3 -m unittest discover -s tests/oracle   # brute-force oracle and demo-fixture tests
python3 scripts/fixtures/make_demo.py --check  # demo files match the generator
```

The first build downloads two DuckDB extensions (parquet, json) from extensions.duckdb.org and checks them against `scripts/extensions.lock.json`; at runtime the app loads them only from its own origin. Browser tests need Playwright's browsers: `npx playwright install chromium firefox webkit` (locally the Chromium project uses an installed Google Chrome instead; CI installs Playwright's Chromium).

## Project structure

```text
src/
  app/          bootstrap, App shell, Studio wiring, settings, links
  core/         engine session, datasets, query runner, verdict analyzer, profiling, quality rules (no React)
  features/     UI by feature: workspace, editor, explorer, results, verdict, profiler, quality, export, studio, landing, demo
  stores/       small observable stores (workspace, worksheets, history, reports, analyses, …)
  ui/           shared components (Button, Dialog, Tabs, MenuButton, Table, Tree, …)
  styles/       design tokens and CSS per area
  demo/         the two bundled synthetic demo tables
harness/        test-only build that exposes stores to browser tests (never deployed)
tests/          unit (Vitest), e2e (Playwright), oracle (Python brute-force checks), fixtures
scripts/        build checks: artifact, boundaries, repository, notices, extension vendoring
licenses/       upstream licence texts for the engine, pinned and hash-verified
.github/        CI, issue and pull request templates
docs/           vision, PRD, architecture, UI and design specs, decisions, progress, evidence
spikes/         feasibility research (separate from the application)
test_datasets/  small synthetic CSVs for trying Verdict by hand
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the shared rules in [AGENTS.md](AGENTS.md) first: correctness findings follow a strict taxonomy, an unanalysed or unsupported query is never reported as passing, and every change comes with tests.

## Licence

[MIT](LICENSE) © 2026 Yuvakunaal.

QueryVerdict redistributes third-party software, each part under its own licence: the DuckDB engine and its bundled components, Apache Arrow, RapidJSON, and the JavaScript packages in the bundle. Their texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), which ships with the site as `THIRD_PARTY_NOTICES.txt` (linked from the footer). The engine's texts come from the upstream repositories at pinned versions ([licenses/upstream](licenses/upstream/sources.json)), because the npm package ships none.
