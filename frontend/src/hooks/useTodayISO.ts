import { useSyncExternalStore } from "react";
import { todayISO } from "../utils/planDates";

// A phone resumes a page left open for days without rendering it again, so a
// date read at render would still say the day it was last drawn. Coming back
// to the page (shown again, or focused) reads the clock again.
function subscribe(callback: () => void): () => void {
  document.addEventListener("visibilitychange", callback);
  window.addEventListener("focus", callback);
  return () => {
    document.removeEventListener("visibilitychange", callback);
    window.removeEventListener("focus", callback);
  };
}

/** Today as "YYYY-MM-DD" in local time, updated when the user returns to the page. */
export function useTodayISO(): string {
  return useSyncExternalStore(subscribe, todayISO);
}
