import { useSyncExternalStore } from "react";

/**
 * Shared responsive breakpoints (px). The app is styled with inline `style={}`
 * objects, which win over any stylesheet on specificity — so CSS `@media`
 * queries can't make those components responsive. Responsiveness is therefore
 * JS-driven: components read `useIsMobile()` and branch their style objects.
 */
export const BREAKPOINTS = {
  /** At or below this width we treat the viewport as a phone. */
  mobile: 640,
  /** At or above this width a computer has room for the right panel (fridge
   *  and shopping beside the screens): sidebar 240 + panel 280 leave the
   *  middle 720, so the draft's week grid (640 wide) fits without scrolling. */
  wide: 1240,
} as const;

/** A hook answering one media query. Its store callbacks are made once per
 *  query (stable), so useSyncExternalStore doesn't re-subscribe every render. */
function mediaQueryHook(query: string): () => boolean {
  const subscribe = (callback: () => void): (() => void) => {
    if (typeof window === "undefined" || !window.matchMedia) return () => {};
    const mql = window.matchMedia(query);
    mql.addEventListener("change", callback);
    return () => mql.removeEventListener("change", callback);
  };
  const getSnapshot = (): boolean =>
    typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(query).matches;
  // SSR / no-`window` default: assume a plain desktop so the server and first
  // client render agree (avoids a hydration mismatch); the real value lands
  // on mount.
  const getServerSnapshot = (): boolean => false;
  return function useMediaQuery(): boolean {
    return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  };
}

/**
 * `true` when the viewport is phone-sized (<= {@link BREAKPOINTS.mobile}px).
 * Re-renders the consumer on viewport crossings (rotation, resize, devtools).
 */
export const useIsMobile = mediaQueryHook(`(max-width: ${BREAKPOINTS.mobile}px)`);

/** `true` when a computer is wide enough for the right panel
 *  (>= {@link BREAKPOINTS.wide}px). Never true together with useIsMobile. */
export const useIsWide = mediaQueryHook(`(min-width: ${BREAKPOINTS.wide}px)`);
