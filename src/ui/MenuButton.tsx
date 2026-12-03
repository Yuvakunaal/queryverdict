import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';

export interface MenuItem {
  readonly label: string;
  /** Why the item cannot be used now (also makes it unavailable). */
  readonly disabled?: boolean;
  run(): void;
}

export interface MenuButtonProps {
  /** Accessible name of the button (and of the menu). */
  readonly label: string;
  /** Visible content of the button (an icon, text, or both). */
  readonly children: ReactNode;
  readonly items: readonly MenuItem[];
  readonly className?: string;
  readonly align?: 'start' | 'end';
  readonly title?: string;
  readonly disabled?: boolean;
  /** Receives the button element too (for example, to return focus to it after a dialog). */
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
}

/**
 * Menu button (ARIA menu button pattern, P-126): the button opens a menu of actions; Arrow keys,
 * Home and End move, Enter or Space activates, Escape or Tab closes, focus returns to the button.
 * A pointer press outside closes it. Unavailable items stay listed with aria-disabled.
 */
export function MenuButton({ label, children, items, className, align = 'start', title, disabled, buttonRef }: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const id = useId();
  useEffect(() => {
    if (open) menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]')[active]?.focus();
  }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = (focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };
  const choose = (i: number) => {
    const it = items[i];
    if (!it || it.disabled) return;
    close();
    it.run();
  };
  return (
    <span className="st-menu-wrap">
      <button
        ref={(el) => {
          button.current = el;
          if (buttonRef) buttonRef.current = el;
        }}
        type="button"
        disabled={disabled}
        className={className ?? 'st-icon-btn'}
        aria-label={label}
        title={title ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setActive(0);
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive(0);
            setOpen(true);
          }
        }}
      >
        {children}
      </button>
      {open ? (
        <ul
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          className="st-menu"
          data-align={align}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => (a + 1) % items.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => (a - 1 + items.length) % items.length);
            } else if (e.key === 'Home') {
              e.preventDefault();
              setActive(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              setActive(items.length - 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === 'Tab') {
              close(false);
            }
          }}
        >
          {items.map((it, i) => (
            <li key={it.label} role="none">
              <button type="button" role="menuitem" tabIndex={i === active ? 0 : -1} aria-disabled={it.disabled || undefined} className="st-menu-item" onClick={() => choose(i)}>
                {it.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}
