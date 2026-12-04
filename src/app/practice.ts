// Loading the practice shop and opening a trap (P-140). The data goes into its own folder; only
// missing tables are created, so anything changed there is never overwritten. Opening a trap makes a
// worksheet and runs Query checks on it; Run SQL stays the user's choice.
import { PRACTICE_FOLDER, PRACTICE_TABLES, type Trap } from '../demo/practice';
import { beginOwnTransaction } from '../core/datasets/transaction';
import type { OperationBounds } from '../core/engine/types';
import type { WorkspaceStore } from '../stores/workspaceStore';
import type { EngineRuntime } from './bootstrap';
import type { Studio } from './studio';

export async function loadPractice(runtime: EngineRuntime, studio: Studio): Promise<void> {
  const session = runtime.session;
  const folders = studio.folders;
  if (!session || !folders) throw new Error('The engine is not available.');
  if (!folders.getSnapshot().folders.includes(PRACTICE_FOLDER)) {
    const r = folders.create(PRACTICE_FOLDER);
    if (!r.ok) throw new Error(r.error);
  }
  folders.activate(PRACTICE_FOLDER);
  const b = runtime.profile.bounds;
  const bounds: OperationBounds = { queueWaitMs: b.queueWaitMs, runMs: b.importMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
  const r = await session.submit('import', async (lease) => {
    const have = await lease.query(`SELECT count(*)::VARCHAR FROM duckdb_tables() WHERE database_name = current_database() AND schema_name = current_schema() AND table_name IN (${PRACTICE_TABLES.map((t) => `'${t.name}'`).join(', ')})`, { columns: 1, maxRows: 1, exactRows: 1 });
    if (have[0]?.[0] === String(PRACTICE_TABLES.length)) return false;
    await beginOwnTransaction(lease, 'loading the practice shop');
    try {
      for (const t of PRACTICE_TABLES) await lease.query(t.sql, { maxRows: 10 });
      await lease.query('COMMIT', { maxRows: 1 });
      lease.forgetCleanup('ROLLBACK');
    } finally {
      session.markDataChanged();
    }
    return true;
  }, bounds, 'the practice shop').result;
  if (r.terminal.status !== 'ok') throw new Error(r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : 'Loading was stopped.');
  await runtime.datasets.registry.reconcile();
}

export async function openTrap(runtime: EngineRuntime, studio: Studio, workspace: WorkspaceStore, trap: Trap, variant: 'broken' | 'fixed'): Promise<void> {
  await loadPractice(runtime, studio);
  const sql = trap[variant];
  const name = `${trap.id.replaceAll('-', '_')}${variant === 'fixed' ? '_fixed' : ''}`;
  studio.worksheets.create(name, sql);
  studio.ui.setActivity('explorer');
  if (!studio.ui.getSnapshot().sidebar) studio.ui.toggleSidebar(true);
  workspace.setOutput('checks');
  studio.checks?.check(sql.replace(/;\s*$/, ''));
  runtime.announcer.announce(`Opened “${trap.title}”${variant === 'fixed' ? ', fixed' : ''}, in the folder ${PRACTICE_FOLDER}. The checks are running; Run SQL shows the result.`);
}
