// Renaming folders and moving tables (P-140): the engine copy, then every record that names the
// folder (the folder list, kept copies, data quality rules) follows, right after the commit.
import type { Moved, Relocation } from '../core/datasets/relocate';
import type { EngineRuntime } from './bootstrap';
import type { Studio } from './studio';

export async function relocateData(runtime: EngineRuntime, studio: Studio, r: Relocation): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (studio.folders?.getSnapshot().transient.some((f) => f === r.from || f === r.to)) return { ok: false, reason: 'A shared case’s folder cannot be changed until you keep it.' };
  const result = await runtime.datasets.registry.relocate(r, (moved: readonly Moved[]) => {
    studio.keeper?.relocate(r.from, r.to, moved.map((m) => m.relation));
    studio.quality?.relocate(r.from, r.to, r.kind === 'move-table' ? r.relation : null);
    if (r.kind === 'rename-folder') studio.folders?.rename(r.from, r.to);
  }).result;
  await runtime.datasets.registry.reconcile();
  const t = result.terminal;
  if (t.status === 'ok') return { ok: true };
  return { ok: false, reason: t.status === 'error' ? t.message : t.status === 'refused' ? t.reason : 'It did not finish; nothing was changed.' };
}
