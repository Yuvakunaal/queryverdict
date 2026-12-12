# Changelog

All notable changes to QueryVerdict are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Correct figures

- **Query checks** no longer call an inflated total what "the query gets". The figures are stated as measured on the joined rows before HAVING, LIMIT and anything later, and name the clauses that were not applied.
- **NaN and infinities:** the result grid sorts and takes minimum and maximum as DuckDB does; its sum and average use finite values and say how many were excluded. Overflowed sums, means, histogram edges and chart totals are not shown as numbers.

### Revenue walkthrough

- The home page shows the split-payment example (11,134 reported, 9,004 expected) before anything is downloaded, and **Try the broken revenue query** walks through the broken query, the duplicated purchases and the correction.

### Deployment preparation

- `scripts/check-host.mjs` also checks both engine variants and workers, the pinned extensions, the licence, notices and favicon, and rejects HTML fallback pages and wrong content types.
- A favicon and a social preview card; absolute social addresses come from `QV_PUBLIC_URL`.

### First visit

- The engine download is shown in percent, and a slow one is no longer cut off: only a download that stops for 30 seconds fails. Work asked for meanwhile waits for the engine.
- **Load demo again** also restarts an engine that failed to start.
- The site can be built for a domain root (`QV_BASE_PATH=/`, and by default on Vercel). `scripts/check-host.mjs` checks a deployed address.
- On narrow screens the selected tab is scrolled into view.
- **Animations → Off** also stops smooth scrolling on the home page.
- The home page lists what **Join Verdict** and **Query Checks** each cover.

### Getting to the evidence

- **Analyze opens Query checks** when Verdict does not support the query and the checks measured it. The Checks tab says that Verdict measured no join. A chosen tab, an edit or any use of the Verdict leaves the view where it is.
- The Verdict's summary says **No join measured** for an unsupported query. Notes about what was not analysed are listed as coverage notes and no longer counted as findings.
- **Try the demo** on the home page opens the example in its own worksheet, runs and analyzes it, and shows rows in, rows out, duplicated and dropped, with what Join Verdict and Query Checks are each for. Your worksheets are not changed. **Load demo** in the workspace is unchanged.
- The **inspector** starts closed in windows narrower than 1440 pixels, and the first Analyze gives the output more height. Both can be changed in Settings; a split or choice of your own is kept.
- The **engine is no longer downloaded with the home page** or the documentation. It starts when the workspace, the demo or a shared case is opened. The first query after that waits for the download.

### Motion

- The home page animates what it explains: the headline question is highlighted, the demo's counts tally up, sections appear as you reach them, and a line shows how far you have scrolled.
- A theme wipe, a sliding underline on tabs, a check mark after copying and a shimmer while the engine starts.
- **Settings → Appearance → Animations → Off** draws everything still, as does your system's reduced-motion preference.
- Built with [Animate UI](https://github.com/imskyleen/animate-ui) (MIT with Commons Clause) and [Motion](https://motion.dev) (MIT); both are listed in the third-party notices.

### Diagrams

- The **row journey** in Checks is now a diagram of your query: CTEs, derived tables, both sides of each join and the parts of a UNION appear as the branches they are, with the rows at every step. Choose a step to open it in the row flow.
- **Query Flow** can be rearranged by dragging its cards, with smoother panning and zooming. Its keyboard controls and text version are unchanged.
- **Likely relationships** shows a map of the tables and how their columns link, above the list.
- Built with [React Flow](https://reactflow.dev/) (MIT), downloaded only when a diagram is first shown.

### Fixed

- Editor suggestions no longer open after you have left the editor, for example by pressing a toolbar button just after typing.
- On narrow screens, the workspace header and the example-row filters now wrap instead of making the page scroll sideways, which happened with wider system fonts.

### Query checks

- A new **Checks** tab, run after every Analyze: whole-query measurements across CTEs, derived tables, joins, WHERE, grouping, HAVING, QUALIFY, DISTINCT, set operations and LIMIT, counted by DuckDB. Findings are suspicious patterns or observations, with evidence and a suggestion; coverage lists what was and was not checked. The single-join Verdict is unchanged.
- Inflated SUM, COUNT and AVG with the exact once-per-row figure; WHERE after an outer join; NOT IN with NULL, `= NULL`, unknown rows; duplicate lookup identifiers, many-to-many, near-miss keys, key type differences; TRY_CAST failures; group spelling variants; DISTINCT hiding copies; LIMIT without ORDER BY; AVG skipping NULLs; empty results.
- Row journey and row flow with samples per step; trace a result row to its source rows with copies marked.
- Practice traps: a synthetic shop with eleven broken and fixed query pairs.
- Checks start only after a Verdict that finished, and stop when you run or analyze something else.

### Workspace

- Likely relationships between tables, with **Write join**.
- Profiler data-quality flags; an import column-type report.
- Rename folders and move tables between them. Comments are kept; anything a copy would lose or break (constraints, views, macros and so on) is refused.
- Result grid: sort by header, column statistics, highlighted spaces; copy as TSV or Markdown.
- Accent colours and striped rows; Ctrl/Cmd D duplicates a line; brackets and quotes close as you type.
- **+ Import** is one menu with *Import dataset…* and *New folder…*; Query Flow has the same padding as other tabs.

## [1.1.0] - 2026-12-03

### Folders

- Folders keep the tables of different projects or tasks apart, like schemas in Snowflake.
  - Every workspace has **Default**. Create more with **+ Import → New folder…**, and delete them with a confirmation.
- Exactly one folder is active, and it is the only one queries can read.
  - Run SQL, Analyze, imports, the Profiler, rules, previews and editor suggestions all work in the active folder.
  - Choose it in the Explorer or in the editor toolbar.
- Strict isolation. A statement that reaches another folder is refused before anything runs:
  - a qualified name;
  - `USE` or `SET search_path`;
  - a temporary table;
  - `query_table()`, `query()` or a catalog function.
- A table that exists only in another folder is reported with that folder's name, so you know which one to activate.
- Two folders can each have a table with the same name.
- Folder names are kept in this browser. Kept datasets return to their own folder after a reload.

### CaseLink

- **Share** (in the header, and **Share investigation…** in the Verdict tab) packs a workspace or a Verdict investigation into a link (`#case=…`) or a `.qvcase` file. Nothing is uploaded: the case lives in the link fragment or the file.
- Per table: not included, schema only, all rows, or the first N rows. Rows are an exact Parquet snapshot (types and NULLs kept). For an investigation, **Reduce** keeps only the rows that still show every reported symptom (checked by Analyze), and **Replace values** swaps keys and values for synthetic ones while keeping the measurements.
- Before generating, the dialog shows the measured size, the link length and the exact contents, and asks for consent.
- Recipients see a Case Viewer first: nothing runs and the workspace is unchanged until they choose **Open**. The case opens in its own folder; **Keep in this browser** keeps it, **Close case** removes it.
- **Reproduce investigation** runs Analyze on the shared data and compares every reported measurement: Reproduced, Partially reproduced, Not reproduced or Inconclusive.
- Incoming cases are strictly validated, size-bounded (compressed and expanded) and checksummed; malformed or oversized cases are refused with a reason.

### Import

- Paste or type data in the Import dialog: CSV, TSV, semicolon- or pipe-separated text with a header row, a JSON array of objects, or NDJSON.
  - The format and separator are detected and shown before importing.
  - The same strict import, naming rules and size limits apply as for files.
- The dialog shows which folder the import goes into.

### Settings

- Editor: font size, line numbers, wrap by default, suggestions on or off, keyword case.
- Results: row density, how NULL is shown, digit grouping (display only), rows to load per run.
- Exports: default format and header row.
- Behaviour:
  - ask before closing a worksheet with unsaved changes (on by default);
  - start on the home page or the workspace;
  - show the sidebar and the inspector.
- Reset to defaults. Only changed settings are kept in this browser.

### Exports

- Results export as TSV, alongside CSV and JSON.

### Fixes

- Folder rows in the Explorer never cut a folder's name short.

## [1.0.0] - 2026-11-29

The first release: a browser-only SQL workspace that checks what a join did to your rows. Everything runs in the browser tab on DuckDB 1.5.4 compiled to WebAssembly. Nothing is uploaded, and there is no account or backend.

### Verdict (the join check)

- Analyze checks the statement at the cursor, or the selection, which is the same SQL Run SQL runs. For one INNER or LEFT JOIN of two session tables on integer key columns, it reports exact counts of matched, multiplied and dropped rows on each side. It also reports NULL keys, duplicate keys and up to five sample keys per kind. Every count is validated against the engine and cross-checked by a brute-force oracle in the tests.
- Declared expectations: relationship, no row loss, no fan-out and output row count. Each is reported as held, violated or unchecked, with its evidence.
- A query outside the supported shape is reported as unsupported, with the reason, and never as passing.
- The Verdict view shows what Run SQL did next to what Analyze found. It has tabs for Overview, Findings (filter chips with counts), Join, Expectations, Witnesses and Coverage.
- Query Flow draws the analysed join (inputs, join, output) with the measured counts.
- A report is current only while the analysed statement, the data, the engine and the expectations are unchanged. Otherwise it is marked historical, and a historical report never shows a current violation.
- Evidence: a privacy-conscious summary and a version-stamped diagnostic SQL script, copied after a preview. The report exports as Markdown or JSON.

### Workspace

- Import CSV, TSV, JSON, NDJSON and Parquet files as session tables, with schema, a bounded preview and transactional import.
- SQL editor:
  - worksheets in tabs, with drafts kept across reloads;
  - Run SQL on the statement at the cursor or the selection;
  - suggestions for table names (with row counts) and columns (with types, also after an alias);
  - Format SQL, a command palette and query history.
- Results: a bounded grid, bar and line charts, CSV and JSON export, Execution Details and Messages. Includes cancellation and recovery after an engine restart.
- Column profiler: NULLs, distinct values, minimum, maximum, common values, and for numeric columns, summary statistics and histograms.
- Data quality rules: unique, not null, non-negative and range.
- Opt-in copies of imported datasets in the browser's private file storage (OPFS), restored after a reload.
- A locked-down engine. Statements that change engine settings, or that reach the network or files you did not import, are refused.
- A landing page and a one-click demo with two synthetic tables.
- Light and dark themes, full keyboard operation, and automated accessibility checks (axe) in Chromium and WebKit.

### Licence, notices and documentation

- MIT licence.
- `THIRD_PARTY_NOTICES.md` covers every redistributed component:
  - the DuckDB engine, its bundled components, Apache Arrow and RapidJSON, from upstream texts at pinned versions, verified by SHA-256;
  - the bundled JavaScript packages.
- The licence and notices ship with the site as plain text, linked from the footer. The build fails if the notices are incomplete or out of date.
- Documentation inside the site at `#/docs`: the user guide and the privacy statement, with search, section links and both themes. The same files are readable on GitHub.
- A security policy, contributing guide, release checklist, and issue and pull request templates.

### Known limitations

- Not yet deployed publicly. Browser support and dataset size limits are to be confirmed by measurement first.
- Verdict analyses one join per statement. It does not prove a query correct or check business metrics.

[1.1.0]: https://github.com/Yuvakunaal/queryverdict/releases/tag/v1.1.0
[1.0.0]: https://github.com/Yuvakunaal/queryverdict/releases/tag/v1.0.0
