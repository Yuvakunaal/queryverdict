#!/usr/bin/env node
// Third-party licence inventory and notices (TESTING_STRATEGY §5.10, PRD QV-REL-002, P-133).
// The production closure comes from package-lock.json: every installed location
// (node_modules/…, including nested node_modules/a/node_modules/b) that is not marked dev-only.
// Each location is checked separately, so two versions of one package are two entries.
// For each: the installed package.json must exist and match the lockfile version, the declared
// licence must be allowlisted (and agree with the lockfile), and a licence file must be present.
// Writes build/notices.json.
//
// Components whose packages carry no licence text (the DuckDB-WASM npm package, what its WASM
// links, the vendored DuckDB extensions) are covered by upstream texts committed under
// licenses/upstream/ (fetched at pinned references by scripts/fetch-upstream-notices.mjs and
// verified here by SHA-256). A problem or vendored binary is resolved only when a verified
// upstream text covers it. THIRD_PARTY_NOTICES.md is generated from both sources:
//
//   node scripts/notices.mjs              inventory; tracked problems are reported
//   node scripts/notices.mjs --write      also (re)write THIRD_PARTY_NOTICES.md
//   node scripts/notices.mjs --release    fail on anything unresolved or a stale THIRD_PARTY_NOTICES.md
//
// Known, reviewed problems can still be listed in scripts/notices-exceptions.json; `--release`
// fails on any of them. Unknown problems and stale exceptions always fail. A declared licence is
// not a substitute for reading the licence text in the release review.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const EXCEPTIONS_PATH = fileURLToPath(new URL('./notices-exceptions.json', import.meta.url));
const EXTENSION_LOCK_PATH = fileURLToPath(new URL('./extensions.lock.json', import.meta.url));
const UPSTREAM_DIR = fileURLToPath(new URL('../licenses/upstream/', import.meta.url));
export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.md';

/** Provisional allowlist; to be finalised with the project licence (M15). */
export const ALLOWED_LICENCES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD'];

/**
 * Packages whose licence is not on the allowlist but was reviewed and accepted, each pinned to the
 * exact licence text read (P-142). A changed text fails the check and needs a new review.
 * @type {Record<string, { declared: string, licence: string, file: string, sha256: string }>}
 */
export const REVIEWED_LICENCES = {
  // Not an OSI licence: use inside an application is allowed; selling or redistributing the
  // components themselves is not. QueryVerdict's own code stays MIT.
  '@animate-ui/react': { declared: 'SEE LICENSE IN LICENSE.md', licence: 'MIT with Commons Clause', file: 'LICENSE.md', sha256: 'bb145c4b692008a88e8e565953d1ca258f2f9ea25190afaa86877a9e9de1c040' },
};

/**
 * @param {string} dir installed package
 * @param {string} name
 * @param {string} declared
 */
function reviewed(dir, name, declared) {
  const r = REVIEWED_LICENCES[name];
  if (!r || r.declared !== declared) return false;
  const file = join(dir, r.file);
  return existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === r.sha256;
}

/**
 * @param {string} p
 * @returns {any}
 */
function readJson(p) {
  return JSON.parse(readFileSync(p, 'utf8'));
}

/** @param {string} location e.g. node_modules/a/node_modules/@scope/b */
function nameFromLocation(location) {
  const parts = location.split('node_modules/');
  return (parts[parts.length - 1] ?? location).replace(/\/$/, '');
}

/**
 * @param {string} rootDir project root containing package-lock.json and node_modules
 * @returns {{ packages: { location: string, name: string, version: string, licence: string | null, files: string[] }[], errors: string[] }}
 */
export function inventory(rootDir) {
  const root = resolve(rootDir);
  /** @type {string[]} */
  const errors = [];
  const lockPath = join(root, 'package-lock.json');
  if (!existsSync(lockPath)) return { packages: [], errors: ['package-lock.json not found'] };
  const lock = readJson(lockPath);
  const entries = Object.entries(lock.packages ?? {}).filter(([loc, meta]) => loc.startsWith('node_modules/') && !meta.dev && !meta.devOptional && !meta.link);
  /** @type {{ location: string, name: string, version: string, licence: string | null, files: string[] }[]} */
  const packages = [];
  for (const [location, meta] of entries) {
    const name = nameFromLocation(location);
    const dir = join(root, location);
    const pkgPath = join(dir, 'package.json');
    if (!existsSync(pkgPath)) {
      if (!meta.optional) errors.push(`${location}: not installed`);
      continue;
    }
    const pkg = readJson(pkgPath);
    // npm's deprecated `licenses` array is still used by some packages (for example json-bignum).
    const legacy = Array.isArray(pkg.licenses) ? pkg.licenses.map((/** @type {{ type?: string }} */ l) => l?.type).filter(Boolean) : [];
    const licence = typeof pkg.license === 'string' ? pkg.license : legacy.length === 1 ? String(legacy[0]) : null;
    const files = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f));
    packages.push({ location, name, version: pkg.version, licence, files });
    const id = `${location} (${name}@${pkg.version})`;
    if (meta.version && meta.version !== pkg.version) errors.push(`${id}: installed version differs from the lockfile (${meta.version})`);
    if (!licence) errors.push(`${id}: no declared licence`);
    else if (!ALLOWED_LICENCES.includes(licence) && !reviewed(dir, name, licence)) errors.push(`${id}: licence ${licence} is not allowlisted`);
    if (licence && meta.license && meta.license !== licence) errors.push(`${id}: licence ${licence} differs from the lockfile (${meta.license})`);
    if (files.length === 0) errors.push(`${id}: no licence file in the package`);
  }
  packages.sort((a, b) => a.location.localeCompare(b.location));
  return { packages, errors };
}

/**
 * Splits problems into tracked (reviewed exceptions) and untracked, and reports stale exceptions.
 * @param {string[]} errors
 * @param {Record<string, { problem: string, resolution: string, releaseBlocking: boolean }>} exceptions
 */
export function applyExceptions(errors, exceptions) {
  const tracked = [];
  const untracked = [];
  const used = new Set();
  for (const e of errors) {
    const key = Object.keys(exceptions).find((k) => e.startsWith(`${k} (`) && e.endsWith(`: ${exceptions[k]?.problem}`));
    if (key) {
      tracked.push({ error: e, ...exceptions[key] });
      used.add(key);
    } else untracked.push(e);
  }
  const stale = Object.keys(exceptions).filter((k) => !used.has(k)).map((k) => `${k}: exception no longer matches any problem (remove it)`);
  return { tracked, untracked, stale };
}

/**
 * The committed upstream texts, each verified against its recorded SHA-256.
 * @param {string} dir
 * @returns {{ sources: { id: string, component: string, url: string, sha256: string, covers: string[], note?: string, section?: string, text: string }[], errors: string[] }}
 */
export function upstreamTexts(dir = UPSTREAM_DIR) {
  /** @type {string[]} */
  const errors = [];
  const manifestPath = join(dir, 'sources.json');
  if (!existsSync(manifestPath)) return { sources: [], errors: [`${manifestPath} not found`] };
  const sources = [];
  for (const s of readJson(manifestPath).sources) {
    const file = join(dir, `${s.id}.txt`);
    if (!existsSync(file)) {
      errors.push(`upstream text ${s.id}: missing (run scripts/fetch-upstream-notices.mjs)`);
      continue;
    }
    const text = readFileSync(file, 'utf8');
    const sha = createHash('sha256').update(text).digest('hex');
    if (!s.sha256 || sha !== s.sha256) {
      errors.push(`upstream text ${s.id}: SHA-256 ${sha} does not match sources.json (${s.sha256 ?? 'none'})`);
      continue;
    }
    sources.push({ ...s, text });
  }
  return { sources, errors };
}

/** Whether verified upstream texts cover a key such as `npm:@duckdb/duckdb-wasm` or `ext:v1.5.4`. */
export const covered = (/** @type {{ covers: string[] }[]} */ sources, /** @type {string} */ key) => sources.some((s) => s.covers.includes(key));

const fence = (/** @type {string} */ text) => `~~~~text\n${text.replace(/\s+$/, '')}\n~~~~\n`;

/**
 * THIRD_PARTY_NOTICES.md: deterministic (no dates), from the inventory and the upstream texts.
 * @param {string} rootDir
 * @param {ReturnType<typeof inventory>['packages']} packages
 * @param {ReturnType<typeof upstreamTexts>['sources']} sources
 */
export function noticesText(rootDir, packages, sources) {
  const root = resolve(rootDir);
  const out = [
    '# Third-party notices',
    '',
    'QueryVerdict is licensed under the MIT licence (see `LICENSE`). It redistributes the third-party software listed below, each under its own licence. This file is generated by `node scripts/notices.mjs --write`; do not edit it by hand.',
    '',
    '- **Database engine:** DuckDB-WASM, which links DuckDB and its bundled components, Apache Arrow C++ and RapidJSON; and the DuckDB `parquet` and `json` extensions, served from this site. Their texts come from the upstream repositories at pinned versions (`licenses/upstream/sources.json`), because the npm package ships none.',
    '- **JavaScript packages** bundled into the application, with the licence files they ship.',
    '- **Animate UI** (`@animate-ui/react`) is under the MIT licence with a Commons Clause condition: it may be used as part of an application such as this one, but its components may not be sold or redistributed on their own. The MIT licence of QueryVerdict covers QueryVerdict\'s own code, not those components.',
    '',
    'Apache-2.0 components (Apache Arrow, Apache Parquet format definitions, Apache Thrift, FastPFor, t-digest): this product includes software developed at The Apache Software Foundation (https://www.apache.org/). Mbed TLS is dual-licensed; QueryVerdict uses it under Apache-2.0. Test-only components of DuckDB (`third_party/catch`, `third_party/imdb`) are not part of any shipped binary and are not listed.',
    '',
    '## Database engine',
    '',
  ];
  for (const s of sources.filter((x) => x.section !== 'packages')) {
    out.push(`### ${s.component}`, '', `Source: ${s.url}${s.note ? `  \n${s.note}` : ''}`, '', fence(s.text));
  }
  out.push('## JavaScript packages', '');
  for (const p of packages) {
    out.push(`### ${p.name} ${p.version} (${REVIEWED_LICENCES[p.name]?.licence ?? p.licence ?? 'licence not declared'})`, '');
    if (!p.files.length) {
      const up = sources.filter((s) => s.covers.includes(`npm:${p.name}`));
      const engine = up.filter((s) => s.section !== 'packages').map((s) => s.component);
      out.push(engine.length ? `The package ships no licence file; see the engine section above: ${engine.join('; ')}.` : 'The package ships no licence file.', '');
      // An upstream text for a package outside the engine is printed with the package.
      for (const s of up.filter((x) => x.section === 'packages')) out.push(`Source: ${s.url}`, '', s.note ?? '', '', fence(s.text));
      continue;
    }
    for (const f of p.files) out.push(fence(readFileSync(join(root, p.location, f), 'utf8')));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const release = process.argv.includes('--release');
  const write = process.argv.includes('--write');
  const quiet = process.argv.includes('--quiet');
  const { packages, errors } = inventory('.');
  const upstream = upstreamTexts();
  // A package without a licence file is resolved when a verified upstream text covers it.
  const resolved = errors.filter((e) => {
    const m = /^(node_modules\/\S+) \((.+)@[^@]+\): no licence file in the package$/.exec(e);
    return !!m && covered(upstream.sources, `npm:${m[2]}`);
  });
  const remaining = errors.filter((e) => !resolved.includes(e));
  const exceptions = existsSync(EXCEPTIONS_PATH) ? JSON.parse(readFileSync(EXCEPTIONS_PATH, 'utf8')) : {};
  const { tracked, untracked, stale } = applyExceptions(remaining, exceptions);
  const vendored = existsSync(EXTENSION_LOCK_PATH)
    ? Object.keys(JSON.parse(readFileSync(EXTENSION_LOCK_PATH, 'utf8'))).map((p) => {
        const ok = covered(upstream.sources, `ext:${p.split('/')[0]}`);
        return { path: `duckdb-ext/${p}`, status: ok ? 'covered by the DuckDB upstream notices' : 'notices unresolved (no upstream text covers this DuckDB version)', releaseBlocking: !ok };
      })
    : [];
  const text = noticesText('.', packages, upstream.sources);
  if (write) writeFileSync(resolve(NOTICES_FILE), text);
  const current = existsSync(resolve(NOTICES_FILE)) && readFileSync(resolve(NOTICES_FILE), 'utf8') === text;
  const out = resolve('build/notices.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ generatedFrom: 'package-lock.json production locations', packages, resolved, tracked, untracked, stale, vendored, upstream: upstream.sources.map((s) => ({ id: s.id, component: s.component, url: s.url, sha256: s.sha256, covers: s.covers })) }, null, 2) + '\n');
  if (!quiet) for (const p of packages) console.log(`  ${p.location}  ${p.name}@${p.version}  ${p.licence}  [${p.files.join(', ') || 'no licence file'}]`);
  for (const r of resolved) if (!quiet) console.log(`  resolved by upstream text: ${r}`);
  for (const t of tracked) console.warn(`  tracked (release-blocking): ${t.error}; resolution: ${t.resolution}`);
  for (const v of vendored) if (v.releaseBlocking || !quiet) console.warn(`  vendored binary${v.releaseBlocking ? ' (release-blocking)' : ''}: ${v.path}: ${v.status}`);
  const blocking = vendored.filter((v) => v.releaseBlocking);
  const failures = [
    ...untracked,
    ...stale,
    ...upstream.errors,
    ...(release ? [...tracked.map((t) => `unresolved: ${t.error}`), ...blocking.map((v) => `unresolved: ${v.path}`), ...(current ? [] : [`${NOTICES_FILE} is missing or out of date (run node scripts/notices.mjs --write)`])] : []),
  ];
  if (failures.length) {
    console.error(`notices: ${failures.length} problem(s)${release ? ' (release mode)' : ''}`);
    for (const e of failures) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`notices: ${packages.length} runtime package location(s), ${upstream.sources.length} upstream text(s) verified; ${tracked.length + blocking.length} release-blocking item(s); ${NOTICES_FILE} ${write ? 'written' : current ? 'current' : 'out of date'}`);
}
