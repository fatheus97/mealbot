import { useEffect, useRef, useState, type RefObject } from "react";

/** How long a generate request runs before the wait screen replaces the form.
 *  A paywall, a rate limit or a dead network answers well inside it, so a
 *  quick refusal stays on the form instead of flashing the wait screen. */
export const WAIT_SCREEN_DELAY_MS = 500;

/** Whether the request submitted at `submittedAt` has been pending for `ms`.
 *  `submittedAt` tells one run from the next, so a new run waits again. */
export function usePendingFor(pending: boolean, submittedAt: number, ms = WAIT_SCREEN_DELAY_MS): boolean {
  const [lateRun, setLateRun] = useState<number | null>(null);
  useEffect(() => {
    if (!pending) return;
    const id = window.setTimeout(() => setLateRun(submittedAt), ms);
    return () => window.clearTimeout(id);
  }, [pending, submittedAt, ms]);
  return pending && lateRun === submittedAt;
}

/** After the wait, gives the focus back to the Generate button, unless the
 *  user has put it somewhere else meanwhile. */
export function useFocusAfterWait(pending: boolean, button: RefObject<HTMLButtonElement | null>) {
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) {
      const active = document.activeElement;
      if (active === null || active === document.body) button.current?.focus();
    }
    wasPending.current = pending;
  }, [pending, button]);
}
