import { useEffect, useRef } from "react";
import { focusIfLost } from "./useWait";

/**
 * Finishing a plan from a line that speaks of it takes that line away, its
 * Finish button and the focus included. Call the returned function when the
 * finish lands, with what should have the focus then: it gets it once the
 * finish screen has closed and another plan, or none, is spoken of.
 */
export function useFocusAfterFinish(shownId: number | undefined, finishingId: number | null) {
  const next = useRef<{ finished: number; to: HTMLElement | null } | null>(null);
  useEffect(() => {
    if (next.current === null || finishingId !== null || shownId === next.current.finished) return;
    focusIfLost(next.current.to);
    next.current = null;
  }, [shownId, finishingId]);
  return (to: HTMLElement | null) => {
    if (finishingId !== null) next.current = { finished: finishingId, to };
  };
}
