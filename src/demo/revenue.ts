// The homepage's broken-revenue walkthrough (P-145): the split-payment practice trap. The figures
// are what the bundled practice tables give; tests/unit/demo/revenue.test.ts runs these statements
// on the engine and fails if a figure here stops being true.
import { TRAPS } from './practice';

export const REVENUE_EXAMPLE = {
  /** Sum of the broken query's revenue column. */
  reported: '11134.00',
  /** Sum of the corrected query's revenue column. */
  expected: '9004.00',
  /** Purchases with more than one payment row, and the sum of their totals. */
  duplicatedPurchases: 40,
  countedTwice: '2130.00',
} as const;

const trap = TRAPS.find((t) => t.id === 'double-revenue')!;

export type RevenueStep = 'broken' | 'duplicates' | 'fixed';

export const REVENUE_STEPS: Readonly<Record<RevenueStep, { readonly worksheet: string; readonly sql: string }>> = {
  broken: { worksheet: 'broken_revenue', sql: trap.broken },
  duplicates: {
    worksheet: 'duplicated_purchases',
    sql: `-- Purchases with more than one payment row: the join repeats each of these\nSELECT p.purchase_id, p.total, count(*) AS payment_rows\nFROM purchases AS p\nJOIN payments AS m ON m.purchase_id = p.purchase_id\nGROUP BY p.purchase_id, p.total\nHAVING count(*) > 1\nORDER BY p.purchase_id;`,
  },
  fixed: { worksheet: 'corrected_revenue', sql: trap.fixed },
};
