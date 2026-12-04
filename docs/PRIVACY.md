# Privacy

QueryVerdict runs entirely in your browser tab. This page states exactly what it reads, keeps and sends, for version 1.1.0 and the additions since. Where it says "never", the code and its tests enforce it; references are given so you can check.

## In short

- Your files and query results are processed in your browser tab and are **never uploaded**. You can choose to share a copy as a link or file ([Sharing with CaseLink](#sharing-with-caselink)).
- There is **no account, no server-side database, no cookies, no analytics and no tracking**.
- A few items are kept in your browser so a reload does not lose your work. All of them are listed below, and you can turn each one off.

## What the page loads

The page loads its own code, styles and database engine (DuckDB compiled to WebAssembly, plus its `parquet` and `json` extensions) only from the site that served it. The Content Security Policy (`scripts/csp.mjs`) restricts loading and connections to that origin (`default-src 'self'`, `connect-src 'self'`).

Browser tests capture every network request and fail on any request to another origin (`tests/e2e/privacy.spec.ts`). A build check rejects shipped code that contains external URLs (`scripts/check-artifact.mjs`).

The only external addresses on the page are links you can choose to follow, such as the source repository on GitHub. They open in a new tab, without a referrer.

## What happens to your files

When you import a file, the browser hands it to the engine in your tab, which reads it into an in-memory table. The file is not copied anywhere else, unless you turn on **Keep imported datasets in this browser** (see below).

The engine is locked down before it accepts SQL:
- network access is off;
- it can read only the files you imported;
- these settings are fixed and verified.

## What is kept in your browser

Stored in the browser's `localStorage` for this site:

| Key | Contents | When | How to remove |
|---|---|---|---|
| `queryverdict.theme` | `light` or `dark` | Only when you pick Light or Dark; "System" removes it | Settings → Theme → System |
| `queryverdict.worksheets` | The drafts setting; worksheet names, their saved SQL and, while drafts are on, their current SQL | Drafts are on by default; saved text is written when you Save | Settings → Forget saved worksheets empties it, keeping only "drafts off" |
| `queryverdict.history` | The recording setting; for each of the latest 200 Run SQL and Analyze actions: the SQL text, worksheet name, time, elapsed time, outcome, row count and a one-line result | While query history is on (the default) | Settings → Clear history, or turn history off, which empties it and keeps only "recording off" |
| `queryverdict.settings` | The Settings you changed from their defaults: appearance, editor, results, exports and behaviour choices (no SQL, no data) | Only when a setting differs from its default; removed when all are back to default | Settings → Reset to defaults |
| `queryverdict.folders` | The names of the folders you created and which one is active (no tables, no data) | When you create, switch or delete a folder | Delete the folders in the Explorer |
| `queryverdict.keepDatasets` | `1` when dataset keeping is on | Only after you turn it on | Turn the setting off |
| `queryverdict.keptDatasets` | For each kept file: table name, file name, format, size, stored file name | While dataset keeping is on | Turn the setting off, or remove the table |
| `queryverdict.demoLoaded` | `1` while the demo tables are loaded | When you load the demo | Remove the demo tables |

Stored in the browser's private file storage (the Origin Private File System, directory `queryverdict-datasets`): copies of the files you import, each with the folder it belongs to. This happens only while **Keep imported datasets in this browser** is on, which is off by default. Turning the setting off deletes every copy. Removing a table deletes its copy.

**Never stored:** query results, Verdict reports, profiles, rule results and charts.

Your SQL and query history can contain names and values from your data. They stay on this device, in this browser profile. They are not synced or sent anywhere by QueryVerdict. Your browser's own sync or backup features may copy site storage; check your browser's settings if that matters to you.

To remove everything at once, clear this site's data in your browser's settings.

## Copying and downloading

Nothing is put on the clipboard or downloaded until you ask. **Export → Copy result** copies the loaded rows as TSV or Markdown.

Query checks, row tracing, likely relationships and the column-type report run in your browser's engine and are never stored. The practice shop is generated inside the engine; only its folder name is kept, like any folder.

**Copy summary** shows exactly what it will copy. By default it leaves out the analysed SQL, table and column names and the sample keys. It still contains counts and outcomes, so it is not anonymous. Exported Verdict reports leave out SQL, names and key values, except the Markdown variant labelled "with SQL and names".

## Sharing with CaseLink

Sharing is the one way your data can leave this tab, and only when you ask for it.

- **Nothing is shared until you choose it.**
  - The app never puts datasets, SQL or results into the address bar by itself.
  - A CaseLink or `.qvcase` file is made only when you choose **Generate CaseLink** or **Export .qvcase**, after confirming that you reviewed its exact contents.
  - No table is included until you choose to include it.
- **It is not uploaded.**
  - The case is built in your browser.
  - A link carries the case in its fragment (the part after `#`), which browsers do not send to the server that hosts the page.
  - A file goes to your disk.
  - Where the link or file goes next is up to you: a chat, an email, an issue.
- **Anyone who has it can open everything in it.**
  - Compression is not encryption.
  - A link cannot be withdrawn once it is shared, and the case it carries never expires.
  - The case holds the table names, columns and rows you included, your SQL text (including any literal values in it), and optionally the last result or error, expectations, rules and notes.
  - A case is a copy. Opening the link later shows that copy, not your current data.
- **Opening a case runs nothing.**
  - The Case Viewer only decodes and checks the case.
  - Opening it restores it into a new folder, and it is not kept in this browser unless you choose **Keep in this browser**.
  - Opening a link puts the case in that tab's browsing history, like any page you visit.
- **Redaction is not anonymisation.** Synthetic values replace data values, but table names, column names, the SQL and the shape of the data stay.

## Questions and reports

Ask privacy questions in an issue on the [GitHub repository](https://github.com/Yuvakunaal/queryverdict). Report a suspected leak or vulnerability privately, as described in [SECURITY.md](../SECURITY.md).
