import { useI18n } from "../i18n";
import { localeTags } from "../i18n/localeFormat";
import { dayShortParts } from "../utils/planDates";
import type { MealPlanSummary } from "../types";

/**
 * How a plan is named wherever plans are listed (the plan list, the desktop
 * sidebar, the delete dialog), so one plan reads the same everywhere.
 */
export function usePlanNames() {
  const { t, locale } = useI18n();

  // The day a plan was made, in the UI's locale: an `undefined` locale here
  // once rendered English dates beside Czech copy.
  const made = (iso: string) =>
    new Date(iso).toLocaleDateString(localeTags(locale), { month: "short", day: "numeric", year: "numeric" });

  // A plan's name is its first day ("From Dec 3"), or the day it was made
  // when it has no date yet. Finished plans are history and carry the year,
  // or two Decembers would read the same.
  const title = (plan: MealPlanSummary) => {
    const first = dayShortParts(plan.start_date, 0, locale, plan.status === "finished");
    return first ? t("plans.cardFrom", { date: first.date }) : t("plans.cardMade", { date: made(plan.created_at) });
  };

  const range = (plan: MealPlanSummary) => {
    const first = dayShortParts(plan.start_date, 0, locale);
    const last = dayShortParts(plan.start_date, plan.days - 1, locale);
    return first && last ? t("plans.range", { from: first.date, to: last.date }) : null;
  };

  return { title, range, made };
}
