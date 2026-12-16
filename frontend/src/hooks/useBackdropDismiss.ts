import { useRef } from "react";
import type { MouseEvent } from "react";

const onItself = (e: MouseEvent) => e.target === e.currentTarget;

/**
 * Handlers to spread onto a modal's backdrop: `onDismiss` runs on a click that
 * was pressed AND let go on the backdrop itself.
 *
 * The click's own target is not enough. A press that starts on one element and
 * ends on another fires `click` on their nearest common ancestor, and for
 * anything in the panel that is the backdrop. So selecting a password by
 * dragging out of its field closed the dialog and lost what was typed (the
 * owner's new-user test, 2026-12-16), and so did the reverse drag. Closing on
 * mousedown instead fixes the first and keeps the second.
 *
 * The caller's busy guard belongs in `onDismiss`.
 */
export function useBackdropDismiss(onDismiss: () => void) {
  const pressed = useRef(false);
  return {
    onMouseDown: (e: MouseEvent) => {
      pressed.current = onItself(e);
    },
    onMouseUp: (e: MouseEvent) => {
      pressed.current = pressed.current && onItself(e);
    },
    onClick: (e: MouseEvent) => {
      if (pressed.current && onItself(e)) onDismiss();
    },
  };
}
