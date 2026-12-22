import type { ShoppingLine } from "../hooks/useServerState";

// Shopping ticks that have not reached the server, kept on the phone: a phone
// closes a page left in the background, and in a shop's basement that lost them.

export const KEPT_TICKS_KEY = "mealbot_kept_ticks";

/** Older ones are dropped: by then the line may be next week's, not bought yet. */
const KEEP_MS = 24 * 60 * 60 * 1000;

const userHint = () => window.localStorage.getItem("mealbot_user_id");

/** Replaces what is kept. No lines: nothing waits any more. */
export function keepTicks(lines: ShoppingLine[]): void {
  try {
    if (lines.length === 0) window.localStorage.removeItem(KEPT_TICKS_KEY);
    else window.localStorage.setItem(KEPT_TICKS_KEY, JSON.stringify({ user: userHint(), at: Date.now(), lines }));
  } catch {
    // Storage blocked or full: they wait in this page's memory alone.
  }
}

const isLine = (l: unknown): l is ShoppingLine =>
  typeof l === "object" && l !== null &&
  "name" in l && typeof l.name === "string" &&
  "quantity_grams" in l && typeof l.quantity_grams === "number" &&
  "ticked" in l && typeof l.ticked === "boolean";

/** What an earlier page left behind, for this account. */
export function readKeptTicks(): ShoppingLine[] {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEPT_TICKS_KEY) ?? "null");
    if (typeof kept !== "object" || kept === null || !("user" in kept && "at" in kept && "lines" in kept)) return [];
    if (kept.user !== userHint() || typeof kept.at !== "number" || Date.now() - kept.at > KEEP_MS) return [];
    return Array.isArray(kept.lines) ? kept.lines.filter(isLine) : [];
  } catch {
    return [];
  }
}
