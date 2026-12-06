import { useSyncExternalStore } from "react";

/**
 * Which screen the app shows, kept in the URL so a reload stays on it and the
 * phone's back button goes back a screen (docs/visual-remake-build.md). No
 * router library: nginx already serves app.html for every `/app/*` path, and
 * vite.config.ts does the same in dev.
 */
export type View =
  | "today"
  | "plans"
  | "calendar"
  | "cookbook"
  | "new"
  | "fridge"
  | "shopping"
  | "account";

const PATHS: Record<View, string> = {
  today: "/app",
  plans: "/app/plans",
  calendar: "/app/plans/calendar",
  cookbook: "/app/plans/cookbook",
  new: "/app/new",
  fridge: "/app/fridge",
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

/** Go to a screen. Query strings are dropped: the one-shot links
 *  (`?verify_token=` and the rest) are read and stripped on load. */
export function navigate(view: View, { replace = false }: { replace?: boolean } = {}): void {
  if (currentView() === view && !replace) return;
  const path = pathFor(view);
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  window.scrollTo(0, 0);
  for (const listener of listeners) listener();
}

export function useView(): View {
  return useSyncExternalStore(subscribe, currentView, () => "today");
}
