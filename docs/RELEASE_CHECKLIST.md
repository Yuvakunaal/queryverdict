# Release checklist

Follow this for every version. A release is a tag on `main`, after the pull request has been reviewed and merged.

## 1. Before the release pull request

- [ ] `CHANGELOG.md`: a section for the new version, with the date and what changed for users
- [ ] `package.json` and `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`), and `APP_VERSION` in `src/app/links.ts`. A unit test keeps the last two equal
- [ ] [docs/USER_GUIDE.md](USER_GUIDE.md) and [docs/PRIVACY.md](PRIVACY.md) match the behaviour, including any new browser storage
- [ ] Decisions recorded in [docs/DECISIONS.md](DECISIONS.md); [docs/PROGRESS.md](PROGRESS.md) updated

## 2. Licences and notices

- [ ] If the engine, its extensions or their bundled components changed version:
  - update the pinned URLs in `licenses/upstream/sources.json`;
  - remove the old hashes, run `npm run notices:fetch -- --pin`;
  - read every changed text.
- [ ] `npm run notices:write`, then review the diff of `THIRD_PARTY_NOTICES.md`
- [ ] `npm run notices -- --release` passes. The build runs this too

## 3. Verification (clean clone)

```bash
npm ci
npx playwright install chromium firefox webkit
npm run typecheck && npm run lint && npm run check:repo
npm test
python3 -m unittest discover -s tests/oracle
python3 scripts/fixtures/make_demo.py --check
npm run build            # includes the notices and artifact checks
QV_BASE_PATH=/ npx vite build --outDir dist-root && QV_BASE_PATH=/ node scripts/check-artifact.mjs dist-root
npm run test:e2e         # Chromium, Firefox and WebKit
```

- [ ] All of the above pass. Record the Playwright totals in the pull request
- [ ] A manual pass in light and dark themes: the demo, the broken revenue walkthrough, Run SQL, Analyze and each Verdict tab, Query Flow, Profiler, rules, import of each format, Settings, a narrow window

## 4. Tag and publish (after the merge)

```bash
git switch main && git pull origin main
git tag -a vX.Y.Z -m "QueryVerdict vX.Y.Z"
git push origin vX.Y.Z
awk '/^## \[X.Y.Z\]/{p=1;next} /^## \[|^\[X.Y.Z\]:/{p=0} p' CHANGELOG.md > /tmp/notes.md
gh release create vX.Y.Z --verify-tag --title "QueryVerdict vX.Y.Z" --notes-file /tmp/notes.md
```

## 5. Deployment (by hand: the repository has no deploy workflow)

- [ ] Build the tagged commit for its address: the base path (`QV_BASE_PATH` when it is not the default) and `QV_PUBLIC_URL`
- [ ] Deploy that `dist/` only
- [ ] `node scripts/check-host.mjs <address>` passes. It reads HTTP assets and does not run the app
- [ ] On the deployed site, in Chrome, Firefox and Safari, with an empty cache:
  - the demo works end to end (8 rows in, 8 out, 2 duplicated, 2 dropped);
  - **Try the broken revenue query** shows 11,134, and the corrected query 9,004;
  - a direct link to `#/workspace` runs SQL;
  - a shared link preview shows the card;
  - no request leaves the origin (browser developer tools, Network tab);
  - `LICENSE.txt` and `THIRD_PARTY_NOTICES.txt` open from the footer
