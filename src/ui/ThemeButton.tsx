import { useSyncExternalStore, type ReactNode } from 'react';
import { ThemeToggler } from '@animate-ui/react/primitives/effects/theme-toggler';
import type { ResolvedTheme } from '../stores/uiPrefsStore';

export interface ThemeButtonProps {
  readonly theme: ResolvedTheme;
  onChange(theme: ResolvedTheme): void;
  readonly className: string;
  /** The icon for the theme now shown. */
  icon(theme: ResolvedTheme): ReactNode;
}

const noSubscription = () => () => undefined;

/**
 * The light/dark switch (P-142), with Animate UI's wipe from one theme to the other. Browsers
 * without view transitions, and reduced motion, change at once.
 */
export function ThemeButton({ theme, onChange, className, icon }: ThemeButtonProps) {
  // Outside a browser the toggler reports a placeholder "light"; the prop is the truth there.
  const mounted = useSyncExternalStore(noSubscription, () => true, () => false);
  return (
    <ThemeToggler theme={theme} resolvedTheme={theme} setTheme={(t) => onChange(t === 'dark' ? 'dark' : 'light')} direction="ttb">
      {({ resolved: toggled, toggleTheme }) => {
        const resolved: ResolvedTheme = !mounted ? theme : toggled === 'dark' ? 'dark' : 'light';
        const next: ResolvedTheme = resolved === 'dark' ? 'light' : 'dark';
        const press = () => {
          // The toggler marks the new theme with a `dark` class inside the transition; this app
          // styles by data-theme, which has to change at that same moment to be in the new picture.
          const root = document.documentElement;
          root.classList.toggle('dark', resolved === 'dark');
          // The toggler would save the choice only when its wipe has finished, so a reload or a
          // closed tab in between would lose it. Save it as the picture changes, and on leaving.
          const keep = () => onChange(next);
          const follow = new MutationObserver(() => {
            root.dataset.theme = next;
            keep();
          });
          follow.observe(root, { attributes: true, attributeFilter: ['class'] });
          window.addEventListener('pagehide', keep);
          void Promise.resolve(toggleTheme(next))
            // A skipped transition (for example a hidden tab) must still change the theme.
            .catch(keep)
            .finally(() => {
              follow.disconnect();
              window.removeEventListener('pagehide', keep);
            });
        };
        return (
          <button type="button" className={className} onClick={press} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
            {icon(resolved)}
          </button>
        );
      }}
    </ThemeToggler>
  );
}
