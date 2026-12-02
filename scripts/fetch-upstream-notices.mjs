#!/usr/bin/env node
// Fetches the upstream licence and notice texts listed in licenses/upstream/sources.json into
// licenses/upstream/<id>.txt, at the pinned tags or commits in each URL (P-133, QV-REL-002).
// The texts are committed, so builds and `npm run notices` work offline and reproducibly.
//
//   node scripts/fetch-upstream-notices.mjs           download, verify each recorded SHA-256
//   node scripts/fetch-upstream-notices.mjs --pin     download and record SHA-256 for new entries
//
// A mismatch with a recorded hash fails: an upstream text changed under a pinned reference,
// which needs a human review before the hash is updated. Run only when the engine, its bundled
// components or the vendored extensions change version.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../licenses/upstream/', import.meta.url));
const MANIFEST = `${DIR}sources.json`;
const pin = process.argv.includes('--pin');
const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
let failed = 0;
for (const s of manifest.sources) {
  const res = await fetch(s.url);
  if (!res.ok) {
    console.error(`  ${s.id}: HTTP ${res.status} for ${s.url}`);
    failed++;
    continue;
  }
  const text = (await res.text()).replace(/\r\n/g, '\n');
  const sha256 = createHash('sha256').update(text).digest('hex');
  if (s.sha256 && s.sha256 !== sha256) {
    console.error(`  ${s.id}: SHA-256 ${sha256} does not match the recorded ${s.sha256} (review the upstream change)`);
    failed++;
    continue;
  }
  if (!s.sha256) {
    if (!pin) {
      console.error(`  ${s.id}: no recorded SHA-256 (run with --pin after reviewing the text)`);
      failed++;
      continue;
    }
    s.sha256 = sha256;
  }
  writeFileSync(`${DIR}${s.id}.txt`, text);
  console.log(`  ${s.id}: ${text.length} bytes, ${sha256.slice(0, 12)}…`);
}
if (pin) writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
if (failed) {
  console.error(`fetch-upstream-notices: ${failed} problem(s)`);
  process.exit(1);
}
console.log(`fetch-upstream-notices: ${manifest.sources.length} text(s) verified`);
