// Collects the row-flow steps, findings and coverage of one Query checks run.
import { errorText } from '../engine/errors';
import { LeaseRevokedError } from '../util/errors';
import { TooManyProbes } from './probe';
import type { CheckFinding, FlowStep, Sample, Table } from './types';
import type { Probe } from './probe';

export interface Limits {
  /** Largest estimated join output the checks will count (pairs). */
  readonly pairRows: bigint;
  readonly maxInputRows: bigint;
}

export class Collector {
  readonly steps: FlowStep[] = [];
  readonly findings: CheckFinding[] = [];
  private readonly done = new Set<string>();
  private readonly skipped = new Set<string>();

  constructor(
    readonly probe: Probe,
    readonly limits: Limits,
    private readonly signal: AbortSignal | null = null,
  ) {}

  get checked(): string[] {
    return [...this.done];
  }
  get notChecked(): string[] {
    return [...this.skipped];
  }

  covered(what: string): void {
    this.done.add(what);
  }

  skip(what: string): void {
    this.skipped.add(what);
  }

  step(s: Omit<FlowStep, 'id'>): string {
    const id = `s${this.steps.length + 1}`;
    this.steps.push({ id, ...s });
    return id;
  }

  /** Records which steps feed `step`; unmeasured ones are left out, never guessed. */
  link(step: string, from: readonly (string | null | undefined)[]): void {
    const i = this.steps.findIndex((x) => x.id === step);
    if (i >= 0) this.steps[i] = { ...(this.steps[i] as FlowStep), inputs: from.filter((x): x is string => !!x) };
  }

  find(f: CheckFinding): void {
    if (this.findings.some((x) => x.code === f.code && x.step === f.step && x.title === f.title)) return;
    this.findings.push(f);
  }

  /**
   * Runs one check. A failure of the check (not of the user's query) is recorded as not checked
   * and the run continues. Cancellation and the statement limit stop the whole run.
   */
  async attempt<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof LeaseRevokedError || e instanceof TooManyProbes || this.signal?.aborted) throw e;
      this.skip(`${what}: ${errorText(e).split('\n')[0]}`);
      return null;
    }
  }

  /** A bounded sample, or null (recorded) when it could not be read. */
  async sample(id: string, label: string, sql: () => Promise<string>, total: bigint | null, hide: readonly string[] = []): Promise<Sample | null> {
    if (total === 0n) return null;
    return this.attempt(`sample “${label}”`, async () => {
      const s = await this.probe.sample(await sql(), undefined, hide);
      return { id, label, columns: s.columns, rows: s.rows, ...(total === null ? {} : { total: total.toString() }) };
    });
  }

  async table(sql: () => Promise<string>, columns: readonly string[], note: string, limit = 8): Promise<Table | undefined> {
    const rows = await this.attempt(`evidence “${note}”`, async () => this.probe.query(`SELECT * FROM (\n${await sql()}\n) AS __qv_e LIMIT ${limit}`, { columns: columns.length, maxRows: limit }));
    return rows && rows.length ? { columns, rows, note } : undefined;
  }
}

export const num = (v: bigint | string) => BigInt(v).toLocaleString('en-US');
export const plural = (n: bigint, one: string, many = `${one}s`) => `${num(n)} ${n === 1n ? one : many}`;
/** A percentage with one decimal, never rounded to 0% or 100% when it is neither. */
export function percent(part: bigint, whole: bigint): string {
  if (whole === 0n) return '0%';
  const tenths = (part * 1000n) / whole;
  if (part > 0n && tenths === 0n) return 'under 0.1%';
  if (part < whole && tenths >= 1000n) return 'over 99.9%';
  return `${Number(tenths) / 10}%`;
}
