# QueryVerdict user guide

A query that runs without an error is not necessarily right. A join can keep the row count you expected while some rows are copied and others vanish. QueryVerdict is a SQL workspace that runs in your browser tab. It shows what a join did to every input row and checks the result against the rules you state.

This guide covers everything the application does, version 1.0.0. If you only have five minutes, read [The first five minutes](#the-first-five-minutes) and [Reading a Verdict](#reading-a-verdict).

**Contents**

1. [The first five minutes](#the-first-five-minutes)
2. [Where your data goes](#where-your-data-goes)
3. [The workspace](#the-workspace)
4. [Bringing in data](#bringing-in-data)
5. [Writing and running SQL](#writing-and-running-sql)
6. [Analyze: checking a join](#analyze-checking-a-join)
7. [Reading a Verdict](#reading-a-verdict)
8. [Expectations](#expectations)
9. [Query Flow](#query-flow)
10. [Profiler](#profiler)
11. [Data quality rules](#data-quality-rules)
12. [Charts and exports](#charts-and-exports)
13. [Keeping your work](#keeping-your-work)
14. [Keyboard shortcuts](#keyboard-shortcuts)
15. [Limits](#limits)
16. [Troubleshooting](#troubleshooting)
17. [Glossary](#glossary)

---

## The first five minutes

1. Open the site and choose **Try the demo**. Two small tables load, `orders` (8 rows) and `customers` (9 rows), along with this query:

   ```sql
   SELECT o.order_id, o.customer_id, c.region
   FROM orders AS o
   INNER JOIN customers AS c
     ON o.customer_id = c.customer_id
   ```

2. Choose **Run SQL**. You get 8 rows from 8 orders, which looks fine.
3. Choose **Analyze**. The Verdict says the expectation was violated:
   - Two orders appear twice, because customers 102 and 105 each have two rows in `customers`.
   - Two orders are missing: customer 107 has no customer row, and one order has no customer at all (a NULL key).
   - The count matched only because two extra copies happened to replace two lost rows.
4. Open the **Witnesses** tab to see the exact keys behind each number.

That is the whole idea: Run SQL tells you the query ran, and Analyze tells you what the join did.

## Where your data goes

Nowhere. The database engine is DuckDB compiled to WebAssembly, and it runs inside your browser tab. Files you import are read locally and never uploaded. There is no account, server-side database or analytics.

Before the engine accepts any SQL, it is locked down:
- network access is off;
- it can read only the files you imported;
- these settings are fixed and verified.

Statements that try to change them are refused.

A few things are kept in your browser so a reload doesn't lose your work. Every one is listed, with how to turn it off, in [Keeping your work](#keeping-your-work) and in the [privacy statement](PRIVACY.md).

## The workspace

| Area | What it holds |
|---|---|
| **Header** | **Commands** (the command palette), new worksheet, keyboard shortcuts, theme, Settings |
| **Activity bar** (left edge) | Explorer, Worksheets, Profiler, Verdict, Query Flow, Data quality rules, History |
| **Sidebar** | The panel for the chosen activity, such as your datasets in Explorer |
| **Editor** | Worksheet tabs, the toolbar (Run SQL, Analyze, Format, Save, Clear, More) and the SQL editor |
| **Output** | Results, Chart, Verdict, Query Flow, Dataset, Execution Details, Messages, and the Export menu |
| **Inspector** (right) | The latest query, the Verdict headline, rules and resources, or the details of whatever you selected |
| **Status bar** | Engine state, the last announcement, dataset count, last query time and the result limit |

Panels can be resized: drag a divider, or focus it and use the arrow keys. Double-click a divider, or use **Settings → Layout**, to reset. On narrow screens the workspace shows one view at a time, with tabs to switch.

## Bringing in data

Choose **Import** in the Explorer (or **Import files** in an empty workspace) and pick one or more files. Supported formats:

| Format | Notes |
|---|---|
| CSV, TSV | Comma or tab separated, with a header row and double-quote quoting. Columns become BOOLEAN, BIGINT, DATE, TIMESTAMP, TIME or text. Decimals and integers too large for BIGINT stay as exact text, so no value is ever silently rounded: cast them when you need numbers (`CAST(amount AS DECIMAL(18,2))`). A malformed row fails the import rather than being skipped |
| JSON | An array of objects. Numbers with a fraction or an exponent become `DOUBLE`, accurate to about 15–17 significant digits; the import dialog says so |
| NDJSON | One JSON object per line |
| Parquet | Types come from the file |

Each file becomes a table in this session, named after the file. The dialog shows the proposed name for each file and lets you change it. If a proposed name is taken by the time the import runs, a number is added and the final name is shown; a name you typed yourself is never changed silently. An import is all-or-nothing: if it fails or is cancelled, no partial table is left behind.

Select a table in the Explorer to open it in the **Dataset** view:

- **Schema:** its columns and types.
- **Preview:** a bounded sample of rows, read only when you choose Preview.
- **Join keys:** the key evidence for this table (rows, NULL keys, duplicate keys) from the current Verdict report, when this table was one of its inputs. It never runs a query of its own.

Selecting a table never starts engine work. Removing a table drops it from the session; it never touches the original file.

## Writing and running SQL

The editor speaks DuckDB SQL. It works like a database client, not a notebook:

- **Run SQL** (⌘ Return on a Mac, Ctrl Enter elsewhere) runs **the statement at the cursor**. With a selection, it runs every statement in the selection, in order. You can keep several queries in one worksheet and run them one at a time.
- **Suggestions** appear as you type: tables (with their row counts), columns (with their types), and SQL keywords. After an alias such as `o.`, only the columns of that table are offered. Press Enter to accept a suggestion and Escape to close the list.
- **Format SQL** lays the query out clause by clause and capitalises keywords. It never changes string literals, quoted identifiers or comments. Undo reverses it.
- **Worksheets** are tabs. Double-click a tab or press F2 to rename it, use **New** for another, and × to close one. Closing does not ask first, so save what you want to keep.
- **More** (the ⋯ button) has Run all statements, Copy query, Download .sql and Rename worksheet.
- **History** lists your latest 200 Run SQL and Analyze actions with their results, while recording is on. Open an entry to reuse its SQL in a new worksheet.

Results show up to 1,000 rows. When a limit applies, the result says which one and how many rows were not shown. NULL and the empty string are shown differently. Long-running work can be cancelled from the toolbar, the status bar or the inspector.

Some statements are refused:
- those that change engine settings;
- those that load extensions;
- those that reach files you did not import.

Ordinary `CREATE TABLE … AS`, `INSERT`, `UPDATE` and `DELETE` on your session tables work. While a transaction you opened with `BEGIN` is open, imports, removals and Analyze wait: finish it with `COMMIT` or `ROLLBACK`.

## Analyze: checking a join

**Analyze** (⌘ Shift Return / Ctrl Shift Enter) checks the same statement Run SQL would run: the one at the cursor, or the selection. It does not run your query. Instead, it:

1. parses the query with DuckDB and confirms it has a shape Verdict supports;
2. measures each input: rows, NULL keys and how often each key occurs, using exact counts;
3. recounts the matched rows using your query's own join condition;
4. confirms the output row count with an executed count of the join;
5. checks the counts against each other mathematically, and re-checks up to five sample keys of each kind;
6. confirms the data did not change while it was measuring;
7. checks your declared [expectations](#expectations).

**Supported:** one `SELECT` of columns (or `*`) from two tables in the session, joined with `INNER JOIN` or `LEFT JOIN`. The join must be on equality between key columns of the same integer type: one or more columns, combined with `AND`, or `USING`.

**Not supported yet:**
- `WHERE`, `GROUP BY`, `ORDER BY`, CTEs and subqueries;
- functions, expressions or renamed columns in the `SELECT` list;
- three or more tables, `RIGHT` or `FULL` joins, text keys and views.

An unsupported query gets a clear "Verdict unavailable" answer that names the construct. It is never reported as passing. Run SQL still runs it.

Analyze has limits so it can't freeze the tab: 30 seconds (including time waiting in the queue), 50,000,000 rows per input, 50,000,000 matched pairs, and 512 MiB for grouping keys. If it reaches one, it says so, and whatever it could not finish is marked as limited evidence.

## Reading a Verdict

The **Verdict** tab starts with two boxes side by side:

- **Execution:** what Run SQL last did, for example "SQL executed · 8 rows". Success means only that DuckDB accepted the SQL.
- **Analysis:** what Analyze found, for example "Expectation violated", with the number of findings.

Once you analyze, up to six tabs appear (Join and Witnesses only when the join was measured):

| Tab | What it shows |
|---|---|
| **Overview** | The answer in one sentence, what it means for your result, what to do next, then everything below in reading order |
| **Findings** | Every finding, with filter chips and counts for each category |
| **Join** | Each input's rows, NULL keys, duplicate key groups, and matched, dropped and multiplied rows; the join's matched pairs and relationship; the output rows |
| **Expectations** | The outcome of each declared rule, with its evidence, and the editor for adding or changing rules |
| **Witnesses** | Sample keys behind each kind of problem (at most five per kind), each re-counted on both inputs and through the join |
| **Coverage** | What was checked, what is outside the checks, why the report is or isn't authoritative, and the report's identity |

### Finding categories

Findings are kept strictly apart. A measurement is evidence, not a judgement: a one-to-many join is often exactly what you meant.

| Category | Meaning | Example |
|---|---|---|
| **Expectation violation** | A rule you declared is broken, and the report shows the evidence | You said "no left fan-out", and 2 orders appear twice |
| **Suspicious pattern** | Often a mistake, but it could be intended | Rows are lost and others multiplied in the same join, so the row count hides both; or a many-to-many match |
| **Observation** | A measured fact | Join cardinality, rows multiplied on one side, unmatched rows dropped or preserved, NULL join keys |
| **Unchecked** | A rule that could not be checked for this query | The query is unsupported, so no expectation can be evaluated |
| **Unsupported / inconclusive** | Verdict could not analyse this query, or could not finish | A `GROUP BY`, a key type mismatch, a limit reached |
| **Failure** | The query or a diagnostic step failed | A syntax error, or a probe failed (which says nothing about your query) |

"No issues found in these checks" means exactly that. It is not proof that a query is correct, and the Coverage tab lists what was not checked.

### Current and historical reports

A report describes one statement, one snapshot of the data and one set of expectations. It stays **Current** while the analysed statement is still in the editor unchanged. Editing other statements doesn't affect it. It becomes **Historical** when any of these happens:

- you edit the analysed statement or remove it;
- the data changes (an import, a removal or a write);
- the expectations change;
- the engine restarts.

A historical report keeps its numbers, labelled as historical, and never shows a current violation. Analyze again to refresh it.

### Sharing evidence

- **Copy summary** copies a short plain-text summary after showing you exactly what will be copied. By default it leaves out SQL, table names and key values.
- **View diagnostic SQL** gives a version-stamped script that reproduces the measurements in DuckDB 1.5.4. It is available only for a complete, validated report; otherwise the dialog says why.
- **Export → Verdict report** downloads the report as Markdown or JSON, without SQL, names or key values. A Markdown variant adds all three.

## Expectations

Expectations turn "this join looks odd" into "this join breaks my rule". Declare them in the **Expectations** tab. Each one is checked on the next Analyze.

| Rule | Checks that |
|---|---|
| **Relationship** | Neither side exceeds the multiplicity you allow, over the whole inputs: one-to-one, one-to-many, many-to-one or many-to-many |
| **No row loss** (left or right) | Every input row on that side contributes at least one output row. In a LEFT JOIN, unmatched left rows are kept, so they don't count as lost |
| **No fan-out** (left or right) | No input row on that side appears more than once in the output |
| **Output row count** | The join produces between a minimum and a maximum number of rows, inclusive. Leave either bound empty for an open bound |

Each outcome is **held**, **violated** (with the evidence) or **unchecked** (with the reason). Expectations last for this tab; they are not kept after a reload.

## Query Flow

**Query Flow** draws the analysed join as a diagram:
- the left and right inputs, with their row counts and findings;
- the join, with its type, condition and relationship;
- the output.

The edges carry the matched and dropped counts. Select a node to see its details in the inspector.

The graph appears only for a complete, validated report, so every number on it is a measured one. It is a logical picture of the join, not DuckDB's execution plan. Drag or use the arrow keys to pan, use plus and minus to zoom, **Fit** to see all of it, and **Reset** for 100%.

## Profiler

The **Profiler** describes one table, column by column (up to 200 columns):
- NULL count and percentage;
- distinct values and duplicate values;
- minimum and maximum;
- the most common values;
- for numeric columns, the mean, median and standard deviation, and a 12-bin histogram.

Nothing runs until you choose **Profile** or **Refresh**. Counts are exact, computed by DuckDB over every row. Select a column to see its details in the inspector. The profile exports as JSON or Markdown.

## Data quality rules

Rules check a column against the data, separately from the join checks:

| Rule | Passes when |
|---|---|
| **Unique key** | Every value appears once and none is NULL (NULL rows count as violations) |
| **Non-NULL column** | No row has NULL |
| **Non-negative values** | No value is below zero (numeric columns; NULLs are not checked) |
| **Numeric range** | Every value is between a minimum and a maximum (numeric columns; NULLs are not checked) |

Choose **Evaluate** on a rule, or **Evaluate all**. Each rule shows **Satisfied**, **Violated** or **Not checked**. A violated rule shows how many rows break it and up to five sample values, most frequent first, plus the exact SQL it ran. Results say which data version they were measured on, and are marked out of date when the data changes. Rules last for this tab; they are not kept after a reload.

## Charts and exports

**Chart** plots the loaded result as bars, horizontal bars or a line, with up to 50 categories. Pick the X column and up to four numeric Y columns, and optionally sum Y by X. Identifier columns such as `order_id` are never picked for you, because charting them measures nothing.

**Export** downloads:
- the loaded result as CSV or JSON. In CSV, NULL is an empty field and the empty string is `""`. When a limit cut the result off, the menu item says only the loaded rows are exported, and the JSON file records it; the CSV file holds only the rows;
- the Verdict report as Markdown or JSON.

Nothing is downloaded or copied until you ask for it.

## Keeping your work

Everything below stays in this browser on this device. **Settings → Kept in this browser** controls each item:

| What | Default | Notes |
|---|---|---|
| Theme | Kept when you choose Light or Dark | "System" follows your device and stores nothing |
| SQL drafts | **On** | What you typed in each worksheet comes back after a reload. Turn it off to keep only saved worksheets |
| Saved worksheets | When you choose Save (⌘S / Ctrl S) | **Forget saved worksheets** removes saved worksheets and drafts, and turns drafts off. At most 50 are saved, up to 200,000 characters each |
| Query history | **On** | The SQL text and outcome of your latest 200 Run SQL and Analyze actions. Turning it off also clears it |
| Imported datasets | **Off** | When on, copies of the files you import are kept in the browser's private file storage and imported again after a reload. **Remove stored datasets** deletes the copies; so does turning it off |

Results, Verdict reports, expectations and data quality rules are never stored. After a reload, a loaded demo comes back as tables only; your SQL is not replaced.

## Keyboard shortcuts

Everything can be done from the keyboard. On Windows and Linux, read Ctrl for ⌘ and Alt for ⌥. **Shortcuts** in the header lists them all.

| Action | Keys |
|---|---|
| Run SQL (statement at the cursor, or the selection) | ⌘ Return |
| Analyze | ⌘ Shift Return |
| Command palette | ⌘ K |
| Save worksheet | ⌘ S |
| Show or hide the sidebar | ⌘ B |
| Show or hide the inspector | ⌘ ⌥ I |
| Rename worksheet | F2 |
| Accept or dismiss a suggestion | Return / Esc |
| Leave the editor | Tab (Shift Tab goes back) |
| Undo / Redo | ⌘ Z / ⌘ Shift Z (Ctrl Z / Ctrl Y elsewhere) |
| Resize a focused divider | Arrow keys, Home, End |
| Switch tabs | ← → |
| Close a dialog | Esc, or click outside it |

Tab always leaves the editor, so the keyboard is never trapped there.

## Limits

These are the limits in version 1.0.0. They will be confirmed by measurement before a public launch.

| Limit | Value |
|---|---|
| Size of one imported file | 50 MiB |
| All imported files together | 50 MiB |
| Rows shown in a result | 1,000 |
| Columns shown in a result | 200 |
| Characters shown per cell | 500 |
| Result data transferred from the engine | 16 MiB |
| Analyze: time, including the queue | 30 seconds |
| Analyze: rows per input | 50,000,000 |
| Analyze: matched pairs | 50,000,000 |
| Analyze: key columns in one join | 8 |
| Import time | 2 minutes |
| Chart categories | 50 |
| Saved worksheets | 50, up to 200,000 characters each |
| Query history | 200 entries |
| Engine memory | 2 GB, one thread |

## Troubleshooting

**Analyze says "Verdict unavailable for this query".** The query uses something outside the [supported shape](#analyze-checking-a-join). The answer names what stopped it. Often the fix is to analyse the join on its own first, without `WHERE` or `GROUP BY`.

**"The selection holds N statements".** Analyze checks one statement at a time. Put the cursor inside the query you want, or select only that query.

**Imports or Analyze wait, and the status bar mentions a transaction.** A transaction you opened with `BEGIN` is still open. Run `COMMIT` or `ROLLBACK`.

**A CSV column of decimals came in as text.** This is deliberate: decimals stay exact text instead of being rounded. Cast the column, for example `CREATE TABLE sales2 AS SELECT *, CAST(amount AS DECIMAL(18,2)) AS amount_num FROM sales`.

**The report says Historical.** Something changed after the analysis: the analysed statement, the data, the expectations, or an engine restart. Choose Analyze again.

**"The join keys have different types".** Verdict compares keys of the same integer type, so that equal keys are equal in the engine too. Cast one side when you create the table, for example `CREATE TABLE t2 AS SELECT CAST(id AS BIGINT) AS id, … FROM t`.

**An import is refused.** The dialog says why: an unsupported format, a file over 50 MiB, the combined limit reached, or a file the engine could not read. The table list is left unchanged.

**The engine restarted.** A stalled operation that could not be cancelled is stopped by replacing the engine. Your SQL is kept, but the tables in the old engine's memory are lost. The notice lists them, with one **Re-import** action for each. Earlier results and reports are marked out of date, and nothing re-runs on its own.

**"Keep imported datasets" is greyed out.** The browser does not offer the private file storage it needs. The reason is shown under the setting.

## Glossary

- **Fan-out:** an input row that appears more than once in the output because its key matches several rows on the other side.
- **Row loss:** an input row that contributes nothing to the output (no match in an INNER JOIN, or a NULL key).
- **Matched pairs:** the number of (left row, right row) pairs the join condition accepts, which equals the output rows of an INNER JOIN.
- **Duplicate key group:** a key value that occurs more than once in one input.
- **Witness:** a sample key, chosen deterministically, that shows a kind of problem and is re-counted to confirm it.
- **Authoritative:** a complete, validated analysis of a supported join on one snapshot of the data. Only authoritative reports state violations as current facts.
- **Session table:** a table that lives in this tab's engine. It is gone after a reload unless dataset keeping is on.
