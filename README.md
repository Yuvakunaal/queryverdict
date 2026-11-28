# QueryVerdict

**Your query passed. Did your data?**

> **Status: pre-release, not deployed.** The browser application works locally (see [Run it locally](#run-it-locally)); there is no public site yet. Browser support, dataset size limits and accessibility are qualified before the first release (M14–M15).

QueryVerdict is a browser-native SQL workspace for investigating joins. A join can run without an error and keep the row count you expected while some rows were copied and others dropped. QueryVerdict measures what one join did, key by key, and checks it against the join rules you declare. Your files are read in your browser tab: no backend, no account, no install.

## What works today

- **Local datasets:** import CSV and Parquet files as session tables; inspect schema and a bounded preview.
- **SQL:** a DuckDB SQL editor (DuckDB 1.5.4 compiled to WebAssembly) with bounded results, cancellation and recovery after an engine restart. SQL runs inside a locked-down engine: statements that change engine settings or reach the network or files you did not import are refused.
- **Verdict (Analyze):** for a supported join, exact counts of matched, multiplied and dropped rows on each side (validated against the engine), NULL keys, duplicate keys, sample keys (at most five per kind), and checks of declared expectations: relationship, no row loss, no fan-out and output row count.
- **Evidence copy:** a privacy-conscious summary and a version-stamped diagnostic SQL script, copied only after a preview.
- **Demo:** two small synthetic tables and an example query, loaded with one action.

**Supported for Verdict:** a single SELECT of columns (or `*`) from two tables in the session, with an INNER or LEFT JOIN on equality between key columns of the same integer type (one or more columns, `ON` or `USING`). Anything else (WHERE, GROUP BY, ORDER BY, CTEs, subqueries, several joins, RIGHT/FULL joins, text keys, views) is reported as unsupported with the reason, never as passing; Run SQL can still run such queries, within the engine lockdown and result limits.

**Limitations:** Verdict measures one join and the rules you declare; it does not prove a query correct, check business metrics or rewrite SQL. Your data is not saved: reloading the tab clears the workspace (only your light or dark theme choice is kept in the browser). Dataset size limits are provisional until measured (M15).

## Demo

Open the app and choose **Try the demo** (or **Load demo** in an empty workspace). It imports two bundled files as session tables, `orders` (8 rows) and `customers` (9 rows), puts an example query in the editor and declares one example expectation (no left fan-out). Run SQL and Analyze stay separate actions. The example join returns 8 rows from 8 orders, but two orders appear twice (customers 102 and 105 each have two rows) while two orders are dropped (customer 107 has no customer row, and one order has a NULL key); customer 109 has no order. The example expectation is violated. If the workspace already has SQL, expectations or datasets, the demo asks before replacing anything and never removes your datasets.

**Demo data.** The files [`src/demo/orders.csv`](src/demo/orders.csv) and [`src/demo/customers.csv`](src/demo/customers.csv) are original synthetic data made for this project by [`scripts/fixtures/make_demo.py`](scripts/fixtures/make_demo.py); every value is invented and describes no real customer, order or organisation. The generator is deterministic (`python3 scripts/fixtures/make_demo.py --check` verifies the committed files) and also writes the independently computed answers to [`tests/fixtures/demo/expected.json`](tests/fixtures/demo/expected.json). The demo data is distributed under the same terms as the rest of the repository once a licence is chosen (see [Licence](#licence)).

## Documentation

- [Project vision](docs/PROJECT_VISION.md)
- [Progress](docs/PROGRESS.md)
- [Decisions](docs/DECISIONS.md)
- [Competitor research](docs/COMPETITOR_RESEARCH.md)
- [Proposed production requirements](docs/PRD.md)
- [Feasibility study](docs/FEASIBILITY.md)
- [Proposed architecture](docs/ARCHITECTURE.md) · [Implementation plan](docs/IMPLEMENTATION_PLAN.md) · [Testing strategy](docs/TESTING_STRATEGY.md)
- [Design system](docs/DESIGN_SYSTEM.md) · [UI specification](docs/UI_SPECIFICATION.md)
- [Agent and contributor rules](AGENTS.md)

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
npm run notices           # runtime licence inventory (from package-lock.json) to build/notices.json
                          # (--release fails on any unresolved redistribution obligation)
python3 -m unittest discover -s tests/oracle   # brute-force oracle and demo-fixture tests
python3 scripts/fixtures/make_demo.py --check  # demo files match the generator
```

The first build downloads two DuckDB extensions (parquet, json) from extensions.duckdb.org and checks them against `scripts/extensions.lock.json`; at runtime the app loads them only from its own origin. Browser tests need Playwright's browsers: `npx playwright install chromium firefox webkit` (locally the Chromium project uses an installed Google Chrome instead; CI installs Playwright's Chromium).

## Contributing

The project is not ready for code contributions yet. Contribution guidelines will be published before the first release.

## Licence

Not yet chosen. The source is available on GitHub; no licence grant is made until a LICENSE file is added.
