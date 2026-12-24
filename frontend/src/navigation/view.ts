import { useSyncExternalStore } from "react";
import { useIsWide } from "../hooks/useIsMobile";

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

/** The sections of Settings, each at `/app/settings/<section>`, in the order
 *  both devices list them (boards P-Settings and D-Settings). */
export const SETTINGS_SECTIONS = [
  "preferences",
  "pantry",
  "household",
  "health",
  "phoneHealth",
  "account",
  "subscription",
  "data",
  "feedback",
  "language",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Any path that is not a known screen (`/app`, `/app.html`, a stale link)
 *  is Today, so an old bookmark still opens the app. Anything under
 *  `/app/settings/` is Settings, an unknown section its index. */
export function viewFromPath(pathname: string): View {
  const path = pathname.replace(/\/+$/, "");
  if (path.startsWith(`${PATHS.account}/`)) return "account";
  const hit = (Object.keys(PATHS) as View[]).find((view) => PATHS[view] === path);
  return hit ?? "today";
}

function sectionFromPath(pathname: string): SettingsSection | null {
  const path = pathname.replace(/\/+$/, "");
  const rest = path.startsWith(`${PATHS.account}/`) ? path.slice(PATHS.account.length + 1) : "";
  return (SETTINGS_SECTIONS as readonly string[]).includes(rest) ? (rest as SettingsSection) : null;
}

const listeners = new Set<() => void>();

// Every subscriber in one go. Through ONE popstate listener, not one each: a
// browser runs microtasks between event listeners, and React flushes a store
// update in a microtask, so one listener per subscriber re-rendered each in a
// commit of its own. On Back a child's effect then ran before its parent had
// rendered the screen (leaving scan, Fridge focused its Scan button while the
// right panel around it was still hidden).
function notify(): void {
  for (const listener of listeners) listener();
}

// Whether the screen shown was reached by Back or Forward. Set before the
// subscribers hear of it, so an effect of the new screen can read it.
let traversed = false;
function onPopState(): void {
  traversed = true;
  notify();
}

function subscribe(listener: () => void): () => void {
  // popstate covers back/forward. Cook mode pushes its own entry on the SAME
  // path, so its back step leaves the view as it is.
  if (listeners.size === 0) window.addEventListener("popstate", onPopState);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", onPopState);
  };
}

export function currentView(): View {
  return viewFromPath(window.location.pathname);
}

/** Go to a screen. Query strings are dropped: the one-shot links
 *  (`?verify_token=` and the rest) are read and stripped on load. A new
 *  screen starts at the top; `scroll: false` keeps the page where it is, for
 *  a URL change that leaves the middle screen as it was (a right panel tab). */
export function navigate(
  view: View,
  { replace = false, scroll = true }: { replace?: boolean; scroll?: boolean } = {},
): void {
  const from = currentView();
  if (from === view && !replace) return;
  const path = pathFor(view);
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState({ from }, "", path);
  if (scroll) window.scrollTo(0, 0);
  traversed = false;
  notify();
}

const LEFT_KEY = "mealbot_left_screen";

/** Stripe's pages return to `/app`, whatever screen somebody left: kept for
 *  this tab, so {@link returnToLeftScreen} can put them back on it. */
export function rememberScreen(): void {
  try {
    window.sessionStorage.setItem(LEFT_KEY, window.location.pathname);
  } catch {
    // Not kept: they come back to Today.
  }
}

export function returnToLeftScreen(): void {
  let left: string | null = null;
  try {
    left = window.sessionStorage.getItem(LEFT_KEY);
    window.sessionStorage.removeItem(LEFT_KEY);
  } catch {
    // As above.
  }
  if (left) navigate(viewFromPath(left), { replace: true });
}

/** Open a section of Settings, or its index with null. A phone pushes, so the
 *  back button returns to the index; the desktop's section nav replaces, and
 *  keeps the entry's state, so Back still leaves Settings for where it came
 *  from instead of stepping through every section clicked. */
export function openSettings(section: SettingsSection | null, { replace = false }: { replace?: boolean } = {}): void {
  const path = section ? `${PATHS.account}/${section}` : PATHS.account;
  if (window.location.pathname.replace(/\/+$/, "") === path) return;
  if (replace) window.history.replaceState(window.history.state, "", path);
  else window.history.pushState({ from: currentView() }, "", path);
  window.scrollTo(0, 0);
  traversed = false;
  notify();
}

/** The section of Settings in the URL, or null (its index, or not Settings). */
export function useSettingsSection(): SettingsSection | null {
  return useSyncExternalStore(subscribe, () => sectionFromPath(window.location.pathname), () => null);
}

/** Whether the screen shown was reached by Back or Forward, not pushed or
 *  replaced by the app. Unlike {@link cameFrom}, which says how the entry
 *  was first made, this tells a way back from a link forward to the same
 *  screen. */
export function arrivedByHistory(): boolean {
  return traversed;
}

/** The screen this history entry was pushed from, or null when the app did
 *  not push it (a deep link, a reload of a replaced entry, cook mode's own). */
export function cameFrom(): View | null {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null || !("from" in state)) return null;
  const from = (state as { from: unknown }).from;
  return typeof from === "string" && from in PATHS ? (from as View) : null;
}

/** Screens that are the right panel's tabs on a wide computer, not screens
 *  of their own: their URLs show Today in the middle and pick the tab. */
export const PANEL_VIEWS: View[] = ["fridge", "shopping"];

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

/** The screen in the middle: on a wide computer the panel's tabs show
 *  Today there (see {@link PANEL_VIEWS}). */
export function useMainView(): View {
  const view = useView();
  const wide = useIsWide();
  return wide && PANEL_VIEWS.includes(view) ? "today" : view;
}
