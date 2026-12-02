import { useId, useMemo, useRef, useState, type RefObject } from 'react';
import { Search } from 'lucide-react';
import { Dialog } from '../../ui/Dialog';

export interface Command {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly keys?: string;
  readonly disabled?: string;
  run(): void;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  /** The commands, built when the palette opens (so they reflect the current datasets and engine). */
  commandsFor(): readonly Command[];
  onClose(): void;
  readonly returnFocus: RefObject<HTMLElement | null>;
}

/** Case-insensitive match of every word of the filter, anywhere in "group label". */
export function matches(c: Pick<Command, 'group' | 'label'>, filter: string): boolean {
  const hay = `${c.group} ${c.label}`.toLowerCase();
  return filter.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/**
 * Command palette (Ctrl/Cmd K, P-126): a filter box and a list of commands (ARIA combobox with a
 * listbox). Arrow keys move the active command, Enter runs it, Escape closes. Unavailable
 * commands are listed with their reason and cannot be run.
 */
export function CommandPalette({ open, commandsFor, onClose, returnFocus }: CommandPaletteProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={open} title="Command palette" onClose={onClose} initialFocus={input} returnFocus={returnFocus} wide>
      {/* Mounted only while open, so the filter and the active command start fresh every time. */}
      <PaletteBody commandsFor={commandsFor} onClose={onClose} inputRef={input} />
    </Dialog>
  );
}

function PaletteBody({ commandsFor, onClose, inputRef }: { commandsFor(): readonly Command[]; onClose(): void; inputRef: RefObject<HTMLInputElement | null> }) {
  const [commands] = useState(commandsFor);
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const shown = useMemo(() => commands.filter((c) => matches(c, filter)), [commands, filter]);
  const run = (c: Command | undefined) => {
    if (!c || c.disabled) return;
    onClose();
    // After the dialog has closed and returned focus, so a command can move focus itself.
    requestAnimationFrame(() => c.run());
  };
  const optionId = (i: number) => `${listId}-o${i}`;
  return (
    <div className="st-palette">
      <label className="st-palette-search">
        <Search size={15} aria-hidden="true" />
        <span className="visually-hidden">Type a command</span>
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={shown.length ? optionId(Math.min(active, shown.length - 1)) : undefined}
          aria-autocomplete="list"
          placeholder="Type a command or search datasets and worksheets"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, shown.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(shown[Math.min(active, shown.length - 1)]);
            }
          }}
        />
      </label>
      <ul id={listId} role="listbox" aria-label="Commands" className="st-palette-list">
        {shown.map((c, i) => (
          <li key={c.id} role="presentation">
            {i === 0 || shown[i - 1]?.group !== c.group ? <div className="st-palette-group" aria-hidden="true">{c.group}</div> : null}
            <div
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              aria-disabled={c.disabled ? true : undefined}
              className="st-palette-item"
              onMouseMove={() => setActive(i)}
              onClick={() => run(c)}
            >
              <span>{c.label}</span>
              {c.disabled ? <span className="st-palette-why">{c.disabled}</span> : c.keys ? <kbd>{c.keys}</kbd> : null}
            </div>
          </li>
        ))}
      </ul>
      {!shown.length ? <p className="st-empty">No matching command.</p> : null}
    </div>
  );
}
