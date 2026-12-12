# QueryVerdict user guide

A query that runs without an error is not necessarily right. A join can keep the row count you expected while some rows are copied and others vanish. QueryVerdict is a SQL workspace that runs in your browser tab. It shows what a join did to every input row and checks the result against the rules you state.

This guide covers everything the application does: version 1.1.0 and the additions since, such as Query checks. If you only have five minutes, read [The first five minutes](#the-first-five-minutes) and [Reading a Verdict](#reading-a-verdict).

**Contents**

1. [The first five minutes](#the-first-five-minutes)
2. [Where your data goes](#where-your-data-goes)
3. [The workspace](#the-workspace)
4. [Folders](#folders)
5. [Bringing in data](#bringing-in-data)
6. [Writing and running SQL](#writing-and-running-sql)
7. [Analyze: checking a join](#analyze-checking-a-join)
8. [Reading a Verdict](#reading-a-verdict)
9. [Expectations](#expectations)
10. [Query checks](#query-checks)
11. [Query Flow](#query-flow)
12. [Profiler](#profiler)
13. [Data quality rules](#data-quality-rules)
14. [Charts and exports](#charts-and-exports)
15. [Keeping your work](#keeping-your-work)
16. [Sharing with CaseLink](#sharing-with-caselink)
17. [Settings](#settings)
18. [Keyboard shortcuts](#keyboard-shortcuts)
19. [Limits](#limits)
20. [Troubleshooting](#troubleshooting)
21. [Glossary](#glossary)

---

## The first five minutes

1. Open the site and choose **Try the demo**. Two small tables load, `orders` (8 rows) and `customers` (9 rows), and this query opens in a worksheet of its own. Your other worksheets are not changed.

   ```sql
   SELECT o.order_id, o.customer_id, c.region
   FROM orders AS o
   INNER JOIN customers AS c
     ON o.customer_id = c.customer_id
   ```

2. The example is run and analyzed for you. Above the Verdict are the four numbers: 8 orders in, 8 rows out, 2 orders duplicated, 2 orders dropped.
3. The Verdict says the expectation was violated:
   - Two orders appear twice, because customers 102 and 105 each have two rows in `customers`.
   - Two orders are missing: customer 107 has no customer row, and one order has no customer at all (a NULL key).
   - The count matched only because two extra copies happened to replace two lost rows.
4. Open the **Witnesses** tab to see the exact keys behind each number, **Results** to see the 8 rows, and **Query Checks** for the row counts at each step of the query.

**Load demo** inside the workspace is different: it puts the query in the editor and runs nothing, so you choose **Run SQL** and **Analyze** yourself.

That is the whole idea: Run SQL tells you the query ran, and Analyze tells you what the join did.

**Try the broken revenue query** on the home page opens the split-payment trap: the broken query's result, the purchases that have two payment rows, and the corrected query, with each result's total compared with the expected one. It loads the practice shop into the folder `practice_shop` and opens worksheets of its own; your folders and worksheets are not changed.

To go further, open **Practice traps** (in an empty workspace, or from the command palette) and pick a broken query. [Query checks](#query-checks) show what is wrong with it, and **The fix** opens the corrected version.

## Where your data goes

Nowhere. The database engine is DuckDB compiled to WebAssembly, and it runs inside your browser tab. Files you import are read locally and never uploaded. There is no account, server-side database or analytics.

The engine is a large download (about 9 MB compressed), so it is fetched the first time you open the workspace, try the demo or open a shared case, not with the home page or the documentation. Until it is ready the header says **Starting DuckDB**, and anything you run waits for it.

Before the engine accepts any SQL, it is locked down:
- network access is off;
- it can read only the files you imported;
- these settings are fixed and verified.

Statements that try to change them are refused.

A few things are kept in your browser so a reload doesn't lose your work. Every one is listed, with how to turn it off, in [Keeping your work](#keeping-your-work) and in the [privacy statement](PRIVACY.md).

## The workspace

| Area | What it holds |
|---|---|
| **Header** | **Share** and **Open a case file** ([CaseLink](#sharing-with-caselink)), **Commands** (the command palette), new worksheet, keyboard shortcuts, theme, Settings |
| **Activity bar** (left edge) | Explorer, Worksheets, Profiler, Verdict, Query Flow, Data quality rules, History |
| **Sidebar** | The panel for the chosen activity, such as the folders and the active folder's tables in Explorer |
| **Editor** | Worksheet tabs, the toolbar (Run SQL, Analyze, Format, Save, Clear, More, the active folder) and the SQL editor |
| **Output** | Results, Chart, Verdict, Checks, Query Flow, Dataset, Execution Details, Messages, and the Export menu |
| **Inspector** (right) | The latest query, the Verdict headline, rules and resources, or the details of whatever you selected |
| **Status bar** | Engine state, the last announcement, dataset count, last query time and the result limit |

Panels can be resized: drag a divider, or focus it and use the arrow keys. Double-click a divider, or use **Settings → Layout**, to reset. In windows narrower than 1440 pixels the inspector starts closed (open it from the status bar, or with Ctrl/Cmd Alt I), and the first Analyze gives the output more height unless you have resized the split yourself. Both are choices in [Settings](#settings). On narrow screens the workspace shows one view at a time, with tabs to switch.

## Folders

Folders keep the tables of different projects or tasks apart, like schemas in Snowflake. Every workspace starts with one folder, **Default**. You can add others.

**One folder is active at a time, and it is the only one your queries can read.** Run SQL, Analyze, imports, the Profiler, rules, previews and editor suggestions all work in the active folder, and nothing else is visible:

- A table in another folder is not found by its name. The error says which folder has it, for example `orders is in the folder Default; activate it in the Explorer to query it`.
- Naming another folder in SQL is refused before anything runs. This includes `sales.orders` from another folder and `default_folder.orders`.
- So are other ways of reaching outside:
  - switching folders from SQL (`USE`, `SET search_path`) and creating or dropping schemas;
  - temporary tables, which would be visible in every folder;
  - `query_table()`, `query()`, `duckdb_*()` catalog functions, `information_schema`, `PRAGMA` and `SHOW ALL TABLES`.
- `main` is reserved and always empty; it is not a folder.

**Working with folders**

- **Create:** **+ Import → New folder…** in the Explorer. Names use letters, digits and underscores and start with a letter or underscore, because the name is the schema name in SQL. A new folder becomes active unless you untick that option.
- **Switch:** choose a folder in the Explorer's Folders list, or in the folder menu in the editor toolbar. Results and Verdict reports from the previous folder are marked out of date.
- **Fill:** imports go into the active folder (the Import dialog says which), and so do tables you create with `CREATE TABLE`. Two folders can each have a table with the same name.
- **See what is where:** the Folders list shows how many tables each folder has, and the names of an inactive folder's tables, greyed out.
- **Rename:** the pencil icon next to a folder. SQL that names the old folder must be updated. Default cannot be renamed, and a name that differs only in capital letters is not a new name.
- **Move a table:** select it in the Explorer, then **Move to folder…**. DuckDB cannot move tables between schemas or rename a schema, so tables are copied, the copy is compared (columns, types, comments and row count), and only then is the original removed, all in one transaction. Anything a copy would lose or break is refused, and nothing changes: constraints, column defaults, indexes and generated columns; for a folder rename, any view, macro, sequence or custom type in the folder; for a move, a view or macro beside the table that refers to it, and custom types of the folder that its columns use. Table and column comments are kept.
- **Delete:** the bin icon next to a folder, after a confirmation. Its tables are removed from this session; your original files are not touched. Default cannot be deleted.

Folder names are kept in this browser, so the folders are still there after a reload. Their tables come back only when **Keep imported datasets in this browser** is on (see [Keeping your work](#keeping-your-work)), and each one returns to its own folder. Data quality rules belong to the folder of their table and are checked only while that folder is active.

## Bringing in data

Choose **+ Import → Import dataset…** in the Explorer (or **Import files** in an empty workspace) and pick one or more files. Supported formats:

| Format | Notes |
|---|---|
| CSV, TSV | Comma or tab separated, with a header row and double-quote quoting. Columns become BOOLEAN, BIGINT, DATE, TIMESTAMP, TIME or text. Decimals and integers too large for BIGINT stay as exact text, so no value is ever silently rounded: cast them when you need numbers (`CAST(amount AS DECIMAL(18,2))`). A malformed row fails the import rather than being skipped |
| JSON | An array of objects. Numbers with a fraction or an exponent become `DOUBLE`, accurate to about 15–17 significant digits; the import dialog says so |
| NDJSON | One JSON object per line |
| Parquet | Types come from the file |

**Paste or type data.** The lower part of the Import dialog, **Or paste data**, takes text instead of a file. Paste rows copied from a spreadsheet, or type them, then give the table a name (it starts as `pasted_data`) and choose **Import pasted data**.

- **Delimited text** needs a header row. The separator is detected: comma, tab, semicolon or pipe. The detected one is the separator that gives every row the same number of columns, at least two. Double quotes work as in CSV: `""` inside quotes, and separators or line breaks inside quotes are data.
- **JSON** is an array of objects (`[{…}, {…}]`), or one object per line (NDJSON). A single object also works.
- A **Detected:** line shows what was found before you import, for example "Semicolon-separated · header row · 3 columns · 12 rows". If no separator is consistent, or a row has the wrong number of columns, the line names the problem and Import stays disabled.
- Pasted data goes through the same import as files: the same strict reading, the same naming rules and the same size limits, counted in UTF-8 bytes. Nothing is converted: semicolon and pipe text is read by DuckDB with that separator.

Each file becomes a table in the active folder, named after the file. The dialog shows the proposed name for each file and lets you change it. If a proposed name is taken by the time the import runs, a number is added and the final name is shown; a name you typed yourself is never changed silently. An import is all-or-nothing: if it fails or is cancelled, no partial table is left behind.

**Column types.** Under an imported table's schema, **Explain column types** says why each column has its type, from exact counts over every value: leading zeros kept as text, decimals kept exact, decimal commas, whole numbers beyond 64 bits, spaces and empty strings.

**Likely relationships.** With two or more tables in the folder, **Find likely relationships** draws a map of the linked tables above a list, and measures which identifier columns link which tables: how many values match on each side, whether either side is unique (one-to-one, many-to-one or many-to-many), and differing types. **Write join** opens a join of the two in a new worksheet. These are suggestions, not declared keys.

Select a table in the Explorer to open it in the **Dataset** view:

- **Schema:** its columns and types.
- **Preview:** a bounded sample of rows, read only when you choose Preview.
- **Join keys:** the key evidence for this table (rows, NULL keys, duplicate keys) from the current Verdict report, when this table was one of its inputs. It never runs a query of its own.

Selecting a table never starts engine work. Removing a table drops it from the session; it never touches the original file.

## Writing and running SQL

The editor speaks DuckDB SQL. It works like a database client, not a notebook:

- **Run SQL** (⌘ Return on a Mac, Ctrl Enter elsewhere) runs **the statement at the cursor**. With a selection, it runs every statement in the selection, in order. You can keep several queries in one worksheet and run them one at a time.
- **Suggestions** appear as you type: the active folder's tables (with their row counts), columns (with their types), and SQL keywords. After an alias such as `o.`, only the columns of that table are offered. Press Enter to accept a suggestion and Escape to close the list.
- **Format SQL** lays the query out clause by clause and capitalises keywords. It never changes string literals, quoted identifiers or comments. Undo reverses it.
- **Worksheets** are tabs. Double-click a tab or press F2 to rename it, use **New** for another, and × to close one. Closing a worksheet with unsaved changes asks first (you can turn this off in Settings).
- **More** (the ⋯ button) has Run all statements, Copy query, Download .sql and Rename worksheet.
- **History** lists your latest 200 Run SQL and Analyze actions with their results, while recording is on. Open an entry to reuse its SQL in a new worksheet.

In the result grid, choose a column header to sort the loaded rows and see that column's statistics (values, NULLs, distinct, minimum, maximum, sum, average); sorting changes only what you see. NaN and infinities order as DuckDB orders them (`-inf`, finite values, `inf`, `nan`; NULL last). A floating-point sum and average use the finite values only and say how many were excluded; a sum that overflows is not shown. Leading and trailing spaces are highlighted. **Source of row … Trace**, or a click on a row number, shows the source rows behind a result row, and marks a source row that appears more than once (so a total counts it again). When several source rows could produce the values shown, they are labelled **candidates**: the data cannot say which one it was. Rows of set operations (UNION and the like), ROLLUP or grouping sets, window functions or QUALIFY, and of an ungrouped query with LIMIT, OFFSET or DISTINCT are not traced, and neither is a query whose joins are over the pair limit or cannot be sized first.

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

## Query checks

Verdict proves one join exactly. **Query checks** look at the whole query: CTEs, subqueries in FROM, every join, WHERE, grouping, HAVING, QUALIFY, DISTINCT, set operations and LIMIT. They run by themselves after an Analyze whose Verdict finished (not after one that was cancelled, hit a limit or failed), or when you choose **Check query** in the **Checks** tab. When Verdict does not support a query but the checks can measure it, the **Checks** tab opens by itself and says that Verdict measured no join. It stays where it is if you have already chosen a tab, edited the SQL or started using the Verdict. If you run or analyze something else while they are still working, they stop so that your action does not wait. They count rows with DuckDB at each step.

- **Findings** are **suspicious patterns** (often a mistake) or **observations**, never confirmed errors. Examples: totals that count a row twice (with the exact once-per-row figure), a WHERE clause that removes the rows a LEFT JOIN kept, `NOT IN` meeting a NULL, `= NULL`, keys that would match after trimming spaces or ignoring case, groups spelled several ways, repeated identifiers in a lookup table, many-to-many joins, text joined to numbers, `TRY_CAST` values that became NULL, `LIMIT` without `ORDER BY`, DISTINCT hiding copies, AVG skipping NULLs, and where an empty result lost its last rows.
- **Row journey** draws your query as a diagram: each step with the rows it produced, connected as the query reads them, so CTEs, derived tables, both sides of a join and the parts of a UNION show as branches. Drag to pan; use the zoom buttons, or Ctrl/⌘ with the wheel. Choose a step to open it in the row flow. **Row flow** opens each step with samples of the rows kept, rejected, unknown or unmatched.
- **Coverage** lists what was checked and what was not. A report with no findings is not proof the result is right. For example, a join with a condition besides its key equalities is not judged for many-to-many, lookup or near-miss keys; casts inside CASE, COALESCE, aggregates or windows are not counted; and floating-point totals are compared with a tolerance of one part in 10¹² (integers and decimals exactly).
- Queries that cannot be repeated faithfully (random samples, volatile functions, views, file table functions) are not checked, and say so. The checks run under Analyze's time and size limits and can be cancelled.

**Practice traps** (the empty workspace, or the command palette) loads a small synthetic shop into the folder `practice_shop` and offers eleven common mistakes, each as a broken query beside its fix, with the checks run on whichever you open.

## Query Flow

**Query Flow** draws the analysed join as a diagram:
- the left and right inputs, with their row counts and findings;
- the join, with its type, condition and relationship;
- the output.

The edges carry the matched and dropped counts. Select a node to see its details in the inspector. You can drag the cards to rearrange them; **Reset** puts them back.

The graph appears only for a complete, validated report, so every number on it is a measured one. It is a logical picture of the join, not DuckDB's execution plan. Drag or use the arrow keys to pan, use plus and minus to zoom, **Fit** to see all of it, and **Reset** for 100%.

## Profiler

The **Profiler** describes one table, column by column (up to 200 columns):
- NULL count and percentage;
- distinct values and duplicate values;
- minimum and maximum;
- the most common values;
- for numeric columns, the mean, median and standard deviation, and a 12-bin histogram.

**Data-quality flags** list what often breaks joins and totals: text with leading or trailing spaces, placeholders such as `N/A` or `unknown` stored as data, one value spelled several ways, and a column named like the table's identifier whose values repeat.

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

**Export** also **copies** the loaded result, as TSV (pastes into a spreadsheet) or as a Markdown table (the first 200 rows).

**Export** downloads:
- the loaded result as CSV, TSV or JSON. In CSV and TSV, NULL is an empty field and the empty string is `""`. When a limit cut the result off, the menu item says only the loaded rows are exported, and the JSON file records it; the CSV file holds only the rows;
- the Verdict report as Markdown or JSON.

Nothing is downloaded or copied until you ask for it.

## Keeping your work

Everything below stays in this browser on this device. **Settings → Kept in this browser** controls each item:

| What | Default | Notes |
|---|---|---|
| Theme | Kept when you choose Light or Dark | "System" follows your device and stores nothing |
| Settings | Only the ones you change | Settings → Reset to defaults |
| Folder names | When you create, switch or delete folders | Their tables are kept only with the option below |
| SQL drafts | **On** | What you typed in each worksheet comes back after a reload. Turn it off to keep only saved worksheets |
| Saved worksheets | When you choose Save (⌘S / Ctrl S) | **Forget saved worksheets** removes saved worksheets and drafts, and turns drafts off. At most 50 are saved, up to 200,000 characters each |
| Query history | **On** | The SQL text and outcome of your latest 200 Run SQL and Analyze actions. Turning it off also clears it |
| Imported datasets | **Off** | When on, copies of the files you import are kept in the browser's private file storage and imported again after a reload. **Remove stored datasets** deletes the copies; so does turning it off |

Results, Verdict reports, expectations and data quality rules are never stored. After a reload, a loaded demo comes back as tables only; your SQL is not replaced.

## Sharing with CaseLink

**Share** in the header packs a portable copy of your work into a link, or a `.qvcase` file, that anyone can open in QueryVerdict. There is no server: the case travels inside the link or the file, and it is built and opened in the browser.

**What you can share**

| Mode | For | Contains |
|---|---|---|
| **Workspace** | Any SQL, working or not: an analysis, a failing query, a dataset, an exercise | The tables you choose, your SQL worksheets, and optionally the last result or error, join expectations and rules |
| **Investigation** | A Verdict finding someone else can check (needs a current, authoritative report) | The same, plus the measurements the recipient must reproduce: output rows, rows multiplied or dropped, expectation outcomes and so on |

For each table you choose **Not included**, **Schema only** (column names and types, no rows), **All rows** or **First rows**. Nothing is included until you choose it. Rows are copied exactly as DuckDB stores them, as a Parquet snapshot: NULL and empty strings stay distinct, and BIGINT, DECIMAL, timestamps with time zones, Unicode and column order are unchanged.

**Investigation options**

- **Reduce to the rows that show the problem** starts from Verdict's sample keys and analyses each candidate. It keeps the fewest rows it can while every selected symptom still holds: a fan-out still fans out, rows are still dropped, an expectation is still violated. Each analysis runs QueryVerdict's own engine, up to 12 analyses or 60 seconds. The result is small, not proven to be the smallest possible.
- **Replace values with synthetic ones** renumbers the join keys consistently in both tables, so equal values stay equal and duplicates stay duplicates. Other values become placeholders: `v1`, `v2`, … for text, ranks for numbers, and day offsets from 2000-01-01 for dates. The analysis must then measure exactly the same values, or the case is refused. Table names, column names and the SQL are not changed, so this is not anonymisation.

**Before you share**

- The **Case preview** shows the measured sizes: case contents, compressed, and link length.
- **Review the exact contents** lists everything in the case. Its sample rows are read back from the snapshot itself, so you see what the recipient will get.
- You confirm that you reviewed the case. Changing anything asks again.
- Anyone with the link or file can open everything in it. Compression is not encryption, and a link cannot be withdrawn once it is shared.

**Link or file**

| Link length | What happens |
|---|---|
| Up to 2,000 characters | Compact: fits anywhere |
| Up to 8,000 characters | Works in browsers and most chat tools |
| Up to 32,000 characters | Shown with a warning: some chat and mail tools cut long links |
| Longer | No link. Share the `.qvcase` file, include fewer rows, choose Schema only, or reduce the case |

A `.qvcase` file can be up to 25 MiB, and up to 64 MiB once unpacked.

**Opening a case**

- **Open a link**, or choose **Open a case file** (the folder icon in the header). The **Case Viewer** shows the case before anything happens: title, tables, SQL, any reported result, and reported evidence labelled "Not independently verified". No SQL has run and your workspace is unchanged.
- **Open in QueryVerdict** restores the case into a new folder of its own, `case_<title>`:
  - its tables are imported there;
  - its SQL opens in new worksheets;
  - its expectations replace yours while it is open (yours come back when it closes).

  Nothing runs until you run it. A banner says the case is open, and that changes affect your copy only.
- **Reproduce investigation** (or **Open and reproduce**) runs Analyze on the shared query, in the case's folder, and compares every reported measurement with the value measured here:
  - **Reproduced:** every value matches;
  - **Partially reproduced:** some match;
  - **Not reproduced:** none match;
  - **Inconclusive:** the analysis here is not authoritative.

  A query that merely runs is never counted as reproduced.
- **Keep in this browser** keeps the case's folder and worksheets after a reload. Until then they are not stored.
- **Close case** removes its folder and worksheets and brings back what you had open.
- To share a changed version, use **Share** while the case is open. The original link never changes.

**Limits:** 20 tables, 50 worksheets and 200,000 characters of SQL per worksheet. A shared result has at most 1,000 rows. Profiler results are not shared; the recipient can profile the shared tables.

## Settings

**Settings** (the gear in the header) changes how the workspace looks and behaves. Changes apply at once. Only the settings you change are kept in this browser, and **Reset to defaults** puts them all back.

| Group | Setting | Default |
|---|---|---|
| Appearance | Accent colour (cobalt, teal, plum, rust or graphite) | Cobalt |
| Appearance | Striped result rows | Off |
| Appearance | Animations: follow the system's reduced-motion preference, or off | Follow system |
| Editor | Font size (12 to 20 px) | 14 px |
| Editor | Show line numbers | On |
| Editor | Wrap long lines by default | Off |
| Editor | Suggest tables, columns and keywords | On |
| Editor | Keyword case, for suggestions and Format SQL (text in quotes and comments never changes) | UPPER |
| Results | Row density (comfortable or compact) | Comfortable |
| Results | Show NULL as (`NULL`, `∅`, `null` or an empty cell); an empty string is always shown as "empty" | NULL |
| Results | Group digits in numbers (1,234,567); display only, exports and copies keep the exact values | Off |
| Results | Rows to load per Run SQL (100, 500 or 1,000) | 1,000 |
| Exports | Default format, listed first in the Export menu (CSV, TSV or JSON) | CSV |
| Exports | Include a header row in CSV and TSV | On |
| Behaviour | Ask before closing a worksheet with unsaved changes | On |
| Behaviour | Start on the home page or the workspace (a link to a page always opens that page) | Home page |
| Behaviour | Show the sidebar | On |
| Behaviour | Inspector: automatic, shown or hidden. Automatic opens it in windows 1440 pixels wide or more | Automatic |
| Behaviour | Taller results after Analyze, unless you have resized the split | On |

Settings also has the theme, the layout presets, and what is kept in this browser (see [Keeping your work](#keeping-your-work)).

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
| Comment or uncomment lines | ⌘ / |
| Duplicate line | ⌘ D |
| Accept or dismiss a suggestion | Return / Esc |
| Leave the editor | Tab (Shift Tab goes back) |
| Undo / Redo | ⌘ Z / ⌘ Shift Z (Ctrl Z / Ctrl Y elsewhere) |
| Resize a focused divider | Arrow keys, Home, End |
| Switch tabs | ← → |
| Close a dialog | Esc, or click outside it |

Tab always leaves the editor, so the keyboard is never trapped there.

## Limits

These are the limits in version 1.1.0. They will be confirmed by measurement before a public launch.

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
| Query checks: time, rows per input, matched pairs | As for Analyze |
| Query checks: diagnostic statements for one query | 400; what is left is listed as not checked |
| Query checks: sample rows per step | 20 |
| Query checks: `TRY_CAST` expressions measured | 12 |
| Row tracing: source rows shown | 200 |
| Likely relationships: tables compared, column pairs measured | 40 and 60; a pair is listed from 30 % matching values |
| Import time | 2 minutes |
| Chart categories | 50 |
| Saved worksheets | 50, up to 200,000 characters each |
| Query history | 200 entries |
| Folders | 50 (plus Default), names up to 40 characters |
| Engine memory | 2 GB, one thread |

## Troubleshooting

**The first visit takes a long time.** Opening the workspace or the demo downloads the DuckDB engine, which is large. The demo's notice and the header show how much has arrived. If the download stops for 30 seconds, the engine is reported as unavailable: check the connection and choose **Retry**, or **Load demo again**.

**Analyze says "No join measured".** The query uses something outside the [supported shape](#analyze-checking-a-join). The answer names what stopped it. Often the fix is to analyse the join on its own first, without `WHERE` or `GROUP BY`.

**Checks says the query was not checked.** Query checks only measure a query they can repeat faithfully. A random sample, a volatile function, a view or a file table function stops them, and the message names it. Query the tables directly to have it checked.

**Checks says it was stopped.** You ran or analyzed something else while it was working. Choose **Check again**.

**A row cannot be traced.** The message says why; see [Writing and running SQL](#writing-and-running-sql). Often tracing the same query without `LIMIT` or `DISTINCT` works.

**A folder cannot be renamed, or a table cannot be moved.** The message names what a copy would lose or break, such as a constraint, view or macro. Nothing was changed. Drop or recreate that object, or leave the folder as it is.

**"The selection holds N statements".** Analyze checks one statement at a time. Put the cursor inside the query you want, or select only that query.

**"Table … does not exist", but you can see the table.** It is in another folder. The message names the folder; activate it in the Explorer or the toolbar's folder menu.

**"Not run: … is in the folder …".** The query names a table in another folder. Folders are strictly separate: activate that folder to query its tables.

**Imports or Analyze wait, and the status bar mentions a transaction.** A transaction you opened with `BEGIN` is still open. Run `COMMIT` or `ROLLBACK`.

**A CSV column of decimals came in as text.** This is deliberate: decimals stay exact text instead of being rounded. Cast the column, for example `CREATE TABLE sales2 AS SELECT *, CAST(amount AS DECIMAL(18,2)) AS amount_num FROM sales`.

**The report says Historical.** Something changed after the analysis: the analysed statement, the data, the expectations, or an engine restart. Choose Analyze again.

**"The join keys have different types".** Verdict compares keys of the same integer type, so that equal keys are equal in the engine too. Cast one side when you create the table, for example `CREATE TABLE t2 AS SELECT CAST(id AS BIGINT) AS id, … FROM t`.

**An import is refused.** The dialog says why: an unsupported format, a file over 50 MiB, the combined limit reached, or a file the engine could not read. The table list is left unchanged.

**"This case cannot be opened".** The link was cut off, changed, or made by a newer QueryVerdict; the message says which. Nothing ran and your workspace is unchanged. Ask the sender for the link again or for the `.qvcase` file.

**Generate CaseLink is disabled.** Either you have not confirmed the review, or the link would be longer than 32,000 characters. Export the `.qvcase` file instead, or include fewer rows.

**The engine restarted.** A stalled operation that could not be cancelled is stopped by replacing the engine. Your SQL is kept, but the tables in the old engine's memory are lost. The notice lists them, with one **Re-import** action for each. Earlier results and reports are marked out of date, and nothing re-runs on its own.

**"Keep imported datasets" is greyed out.** The browser does not offer the private file storage it needs. The reason is shown under the setting.

## Glossary

- **Fan-out:** an input row that appears more than once in the output because its key matches several rows on the other side.
- **Row loss:** an input row that contributes nothing to the output (no match in an INNER JOIN, or a NULL key).
- **Matched pairs:** the number of (left row, right row) pairs the join condition accepts, which equals the output rows of an INNER JOIN.
- **Duplicate key group:** a key value that occurs more than once in one input.
- **Witness:** a sample key, chosen deterministically, that shows a kind of problem and is re-counted to confirm it.
- **Suspicious pattern:** something measured that is often a mistake but can be intended.
- **Observation:** a measured fact, with no judgement.
- **Coverage:** the list of what an analysis did and did not check.
- **Authoritative:** a complete, validated analysis of a supported join on one snapshot of the data. Only authoritative reports state violations as current facts.
- **Session table:** a table that lives in this tab's engine. It is gone after a reload unless dataset keeping is on.
