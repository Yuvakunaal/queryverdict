// Query Flow model: a logical graph of the analysed join (Left input, Right input → Join → Output),
// built only from the published report's validated evidence (AGENTS.md §8; UI_SPECIFICATION §5).
// Pure presentation: every count is an exact decimal string from `join.stats` / `join.derived`
// (digit grouping only, never a JavaScript number); categories, labels and tones come from the
// existing Verdict model (findingViews, stateNotice, historicalText, answerFor). Nothing is
// measured, inferred or re-decided here. This is NOT the DuckDB physical plan.
import type { ExpectationOutcome, Finding, JoinEvidence, ReportStatus, VerdictReport } from '../../core/verdict/types';
import type { ReportView } from '../../stores/reportStore';
import { answerFor, reasonOf } from './answer';
import {
  capitalise, count, evidenceBadge, findingViews, hasValidatedJoin, historicalText, keyCondition, plural, presentation, relationLabel, relationshipText, stateNotice,
  type FindingView, type Tone,
} from './model';

export type FlowNodeId = 'left' | 'right' | 'join' | 'output';
export const FLOW_ORDER: readonly FlowNodeId[] = ['left', 'right', 'join', 'output'];

export type MarkerKind = 'fan-out' | 'row-loss' | 'suspicious' | 'violation';

/** A finding attached to a node: always text (category label + title) plus an icon kind. */
export interface FlowMarker {
  /** The FindingView key it comes from. */
  readonly key: string;
  readonly kind: MarkerKind;
  /** The report's display label (e.g. "Suspicious pattern"), suffixed " · historical" when not current. */
  readonly label: string;
  readonly title: string;
  readonly tone: Tone;
}

export interface FlowFact {
  readonly label: string;
  readonly value: string;
}

export interface FlowNode {
  readonly id: FlowNodeId;
  readonly kind: 'input' | 'join' | 'output';
  /** "Left input", "Right input", "Join", "Output". */
  readonly kicker: string;
  /** Relation as written (`orders AS o`), `INNER JOIN`, or `Join output`. */
  readonly title: string;
  /** The key equality, for the join node. */
  readonly detail?: string;
  readonly facts: readonly FlowFact[];
  readonly markers: readonly FlowMarker[];
  /** Layout in world coordinates (px at zoom 1). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

export interface FlowEdge {
  readonly id: string;
  readonly from: FlowNodeId;
  readonly to: FlowNodeId;
  /** One line each, e.g. "6 matched", "2 dropped". */
  readonly labels: readonly string[];
  /** Rows of the source side contribute no output (dropped > 0). */
  readonly loss: boolean;
  /** SVG cubic path in world coordinates. */
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
}

export interface FlowBanner {
  /** empty: no report; unavailable: no validated, authoritative evidence; historical: graph kept, not current. */
  readonly kind: 'empty' | 'unavailable' | 'historical';
  /** The report's evidence state label (Unsupported, Inconclusive, Not authoritative …). */
  readonly status?: string;
  readonly reportStatus?: ReportStatus;
  readonly title: string;
  readonly body: readonly string[];
  readonly next: readonly string[];
  /** Unsupported reports: the construct that stopped the analysis, in words. */
  readonly construct?: string;
}

export interface Flow {
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly banner: FlowBanner | null;
  /** "Historical: <reason>." whenever the report is not current (graph or not); null otherwise. */
  readonly historical: string | null;
  /** The flow in reading order, as plain sentences (accessible summary). */
  readonly summary: readonly string[];
  /** World size for fit-to-view. */
  readonly width: number;
  readonly height: number;
}

export interface NodeDetail {
  readonly id: FlowNodeId;
  readonly heading: string;
  readonly rows: readonly FlowFact[];
  /** Related findings, most severe first, labelled historical when the report is not current. */
  readonly findings: readonly FindingView[];
  readonly historical: string | null;
}

// ---------------------------------------------------------------------------------------------
// Layout (fixed logical positions; connectors anchor at a fixed offset from each card's top, so
// card heights may vary with content).

export const FLOW_WIDTH = 1160;
export const FLOW_HEIGHT = 760;
const ANCHOR = 44;
const LAYOUT: Record<FlowNodeId, { x: number; y: number; width: number }> = {
  // Inputs stacked on the left with room for their finding markers (a left card with four markers
  // is about 360 px tall), the join and output centred between them.
  left: { x: 40, y: 30, width: 260 },
  right: { x: 40, y: 440, width: 260 },
  join: { x: 480, y: 280, width: 280 },
  output: { x: 900, y: 280, width: 220 },
};

function connector(x1: number, y1: number, x2: number, y2: number) {
  const dx = Math.max(40, (x2 - x1) / 2);
  // Stop short of the card so the arrowhead tip touches its edge.
  const tip = x2 - 2;
  return {
    path: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${tip - dx} ${y2}, ${tip} ${y2}`,
    // Cubic midpoint (t = 0.5) of this symmetric curve.
    labelX: (x1 + tip) / 2,
    labelY: (y1 + y2) / 2,
  };
}

// ---------------------------------------------------------------------------------------------
// Findings → nodes

const pos = (n: string | undefined) => n !== undefined && n !== '0';

function expectationNodes(f: Finding, outcomes: readonly ExpectationOutcome[]): FlowNodeId[] {
  const o = outcomes.find((x) => String(x.index) === f.evidence?.index);
  const x = (o?.expectation && typeof o.expectation === 'object' ? o.expectation : {}) as Record<string, unknown>;
  switch (x.kind) {
    case 'no-fan-out':
    case 'no-row-loss':
      return x.side === 'right' ? ['right'] : x.side === 'left' ? ['left'] : ['join'];
    case 'relationship':
      return ['join'];
    case 'row-count':
      return ['output'];
    default:
      return ['join'];
  }
}

/** Nodes a finding concerns, and the marker it shows there (null: listed in the detail only). */
function placement(f: Finding, report: VerdictReport): { nodes: FlowNodeId[]; marker: MarkerKind | null } {
  const ev = f.evidence ?? {};
  switch (f.code) {
    case 'join-cardinality':
      return { nodes: ['join', 'output'], marker: null };
    case 'left-rows-multiplied':
      return { nodes: ['left'], marker: 'fan-out' };
    case 'right-rows-multiplied':
      return { nodes: ['right'], marker: 'fan-out' };
    case 'unmatched-rows-dropped':
      return { nodes: [...(pos(ev.leftRowsDropped) ? ['left' as const] : []), ...(pos(ev.rightRowsDropped) ? ['right' as const] : [])], marker: 'row-loss' };
    case 'unmatched-left-rows-preserved':
      return { nodes: ['left', 'output'], marker: null };
    case 'null-join-keys':
      return { nodes: [...(pos(ev.leftNullKeyRows) ? ['left' as const] : []), ...(pos(ev.rightNullKeyRows) ? ['right' as const] : [])], marker: null };
    case 'many-to-many-join':
      return { nodes: ['join'], marker: 'suspicious' };
    case 'loss-and-fan-out':
      return { nodes: [ev.side === 'right' ? 'right' : 'left'], marker: 'suspicious' };
  }
  if (f.category === 'expectation-violation') return { nodes: expectationNodes(f, report.expectations), marker: 'violation' };
  if (f.category === 'suspicious') return { nodes: ['join'], marker: 'suspicious' };
  return { nodes: [], marker: null };
}

interface Placed {
  readonly view: FindingView;
  readonly nodes: readonly FlowNodeId[];
  readonly marker: MarkerKind | null;
}

/** Finding views (display order, labels and tones from findingViews) with their nodes. */
function placedFindings(report: VerdictReport, current: boolean): Placed[] {
  const byKey = new Map<string, Finding>(report.findings.map((f, i) => [`${i}-${f.code}`, f] as const));
  return findingViews(report, current).flatMap((view) => {
    const f = byKey.get(view.key);
    if (!f) return [];
    const p = placement(f, report);
    return [{ view, nodes: p.nodes, marker: p.marker }];
  });
}

// ---------------------------------------------------------------------------------------------
// Availability

type ValidJoin = JoinEvidence & { readonly stats: NonNullable<JoinEvidence['stats']>; readonly derived: NonNullable<JoinEvidence['derived']> };

/** Graph evidence is shown only for an authoritative report with validated join measurements. */
function graphable(report: VerdictReport): report is VerdictReport & { join: ValidJoin } {
  return report.authoritative && hasValidatedJoin(report);
}

const historicalLabel = (reason: string | undefined) => `Historical: ${historicalText(reason).replace(/\.$/, '')}.`;

function unavailableBanner(report: VerdictReport): FlowBanner {
  const badge = evidenceBadge(report);
  const notice = stateNotice(report);
  // The report's own headline for its state (unsupported construct, failed validation …). Taken
  // as if current so it is the state's reason, not the historical relabel (shown separately).
  const headline = answerFor(report, true).headline;
  let construct: string | undefined;
  if (report.status === 'unsupported') {
    const reasons = report.findings.filter((f) => f.category === 'unsupported').map(reasonOf).sort((a, b) => a.priority - b.priority);
    construct = reasons[0]?.title;
  }
  const authoritativeButNoJoin = report.authoritative && !hasValidatedJoin(report);
  return {
    kind: 'unavailable',
    status: authoritativeButNoJoin ? 'No join measurements' : badge.label,
    reportStatus: report.status,
    title: notice?.title ?? (authoritativeButNoJoin ? 'No join measurements' : badge.label),
    body: [
      headline,
      ...(notice?.body ?? []),
      'The flow graph shows counts only for a complete, validated (authoritative) analysis, so no counts are shown here.',
    ].filter((s, i, a) => s && a.indexOf(s) === i),
    next: notice?.next ?? ['Analyze again.'],
    ...(construct ? { construct } : {}),
  };
}

const EMPTY: FlowBanner = {
  kind: 'empty',
  title: 'No analysis yet',
  body: ['Analyze the query to see how its join moves rows: which input rows match, repeat or are dropped. Nothing has been measured yet.'],
  next: ['Analyze the query.'],
};

// ---------------------------------------------------------------------------------------------
// Nodes and edges

function inputFacts(side: 'left' | 'right', join: ValidJoin): FlowFact[] {
  const s = join.stats;
  const L = side === 'left';
  return [
    { label: 'Input rows', value: count(L ? s.leftRows : s.rightRows) },
    { label: 'NULL-key rows', value: count(L ? s.leftNullKeyRows : s.rightNullKeyRows) },
    { label: 'Duplicate key groups', value: count(L ? s.leftDuplicateKeys : s.rightDuplicateKeys) },
  ];
}

function nodeTitle(id: FlowNodeId, join: JoinEvidence): { kicker: string; title: string; detail?: string } {
  switch (id) {
    case 'left':
      return { kicker: 'Left input', title: relationLabel(join.left) };
    case 'right':
      return { kicker: 'Right input', title: relationLabel(join.right) };
    case 'join':
      return { kicker: 'Join', title: `${join.type} JOIN`, detail: keyCondition(join).join(' AND ') };
    case 'output':
      return { kicker: 'Output', title: 'Join output' };
  }
}

function graphFacts(id: FlowNodeId, join: ValidJoin): FlowFact[] {
  const s = join.stats;
  const d = join.derived;
  switch (id) {
    case 'left':
    case 'right':
      return inputFacts(id, join);
    case 'join':
      return [
        { label: 'Join type', value: join.type },
        { label: 'Matched pairs', value: count(s.matchedPairs) },
        { label: 'Whole inputs', value: capitalise(relationshipText(d.relationship)) },
        { label: 'Matched keys', value: capitalise(relationshipText(d.matchedRelationship)) },
      ];
    case 'output':
      return [
        { label: 'Output rows', value: count(d.outputRows) },
        { label: 'Matched pairs', value: count(s.matchedPairs) },
        ...(join.type === 'LEFT' ? [{ label: 'Unmatched left rows kept', value: count(d.leftRowsPreserved) }] : []),
      ];
  }
}

function edgesOf(join: ValidJoin): FlowEdge[] {
  const s = join.stats;
  const d = join.derived;
  const leftJoin = join.type === 'LEFT';
  const a = (id: FlowNodeId) => LAYOUT[id];
  const lc = connector(a('left').x + a('left').width, a('left').y + ANCHOR, a('join').x, a('join').y + ANCHOR - 12);
  const rc = connector(a('right').x + a('right').width, a('right').y + ANCHOR, a('join').x, a('join').y + ANCHOR + 12);
  const oc = connector(a('join').x + a('join').width, a('join').y + ANCHOR, a('output').x, a('output').y + ANCHOR);
  return [
    {
      id: 'left-join', from: 'left', to: 'join', loss: pos(d.leftRowsDropped), ...lc,
      labels: [`${count(s.leftRowsMatched)} matched`, ...(leftJoin ? [`${count(d.leftRowsPreserved)} kept unmatched`] : []), `${count(d.leftRowsDropped)} dropped`],
    },
    { id: 'right-join', from: 'right', to: 'join', loss: pos(d.rightRowsDropped), ...rc, labels: [`${count(s.rightRowsMatched)} matched`, `${count(d.rightRowsDropped)} dropped`] },
    { id: 'join-output', from: 'join', to: 'output', loss: false, ...oc, labels: [plural(d.outputRows, 'output row', 'output rows')] },
  ];
}

function summaryOf(nodes: readonly FlowNode[], edges: readonly FlowEdge[], historical: string | null): string[] {
  const nodeLine = (n: FlowNode) => {
    const facts = n.facts.map((f) => `${f.label}: ${f.value}`).join('; ');
    const marks = n.markers.length ? ` Findings: ${n.markers.map((m) => `${m.label}, ${m.title}`).join('; ')}.` : '';
    return `${n.kicker}: ${n.title}${n.detail ? ` on ${n.detail}` : ''}. ${facts}.${marks}`;
  };
  const name = (id: FlowNodeId) => nodes.find((n) => n.id === id)?.title ?? id;
  const edgeLine = (e: FlowEdge) => `${name(e.from)} to ${name(e.to)}: ${e.labels.join(', ')}.`;
  const by = (id: FlowNodeId) => nodes.find((n) => n.id === id);
  const lines: string[] = [];
  if (historical) lines.push(`${historical} The counts and findings below describe an earlier analysis and are not current.`);
  for (const id of FLOW_ORDER) {
    const n = by(id);
    if (n) lines.push(nodeLine(n));
    for (const e of edges.filter((x) => x.from === id)) lines.push(edgeLine(e));
  }
  return lines;
}

/** The Query Flow graph for the report view, or a banner explaining why no counts are shown. */
export function buildFlow(view: ReportView): Flow {
  const { report, current } = view;
  const historical = report && !current ? historicalLabel(view.historicalReason) : null;
  const none = (banner: FlowBanner): Flow => ({ nodes: [], edges: [], banner, historical, summary: [...(historical ? [historical] : []), banner.title, ...banner.body], width: FLOW_WIDTH, height: FLOW_HEIGHT });
  if (!report) return none(EMPTY);
  if (!graphable(report)) return none(unavailableBanner(report));

  const join = report.join;
  const placed = placedFindings(report, current);
  const nodes: FlowNode[] = FLOW_ORDER.map((id) => ({
    id,
    kind: id === 'join' ? 'join' : id === 'output' ? 'output' : 'input',
    ...nodeTitle(id, join),
    facts: graphFacts(id, join),
    markers: placed
      .filter((p) => p.marker && p.nodes.includes(id))
      .map((p) => ({ key: p.view.key, kind: p.marker as MarkerKind, label: p.view.label, title: p.view.title, tone: p.view.tone })),
    ...LAYOUT[id],
  }));
  const edges = edgesOf(join);
  const banner: FlowBanner | null = historical
    ? {
        kind: 'historical',
        status: 'Historical',
        reportStatus: report.status,
        title: historical,
        body: ['This graph shows an earlier analysis. Its counts and findings describe that earlier state and are not current.'],
        next: ['Analyze again for current evidence.'],
      }
    : null;
  return { nodes, edges, banner, historical, summary: summaryOf(nodes, edges, historical), width: FLOW_WIDTH, height: FLOW_HEIGHT };
}

// ---------------------------------------------------------------------------------------------
// Inspector detail

function nodeDetailRows(id: FlowNodeId, join: ValidJoin): FlowFact[] {
  const s = join.stats;
  const d = join.derived;
  const leftJoin = join.type === 'LEFT';
  switch (id) {
    case 'left':
    case 'right': {
      const L = id === 'left';
      const rel = L ? join.left : join.right;
      return [
        { label: 'Relation', value: rel.name },
        { label: 'Reference', value: rel.ref },
        { label: 'Join key', value: join.keys.map((k) => (L ? k.left : k.right)).join(', ') },
        { label: 'Input rows', value: count(L ? s.leftRows : s.rightRows) },
        { label: 'NULL-key rows', value: count(L ? s.leftNullKeyRows : s.rightNullKeyRows) },
        { label: 'Distinct non-NULL keys', value: count(L ? s.leftDistinctKeys : s.rightDistinctKeys) },
        { label: 'Duplicate key groups', value: count(L ? s.leftDuplicateKeys : s.rightDuplicateKeys) },
        { label: 'Most rows for one key', value: count(L ? s.leftMaxMultiplicity : s.rightMaxMultiplicity) },
        { label: 'Matched input rows', value: count(L ? s.leftRowsMatched : s.rightRowsMatched) },
        { label: 'Rows multiplied', value: count(L ? s.leftRowsMultiplied : s.rightRowsMultiplied) },
        { label: 'Excess copies', value: count(L ? s.leftExcessCopies : s.rightExcessCopies) },
        { label: 'Unmatched rows', value: count(L ? d.leftUnmatchedRows : d.rightUnmatchedRows) },
        ...(L && leftJoin ? [{ label: 'Unmatched rows kept (NULL right columns)', value: count(d.leftRowsPreserved) }] : []),
        { label: 'Unmatched rows dropped', value: count(L ? d.leftRowsDropped : d.rightRowsDropped) },
      ];
    }
    case 'join':
      return [
        { label: 'Join type', value: join.type },
        { label: 'Key condition', value: keyCondition(join).join(' AND ') },
        { label: 'Key type', value: [...new Set(join.keys.map((k) => k.type))].join(', ') },
        { label: 'Matching key groups', value: count(s.matchedKeys) },
        { label: 'Matched pairs', value: count(s.matchedPairs) },
        { label: 'Whole-input relationship', value: capitalise(relationshipText(d.relationship)) },
        { label: 'Matched-key relationship', value: capitalise(relationshipText(d.matchedRelationship)) },
      ];
    case 'output':
      return [
        { label: 'Output rows', value: count(d.outputRows) },
        { label: 'Matched pairs', value: count(s.matchedPairs) },
        ...(leftJoin ? [{ label: 'Unmatched left rows kept', value: count(d.leftRowsPreserved) }] : []),
      ];
  }
}

const isNodeId = (id: string): id is FlowNodeId => (FLOW_ORDER as readonly string[]).includes(id);

/**
 * Inspector rows for one node, with the findings that concern it. Null when the node does not
 * exist or the report has no graph (no report, or no validated authoritative evidence).
 */
export function nodeDetail(view: ReportView, nodeId: string): NodeDetail | null {
  const { report, current } = view;
  if (!report || !isNodeId(nodeId) || !graphable(report)) return null;
  const historical = !current ? historicalLabel(view.historicalReason) : null;
  const evidence = presentation(report, current) === 'historical' ? 'Historical (not current)' : evidenceBadge(report).label;
  const t = nodeTitle(nodeId, report.join);
  return {
    id: nodeId,
    heading: `${t.kicker} · ${t.title}`,
    rows: [...nodeDetailRows(nodeId, report.join), { label: 'Evidence', value: evidence }],
    findings: placedFindings(report, current).filter((p) => p.nodes.includes(nodeId)).map((p) => p.view),
    historical,
  };
}
