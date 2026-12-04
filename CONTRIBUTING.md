# Contributing to QueryVerdict

Thank you for your interest. QueryVerdict is a browser-only SQL workspace whose purpose is to report, accurately, what a query did to your rows. Accuracy comes before features, so contributions are reviewed for correctness first.

## Before you start

- Read [AGENTS.md](AGENTS.md). Its rules apply to every contributor, human or agent: privacy (nothing leaves the browser tab), the findings taxonomy (§8), and **never reporting an unanalysed or unsupported query as passing**.
- For anything larger than a small fix, open an issue first and describe the problem, so the approach can be agreed before you write code. Decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).

## Setting up

Node.js 24 (see `.nvmrc`) and npm.

```bash
npm ci
npx playwright install chromium firefox webkit
npm run dev            # http://127.0.0.1:5173/queryverdict/
```

## Making a change

1. Branch from `main` with a purpose-named branch (`feat/…`, `fix/…`, `docs/…`).
2. Keep one logical change per pull request.
3. Add or update tests with the change: unit tests in `tests/unit`, browser tests in `tests/e2e`. Verdict changes also need the brute-force oracle in `tests/oracle` to agree. Query-check changes (`src/core/insight/`) need real-engine tests in `tests/unit/insight`, including a case where the finding must **not** appear.
4. If behaviour, storage or limits change, update [docs/USER_GUIDE.md](docs/USER_GUIDE.md), [docs/PRIVACY.md](docs/PRIVACY.md) and [CHANGELOG.md](CHANGELOG.md) in the same pull request.
5. Run the checks below and make sure they pass.
6. Use a [Conventional Commit](https://www.conventionalcommits.org/) message, for example `fix(verdict): count NULL keys on the right input`.
7. In the pull request, say what changed, why, and how you verified it.

```bash
npm run typecheck
npm run lint
npm run check:repo
npm test
npm run build
npm run test:e2e
python3 -m unittest discover -s tests/oracle
```

## What not to commit

User or private datasets, exports, local databases, credentials or large generated files. Test fixtures must be small, synthetic and live under a `fixtures/` directory. `npm run check:repo` catches the common cases, but review `git status` yourself before committing.

## Licence

By contributing, you agree that your contributions are licensed under the [MIT licence](LICENSE) of this project.
