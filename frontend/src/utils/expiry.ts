import type { StockItem } from "../types";
import { todayISO } from "./planDates";

/**
 * How far "still fine" pushes an item's expiry date.
 *
 * This is a RE-ASK INTERVAL, not a shelf-life claim: the stored date has just
 * been shown to be wrong, and we have no basis for a better one. A week is long
 * enough that finishing next week's plan doesn't re-ask about the same jar, and
 * short enough that the item doesn't silently drop out of expiry tracking —
 * which is what clearing the date (the other obvious option) would do.
 */
export const STILL_FINE_EXTENSION_DAYS = 7;

/**
 * Is this item PAST its expiry date?
 *
 * Strictly before today — an item whose date is today has not expired yet, and
 * prompting about it would be asking the user to judge food that is still
 * within its own stated life.
 *
 * Deliberately NARROWER than the fridge's `need_to_use` flag, which auto-ticks
 * at today+2 (see `fridge_service.get_fridge_items`) to nudge you to cook
 * something soon. "Use this up" and "is this still edible?" are different
 * questions; asking the second about food that is merely *approaching* its date
 * would train the user to click through.
 *
 * Both operands are ISO "YYYY-MM-DD", so a lexicographic compare IS a date
 * compare — no Date construction, no timezone shift.
 */
export function isExpired(item: Pick<StockItem, "expiration_date">): boolean {
  return item.expiration_date != null && item.expiration_date < todayISO();
}

/** What the confirmed plans leave of a fridge row: what a new plan works with. */
export function leftAfterPlans(item: Pick<StockItem, "quantity_grams" | "planned_grams">): number {
  return Math.max(0, item.quantity_grams - (item.planned_grams ?? 0));
}

/** Food a new plan can use: in date, and not all taken by the confirmed plans. */
const plannable = (item: StockItem) => !isExpired(item) && leftAfterPlans(item) > 0;

/**
 * May the user keep this past-dated item ("Keep it" in the dialog)?
 *
 * Only for a best-before date from the pack: that date is about quality
 * (EFSA), while food past a use-by date must not be eaten, and an estimate or
 * an unknown kind says nothing about the pack (docs/food-storage-design.md,
 * owner decision 7 and ledger Q38).
 */
export function allowsStillFine(item: Pick<StockItem, "date_kind">): boolean {
  return item.date_kind === "best_before";
}

/**
 * Fridge item names to offer as "use up" suggestions before generating.
 *
 * Food past its date is left out of every generation on the server
 * (`planned_food.stock_for_generation`), and so is what the confirmed plans
 * will use, so neither is offered here: picking it would ask the model to plan
 * around it anyway. Tolerates a not-yet-loaded (or, in tests, non-array)
 * fridge query.
 *
 * Not an exact mirror: this uses the browser's date and the server its own
 * (UTC). For an hour or two after local midnight east of UTC, food dated the
 * day before is hidden here while the server still plans with it.
 */
export function plannableNames(items: readonly StockItem[] | undefined): string[] {
  return Array.isArray(items) ? items.filter(plannable).map((i) => i.name) : [];
}

/**
 * Fridge foods the New forms put forward to use first (B6): what the fridge
 * tags "use soon". That is the server's `need_to_use`, which already folds in
 * the item's own switch and a date within two days, and reads false while the
 * user has the feature off. Food past its date or taken by the confirmed
 * plans is left out, as in {@link plannableNames}. Earliest date first,
 * undated last; one name per food, however many packs.
 */
export function namesToUseSoon(items: readonly StockItem[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  // ISO dates order as plain strings (not localeCompare, whose collation puts
  // symbols before digits); "~" is above every digit, so undated go last.
  const date = (i: StockItem) => i.expiration_date ?? "~";
  const soon = items
    .filter((i) => i.need_to_use && plannable(i))
    .sort((a, b) => (date(a) < date(b) ? -1 : date(a) > date(b) ? 1 : 0));
  const names = new Map<string, string>();
  for (const item of soon) {
    const name = item.name.trim();
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}
