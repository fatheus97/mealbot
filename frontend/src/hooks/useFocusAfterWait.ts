import { useEffect, useRef, type RefObject } from "react";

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
