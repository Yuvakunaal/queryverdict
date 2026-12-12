// The revenue walkthrough's control flow (P-145) with the engine and tables stubbed.
import { describe, expect, it } from 'vitest';
import { createWalkthrough } from '../../../src/app/walkthrough';
import { REVENUE_STEPS } from '../../../src/demo/revenue';
import { createStudioUi } from '../../../src/app/studio';
import { createStore } from '../../../src/stores/createStore';
import { createWorksheetStore } from '../../../src/stores/worksheetStore';
import { createWorkspaceStore } from '../../../src/stores/workspaceStore';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(load: () => Promise<void> = async () => undefined, kind: 'ready' | 'idle' = 'ready') {
  const engine = createStore({ state: { kind } });
  const ran: string[] = [];
  const worksheets = createWorksheetStore(null);
  const walkthrough = createWalkthrough({
    runtime: {
      engine: engine as never,
      queries: { run: (_: unknown, source: string) => void ran.push(source) } as never,
      announcer: { announce: () => undefined } as never,
      start: () => engine.set({ state: { kind: 'ready' } }),
    },
    workspace: createWorkspaceStore(),
    studio: { worksheets, ui: createStudioUi(), checks: null },
    load,
  });
  return { walkthrough, ran, worksheets };
}

describe('revenue walkthrough', () => {
  it('starts an idle engine, then opens and runs the step in its own worksheet', async () => {
    const { walkthrough, ran, worksheets } = setup(undefined, 'idle');
    worksheets.setActiveSql('SELECT 1 AS mine');
    walkthrough.open('broken');
    await settle();
    expect(walkthrough.getSnapshot()).toMatchObject({ status: 'open', step: 'broken' });
    expect(ran).toEqual([REVENUE_STEPS.broken.sql]);
    expect(worksheets.getSnapshot().worksheets.map((w) => [w.name, w.sql === 'SELECT 1 AS mine'])).toEqual([['worksheet_1', true], ['broken_revenue', false]]);
  });

  it('lets the latest choice win, and reuses a worksheet only while its text is unchanged', async () => {
    const { walkthrough, ran, worksheets } = setup();
    walkthrough.open('duplicates');
    walkthrough.open('fixed');
    await settle();
    expect(walkthrough.getSnapshot()).toMatchObject({ status: 'open', step: 'fixed' });
    expect(ran).toEqual([REVENUE_STEPS.fixed.sql]);
    walkthrough.open('fixed');
    await settle();
    expect(worksheets.getSnapshot().worksheets).toHaveLength(2);
    worksheets.setActiveSql('SELECT 2 AS edited');
    walkthrough.open('fixed');
    await settle();
    expect(worksheets.getSnapshot().worksheets.map((w) => w.sql)).toEqual(['', 'SELECT 2 AS edited', REVENUE_STEPS.fixed.sql]);
  });

  it('says why it could not open, and tries again', async () => {
    let fail = true;
    const { walkthrough, ran } = setup(async () => {
      if (fail) throw new Error('A transaction is open.');
    });
    walkthrough.open('broken');
    await settle();
    expect(walkthrough.getSnapshot()).toEqual({ status: 'failed', step: 'broken', message: 'A transaction is open.' });
    expect(ran).toEqual([]);
    fail = false;
    walkthrough.open('broken');
    await settle();
    expect(walkthrough.getSnapshot()).toMatchObject({ status: 'open' });
    walkthrough.dismiss();
    expect(walkthrough.getSnapshot()).toEqual({ status: 'idle' });
  });
});
