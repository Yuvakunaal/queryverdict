## What and why

<!-- What this changes and the problem it solves. Link the issue: Fixes #123 -->

## How it was verified

<!-- Commands you ran and their results. For UI changes, screenshots in light and dark. -->

- [ ] `npm run typecheck` and `npm run lint`
- [ ] `npm test`
- [ ] `npm run test:e2e` (or the affected specs, named here)
- [ ] `python3 -m unittest discover -s tests/oracle` for Verdict changes

## Checklist

- [ ] Tests added or updated for the change
- [ ] An unsupported or unanalysed query is still never reported as passing
- [ ] Nothing new is stored in the browser, or [docs/PRIVACY.md](../docs/PRIVACY.md) is updated
- [ ] User-facing behaviour is reflected in [docs/USER_GUIDE.md](../docs/USER_GUIDE.md) and [CHANGELOG.md](../CHANGELOG.md)
- [ ] No private data, credentials or large generated files
