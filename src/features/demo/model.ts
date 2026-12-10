// What loading the demo would change in the current workspace (M13; UI_SPECIFICATION §2
// "Replacing an active workspace"). Pure, so the confirmation text is unit-tested. The demo never
// removes a user's dataset: it replaces the query text, the declared expectations and earlier demo
// tables only, and the dialog says exactly which of these apply.
import type { DatasetEntry } from '../../core/datasets/types';
import type { Expectation } from '../../core/verdict/types';
import { DEMO_EXPECTATION, DEMO_TABLE_NAMES, demoQuery } from '../../demo/demo';

export interface DemoImpactInput {
  readonly entries: readonly DatasetEntry[];
  readonly sql: string;
  readonly expectations: readonly Expectation[];
  /** A Run SQL result (or its error) is shown. */
  readonly hasResult: boolean;
  /** A Verdict report is shown. */
  readonly hasReport: boolean;
  /** Queued or running user operations (imports, queries, analyses, removals, previews). */
  readonly pendingWork: number;
  /** The landing page's demo (P-141): the example opens in its own worksheet and is run and analysed. */
  readonly tour?: boolean;
}

export interface DemoImpact {
  /** Nothing to replace or mention: the demo can load at once. */
  readonly needsConfirmation: boolean;
  /** What the demo would replace or change. */
  readonly changes: readonly string[];
  /** What stays as it is, and how the demo fits around it. */
  readonly kept: readonly string[];
  /** The user's own SQL text or expectations would be replaced. */
  readonly replacesUserWork: boolean;
}

const sameExpectation = (a: Expectation, b: Expectation) => JSON.stringify(a) === JSON.stringify(b);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function listNames(names: readonly string[], max = 5): string {
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}

export function demoImpact(input: DemoImpactInput): DemoImpact {
  const changes: string[] = [];
  const kept: string[] = [];
  const demoEntries = input.entries.filter((e) => e.origin === 'demo');
  const own = input.entries.filter((e) => e.origin !== 'demo');

  // The query text is the user's unless it is empty or already the example query for the loaded demo tables.
  const orders = demoEntries.find((e) => e.source?.fileName === 'orders.csv')?.relation ?? DEMO_TABLE_NAMES.orders;
  const customers = demoEntries.find((e) => e.source?.fileName === 'customers.csv')?.relation ?? DEMO_TABLE_NAMES.customers;
  const sqlIsExample = input.sql === demoQuery({ orders, customers });
  // A tour opens a new worksheet, so the editor's text is never replaced by it.
  const replacesSql = !input.tour && input.sql.trim() !== '' && !sqlIsExample;
  const expectationsAreExample = input.expectations.length === 1 && sameExpectation(input.expectations[0] as Expectation, DEMO_EXPECTATION);
  const replacesExpectations = input.expectations.length > 0 && !expectationsAreExample;

  if (replacesSql) changes.push('The query in the editor is replaced by the example query.');
  if (replacesExpectations) changes.push(`Your ${plural(input.expectations.length, 'declared expectation is', 'declared expectations are')} replaced by the example expectation (no left fan-out).`);
  if (input.tour && (input.hasResult || input.hasReport)) {
    const shown = input.hasResult && input.hasReport ? 'The result and the Verdict report shown now are' : input.hasResult ? 'The result shown now is' : 'The Verdict report shown now is';
    changes.push(`${shown} replaced when the example is run and analyzed.`);
  }
  if (replacesSql && (input.hasResult || input.hasReport)) {
    const shown = input.hasResult && input.hasReport ? 'The result and the Verdict report shown now stay' : input.hasResult ? 'The result shown now stays' : 'The Verdict report shown now stays';
    changes.push(`${shown} visible, marked as earlier work, because the query changes.`);
  }
  if (demoEntries.length) {
    changes.push(`The demo tables (${listNames(demoEntries.map((e) => e.relation))}) are loaded again from the bundled files. Changes made to them with SQL are discarded.`);
  }

  if (own.length) {
    kept.push(`Your datasets are not changed: ${listNames(own.map((e) => e.relation))}.`);
    const taken = Object.values(DEMO_TABLE_NAMES).filter((n) => own.some((e) => e.relation.toLowerCase() === n));
    if (taken.length) {
      kept.push(`The name ${taken.join(' and ')} is already used, so the demo table gets a numbered name (for example ${taken[0]}_2), and the example query uses it.`);
    }
  }
  if (input.tour && input.sql.trim() !== '' && !sqlIsExample && (changes.length > 0 || kept.length > 0)) kept.push('Your worksheets are not changed: the example opens in its own worksheet.');
  if (input.pendingWork > 0) kept.push(`Work already queued or running (${plural(input.pendingWork, 'operation', 'operations')}) continues; the demo tables load after it.`);

  return { needsConfirmation: changes.length > 0 || kept.length > 0, changes, kept, replacesUserWork: replacesSql || replacesExpectations };
}
