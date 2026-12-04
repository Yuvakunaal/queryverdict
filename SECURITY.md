# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 1.1.x | Yes |
| 1.0.x | Yes, until 1.2.0 |
| Earlier, unreleased builds | No |

## Reporting a vulnerability

Please report privately: do not open a public issue. Use GitHub's private reporting: on the repository, open **Security → Report a vulnerability**. Include:

- what an attacker could do, and what they need (a crafted file, a crafted query, a link);
- steps to reproduce, with the smallest file and query that show it;
- the browser and version you used.

The maintainer aims to acknowledge a report within 7 days and to share a plan or a fix within 30 days. Confirmed reports are credited in the release notes unless you ask otherwise.

## What counts

QueryVerdict's promise is that your data never leaves your browser tab, and that the engine can't be used to reach anything you did not give it. These are in scope:

- **Data leaving the tab:** any way the page, a crafted file or a crafted query can send data to another origin. This includes a Content Security Policy bypass and DNS or image beacons.
- **Engine lockdown bypass:** reading files that were not imported, reaching the network, loading extensions, or changing the locked settings (`scripts/csp.mjs`, `src/core/engine/lockdown.ts`).
- **Script injection:** a file name, column name, cell value or SQL text that runs as code or changes the page.
- **Storage beyond what is documented:** anything kept in the browser that [docs/PRIVACY.md](docs/PRIVACY.md) does not list.
- **CaseLink input:** a crafted link or `.qvcase` file that:
  - runs SQL before the user opens it;
  - changes or reads the recipient's other folders;
  - reaches the network;
  - injects script;
  - exhausts memory despite the limits;
  - or gets past validation (`src/core/cases/`).
- **CaseLink output:** a case that contains anything the sender did not select or could not see in its exact-contents preview.
- **A false pass:** a supported join reported with "no issues found", or an expectation shown as held, when the data contradicts it. This is a correctness defect rather than a security one, but it breaks the product's central promise. Please report it the same way, with the files.

Out of scope:
- denial of service from very large files or queries on your own machine (limits exist, but your browser is yours to exhaust);
- issues that require a compromised browser or extension;
- findings that apply only to the test harness build (`harness/`, never deployed).

## How the guarantees are enforced

- **Content Security Policy:** same-origin only, no inline script (`scripts/csp.mjs`), checked on every build (`scripts/check-artifact.mjs`).
- **Network capture:** browser tests fail on any request to another origin (`tests/e2e/privacy.spec.ts`, `tests/e2e/engine-network.spec.ts`).
- **Engine lockdown:** settings are applied and verified before any user SQL runs, with escalation probes in the tests (`tests/e2e/engine-semantics.spec.ts`).
- **CaseLink input is bounded and validated before use** (`src/core/cases/codec.ts`, `validate.ts`):
  - the encoded length is checked first;
  - decompression stops at 64 MiB, so a decompression bomb never expands;
  - the header is limited to 2 MiB, and every field is checked and copied, so unknown fields, prototype keys and over-deep nesting are refused;
  - each binary part is checked against its SHA-256 (corruption, not authenticity).
  - Tables are restored only through the transactional importer, from Parquet bytes: no SQL is built from case text. Restoring goes into a new folder, under the same folder isolation and engine lockdown as everything else.
- **Query checks, row tracing and the workspace measurements** (`src/core/insight/`) send only read-only SELECT statements built from the engine's own parse tree of the user's query (rendered back by DuckDB) and from catalog names quoted by the app, under the same lockdown, folder isolation and time limits; cell values are rendered as text, never as markup.
- **Pinned and verified dependencies:** exact versions and a lockfile. The DuckDB extensions are checked against SHA-256 hashes at build time (`scripts/extensions.lock.json`), and upstream licence texts against recorded hashes (`licenses/upstream/sources.json`).
