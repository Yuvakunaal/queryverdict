// Presentation model for data quality rules (no React): display status, labels, counts, the rule
// editor's draft and its validation, and which rule kinds apply to the chosen column.
import type { DatasetEntry } from '../../core/datasets/types';
import { isOutdated, resolveDataset, type NotCheckedReason, type RuleResult } from '../../core/quality/evaluate';
import {
  buildRuleSql, defaultRuleName, kindApplicability, parseBound, RULE_KIND_HELP, RULE_KIND_LABEL, RULE_KINDS, ruleCheckKey, validateRule,
  type QualityRule, type QualityRuleInput, type RuleErrors, type RuleKind,
} from '../../core/quality/rules';
import type { QualitySnapshot } from '../../stores/qualityStore';

export type DisplayStatus = 'not-evaluated' | 'queued' | 'running' | 'satisfied' | 'violated' | 'not-checked' | 'outdated' | 'disabled';
export type StatusTone = 'neutral' | 'info' | 'success' | 'violation';

export const STATUS_VIEW: Readonly<Record<DisplayStatus, { readonly label: string; readonly tone: StatusTone }>> = Object.freeze({
  'not-evaluated': { label: 'Not evaluated', tone: 'neutral' },
  queued: { label: 'Queued', tone: 'info' },
  running: { label: 'Evaluating…', tone: 'info' },
  satisfied: { label: 'Satisfied', tone: 'success' },
  violated: { label: 'Violated', tone: 'violation' },
  'not-checked': { label: 'Not checked', tone: 'neutral' },
  outdated: { label: 'Outdated (data changed)', tone: 'neutral' },
  disabled: { label: 'Disabled', tone: 'neutral' },
});

export const REASON_LABEL: Readonly<Record<NotCheckedReason, string>> = Object.freeze({
  'table-missing': 'Table missing',
  'column-missing': 'Column missing',
  'not-applicable': 'Rule does not apply to this column',
  'invalid-rule': 'Invalid rule',
  'engine-error': 'Engine error',
  cancelled: 'Cancelled',
  superseded: 'Data changed during the check',
});

/** The latest result for a rule, only if it was measured for the rule as it is now. */
export function currentResult(rule: QualityRule, snapshot: QualitySnapshot): RuleResult | undefined {
  const r = snapshot.results[rule.id];
  return r && r.checkKey === ruleCheckKey(rule) ? r : undefined;
}

/** What the list shows for a rule. Satisfied only for a check that ran on the current data. */
export function displayStatus(rule: QualityRule, snapshot: QualitySnapshot): DisplayStatus {
  if (snapshot.running === rule.id) return 'running';
  if (snapshot.pending.includes(rule.id)) return 'queued';
  if (!rule.enabled) return 'disabled';
  const r = currentResult(rule, snapshot);
  if (!r) return 'not-evaluated';
  if (r.status === 'not-checked') return 'not-checked';
  return isOutdated(r, snapshot.current) ? 'outdated' : r.status;
}

export interface QualitySummary {
  readonly satisfied: number;
  readonly violated: number;
  readonly notChecked: number;
  readonly outdated: number;
  readonly notEvaluated: number;
  readonly disabled: number;
}

export function summarise(snapshot: QualitySnapshot): QualitySummary {
  const s = { satisfied: 0, violated: 0, notChecked: 0, outdated: 0, notEvaluated: 0, disabled: 0 };
  for (const rule of snapshot.rules) {
    const d = displayStatus(rule, snapshot);
    if (d === 'satisfied') s.satisfied++;
    else if (d === 'violated') s.violated++;
    else if (d === 'not-checked') s.notChecked++;
    else if (d === 'outdated') s.outdated++;
    else if (d === 'disabled') s.disabled++;
    else s.notEvaluated++;
  }
  return s;
}

export function summaryText(s: QualitySummary): string {
  const parts = [
    [s.satisfied, 'satisfied'],
    [s.violated, 'violated'],
    [s.notChecked, 'not checked'],
    [s.outdated, 'outdated'],
    [s.notEvaluated, 'not evaluated'],
    [s.disabled, 'disabled'],
  ] as const;
  return parts.filter(([n]) => n > 0).map(([n, l]) => `${n} ${l}`).join(' · ');
}

/** Groups the digits of an exact count text (the digits themselves are never changed). */
export function formatCount(text: string): string {
  return /^\d+$/.test(text) ? text.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : text;
}

/** "payments.amount · Numeric range [0, 100]" */
export function ruleTarget(rule: QualityRule): string {
  const range = rule.kind === 'range' ? ` [${rule.min ?? '?'}, ${rule.max ?? '?'}]` : '';
  return `${rule.dataset}.${rule.column} · ${RULE_KIND_LABEL[rule.kind]}${range}`;
}

/** The count statement for a rule against the listed dataset, or null when it cannot be built. */
export function plannedSql(rule: QualityRule, datasets: readonly DatasetEntry[]): string | null {
  const resolved = resolveDataset(rule.dataset, datasets);
  const ref = 'ref' in resolved ? resolved.ref : { relation: rule.dataset };
  try {
    return buildRuleSql(rule, ref).counts;
  } catch {
    return null;
  }
}

/** One sentence that says what was measured; never a pass claim beyond the rule itself. */
export function resultSentence(rule: QualityRule, r: RuleResult): string {
  if (r.status === 'not-checked') return r.message;
  const c = r.counts;
  const rows = `${formatCount(c.rowsChecked)} ${c.rowsChecked === '1' ? 'row' : 'rows'} checked`;
  const nulls = rule.kind === 'non_negative' || rule.kind === 'range' ? (c.nullRows === '0' ? '' : ` ${formatCount(c.nullRows)} NULL ${c.nullRows === '1' ? 'value was' : 'values were'} not checked by this rule.`) : '';
  if (r.status === 'satisfied') {
    const empty = c.rowsChecked === '0' ? ' The dataset is empty, so no value was tested.' : '';
    return `No violating rows: ${rows}.${empty}${nulls}`;
  }
  const dup = c.duplicateGroups !== null && c.duplicateGroups !== '0' ? `, in ${formatCount(c.duplicateGroups)} duplicated ${c.duplicateGroups === '1' ? 'value' : 'values'}` : '';
  const nullPart = rule.kind === 'unique' && c.nullRows !== '0' ? ` (${formatCount(c.nullRows)} NULL)` : '';
  return `${formatCount(c.violatingRows)} violating ${c.violatingRows === '1' ? 'row' : 'rows'}${nullPart}${dup}: ${rows}.${nulls}`;
}

export function stampText(r: RuleResult): string | null {
  return r.stamp ? `Engine generation ${r.stamp.generation} · data epoch ${r.stamp.epoch}` : null;
}

// ---------------------------------------------------------------------------------------------
// Editor

export interface RuleDraft {
  readonly name: string;
  readonly dataset: string;
  readonly column: string;
  readonly kind: RuleKind;
  readonly min: string;
  readonly max: string;
  readonly enabled: boolean;
}

export function columnsOf(datasets: readonly DatasetEntry[], dataset: string): readonly { readonly name: string; readonly type: string }[] {
  return datasets.find((d) => d.relation === dataset)?.columns ?? [];
}

/** First kind that applies to the column (unique always applies). */
function firstApplicable(type: string | undefined, preferred: RuleKind): RuleKind {
  return kindApplicability(preferred, type).ok ? preferred : 'unique';
}

export function draftFor(rule: QualityRule | null, datasets: readonly DatasetEntry[]): RuleDraft {
  if (rule) {
    return { name: rule.name, dataset: rule.dataset, column: rule.column, kind: rule.kind, min: rule.min === undefined ? '' : String(rule.min), max: rule.max === undefined ? '' : String(rule.max), enabled: rule.enabled };
  }
  const d = datasets.find((x) => x.columns?.length);
  const col = d?.columns?.[0];
  return { name: '', dataset: d?.relation ?? '', column: col?.name ?? '', kind: 'unique', min: '', max: '', enabled: true };
}

/** Changes the dataset: picks its first column and keeps the kind if it still applies. */
export function withDataset(draft: RuleDraft, datasets: readonly DatasetEntry[], dataset: string): RuleDraft {
  const col = columnsOf(datasets, dataset)[0];
  return { ...draft, dataset, column: col?.name ?? '', kind: firstApplicable(col?.type, draft.kind) };
}

export function withColumn(draft: RuleDraft, datasets: readonly DatasetEntry[], column: string): RuleDraft {
  const col = columnsOf(datasets, draft.dataset).find((c) => c.name === column);
  return { ...draft, column, kind: firstApplicable(col?.type, draft.kind) };
}

export interface KindOption {
  readonly kind: RuleKind;
  readonly label: string;
  readonly help: string;
  /** Why the kind cannot be chosen for this column, or null. */
  readonly disabled: string | null;
}

export function kindOptions(draft: RuleDraft, datasets: readonly DatasetEntry[]): readonly KindOption[] {
  const col = columnsOf(datasets, draft.dataset).find((c) => c.name === draft.column);
  return RULE_KINDS.map((kind) => {
    const a = col ? kindApplicability(kind, col.type) : kindApplicability(kind, undefined);
    return { kind, label: RULE_KIND_LABEL[kind], help: RULE_KIND_HELP[kind], disabled: a.ok ? null : a.reason };
  });
}

/** The name a blank Name field will produce. */
export function draftDefaultName(draft: RuleDraft): string {
  const min = parseBound(draft.min).value;
  const max = parseBound(draft.max).value;
  return defaultRuleName({ dataset: draft.dataset, column: draft.column, kind: draft.kind, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
}

/** Builds the rule from the form; field errors are keyed to the control they concern. */
export function buildRule(draft: RuleDraft, datasets: readonly DatasetEntry[]): { readonly value: QualityRuleInput | null; readonly errors: RuleErrors } {
  const errors: RuleErrors = {};
  let min: number | undefined;
  let max: number | undefined;
  if (draft.kind === 'range') {
    const a = parseBound(draft.min);
    const b = parseBound(draft.max);
    if (a.error) errors.min = a.error;
    min = a.value;
    if (b.error) errors.max = b.error;
    max = b.value;
  }
  const value: QualityRuleInput = {
    name: draft.name.trim(), dataset: draft.dataset, column: draft.column, kind: draft.kind, enabled: draft.enabled,
    ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}),
  };
  const d = datasets.find((x) => x.relation === draft.dataset);
  const domain = validateRule(value, d ? { columns: d.columns ?? [] } : {});
  const all: RuleErrors = { ...domain, ...errors };
  return Object.values(all).some((e) => e !== undefined) ? { value: null, errors: all } : { value, errors: {} };
}
