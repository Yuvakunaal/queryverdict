// Query Flow model: the graph is built only from a current-or-historical AUTHORITATIVE report's
// validated join evidence; every other state yields no counts and a banner with its reason.
import { describe, expect, it } from 'vitest';
import { buildFlow, nodeDetail, type Flow, type FlowNodeId } from '../../../src/features/verdict/flowModel';
import type { ReportView } from '../../../src/stores/reportStore';
import { analyzedDraft, failedDraft, ILLUSTRATIVE, ILLUSTRATIVE_WITNESSES, LEGIT_LEFT, NO_LEFT_FAN_OUT, report, unsupportedFinding } from '../verdict-ui/fixtures';

const illustrative = () => report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT], ILLUSTRATIVE_WITNESSES));
const node = (f: Flow, id: FlowNodeId) => f.nodes.find((n) => n.id === id)!;
const fact = (f: Flow, id: FlowNodeId, label: string) => node(f, id).facts.find((x) => x.label === label)?.value;
const edge = (f: Flow, id: string) => f.edges.find((e) => e.id === id)!;
/** Every count-like text the flow would render. */
const allText = (f: Flow) => JSON.stringify({ nodes: f.nodes, edges: f.edges });

describe('buildFlow · illustrative INNER fixture (UI_SPECIFICATION §5)', () => {
  const r = illustrative();
  const f = buildFlow({ report: r, current: true });

  it('is a current, authoritative graph with no banner', () => {
    expect(r.authoritative).toBe(true);
    expect(f.banner).toBeNull();
    expect(f.historical).toBeNull();
    expect(f.nodes.map((n) => n.id)).toEqual(['left', 'right', 'join', 'output']);
  });

  it('inputs: relation as written and exact counts', () => {
    expect(node(f, 'left').title).toBe('orders AS o');
    expect(node(f, 'right').title).toBe('customers AS c');
    expect(fact(f, 'left', 'Input rows')).toBe('8');
    expect(fact(f, 'left', 'NULL-key rows')).toBe('1');
    expect(fact(f, 'left', 'Duplicate key groups')).toBe('0');
    expect(fact(f, 'right', 'Input rows')).toBe('9');
    expect(fact(f, 'right', 'NULL-key rows')).toBe('0');
    expect(fact(f, 'right', 'Duplicate key groups')).toBe('2');
  });

  it('join and output nodes', () => {
    expect(node(f, 'join').title).toBe('INNER JOIN');
    expect(node(f, 'join').detail).toBe('o.customer_id = c.customer_id');
    expect(fact(f, 'join', 'Join type')).toBe('INNER');
    expect(fact(f, 'join', 'Matched pairs')).toBe('8');
    expect(fact(f, 'join', 'Whole inputs')).toBe('One-to-many');
    expect(fact(f, 'join', 'Matched keys')).toBe('One-to-many');
    expect(fact(f, 'output', 'Output rows')).toBe('8');
    expect(fact(f, 'output', 'Matched pairs')).toBe('8');
    expect(fact(f, 'output', 'Unmatched left rows kept')).toBeUndefined();
  });

  it('edges: matched and dropped per side, output rows', () => {
    expect(edge(f, 'left-join').labels).toEqual(['6 matched', '2 dropped']);
    expect(edge(f, 'left-join').loss).toBe(true);
    expect(edge(f, 'right-join').labels).toEqual(['8 matched', '1 dropped']);
    expect(edge(f, 'join-output').labels).toEqual(['8 output rows']);
    expect(edge(f, 'join-output')).toMatchObject({ from: 'join', to: 'output' });
    for (const e of f.edges) expect(e.path).toMatch(/^M [\d.]+ [\d.]+ C /);
  });

  it('markers: fan-out, row loss, suspicious and violation with report labels', () => {
    const left = node(f, 'left').markers;
    expect(left.map((m) => m.kind).sort()).toEqual(['fan-out', 'row-loss', 'suspicious', 'violation']);
    expect(left.find((m) => m.kind === 'violation')).toMatchObject({ label: 'Expectation violation', title: 'Expectation violated', tone: 'violation' });
    expect(left.find((m) => m.kind === 'suspicious')).toMatchObject({ label: 'Suspicious pattern', title: 'Row loss and fan-out together', tone: 'warning' });
    expect(left.find((m) => m.kind === 'fan-out')).toMatchObject({ label: 'Observation', title: 'Left rows multiplied' });
    expect(node(f, 'right').markers.map((m) => m.kind)).toEqual(['row-loss']);
    expect(node(f, 'join').markers).toEqual([]);
    for (const m of f.nodes.flatMap((n) => n.markers)) expect(m.label).not.toMatch(/historical/);
  });

  it('summary repeats the flow in reading order', () => {
    expect(f.summary[0]).toMatch(/^Left input: orders AS o\. Input rows: 8; NULL-key rows: 1; Duplicate key groups: 0\./);
    expect(f.summary[1]).toBe('orders AS o to INNER JOIN: 6 matched, 2 dropped.');
    expect(f.summary[3]).toBe('customers AS c to INNER JOIN: 8 matched, 1 dropped.');
    expect(f.summary.at(-1)).toMatch(/^Output: Join output\. Output rows: 8/);
  });
});

describe('buildFlow · LEFT join', () => {
  it('separates preserved unmatched left rows from dropped rows', () => {
    const f = buildFlow({ report: report(analyzedDraft('LEFT', LEGIT_LEFT, [])), current: true });
    expect(edge(f, 'left-join').labels).toEqual(['2 matched', '1 kept unmatched', '0 dropped']);
    expect(edge(f, 'left-join').loss).toBe(false);
    expect(fact(f, 'output', 'Unmatched left rows kept')).toBe('1');
    expect(fact(f, 'output', 'Output rows')).toBe('4');
    expect(fact(f, 'join', 'Join type')).toBe('LEFT');
  });
});

describe('exact counts', () => {
  it('displays digit-grouped decimal strings beyond Number precision', () => {
    const r = illustrative();
    const big = { ...r, join: { ...r.join!, stats: { ...r.join!.stats!, leftRows: '9007199254740993' } } };
    const f = buildFlow({ report: big, current: true });
    expect(fact(f, 'left', 'Input rows')).toBe('9,007,199,254,740,993');
  });
});

describe('no counts without validated, authoritative evidence', () => {
  it('no report: empty banner, no nodes', () => {
    const f = buildFlow({ report: null, current: false });
    expect(f.nodes).toEqual([]);
    expect(f.edges).toEqual([]);
    expect(f.banner).toMatchObject({ kind: 'empty', title: 'No analysis yet' });
    expect(f.historical).toBeNull();
  });

  it('unsupported: names the construct, no counts', () => {
    const r = report(failedDraft('unsupported', [unsupportedFinding()], 'outside the supported diagnostic scope', []));
    expect(r.status).toBe('unsupported');
    const f = buildFlow({ report: r, current: true });
    expect(f.nodes).toEqual([]);
    expect(f.edges).toEqual([]);
    expect(f.banner).toMatchObject({ kind: 'unavailable', status: 'Unsupported', reportStatus: 'unsupported', construct: 'WHERE filter' });
    expect(f.banner!.body.join(' ')).toMatch(/no counts are shown/);
    expect(f.summary.join(' ')).not.toMatch(/Input rows|matched|dropped/);
  });

  it('non-authoritative (partially analyzed) report with validated stats: still no counts', () => {
    const r = report(analyzedDraft('INNER', ILLUSTRATIVE, [{ kind: 'grain' }], ILLUSTRATIVE_WITNESSES));
    expect(r.authoritative).toBe(false);
    expect(r.join?.stats).not.toBeNull();
    const f = buildFlow({ report: r, current: true });
    expect(f.nodes).toEqual([]);
    expect(f.edges).toEqual([]);
    expect(f.banner).toMatchObject({ kind: 'unavailable', status: 'Partially analyzed' });
    expect(allText(f)).not.toMatch(/\b8\b|\b9\b/);
    expect(nodeDetail({ report: r, current: true }, 'left')).toBeNull();
  });

  it('cancelled run: inconclusive banner, no counts', () => {
    const b = analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT]);
    const r = report(b, { cancelled: true });
    expect(r.authoritative).toBe(false);
    const f = buildFlow({ report: r, current: true });
    expect(f.nodes).toEqual([]);
    expect(f.banner).toMatchObject({ kind: 'unavailable', title: 'Analysis cancelled' });
  });

  it('inconclusive report: no counts', () => {
    const r = report(failedDraft('inconclusive', [], 'validation incomplete', []));
    const f = buildFlow({ report: r, current: true });
    expect(f.nodes).toEqual([]);
    expect(f.banner).toMatchObject({ kind: 'unavailable', title: 'Analysis incomplete' });
  });
});

describe('historical report', () => {
  const r = illustrative();
  const view: ReportView = { report: r, current: false, historicalReason: 'query changed' };
  const f = buildFlow(view);

  it('keeps the graph with a prominent Historical label', () => {
    expect(f.nodes).toHaveLength(4);
    expect(f.historical).toBe('Historical: The SQL was edited after this analysis.');
    expect(f.banner).toMatchObject({ kind: 'historical', title: f.historical });
    expect(f.summary[0]).toMatch(/^Historical: .*not current\.$/);
  });

  it('never presents findings as current', () => {
    const markers = f.nodes.flatMap((n) => n.markers);
    expect(markers.length).toBeGreaterThan(0);
    for (const m of markers) {
      expect(m.label).toMatch(/ · historical$/);
      expect(m.tone).toBe('neutral');
    }
    expect(markers.find((m) => m.kind === 'violation')?.title).toBe('Expectation was violated');
  });

  it('historical and non-authoritative: no counts, historical label kept', () => {
    const bad = report(failedDraft('unsupported', [unsupportedFinding()], 'outside the supported diagnostic scope', []));
    const h = buildFlow({ report: bad, current: false, historicalReason: 'engine restarted' });
    expect(h.nodes).toEqual([]);
    expect(h.historical).toMatch(/^Historical: The engine restarted/);
    expect(h.banner?.kind).toBe('unavailable');
  });
});

describe('nodeDetail', () => {
  const r = illustrative();
  const view: ReportView = { report: r, current: true };
  const rows = (id: string) => Object.fromEntries(nodeDetail(view, id)!.rows.map((x) => [x.label, x.value]));

  it('left input rows and related findings', () => {
    const d = nodeDetail(view, 'left')!;
    expect(d.heading).toBe('Left input · orders AS o');
    expect(d.historical).toBeNull();
    expect(rows('left')).toMatchObject({
      Relation: 'orders', Reference: 'o', 'Join key': 'customer_id', 'Input rows': '8', 'NULL-key rows': '1', 'Duplicate key groups': '0',
      'Matched input rows': '6', 'Rows multiplied': '2', 'Excess copies': '2', 'Unmatched rows': '2', 'Unmatched rows dropped': '2', Evidence: 'Validated evidence',
    });
    const codes = d.findings.map((x) => x.title);
    expect(codes[0]).toBe('Expectation violated');
    expect(codes).toEqual(expect.arrayContaining(['Row loss and fan-out together', 'Left rows multiplied', 'Unmatched rows dropped', 'NULL join keys']));
  });

  it('right, join and output rows', () => {
    expect(rows('right')).toMatchObject({ 'Input rows': '9', 'Duplicate key groups': '2', 'Matched input rows': '8', 'Unmatched rows dropped': '1' });
    expect(rows('join')).toMatchObject({ 'Join type': 'INNER', 'Key condition': 'o.customer_id = c.customer_id', 'Key type': 'INTEGER', 'Matched pairs': '8', 'Matching key groups': '6' });
    expect(rows('output')).toMatchObject({ 'Output rows': '8', 'Matched pairs': '8' });
    expect(nodeDetail(view, 'join')!.findings.map((x) => x.title)).toContain('Join cardinality');
    expect(nodeDetail(view, 'right')!.findings.map((x) => x.title)).not.toContain('NULL join keys');
  });

  it('unknown node or no report: null', () => {
    expect(nodeDetail(view, 'nope')).toBeNull();
    expect(nodeDetail({ report: null, current: false }, 'left')).toBeNull();
  });

  it('historical detail is labelled and its findings are historical', () => {
    const d = nodeDetail({ report: r, current: false, historicalReason: 'data may have changed' }, 'left')!;
    expect(d.historical).toMatch(/^Historical: Inputs may have changed/);
    expect(d.rows.find((x) => x.label === 'Evidence')?.value).toBe('Historical (not current)');
    for (const x of d.findings) expect(x.label).toMatch(/ · historical$/);
  });
});
