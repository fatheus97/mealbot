import { useSyncExternalStore } from "react";

/**
 * Which screen the app shows, kept in the URL so a reload stays on it and the
 * phone's back button goes back a screen (docs/visual-remake-build.md). No
 * router library: nginx already serves app.html for every `/app/*` path, and
 * vite.config.ts does the same in dev.
 */
export type View =
  | "today"
  /** One meal of Today, as its own screen on a phone (on a desktop Today
   *  shows the recipe beside the day anyway). */
  | "recipe"
  | "plans"
  | "calendar"
  | "cookbook"
  | "new"
  | "fridge"
  /** One fridge item being added or edited, as its own screen. */
  | "fridgeItem"
  /** Scanning a receipt or a food photo into the fridge. */
  | "scan"
  | "shopping"
  | "account";

const PATHS: Record<View, string> = {
  today: "/app",
  recipe: "/app/recipe",
  plans: "/app/plans",
  calendar: "/app/plans/calendar",
  cookbook: "/app/plans/cookbook",
  new: "/app/new",
  fridge: "/app/fridge",
  fridgeItem: "/app/fridge/item",
  scan: "/app/fridge/scan",
  shopping: "/app/shopping",
  account: "/app/settings",
};

export function pathFor(view: View): string {
  return PATHS[view];
}

/** Any path that is not a known screen (`/app`, `/app.html`, a stale link)
 *  is Today, so an old bookmark still opens the app. */
export function viewFromPath(pathname: string): View {
  const path = pathname.replace(/\/+$/, "");
  const hit = (Object.keys(PATHS) as View[]).find((view) => PATHS[view] === path);
  return hit ?? "today";
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // popstate covers back/forward. Cook mode pushes its own entry on the SAME
  // path, so its back step leaves the view as it is.
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

export function currentView(): View {
  return viewFromPath(window.location.pathname);
}

/** The cookbook opens over the Plans list, which keeps its scroll. The
 *  calendar is a screen of its own and opens at the top like the rest. */
const OVERLAYS: View[] = ["cookbook"];

/** Go to a screen. Query strings are dropped: the one-shot links
 *  (`?verify_token=` and the rest) are read and stripped on load. */
export function navigate(view: View, { replace = false }: { replace?: boolean } = {}): void {
  const from = currentView();
  if (from === view && !replace) return;
  const path = pathFor(view);
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState({ from }, "", path);
  if (!OVERLAYS.includes(view)) window.scrollTo(0, 0);
  for (const listener of listeners) listener();
}

/** The screen this history entry was pushed from, or null when the app did
 *  not push it (a deep link, a reload of a replaced entry, cook mode's own). */
export function cameFrom(): View | null {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null || !("from" in state)) return null;
  const from = (state as { from: unknown }).from;
  return typeof from === "string" && from in PATHS ? (from as View) : null;
}

/** Whether a navigation item stands for the screen shown. Calendar and
 *  cookbook are sections of Plans. A recipe belongs to the screen that opened
 *  it: the New draft's, else Today's (a deep link too). */
export function isActive(item: View, view: View): boolean {
  const screen =
    view === "recipe"
      ? cameFrom() === "new" ? "new" : "today"
      : view === "fridgeItem" || view === "scan" ? "fridge" : view;
  if (item === "plans") return screen === "plans" || screen === "calendar" || screen === "cookbook";
  return item === screen;
}

export function useView(): View {
  return useSyncExternalStore(subscribe, currentView, () => "today");
}
