// CaseLink orchestration (P-139): what can be shared, building a case, restoring a case into an
// isolated folder, and verifying a shared investigation. Pure format and codec work is in
// src/core/cases; this module connects it to the runtime and the Studio stores.
//
// Guarantees kept here:
//  - Only what the sender selected is captured; tables come from the ACTIVE folder only.
//  - Opening a case runs no user SQL. Restoring is an explicit action: a NEW transient folder is
//    created, the tables are imported through the normal transactional importer (Parquet bytes,
//    never SQL built from the case), the SQL opens in transient worksheets, and the recipient's
//    own folders, worksheets and expectations are left as they were (the previous state is kept
//    and restored when the case is closed). Nothing from a case is kept in the browser unless the
//    recipient chooses Keep.
//  - A failed restore rolls back (the case folder is dropped) and leaves the workspace unchanged.
import type { EngineRuntime } from './bootstrap';
import type { Studio } from './studio';
import { APP_VERSION } from './links';
import { DUCKDB_WASM_PACKAGE_VERSION } from '../core/engine/bundles';
import { encodeCase, sha256Hex, type EncodedCase } from '../core/cases/codec';
import { CASE_LIMITS } from '../core/cases/limits';
import { snapshotTables, type SnapshotRequest } from '../core/cases/snapshot';
import { reduceCase } from '../core/cases/reduce';
import { CASE_FORMAT, CASE_VERSION, type CaseCriterion, type CaseDataset, type CaseResult, type CaseV1, type DecodedCase } from '../core/cases/types';
import { criteriaFromReport, verify, type Verification } from '../core/cases/verification';
import { validateFolderName } from '../stores/folderStore';
import type { Expectation, VerdictReport } from '../core/verdict/types';
import type { QualityRuleInput } from '../core/quality/rules';
import type { CellText } from '../core/results/types';
import type { WorkspaceStore } from '../stores/workspaceStore';
import { answerFor } from '../features/verdict/answer';
import { findingViews } from '../features/verdict/model';

export interface ShareableDataset {
  readonly relation: string;
  readonly origin: string;
  readonly format?: string;
  readonly rowCount?: string;
  readonly bytes?: number;
  readonly columns: readonly { readonly name: string; readonly type: string }[];
}

export interface ShareableReport {
  readonly sql: string;
  readonly headline: string;
  readonly status: string;
  readonly findings: readonly { readonly label: string; readonly title: string; readonly message: string }[];
  readonly criteria: readonly CaseCriterion[];
}

export interface Shareables {
  readonly folder: string;
  readonly datasets: readonly ShareableDataset[];
  readonly worksheets: readonly { readonly id: string; readonly name: string; readonly sql: string }[];
  readonly activeWorksheet: string;
  /** The last Run SQL outcome (result or error), if any. */
  readonly result: Omit<CaseResult, 'query'> | null;
  readonly expectations: readonly Expectation[];
  readonly rules: readonly QualityRuleInput[];
  /** The current, authoritative Verdict report (the only kind an investigation may carry). */
  readonly report: ShareableReport | null;
  /** Why there is no shareable report, when there is one but it cannot be shared. */
  readonly reportNote: string | null;
}

const cellText = (c: CellText): string | null => (c.kind === 'null' ? null : c.kind === 'text' ? c.text : `(${c.type} not shown)`);

/** Everything the Share dialog may offer, read from the live stores (nothing runs). */
export function shareables(runtime: EngineRuntime, studio: Studio): Shareables {
  const folder = studio.folders?.getSnapshot().active ?? 'main';
  const datasets = runtime.datasets.registry
    .getSnapshot()
    .filter((e) => e.kind === 'table' && (e.state === 'ready' || e.state === 'changed') && e.columns?.length)
    .map((e): ShareableDataset => ({
      relation: e.relation, origin: e.origin,
      ...(e.source ? { format: e.source.format, bytes: e.source.bytes } : {}),
      ...(e.rowCount !== undefined ? { rowCount: e.rowCount } : {}),
      columns: (e.columns ?? []).map((c) => ({ name: c.name, type: c.type })),
    }));
  const sheets = studio.worksheets.getSnapshot();
  const q = runtime.queries.getSnapshot().state;
  let result: Shareables['result'] = null;
  if (q.status === 'done' && q.run.result) {
    const r = q.run.result;
    const rows = r.rows.slice(0, CASE_LIMITS.maxResultRows).map((row) => row.map(cellText).map((t) => (t !== null && t.length > CASE_LIMITS.maxCellChars ? t.slice(0, CASE_LIMITS.maxCellChars) : t)));
    result = { sql: q.sql, columns: r.columns.map((c) => ({ name: c.name, type: c.type })), rows, truncated: Object.values(r.truncation).some(Boolean) || r.rows.length > rows.length };
  } else if (q.status === 'error') {
    result = { sql: q.sql, columns: [], rows: [], truncated: false, error: q.message.slice(0, CASE_LIMITS.maxTextChars) };
  }
  const view = runtime.reports.getSnapshot();
  let report: ShareableReport | null = null;
  let reportNote: string | null = null;
  if (view.report) {
    if (!view.current) reportNote = `The latest Verdict report is historical (${view.historicalReason ?? 'out of date'}); analyze again to share it as evidence.`;
    else if (!view.report.authoritative) reportNote = 'The latest Verdict report is not authoritative, so it has no measurements to reproduce.';
    else report = reportOf(view.report);
  }
  return {
    folder, datasets,
    worksheets: sheets.worksheets.map((w) => ({ id: w.id, name: w.name, sql: w.sql })),
    activeWorksheet: sheets.activeId,
    result,
    expectations: runtime.expectations.values(),
    rules: (studio.quality?.getSnapshot().rules ?? []).map((r) => ({ name: r.name, dataset: r.dataset, column: r.column, kind: r.kind, enabled: r.enabled, ...(r.min !== undefined ? { min: r.min } : {}), ...(r.max !== undefined ? { max: r.max } : {}) })),
    report, reportNote,
  };
}

function reportOf(r: VerdictReport): ShareableReport {
  return {
    sql: r.identity.sqlText,
    headline: answerFor(r, true).headline,
    status: r.status,
    findings: findingViews(r, true).slice(0, CASE_LIMITS.maxFindings).map((f) => ({ label: f.label, title: f.title, message: f.message.slice(0, CASE_LIMITS.maxTextChars) })),
    criteria: criteriaFromReport(r),
  };
}

export interface CaseOptions {
  readonly mode: CaseV1['mode'];
  readonly title: string;
  readonly description: string;
  readonly datasets: readonly SnapshotRequest[];
  /** Worksheet ids, in order. */
  readonly worksheets: readonly string[];
  readonly includeResult: boolean;
  readonly includeExpectations: boolean;
  readonly includeRules: boolean;
  /** Investigation only: the criteria (keys) the recipient must reproduce, and notes. */
  readonly criteriaKeys: readonly string[];
  readonly notes: string;
  /** Investigation only: reduce the two joined tables to the rows that show the symptoms (verified). */
  readonly reduce?: boolean;
  /** Investigation only: replace values with synthetic ones (verified unchanged measurements). */
  readonly redact?: boolean;
}

/** The data part of a case (the slow part: snapshots, reduction, redaction), reusable while only text changes. */
export interface CaseData {
  readonly datasets: readonly CaseDataset[];
  readonly blobs: readonly Uint8Array[];
  readonly samples: readonly (readonly (readonly (string | null)[])[])[];
  /** Investigation evidence measured on the shared data (replaces the original when reduced or redacted). */
  readonly evidence: { readonly headline: string; readonly status: string; readonly findings: ShareableReport['findings']; readonly criteria: readonly CaseCriterion[]; readonly summary: string } | null;
}

/** The selections that change the DATA of a case (a change here re-runs the snapshot). */
export const dataKeyOf = (o: CaseOptions) => JSON.stringify([o.mode, o.datasets, o.mode === 'investigation' ? [o.criteriaKeys, o.reduce ?? false, o.redact ?? false] : null]);

export interface BuiltCase {
  readonly header: CaseV1;
  readonly blobs: readonly Uint8Array[];
  /** Per dataset: the first rows read back from its snapshot (what the recipient will get). */
  readonly samples: readonly (readonly (readonly (string | null)[])[])[];
  readonly encoded: EncodedCase;
  /** The full CaseLink URL. */
  readonly link: string;
  readonly sizes: { readonly container: number; readonly compressed: number; readonly linkChars: number };
}

/** The app's own URL (base path included) with a case fragment. */
export function caseLinkUrl(fragment: string, origin: string = location.origin, base: string = import.meta.env.BASE_URL): string {
  return `${new URL(base, origin).href}${fragment}`;
}

/** Snapshots (and, for an investigation, reduces or redacts) the selected data. */
export async function prepareCaseData(runtime: EngineRuntime, o: CaseOptions, signal: AbortSignal = new AbortController().signal, onStep: (s: string) => void = () => undefined): Promise<CaseData> {
  const b = runtime.profile.bounds;
  const bounds = { queueWaitMs: b.queueWaitMs, runMs: b.importMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
  const view = runtime.reports.getSnapshot();
  const report = view.current && view.report?.authoritative ? view.report : null;
  const transform = o.mode === 'investigation' && (o.reduce || o.redact);
  if (transform) {
    if (!report) throw new Error('A current, authoritative Verdict report is needed to reduce or redact.');
    onStep(o.reduce ? 'Reducing the case' : 'Redacting the case');
    const r = await reduceCase(runtime.session, runtime.verdict, bounds, { sql: report.identity.sqlText, expectations: report.expectations.map((x) => x.expectation), report, criteriaKeys: o.criteriaKeys, reduce: !!o.reduce, redact: !!o.redact }, signal, onStep);
    const origin = o.reduce && o.redact ? 'reduced-redacted' : o.reduce ? 'reduced' : 'redacted';
    const evidence = reportOf(r.report);
    return {
      datasets: r.tables.map((t, i): CaseDataset => ({ name: t.name, columns: t.columns, sourceRows: t.sourceRows, data: { kind: 'rows', blob: i, rows: t.rows, limited: false, origin } })),
      blobs: r.tables.map((t) => t.bytes),
      samples: r.tables.map((t) => t.sample),
      evidence: { headline: evidence.headline, status: evidence.status, findings: evidence.findings, criteria: r.criteria, summary: r.summary },
    };
  }
  onStep('Reading the selected tables');
  const snap = await snapshotTables(runtime.session, o.datasets, bounds, CASE_LIMITS.maxExpandedBytes / 2).result;
  if (snap.terminal.status !== 'ok' || !snap.value) {
    const t = snap.terminal;
    throw new Error(t.status === 'error' ? t.message : t.status === 'refused' ? t.reason : `The snapshot did not complete (${t.status}).`);
  }
  return {
    datasets: snap.value.map((x, i): CaseDataset => {
      const req = o.datasets[i] as SnapshotRequest;
      return { name: x.relation, columns: x.columns, sourceRows: x.sourceRows, data: req.rows === 'schema' ? { kind: 'schema', blob: i } : { kind: 'rows', blob: i, rows: x.rows, limited: x.limited, origin: 'snapshot' } };
    }),
    blobs: snap.value.map((x) => x.bytes),
    samples: snap.value.map((x) => x.sample),
    evidence: null,
  };
}

/** Assembles and encodes a case from prepared data and the current selections (fast). */
export async function assembleCase(runtime: EngineRuntime, o: CaseOptions, s: Shareables, data: CaseData): Promise<BuiltCase> {
  const sheets = o.worksheets.map((id) => s.worksheets.find((w) => w.id === id)).filter((w): w is NonNullable<typeof w> => !!w);
  const activeIndex = Math.max(0, sheets.findIndex((w) => w.id === s.activeWorksheet));
  const resultQuery = s.result ? sheets.findIndex((w) => w.sql === s.result?.sql) : -1;
  const transformed = data.evidence !== null;
  const ev = data.evidence ?? (s.report ? { ...s.report, criteria: s.report.criteria.filter((c) => o.criteriaKeys.includes(c.key)), summary: '' } : null);
  const notes = [ev?.summary, o.notes.trim()].filter(Boolean).join('\n\n').slice(0, CASE_LIMITS.maxTextChars);
  const header: CaseV1 = {
    format: CASE_FORMAT, version: CASE_VERSION,
    app: { version: APP_VERSION },
    engine: { duckdb: runtime.engine.getSnapshot().info?.duckdb ?? 'unknown', wasm: DUCKDB_WASM_PACKAGE_VERSION },
    mode: o.mode,
    title: o.title.trim().slice(0, 200),
    description: o.description.trim().slice(0, CASE_LIMITS.maxTextChars),
    datasets: [...data.datasets],
    queries: sheets.map((w) => ({ name: w.name, sql: w.sql })),
    activeQuery: sheets.length ? activeIndex : 0,
    // A reduced or redacted case never carries the original result (it would show original values).
    result: o.includeResult && s.result && !transformed ? { ...s.result, query: Math.max(0, resultQuery) } : null,
    expectations: o.includeExpectations || o.mode === 'investigation' ? [...s.expectations] : [],
    rules: o.includeRules && !transformed ? s.rules.filter((r) => data.datasets.some((d) => d.name === r.dataset)) : [],
    investigation: o.mode === 'investigation' && ev ? { sql: s.report?.sql ?? '', headline: ev.headline, reportStatus: ev.status, findings: ev.findings, criteria: [...ev.criteria], notes } : null,
    blobs: await Promise.all(data.blobs.map(async (x) => ({ bytes: x.byteLength, sha256: await sha256Hex(x) }))),
  };
  const encoded = await encodeCase(header, data.blobs);
  const link = caseLinkUrl(encoded.fragment);
  return { header, blobs: data.blobs, samples: data.samples, encoded, link, sizes: { container: encoded.container.byteLength, compressed: encoded.compressed.byteLength, linkChars: link.length } };
}

/** Builds and encodes a case in one step (tests and simple callers). */
export async function buildCase(runtime: EngineRuntime, studio: Studio, o: CaseOptions, s: Shareables = shareables(runtime, studio)): Promise<BuiltCase> {
  return assembleCase(runtime, o, s, await prepareCaseData(runtime, o));
}

/** What was open before a case, to return to it. */
export interface PreviousState {
  readonly folder: string;
  readonly worksheet: string;
  readonly expectations: readonly Expectation[];
}

export interface OpenedCase {
  readonly header: CaseV1;
  readonly folder: string;
  readonly worksheets: readonly string[];
  readonly previous: PreviousState;
  /** Rules added for the case (removed when it closes). */
  readonly ruleIds: readonly string[];
  readonly kept: boolean;
}

const slug = (title: string) => {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28);
  return /^[a-z_]/.test(s) ? s : `case_${s}`;
};

/**
 * Restores a decoded case into a NEW transient folder. All-or-nothing: if any dataset fails to
 * import, the folder is dropped and the previous state is restored.
 */
export async function restoreCase(runtime: EngineRuntime, studio: Studio, workspace: WorkspaceStore, decoded: DecodedCase, onProgress: (step: string) => void = () => undefined): Promise<OpenedCase> {
  const folders = studio.folders;
  if (!folders) throw new Error('Folders are not available.');
  const h = decoded.header;
  const previous: PreviousState = { folder: folders.getSnapshot().active, worksheet: studio.worksheets.getSnapshot().activeId, expectations: runtime.expectations.values() };
  // A folder name that is free: case_<title>, case_<title>_2, …
  const existing = folders.getSnapshot().folders;
  const base = `case_${slug(h.title || 'shared')}`.replace(/^case_case_/, 'case_').slice(0, 36);
  let name = base;
  for (let n = 2; !validateFolderName(name, existing).ok; n++) name = `${base}_${n}`;
  const made = folders.create(name, { transient: true });
  if (!made.ok) throw new Error(made.error);
  folders.activate(made.name);
  const restoreFolder = made.name;
  try {
    for (const [i, d] of h.datasets.entries()) {
      onProgress(`Restoring ${d.name} (${i + 1} of ${h.datasets.length})`);
      const blob = decoded.blobs[d.data.blob] as Uint8Array;
      const file = new File([blob as BlobPart], `${d.name}.parquet`, { type: 'application/vnd.apache.parquet' });
      const r = await runtime.datasets.importer.run(file, 'parquet', d.name, undefined, 'case', restoreFolder).result;
      if (r.terminal.status !== 'ok') {
        const t = r.terminal;
        throw new Error(`${d.name} could not be restored: ${t.status === 'error' ? t.message : t.status === 'refused' ? t.reason : t.status}.`);
      }
      if (r.value && r.value.relation !== d.name) throw new Error(`${d.name} was restored under another name (${r.value.relation}); the shared SQL would not find it.`);
    }
  } catch (e) {
    onProgress('Rolling back');
    await runtime.datasets.registry.dropFolder(restoreFolder).result;
    folders.forget(restoreFolder);
    folders.activate(previous.folder);
    throw e;
  }
  onProgress('Opening the SQL');
  const ids = h.queries.map((q) => studio.worksheets.create(q.name, q.sql, { transient: true }));
  const active = ids[h.activeQuery];
  if (active) studio.worksheets.activate(active);
  if (h.queries.length === 0) workspace.setSql('');
  const replaced = runtime.expectations.replace(h.expectations as Expectation[]);
  if (!replaced.ok) runtime.expectations.replace([]);
  const ruleIds: string[] = [];
  for (const r of h.rules as QualityRuleInput[]) {
    const added = studio.quality?.add({ ...r, folder: restoreFolder });
    if (added?.ok) ruleIds.push(added.id);
  }
  return { header: h, folder: restoreFolder, worksheets: ids, previous, ruleIds, kept: false };
}

/** Closes an opened case: its folder, worksheets and rules go; the previous state comes back. */
export async function closeCase(runtime: EngineRuntime, studio: Studio, c: OpenedCase): Promise<void> {
  const folders = studio.folders;
  if (folders && folders.getSnapshot().folders.includes(c.folder)) {
    folders.activate(c.previous.folder);
    if (!c.kept) {
      await runtime.datasets.registry.dropFolder(c.folder).result;
      folders.forget(c.folder);
    }
  }
  if (!c.kept) {
    for (const id of c.worksheets) if (studio.worksheets.getSnapshot().worksheets.some((w) => w.id === id)) studio.worksheets.close(id);
    for (const id of c.ruleIds) studio.quality?.remove(id);
  }
  if (studio.worksheets.getSnapshot().worksheets.some((w) => w.id === c.previous.worksheet)) studio.worksheets.activate(c.previous.worksheet);
  runtime.expectations.replace(c.previous.expectations as Expectation[]);
}

/** Keeps an opened case in this browser (explicit consent): its folder and worksheets stop being transient. */
export function keepCase(studio: Studio, c: OpenedCase): OpenedCase {
  studio.folders?.keep(c.folder);
  for (const id of c.worksheets) studio.worksheets.keep(id);
  return { ...c, kept: true };
}

/** Independently analyzes the shared investigation in the case folder and compares the evidence. */
export async function verifyInvestigation(runtime: EngineRuntime, c: OpenedCase): Promise<{ verification: Verification; report: VerdictReport | null }> {
  const inv = c.header.investigation;
  if (!inv) throw new Error('This case is not an investigation.');
  const h = runtime.verdict.analyze(inv.sql, c.header.expectations);
  const r = await h.result;
  const report = r.value ?? null;
  return { verification: verify(inv.criteria, report), report };
}
