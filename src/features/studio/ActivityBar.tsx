import { BarChart3, BookOpen, Database, Files, History, ShieldCheck, Stethoscope, Workflow, type LucideIcon } from 'lucide-react';
import type { Activity } from '../../app/studio';

export interface ActivityItem {
  readonly id: Activity;
  readonly label: string;
  readonly Icon: LucideIcon;
  /** Shortcut shown in the tooltip, if any. */
  readonly keys?: string;
}

export const ACTIVITIES: readonly ActivityItem[] = [
  { id: 'explorer', label: 'Explorer', Icon: Database, keys: 'Ctrl B' },
  { id: 'worksheets', label: 'Worksheets', Icon: Files },
  { id: 'profiler', label: 'Profiler', Icon: BarChart3 },
  { id: 'verdict', label: 'Verdict', Icon: Stethoscope },
  { id: 'flow', label: 'Query Flow', Icon: Workflow },
  { id: 'rules', label: 'Data quality rules', Icon: ShieldCheck },
  { id: 'history', label: 'History', Icon: History },
];

export interface ActivityBarProps {
  /** Which item is shown as active (computed by the shell). */
  readonly isActive: (id: Activity) => boolean;
  onActivity(id: Activity): void;
}

/**
 * The Studio's activity bar (P-126): one icon per view, named for assistive technology and in a
 * tooltip, with the active view marked by a rule and aria-pressed. Explorer, Worksheets and
 * History switch the sidebar; Profiler and Data quality rules replace the editor area; Verdict and
 * Query Flow open those output tabs. Settings is in the header only (one control per name).
 */
export function ActivityBar({ isActive, onActivity }: ActivityBarProps) {
  return (
    <nav className="st-activity" aria-label="Activity bar">
      <ul>
        {ACTIVITIES.map(({ id, label, Icon, keys }) => {
          const on = isActive(id);
          return (
            <li key={id}>
              <button type="button" className="st-act" data-active={on || undefined} aria-pressed={on} aria-label={label} title={keys ? `${label} (${keys})` : label} onClick={() => onActivity(id)} data-activity={id}>
                <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <ul className="st-activity-end">
        <li>
          <a className="st-act" href="#/docs/guide" aria-label="Documentation" title="Documentation">
            <BookOpen size={18} strokeWidth={1.75} aria-hidden="true" />
          </a>
        </li>
      </ul>
    </nav>
  );
}
