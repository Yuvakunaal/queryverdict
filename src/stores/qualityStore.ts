// Data quality rules and their latest results (workspace rebuild). Framework-free; session only:
// nothing is written to browser storage. Separate from the join expectations of
// src/stores/expectationStore.ts, which this store neither reads nor changes.
//
// Rules change only through explicit actions, and only once they pass validation. Evaluation runs
// only on request (evaluate / evaluateAll): one rule at a time, each as its own operation on the
// shared session queue, so a long list never waits past the queue bound. A changed rule drops its
// result. The snapshot carries the session's current generation and epoch so a view can tell when
// a result is outdated (isOutdated) without its own engine subscription.
import type { DatasetEntry } from '../core/datasets/types';
import type { DataEpoch, Generation, SessionEvent } from '../core/engine/types';
import type { ReleaseProfile } from '../core/profile/profile';
import { evaluateRule, isOutdated, type QualitySession, type RuleEvaluation, type RuleResult } from '../core/quality/evaluate';
import { defaultRuleName, hasErrors, ruleCheckKey, validateRule, type QualityRule, type QualityRuleInput, type RuleErrors } from '../core/quality/rules';
import { createStore, type Store } from './createStore';

export interface QualitySnapshot {
  readonly rules: readonly QualityRule[];
  /** Latest result per rule id (only results whose checkKey matches the rule are kept). */
  readonly results: Readonly<Record<string, RuleResult>>;
  /** Rule being evaluated now, if any. */
  readonly running: string | null;
  /** Rules waiting to be evaluated, in order. */
  readonly pending: readonly string[];
  /** The session's current engine generation and data epoch (for outdated detection). */
  readonly current: { readonly generation: Generation | null; readonly epoch: DataEpoch };
}

export interface QualityStoreOptions {
  readonly session: QualitySession & { subscribe(listener: (e: SessionEvent) => void): () => void };
  readonly profile: ReleaseProfile;
  /** The dataset list at the moment of evaluation (for example the registry's getSnapshot). */
  readonly datasets: () => readonly DatasetEntry[];
  /** The active folder (P-136): new rules record it, and a rule of another folder is not checked. */
  readonly folder?: () => { readonly active: string; label(name: string): string };
  /** Initial rules (for example a later import); invalid ones are dropped. */
  readonly initial?: readonly QualityRuleInput[];
}

export type RuleSaveResult = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly errors: RuleErrors };

export interface QualityStore extends Store<QualitySnapshot> {
  /** Adds a rule at the end; a blank name becomes the generated one. Validated against the listed datasets. */
  add(input: QualityRuleInput): RuleSaveResult;
  /** Replaces a rule in place. A change that affects the check drops its result. */
  update(id: string, input: QualityRuleInput): RuleSaveResult;
  setEnabled(id: string, enabled: boolean): void;
  remove(id: string): void;
  /** Queues these rules (enabled ones, in order) for evaluation. */
  evaluate(ids: readonly string[]): void;
  /** Queues every enabled rule. */
  evaluateAll(): void;
  /** Rules follow their table (or every table of a renamed folder) to the new folder (P-140). */
  relocate(from: string, to: string, relation: string | null): void;
  /** Cancels the running check and everything queued; each is recorded as Not checked (cancelled). */
  cancel(): void;
  /** JSON text of the rules and their current results (outdated results are labelled). */
  exportJson(): string;
  dispose(): void;
}

const datasetContext = (datasets: readonly DatasetEntry[], name: string) => {
  const d = datasets.find((x) => x.relation === name);
  return { ...(d ? { columns: d.columns ?? [] } : {}) };
};

function normalise(input: QualityRuleInput): QualityRuleInput {
  const name = input.name.trim();
  const range = input.kind === 'range';
  const base = { dataset: input.dataset, column: input.column, kind: input.kind, ...(range && input.min !== undefined ? { min: input.min } : {}), ...(range && input.max !== undefined ? { max: input.max } : {}) };
  return { ...base, name: name || defaultRuleName(base), enabled: input.enabled, ...(input.folder ? { folder: input.folder } : {}) };
}

export function createQualityStore(options: QualityStoreOptions): QualityStore {
  const { session, profile } = options;
  let next = 0;
  const newId = () => `rule-${++next}`;
  const store = createStore<QualitySnapshot>({
    rules: (options.initial ?? []).filter((r) => !hasErrors(validateRule(r))).map((r) => ({ id: newId(), ...normalise(r) })),
    results: {},
    running: null,
    pending: [],
    current: { generation: session.generation, epoch: session.epoch },
  });
  const patch = (p: Partial<QualitySnapshot>) => store.set({ ...store.getSnapshot(), ...p });
  let active: RuleEvaluation | null = null;
  let disposed = false;

  const off = session.subscribe((e) => {
    if (e.type === 'epoch' || e.type === 'ready' || e.type === 'state') {
      const s = store.getSnapshot();
      const cur = { generation: session.generation, epoch: session.epoch };
      if (cur.generation !== s.current.generation || cur.epoch !== s.current.epoch) patch({ current: cur });
    }
  });

  const setResult = (r: RuleResult) => {
    const s = store.getSnapshot();
    const rule = s.rules.find((x) => x.id === r.ruleId);
    if (!rule || ruleCheckKey(rule) !== r.checkKey) return; // removed or changed meanwhile
    patch({ results: { ...s.results, [r.ruleId]: r } });
  };

  const pump = () => {
    if (disposed || active) return;
    const s = store.getSnapshot();
    const [id, ...rest] = s.pending;
    if (id === undefined) {
      if (s.running !== null) patch({ running: null });
      return;
    }
    const rule = s.rules.find((r) => r.id === id);
    if (!rule || !rule.enabled) {
      patch({ pending: rest });
      pump();
      return;
    }
    const ev = evaluateRule(session, rule, options.datasets(), profile, options.folder?.());
    active = ev;
    patch({ pending: rest, running: id });
    void ev.result.then((r) => {
      if (active !== ev) return;
      active = null;
      if (disposed) return;
      setResult(r);
      patch({ running: null });
      pump();
    });
  };

  /** Saves under `id`, or under a new id when `id` is null; nothing changes if the rule is invalid. */
  const save = (existing: string | null, input: QualityRuleInput): RuleSaveResult => {
    // Editing keeps the rule's folder; a new rule takes the active folder (P-136).
    const previous = existing ? store.getSnapshot().rules.find((r) => r.id === existing) : undefined;
    const value = normalise(previous?.folder && !input.folder ? { ...input, folder: previous.folder } : input);
    const errors = validateRule(value, datasetContext(options.datasets(), value.dataset));
    if (hasErrors(errors)) return { ok: false, errors };
    const id = existing ?? newId();
    const s = store.getSnapshot();
    const exists = s.rules.some((r) => r.id === id);
    const rule: QualityRule = { id, ...value };
    const rules = exists ? s.rules.map((r) => (r.id === id ? rule : r)) : [...s.rules, rule];
    const old = s.results[id];
    const results = { ...s.results };
    if (old && old.checkKey !== ruleCheckKey(rule)) delete results[id];
    patch({ rules, results });
    return { ok: true, id };
  };

  const evaluate = (ids: readonly string[]) => {
    if (disposed) return;
    const s = store.getSnapshot();
    const wanted = s.rules.filter((r) => r.enabled && ids.includes(r.id) && r.id !== s.running && !s.pending.includes(r.id)).map((r) => r.id);
    if (!wanted.length) return;
    patch({ pending: [...s.pending, ...wanted] });
    pump();
  };

  const cancelledResult =(rule: QualityRule): RuleResult => ({
    ruleId: rule.id, checkKey: ruleCheckKey(rule), sql: [], status: 'not-checked', reason: 'cancelled', message: 'Cancelled before it ran.', stamp: null,
  });

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    add(input) {
      return save(null, input.folder || !options.folder ? input : { ...input, folder: options.folder().active });
    },
    update(id, input) {
      if (!store.getSnapshot().rules.some((r) => r.id === id)) return { ok: false, errors: { name: 'This rule no longer exists.' } };
      return save(id, input);
    },
    setEnabled(id, enabled) {
      const s = store.getSnapshot();
      if (!s.rules.some((r) => r.id === id && r.enabled !== enabled)) return;
      patch({ rules: s.rules.map((r) => (r.id === id ? { ...r, enabled } : r)), pending: enabled ? s.pending : s.pending.filter((p) => p !== id) });
    },
    remove(id) {
      const s = store.getSnapshot();
      if (!s.rules.some((r) => r.id === id)) return;
      const results = { ...s.results };
      delete results[id];
      if (s.running === id) active?.cancel();
      patch({ rules: s.rules.filter((r) => r.id !== id), results, pending: s.pending.filter((p) => p !== id) });
    },
    evaluate,
    evaluateAll() {
      evaluate(store.getSnapshot().rules.map((r) => r.id));
    },
    relocate(from, to, relation) {
      const s = store.getSnapshot();
      const hit = (r: (typeof s.rules)[number]) => r.folder === from && (relation === null || r.dataset.toLowerCase() === relation.toLowerCase());
      if (!s.rules.some(hit)) return;
      const results = { ...s.results };
      for (const r of s.rules.filter(hit)) delete results[r.id];
      patch({ rules: s.rules.map((r) => (hit(r) ? { ...r, folder: to } : r)), results });
    },
    cancel() {
      const s = store.getSnapshot();
      const results = { ...s.results };
      for (const id of s.pending) {
        const rule = s.rules.find((r) => r.id === id);
        if (rule) results[id] = cancelledResult(rule);
      }
      patch({ pending: [], results });
      active?.cancel(); // its result settles as cancelled and is recorded by pump's continuation
    },
    exportJson() {
      const s = store.getSnapshot();
      const rules = s.rules.map((r) => {
        const res = s.results[r.id];
        const outdated = res ? isOutdated(res, s.current) : false;
        const result = !res
          ? { status: 'not-evaluated' }
          : res.status === 'not-checked'
            ? { status: 'not-checked', reason: res.reason, message: res.message, sql: res.sql, stamp: res.stamp, outdated }
            : { status: outdated ? 'outdated' : res.status, measuredStatus: res.status, counts: res.counts, samples: res.samples, sql: res.sql, stamp: res.stamp, outdated };
        return { name: r.name, dataset: r.dataset, column: r.column, kind: r.kind, enabled: r.enabled, ...(r.kind === 'range' ? { min: r.min, max: r.max } : {}), result };
      });
      return JSON.stringify({ format: 'queryverdict-data-quality-rules', version: 1, note: 'Dataset rules. A rule is satisfied only when its check ran on the stamped engine generation and data epoch; outdated and not-checked results are not satisfied.', current: s.current, rules }, null, 2);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      off();
      active?.cancel();
      active = null;
    },
  };
}
