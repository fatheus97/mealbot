import { useI18n } from "../i18n";
import { localeTags } from "../i18n/localeFormat";
import { dayShortParts, isConfirmed, toISODate } from "../utils/planDates";
import type { MealPlanSummary } from "../types";

/**
 * How a plan is named wherever plans are listed (the plan list, the desktop
 * sidebar, the delete dialog), so one plan reads the same everywhere. `plans`
 * is the whole list, so two of them never read the same.
 */
export function usePlanNames(plans: MealPlanSummary[] | undefined) {
  const { t, locale } = useI18n();

  // Another plan in the list with the same first day (or made the same day, for
  // those with no date), both drafts, both confirmed or both finished: somebody
  // who joins a household brings their plans along. Told by the fields behind
  // the name, as formatting a date for every pair would be slow.
  const kind = (plan: MealPlanSummary) => (isConfirmed(plan) ? "confirmed" : plan.status);
  const day = (plan: MealPlanSummary) => plan.start_date ?? `made ${toISODate(new Date(plan.created_at))}`;
  const hasTwin = (plan: MealPlanSummary) =>
    plans?.some((p) => p.id !== plan.id && kind(p) === kind(plan) && day(p) === day(plan)) ?? false;

  // The day a plan was made, with the time when it has a twin. In the UI's
  // locale: an `undefined` locale here once rendered English dates beside
  // Czech copy.
  const made = (plan: MealPlanSummary) => {
    const twin = hasTwin(plan);
    return new Date(plan.created_at).toLocaleString(localeTags(locale), {
      month: "short",
      day: "numeric",
      ...(!(twin && plan.start_date) && { year: "numeric" }),
      ...(twin && { hour: "numeric", minute: "2-digit" }),
    });
  };

  // A plan's name is its first day ("From Dec 3"), or the day it was made
  // when it has no date yet. Finished plans are history and carry the year,
  // or two Decembers would read the same. A twin adds when it was made.
  const title = (plan: MealPlanSummary) => {
    const first = dayShortParts(plan.start_date, 0, locale, plan.status === "finished");
    const from = first && t("plans.cardFrom", { date: first.date });
    return from && !hasTwin(plan)
      ? from
      : [from, t("plans.cardMade", { date: made(plan) })].filter(Boolean).join(" · ");
  };

  const range = (plan: MealPlanSummary) => {
    const first = dayShortParts(plan.start_date, 0, locale);
    const last = dayShortParts(plan.start_date, plan.days - 1, locale);
    return first && last ? t("plans.range", { from: first.date, to: last.date }) : null;
  };

  return { title, range, made, hasTwin };
}
