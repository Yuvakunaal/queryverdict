import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { CheckCircle2, CircleSlash, Clock, FileCode2, Play, Plus, Stethoscope, Trash2, XCircle } from 'lucide-react';
import type { HistoryEntry, HistoryStore } from '../../stores/historyStore';
import type { MessageStore } from '../../stores/messageStore';
import type { WorksheetStore } from '../../stores/worksheetStore';
import { SIDEBAR_TITLE_ID } from '../workspace/Layout';
import { Button } from '../../ui/Button';

/** Shared sidebar header: the title names the sidebar divider (SIDEBAR_TITLE_ID). */
export function PanelHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="st-panel-head">
      <h2 className="st-panel-title">
        <span id={SIDEBAR_TITLE_ID}>{title}</span>
      </h2>
      <div className="st-panel-actions">{children}</div>
    </div>
  );
}

const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const day = (t: number) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });

/** Worksheets panel: every open worksheet, saved state and quick actions. */
export function WorksheetsPanel({ worksheets, announce }: { worksheets: WorksheetStore; announce(m: string): void }) {
  const { worksheets: list, activeId } = useSyncExternalStore(worksheets.subscribe, worksheets.getSnapshot);
  return (
    <aside id="datasets-panel" className="sidebar st-sidebar" aria-labelledby={SIDEBAR_TITLE_ID}>
      <PanelHead title="Worksheets">
        <button type="button" className="st-icon-btn" aria-label="New worksheet" title="New worksheet" onClick={() => {
          worksheets.create();
          announce(`Opened ${worksheets.active().name}.sql.`);
        }}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </PanelHead>
      <ul className="st-list">
        {list.map((w) => (
          <li key={w.id}>
            <button type="button" className="st-row" aria-current={w.id === activeId ? 'true' : undefined} onClick={() => worksheets.activate(w.id)}>
              <FileCode2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="mono st-row-name">{w.name}.sql</span>
              <span className="st-row-meta">{w.saved === '' ? 'not saved' : w.sql !== w.saved ? 'modified' : 'saved'}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="st-note">Saved worksheets are kept in this browser (their name and last saved text). Unsaved changes stay in this tab only.</p>
    </aside>
  );
}

const STATUS: Record<HistoryEntry['status'], { label: string; Icon: typeof CheckCircle2; tone: string }> = {
  completed: { label: 'Completed', Icon: CheckCircle2, tone: 'success' },
  error: { label: 'Error', Icon: XCircle, tone: 'violation' },
  cancelled: { label: 'Cancelled', Icon: CircleSlash, tone: 'neutral' },
  refused: { label: 'Not run', Icon: CircleSlash, tone: 'neutral' },
  stale: { label: 'Stale', Icon: CircleSlash, tone: 'neutral' },
};

/** History panel: past Run SQL and Analyze actions, newest first; open one in a new worksheet. */
export function HistoryPanel({ history, onOpen }: { history: HistoryStore; onOpen(sql: string, name: string): void }) {
  const { entries, recording } = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const [filter, setFilter] = useState('');
  const shown = filter ? entries.filter((e) => e.sql.toLowerCase().includes(filter.toLowerCase())) : entries;
  return (
    <aside id="datasets-panel" className="sidebar st-sidebar" aria-labelledby={SIDEBAR_TITLE_ID}>
      <PanelHead title="History">
        <button type="button" className="st-icon-btn" aria-label="Clear history" title="Clear history" disabled={!entries.length} onClick={() => history.clear()}>
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </PanelHead>
      {!recording ? <p className="st-note">Recording is off (Settings). Nothing is recorded or kept.</p> : null}
      {entries.length ? (
        <label className="st-filter">
          <span className="visually-hidden">Filter history</span>
          <input type="search" placeholder="Filter history" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      ) : null}
      {shown.length ? (
        <ul className="st-list st-history">
          {shown.map((e) => {
            const s = STATUS[e.status];
            return (
              <li key={e.id} className="st-hist">
                <div className="st-hist-head">
                  {e.kind === 'analyze' ? <Stethoscope size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                  <span className="st-hist-kind">{e.kind === 'analyze' ? 'Analyze' : 'Run'}</span>
                  <span className="st-hist-status" data-tone={s.tone}>
                    <s.Icon size={12} aria-hidden="true" />
                    {s.label}
                  </span>
                  <span className="st-hist-time"><Clock size={11} aria-hidden="true" /> {day(e.at)} {time(e.at)}</span>
                </div>
                <pre className="st-hist-sql mono">{e.sql.length > 300 ? `${e.sql.slice(0, 300)}…` : e.sql}</pre>
                <p className="st-hist-meta">
                  {[e.rows !== undefined ? `${e.rows} rows` : null, e.elapsedMs !== undefined ? `${Math.round(e.elapsedMs)} ms` : null, e.worksheet ? `${e.worksheet}.sql` : null].filter(Boolean).join(' · ')}
                </p>
                {e.summary ? <p className="st-hist-summary">{e.summary}</p> : null}
                <div className="st-hist-actions">
                  <Button className="btn-small" onClick={() => onOpen(e.sql, 'restored')}>Open in new worksheet</Button>
                  <button type="button" className="st-icon-btn" aria-label="Remove from history" title="Remove from history" onClick={() => history.remove(e.id)}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="st-note">{entries.length ? 'No history matches the filter.' : 'Run SQL or Analyze to build a history.'}</p>
      )}
    </aside>
  );
}

/** Messages tab: the session's log, newest first. */
export function MessagesView({ messages }: { messages: MessageStore }) {
  const list = useSyncExternalStore(messages.subscribe, messages.getSnapshot);
  return (
    <div className="st-messages">
      <div className="st-view-bar">
        <span className="st-muted">{list.length ? `${list.length} message${list.length === 1 ? '' : 's'} this session` : 'No messages yet'}</span>
        <Button className="btn-small" variant="quiet" onClick={() => messages.clear()} disabled={!list.length}>Clear</Button>
      </div>
      {list.length ? (
        <table className="st-msg-table">
          <caption className="visually-hidden">Messages, newest first</caption>
          <thead>
            <tr><th scope="col">Time</th><th scope="col">Level</th><th scope="col">Message</th></tr>
          </thead>
          <tbody>
            {list.map((m, i) => (
              <tr key={`${m.at}-${i}`}>
                <td className="mono st-muted">{time(m.at)}</td>
                <td><span className="st-level" data-level={m.level}>{m.level === 'error' ? 'Error' : m.level === 'warn' ? 'Warning' : 'Info'}</span></td>
                <td>{m.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="st-empty">Engine status, query and analysis outcomes, imports and demo loads appear here.</p>
      )}
    </div>
  );
}
