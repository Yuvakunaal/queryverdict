import { createContext, useContext, useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';

export interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  /** Element focused when the dialog opens (defaults to the first focusable element). */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Element that receives focus when the dialog closes: normally the control that opened it.
   * Required because a pointer click does not focus buttons in Safari/WebKit, so "whatever was
   * focused before opening" can be <body>.
   */
  returnFocus: RefObject<HTMLElement | null>;
  /** Wider layout for content such as file lists. */
  wide?: boolean;
  /** Extra-large layout (CaseLink share dialog and similar two-column dialogs). */
  size?: 'xl';
  /** Open with focus on the title, so long content is read (and shown) from the top. */
  focusTitle?: boolean;
  children: ReactNode;
}

/**
 * True while the view that owns these dialogs is hidden (the workspace behind the landing page,
 * M13). A hidden view's open modal would keep the rest of the page inert (a native modal makes
 * everything outside it inert even when its ancestor is hidden): it is closed through the normal
 * close path, so its owner's state follows, and it does not open while suspended (Codex M13).
 */
export const DialogSuspendContext = createContext(false);

/**
 * Modal dialog on the native <dialog> element (docs/DESIGN_SYSTEM.md §5): accessible name from
 * the title, focus containment and Escape from the platform, explicit initial focus, and focus
 * returned to `returnFocus` on every kind of dismissal (button, Escape, pointer).
 */
export function Dialog({ open, title, onClose, initialFocus, returnFocus, wide, size, focusTitle, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const suspended = useContext(DialogSuspendContext);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (suspended) {
      if (dialog.open) dialog.close();
      else if (open) onCloseRef.current();
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
      if (focusTitle) titleRef.current?.focus();
      else initialFocus?.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialFocus, focusTitle, suspended]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // Escape fires `cancel` synchronously; the `close` event that follows is queued as a task.
    // Reporting the dismissal at `cancel` keeps the owner's open state in step with the native
    // dialog, so a control activated in between (for example, opening another dialog at once)
    // sees it closed (found in M12 testing).
    const handleCancel = (e: Event) => {
      // `cancel` also bubbles from a file input whose picker was dismissed: that is not a dismissal of this dialog.
      if (e.target !== dialog) return;
      returnFocus.current?.focus();
      onClose();
    };
    const handleClose = () => {
      // A close event that fires after the dialog was opened again is stale: it must not close
      // the new open or move focus.
      if (dialog.open) return;
      returnFocus.current?.focus();
      onClose();
    };
    // A click on the backdrop (outside the dialog's box) closes it like Escape (P-131). Both the
    // press and the release must be outside, so selecting text that ends outside never closes it.
    const outside = (e: MouseEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    };
    let downOutside = false;
    const handleDown = (e: PointerEvent) => {
      downOutside = outside(e);
    };
    const handleClick = (e: MouseEvent) => {
      const close = downOutside && outside(e);
      downOutside = false;
      if (!close || !dialog.open) return;
      returnFocus.current?.focus();
      onClose();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('pointerdown', handleDown);
    dialog.addEventListener('click', handleClick);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', handleDown);
      dialog.removeEventListener('click', handleClick);
    };
  }, [onClose, returnFocus]);

  return (
    <dialog ref={ref} className="dialog" data-size={size ?? (wide ? 'wide' : undefined)} aria-labelledby={titleId}>
      <div className="dialog-body">
        <h2 id={titleId} ref={titleRef} className="dialog-title" {...(focusTitle ? { tabIndex: -1 } : {})}>
          {title}
        </h2>
        {open ? children : null}
      </div>
    </dialog>
  );
}
