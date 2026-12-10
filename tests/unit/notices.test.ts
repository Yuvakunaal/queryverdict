import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { applyExceptions, covered, inventory, noticesText, NOTICES_FILE, upstreamTexts } from '../../scripts/notices.mjs';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(lock: Record<string, Record<string, unknown>>, installed: Record<string, { version: string; license?: string; files?: string[] }>) {
  const dir = mkdtempSync(join(tmpdir(), 'qv-notices-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}');
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...lock } }));
  for (const [loc, p] of Object.entries(installed)) {
    mkdirSync(join(dir, loc), { recursive: true });
    writeFileSync(join(dir, loc, 'package.json'), JSON.stringify({ name: loc.split('node_modules/').pop(), version: p.version, license: p.license }));
    for (const f of p.files ?? ['LICENSE']) writeFileSync(join(dir, loc, f), 'licence text');
  }
  return dir;
}

describe('notices inventory', () => {
  it('real closure: the only problems (two packages ship no licence file) are covered by verified upstream texts; no exceptions remain (P-133, P-143)', () => {
    const { packages, errors } = inventory('.');
    const names = packages.map((p) => p.name);
    for (const n of ['react', 'react-dom', 'scheduler', '@duckdb/duckdb-wasm', 'apache-arrow', 'json-bignum']) expect(names).toContain(n);
    expect(errors).toEqual([
      'node_modules/@duckdb/duckdb-wasm (@duckdb/duckdb-wasm@1.33.1-dev57.0): no licence file in the package',
      'node_modules/react-compiler-runtime (react-compiler-runtime@1.0.0): no licence file in the package',
    ]);
    const { sources, errors: upstreamErrors } = upstreamTexts();
    expect(upstreamErrors).toEqual([]);
    expect(covered(sources, 'npm:@duckdb/duckdb-wasm')).toBe(true);
    expect(covered(sources, 'npm:react-compiler-runtime')).toBe(true);
    expect(JSON.parse(readFileSync('scripts/notices-exceptions.json', 'utf8'))).toEqual({});
  });

  it('every vendored extension version is covered, and THIRD_PARTY_NOTICES.md is current', () => {
    const { sources } = upstreamTexts();
    for (const key of Object.keys(JSON.parse(readFileSync('scripts/extensions.lock.json', 'utf8')))) expect(covered(sources, `ext:${key.split('/')[0]}`)).toBe(true);
    const text = noticesText('.', inventory('.').packages, sources);
    expect(readFileSync(NOTICES_FILE, 'utf8')).toBe(text);
    for (const must of ['Stichting DuckDB Foundation', 'Apache Arrow', 'RapidJSON', 'Boost Software License', 'Mbed TLS is dual-licensed', '### react ']) expect(text).toContain(must);
  });

  it('a tampered upstream text fails verification', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qv-upstream-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'sources.json'), JSON.stringify({ sources: [{ id: 'x', component: 'X', url: 'u', sha256: '0'.repeat(64), covers: ['npm:x'] }] }));
    writeFileSync(join(dir, 'x.txt'), 'changed text');
    const r = upstreamTexts(dir);
    expect(r.sources).toEqual([]);
    expect(r.errors[0]).toMatch(/^upstream text x: SHA-256 [0-9a-f]{64} does not match/);
  });

  it('reads the deprecated licenses array (json-bignum declares MIT that way)', () => {
    expect(inventory('.').packages.find((p) => p.name === 'json-bignum')?.licence).toBe('MIT');
  });

  it('a licence outside the allowlist is accepted only for the reviewed package with the exact text that was read (P-142)', () => {
    expect(inventory('.').errors.filter((e) => e.includes('@animate-ui/react'))).toEqual([]);
    const declared = 'SEE LICENSE IN LICENSE.md';
    const dir = project(
      { 'node_modules/@animate-ui/react': { version: '2.4.6', license: declared }, 'node_modules/other': { version: '1.0.0', license: declared } },
      { 'node_modules/@animate-ui/react': { version: '2.4.6', license: declared, files: ['LICENSE.md'] }, 'node_modules/other': { version: '1.0.0', license: declared, files: ['LICENSE.md'] } },
    );
    // The fixture's text is not the reviewed one, and the second package was never reviewed.
    expect(inventory(dir).errors).toEqual([
      `node_modules/@animate-ui/react (@animate-ui/react@2.4.6): licence ${declared} is not allowlisted`,
      `node_modules/other (other@1.0.0): licence ${declared} is not allowlisted`,
    ]);
    expect(readFileSync(NOTICES_FILE, 'utf8')).toContain('### @animate-ui/react 2.4.6 (MIT with Commons Clause)');
  });

  it('exceptions match only their exact problem; unknown problems and stale exceptions are reported', () => {
    const ex = { 'node_modules/x': { problem: 'no licence file in the package', resolution: 'r', releaseBlocking: true }, 'node_modules/gone': { problem: 'p', resolution: 'r', releaseBlocking: true } };
    const r = applyExceptions(['node_modules/x (x@1): no licence file in the package', 'node_modules/x (x@1): licence GPL-3.0 is not allowlisted'], ex);
    expect(r.tracked.map((t) => t.error)).toEqual(['node_modules/x (x@1): no licence file in the package']);
    expect(r.untracked).toEqual(['node_modules/x (x@1): licence GPL-3.0 is not allowlisted']);
    expect(r.stale).toEqual(['node_modules/gone: exception no longer matches any problem (remove it)']);
  });

  it('checks every installed location, including a nested second version (Codex 7.5)', () => {
    const dir = project(
      {
        'node_modules/a': { version: '1.0.0', license: 'MIT' },
        'node_modules/b': { version: '1.0.0', license: 'MIT' },
        'node_modules/b/node_modules/a': { version: '0.9.0', license: 'UNLICENSED' },
        'node_modules/devtool': { version: '1.0.0', license: 'GPL-3.0', dev: true },
      },
      {
        'node_modules/a': { version: '1.0.0', license: 'MIT' },
        'node_modules/b': { version: '1.0.0', license: 'MIT' },
        'node_modules/b/node_modules/a': { version: '0.9.0', license: 'UNLICENSED' },
        'node_modules/devtool': { version: '1.0.0', license: 'GPL-3.0' },
      },
    );
    const { packages, errors } = inventory(dir);
    expect(packages.map((p) => p.location)).toEqual(['node_modules/a', 'node_modules/b', 'node_modules/b/node_modules/a']);
    expect(errors).toEqual(['node_modules/b/node_modules/a (a@0.9.0): licence UNLICENSED is not allowlisted']);
  });

  it('reports missing licence files, version drift and lockfile/package licence disagreement', () => {
    const dir = project(
      { 'node_modules/a': { version: '1.0.0', license: 'MIT' } },
      { 'node_modules/a': { version: '1.0.1', license: 'ISC', files: [] } },
    );
    expect(inventory(dir).errors).toEqual([
      'node_modules/a (a@1.0.1): installed version differs from the lockfile (1.0.0)',
      'node_modules/a (a@1.0.1): licence ISC differs from the lockfile (MIT)',
      'node_modules/a (a@1.0.1): no licence file in the package',
    ]);
  });
});
