// Presentation helpers for Query checks (pure).
import type { ChecksReport, FlowStep } from '../../core/insight/types';
import type { ChecksState } from '../../stores/checksStore';

export const group = (t: string) => t.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export interface Change {
  readonly text: string;
  readonly tone: 'up' | 'down' | 'same';
}

export function changeOf(s: Pick<FlowStep, 'rowsIn' | 'rowsOut'>): Change | null {
  if (s.rowsIn === null) return null;
  const d = BigInt(s.rowsOut) - BigInt(s.rowsIn);
  if (d === 0n) return { text: 'no change', tone: 'same' };
  return d > 0n ? { text: `+${group(d.toString())}`, tone: 'up' } : { text: `−${group((-d).toString())}`, tone: 'down' };
}

/** Why a shown report no longer describes the editor and data, or null. */
export function historicalReason(report: ChecksReport, engine: ChecksState['engine'], editorSql: string): string | null {
  if (report.stamp.generation !== engine.generation) return 'The engine restarted after these checks ran.';
  if (report.stamp.epoch !== engine.epoch) return 'The data changed after these checks ran.';
  if (!editorSql.includes(report.sqlText)) return 'The SQL was edited after these checks ran.';
  return null;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function headline(report: ChecksReport): string {
  if (report.status === 'unsupported') return 'These checks could not read this query';
  const suspicious = report.findings.filter((f) => f.category === 'suspicious').length;
  if (suspicious) return `${plural(suspicious, 'suspicious pattern')} to look at`;
  if (report.findings.length) return `No suspicious patterns; ${plural(report.findings.length, 'observation')}`;
  return 'No suspicious patterns measured by these checks';
}

/** Short words for the journey strip. */
export function journeyLabel(s: FlowStep): string {
  if (s.kind === 'source') return s.label.replace(/^(SCAN|READ) /, '');
  if (s.kind === 'join') return s.label.split(' JOIN')[0] + ' JOIN';
  return s.label;
}
