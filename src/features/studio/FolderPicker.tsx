import { useId, useSyncExternalStore } from 'react';
import { DEFAULT_FOLDER } from '../../stores/folderStore';
import { FolderOpen } from 'lucide-react';
import type { FolderStore } from '../../stores/folderStore';

/**
 * The active folder in the editor toolbar (P-136), like a worksheet's schema context in other SQL
 * tools. Changing it changes what every query, analysis and suggestion can read.
 */
export function FolderPicker({ folders, announce }: { folders: FolderStore; announce(message: string): void }) {
  const state = useSyncExternalStore(folders.subscribe, folders.getSnapshot);
  const id = useId();
  return (
    <span className="st-folder" title="Queries read only the active folder's tables">
      <FolderOpen size={14} aria-hidden="true" />
      <label htmlFor={id} className="visually-hidden">Active folder</label>
      <select id={id} value={state.active} onChange={(e) => {
        const f = e.currentTarget.value;
        folders.activate(f);
        announce(`Active folder: ${folders.label(f)}. Queries, imports and suggestions now use its tables only.`);
      }}>
        {[DEFAULT_FOLDER, ...state.folders].map((f) => (
          <option key={f} value={f}>{folders.label(f)}</option>
        ))}
      </select>
    </span>
  );
}
