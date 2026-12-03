// CaseLink state (P-139): an incoming case waiting in the Case Viewer (decoded, nothing run), and
// the case the recipient opened (its isolated folder and the state to return to), with the
// latest independent verification. Nothing here is stored in the browser.
import { createStore, type Store } from './createStore';
import type { DecodedCase } from '../core/cases/types';
import type { Verification } from '../core/cases/verification';
import type { OpenedCase } from '../app/caseLink';

export type IncomingCase =
  | { readonly status: 'decoding'; readonly source: 'link' | 'file' }
  | { readonly status: 'ready'; readonly source: 'link' | 'file'; readonly decoded: DecodedCase; readonly compressed: Uint8Array; readonly fileName?: string }
  | { readonly status: 'error'; readonly source: 'link' | 'file'; readonly message: string };

export interface CaseState {
  readonly incoming: IncomingCase | null;
  readonly opened: OpenedCase | null;
  /** Restoring the incoming case (step shown to the user), or null. */
  readonly restoring: string | null;
  readonly verification: Verification | null;
  readonly verifying: boolean;
  /** Show the reproduction details as soon as they arrive (the user asked to reproduce). */
  readonly showVerification: boolean;
}

export interface CaseStore extends Store<CaseState> {
  patch(p: Partial<CaseState>): void;
}

export function createCaseStore(): CaseStore {
  const store = createStore<CaseState>({ incoming: null, opened: null, restoring: null, verification: null, verifying: false, showVerification: false });
  return { getSnapshot: store.getSnapshot, subscribe: store.subscribe, patch: (p) => store.set({ ...store.getSnapshot(), ...p }) };
}
