// CaseLink codec and validation (P-139): round trips, and every way an untrusted case can be bad.
import { describe, expect, it } from 'vitest';
import { containerOf, decodeFile, decodeFragment, encodeCase, fromBase64Url, gzip, HASH_KEY, LINK_PREFIX, sha256Hex, toBase64Url } from '../../../src/core/cases/codec';
import { CASE_LIMITS } from '../../../src/core/cases/limits';
import type { CaseV1 } from '../../../src/core/cases/types';
import { CaseFormatError, depthOf, validateCase } from '../../../src/core/cases/validate';

const base = (over: Partial<CaseV1> = {}): CaseV1 => ({
  format: 'queryverdict-case', version: 1, app: { version: '1.1.0' }, engine: { duckdb: 'v1.5.4', wasm: '1.33.1-dev57.0' },
  mode: 'workspace', title: 'Ünïcode 🦆 title', description: "It's \"quoted\"\nand multi-line",
  datasets: [],
  queries: [{ name: 'worksheet_1', sql: "SELECT 'NULL', '', 9007199254740993 AS big" }], activeQuery: 0,
  result: { query: 0, sql: 'SELECT 1', columns: [{ name: 'x', type: 'VARCHAR' }], rows: [[null], [''], ['9007199254740993'], ['2024-02-29 12:00:00+05:30']], truncated: false },
  expectations: [], rules: [], investigation: null, blobs: [], ...over,
});
const raw = (o: unknown) => JSON.parse(JSON.stringify(o)) as Record<string, unknown>;

describe('round trip', () => {
  it('a link and a file restore exactly the same case, with NULL, empty strings, big integers and Unicode intact', async () => {
    const blob = new Uint8Array([1, 2, 3, 250, 0, 7]);
    const header = base({
      datasets: [{ name: 'orders', columns: [{ name: 'id', type: 'BIGINT' }], sourceRows: '6', data: { kind: 'rows', blob: 0, rows: '6', limited: false, origin: 'snapshot' } }],
      blobs: [{ bytes: blob.byteLength, sha256: await sha256Hex(blob) }],
    });
    const enc = await encodeCase(header, [blob]);
    expect(enc.fragment.startsWith(`${HASH_KEY}${LINK_PREFIX}`)).toBe(true);
    const fromLink = await decodeFragment(enc.fragment);
    expect(fromLink.header).toEqual(header);
    expect([...(fromLink.blobs[0] ?? [])]).toEqual([...blob]);
    const fromFile = await decodeFile(new Blob([enc.compressed as BlobPart]));
    expect(fromFile.header).toEqual(header);
    expect(fromFile.sizes.expanded).toBe(enc.container.byteLength);
  });
  it('Base64URL round-trips every byte value', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    expect([...fromBase64Url(toBase64Url(all), 1_000)]).toEqual([...all]);
  });
});

describe('untrusted input is refused', () => {
  const refuse = async (p: Promise<unknown>, re: RegExp) => {
    await expect(p).rejects.toBeInstanceOf(CaseFormatError);
    await expect(p).rejects.toThrow(re);
  };
  it('malformed Base64URL, cut-off links, foreign prefixes and newer versions', async () => {
    await refuse(decodeFragment('#case=v1.gz.abc$def'), /characters/);
    await refuse(decodeFragment('#case=v1.gz.a'), /impossible length/);
    await refuse(decodeFragment('#case=hello'), /not a CaseLink/);
    await refuse(decodeFragment('#case=v2.gz.AAAA'), /newer QueryVerdict/);
    await refuse(decodeFragment(`#case=v1.gz.${toBase64Url(new Uint8Array([1, 2, 3, 4, 5]))}`), /compressed data could not be read/);
  });
  it('a decompression bomb stops at the expanded-size limit', async () => {
    const bomb = await gzip(new Uint8Array(CASE_LIMITS.maxExpandedBytes + 1024 * 1024)); // ~65 MiB of zeros, a few KiB compressed
    expect(bomb.byteLength).toBeLessThan(200_000);
    await refuse(decodeFile(new Blob([bomb as BlobPart])), /expands to more than 64 MiB/);
  });
  it('not a case, damaged parts and trailing data', async () => {
    await refuse(decodeFile(new Blob([await gzip(new TextEncoder().encode('hello'))] as BlobPart[])), /not a QueryVerdict case/);
    await refuse(decodeFile(new Blob([new Uint8Array([0x50, 0x4b, 3, 4])])), /not a QueryVerdict case file/);
    const blob = new Uint8Array([9, 9, 9]);
    const header = base({ datasets: [{ name: 't', columns: [{ name: 'a', type: 'INTEGER' }], data: { kind: 'rows', blob: 0, rows: '1', limited: false, origin: 'snapshot' } }], blobs: [{ bytes: 3, sha256: await sha256Hex(blob) }] });
    const tampered = containerOf(header, [new Uint8Array([9, 9, 8])]);
    await refuse(decodeFile(new Blob([await gzip(tampered)] as BlobPart[])), /does not match its checksum/);
    const extra = containerOf(header, [blob, new Uint8Array([1])]);
    await refuse(decodeFile(new Blob([await gzip(extra)] as BlobPart[])), /unexpected data/);
  });
  it('strict structure: unknown fields, prototype keys, wrong types, deep nesting, bad expectations and rules', () => {
    const bad = (mut: (o: Record<string, unknown>) => void, re: RegExp) => {
      const o = raw(base());
      mut(o);
      expect(() => validateCase(o)).toThrow(re);
    };
    bad((o) => (o.extra = 1), /unexpected field "extra"/);
    bad((o) => (o.title = 5), /case.title: must be text/);
    bad((o) => (o.version = 3), /needs a newer QueryVerdict/);
    bad((o) => (o.mode = 'investigation'), /required for an investigation/);
    bad((o) => (o.datasets = [{ name: 't', columns: [{ name: 'a', type: 'INTEGER' }], data: { kind: 'rows', blob: 0, rows: '1', limited: false, origin: 'snapshot' } }]), /blob/);
    bad((o) => ((o.queries as unknown[]).push({ name: 'x', sql: 'a'.repeat(CASE_LIMITS.maxSqlChars + 1) })), /longer than 200,000/);
    bad((o) => (o.expectations = [{ kind: 'no-fan-out', join: 0, side: 'middle' }]), /case.expectations\[0\]/);
    bad((o) => (o.rules = [{ name: 'r', dataset: 't', column: 'c', kind: 'range', enabled: true }]), /case.rules\[0\]/);
    bad((o) => ((o.result as Record<string, unknown>).rows = [[null, null]]), /result.rows\[0\]/);
    bad((o) => {
      const d = (blob: number) => ({ name: 'orders', columns: [{ name: 'id', type: 'BIGINT' }], data: { kind: 'schema', blob } });
      o.datasets = [d(0), d(1)];
      o.blobs = [{ bytes: 1, sha256: 'a'.repeat(64) }, { bytes: 1, sha256: 'b'.repeat(64) }];
    }, /lists orders twice/);
    const proto = JSON.parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
    expect(() => validateCase({ ...raw(base()), ...proto })).toThrow(/unexpected field "__proto__"/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    let deep: unknown = 1;
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(depthOf(deep)).toBeGreaterThan(CASE_LIMITS.maxDepth);
    bad((o) => (o.expectations = [deep]), /nested more than/);
  });
  it('validation returns a clean copy, never the input object', () => {
    const o = raw(base());
    const v = validateCase(o);
    expect(v).toEqual(base());
    expect(v).not.toBe(o);
  });
});
