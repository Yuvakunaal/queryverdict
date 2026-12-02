// The column profiler's store (workspace studio). Holds the latest profile per dataset (keyed by
// relation name) and the state of its run. A run starts only through `start` (an explicit user
// action), never on selection. Each run is one bounded `preview` operation on the shared session
// queue (src/core/profiling/profile.ts). The store tracks the session's engine generation and data
// epoch so a view can tell, with isOutdated, when a shown profile no longer matches the data.
import type { EngineSession } from '../core/engine/session';
import type { DataEpoch, Generation, OperationHandle, OperationId } from '../core/engine/types';
import type { ReleaseProfile } from '../core/profile/profile';
import { profileTable, type DatasetProfile, type ProfileOptions } from '../core/profiling/profile';
import type { TableLocation } from '../core/profiling/sql';
import { createStore, type Store } from './createStore';

export type ProfileRun =
  | { readonly status: 'idle' }
  /** queued: waiting for the engine queue; active: reading the table. */
  | { readonly status: 'running'; readonly phase: 'queued' | 'active'; readonly oid: string }
  | { readonly status: 'error' | 'cancelled'; readonly message: string };

export interface ProfileSlot {
  readonly run: ProfileRun;
  /** The latest completed profile (kept when a later run fails, so it can still be shown as outdated or current). */
  readonly profile: DatasetProfile | null;
}

export interface ProfilerState {
  /** The session's current engine generation (null while no engine runs) and data epoch. */
  readonly engine: { readonly generation: Generation | null; readonly epoch: DataEpoch };
  readonly slots: ReadonlyMap<string, ProfileSlot>;
}

export interface ProfilerStore extends Store<ProfilerState> {
  /** Starts (or restarts) profiling one table. Cancels a run already going for the same relation. */
  start(target: TableLocation): void;
  /** Cancels the run for a relation, if any. */
  cancel(relation: string): void;
  /** Forgets a relation's profile and cancels its run. */
  clear(relation: string): void;
  dispose(): void;
}

const IDLE: ProfileSlot = { run: { status: 'idle' }, profile: null };

/** The slot for a relation (an idle, empty slot when it was never profiled). */
export const slotFor = (state: ProfilerState, relation: string | null): ProfileSlot => (relation === null ? IDLE : (state.slots.get(relation) ?? IDLE));

export function createProfilerStore(session: EngineSession, profile: ReleaseProfile, options: ProfileOptions = {}): ProfilerStore {
  const engineNow = () => ({ generation: session.generation, epoch: session.epoch });
  const store = createStore<ProfilerState>({ engine: engineNow(), slots: new Map() });
  const runs = new Map<string, { readonly token: number; readonly handle: OperationHandle<DatasetProfile> }>();
  let token = 0;

  const setSlot = (relation: string, slot: ProfileSlot | null) => {
    const s = store.getSnapshot();
    const slots = new Map(s.slots);
    if (slot) slots.set(relation, slot);
    else slots.delete(relation);
    store.set({ ...s, slots });
  };
  const syncEngine = () => {
    const s = store.getSnapshot();
    const now = engineNow();
    if (s.engine.generation !== now.generation || s.engine.epoch !== now.epoch) store.set({ ...s, engine: now });
  };
  const relationOf = (id: OperationId) => {
    for (const [relation, r] of runs) if (r.handle.id === id) return relation;
    return null;
  };

  const off = session.subscribe((e) => {
    if (e.type === 'epoch' || e.type === 'ready' || e.type === 'state') syncEngine();
    if (e.type === 'operation' && e.phase === 'active') {
      const relation = relationOf(e.id);
      const slot = relation === null ? null : store.getSnapshot().slots.get(relation);
      if (relation !== null && slot?.run.status === 'running') setSlot(relation, { ...slot, run: { ...slot.run, phase: 'active' } });
    }
  });

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    start(target) {
      const { relation } = target;
      runs.get(relation)?.handle.cancel();
      const mine = ++token;
      const previous = store.getSnapshot().slots.get(relation)?.profile ?? null;
      setSlot(relation, { run: { status: 'running', phase: 'queued', oid: target.identity.oid }, profile: previous });
      const handle = profileTable(session, target, profile, options);
      runs.set(relation, { token: mine, handle });
      // The operation may have started synchronously, before it was recorded above.
      if (handle.generation !== null) setSlot(relation, { run: { status: 'running', phase: 'active', oid: target.identity.oid }, profile: previous });
      void handle.result.then((r) => {
        if (runs.get(relation)?.token !== mine) return; // superseded or cleared
        runs.delete(relation);
        syncEngine();
        const kept = store.getSnapshot().slots.get(relation)?.profile ?? null;
        const t = r.terminal;
        if (t.status === 'ok' && r.value) setSlot(relation, { run: { status: 'idle' }, profile: r.value });
        else if (t.status === 'cancelled') setSlot(relation, { run: { status: 'cancelled', message: t.by === 'deadline' ? 'Profiling took too long and was stopped. Nothing new is shown.' : 'Profiling cancelled. Nothing new is shown.' }, profile: kept });
        else if (t.status === 'stale') setSlot(relation, { run: { status: 'error', message: 'The engine restarted while profiling. Profile again.' }, profile: kept });
        else setSlot(relation, { run: { status: 'error', message: t.status === 'error' ? t.message : t.status === 'refused' ? t.reason : 'Profiling did not complete.' }, profile: kept });
      });
    },
    cancel(relation) {
      runs.get(relation)?.handle.cancel();
    },
    clear(relation) {
      runs.get(relation)?.handle.cancel();
      runs.delete(relation);
      setSlot(relation, null);
    },
    dispose() {
      off();
      for (const r of runs.values()) r.handle.cancel();
      runs.clear();
    },
  };
}
