import type { SharedShopping, ShoppingLine } from "../hooks/useServerState";

// The shopping list as last read, and the ticks that have not reached the
// server, kept on the phone: a phone closes a page left in the background, and
// a shop's basement has no signal to read the list again.

export const KEPT_TICKS_KEY = "mealbot_kept_ticks";
export const KEPT_LIST_KEY = "mealbot_kept_list";

/** Older ones are dropped: by then the list is another week's, and a line on it
 *  is not bought yet. */
const KEEP_MS = 24 * 60 * 60 * 1000;

const userHint = () => window.localStorage.getItem("mealbot_user_id");

function keep(key: string, value: unknown): void {
  try {
    const user = userHint();
    // Signed out, here or in another tab: an answer still on its way then must
    // not bring back what the sign-out cleared.
    if (user === null) return;
    window.localStorage.setItem(key, JSON.stringify({ user, at: Date.now(), value }));
  } catch {
    // Storage blocked or full: it lives in this page's memory alone.
  }
}

/** What an earlier page kept, for this account. */
function read(key: string): unknown {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (typeof kept !== "object" || kept === null || !("user" in kept && "at" in kept && "value" in kept)) return null;
    if (kept.user !== userHint() || typeof kept.at !== "number" || Date.now() - kept.at > KEEP_MS) return null;
    return kept.value;
  } catch {
    return null;
  }
}

function drop(...keys: string[]): void {
  try {
    keys.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    // Storage blocked: nothing was kept.
  }
}

type Amount = Pick<ShoppingLine, "name" | "quantity_grams">;
const isAmount = (l: unknown): l is Amount =>
  typeof l === "object" && l !== null &&
  "name" in l && typeof l.name === "string" &&
  "quantity_grams" in l && typeof l.quantity_grams === "number";
const isLine = (l: unknown): l is ShoppingLine => isAmount(l) && "ticked" in l && typeof l.ticked === "boolean";

/** Replaces what is kept. No lines: nothing waits any more. */
export function keepTicks(lines: ShoppingLine[]): void {
  if (lines.length === 0) drop(KEPT_TICKS_KEY);
  else keep(KEPT_TICKS_KEY, lines);
}

export function readKeptTicks(): ShoppingLine[] {
  const lines = read(KEPT_TICKS_KEY);
  return Array.isArray(lines) ? lines.filter(isLine) : [];
}

export function keepList(list: SharedShopping): void {
  keep(KEPT_LIST_KEY, list);
}

/** Never an empty one: a plan confirmed since, by a partner for one, would make
 *  "nothing to buy" wrong, and there is nothing to lose by saying it is not read. */
export function readKeptList(): SharedShopping | undefined {
  const list = read(KEPT_LIST_KEY);
  if (typeof list !== "object" || list === null || !("items" in list && "ticked" in list)) return undefined;
  if (!Array.isArray(list.items) || !Array.isArray(list.ticked)) return undefined;
  const items = list.items.filter(isAmount);
  if (items.length === 0) return undefined;
  const strings = (of: unknown[]) => of.filter((name) => typeof name === "string");
  return { items, ticked: strings(list.ticked), traces: "traces" in list && Array.isArray(list.traces) ? strings(list.traces) : undefined };
}

export function dropKeptList(): void {
  drop(KEPT_LIST_KEY);
}

/** At sign-out. */
export function dropKeptShopping(): void {
  drop(KEPT_TICKS_KEY, KEPT_LIST_KEY);
}
