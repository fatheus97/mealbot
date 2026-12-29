import { useMoveMeal, useMoveMealPreview } from "../hooks/useServerState";
import { useI18n, useMealTypeLabel } from "../i18n";
import { mealOfDay } from "../constants/mealTypes";
import type { MealPlanResponse } from "../types";
import { dayDateLabel, dayTitleLabel } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import styles from "./MoveMeal.module.css";

/** "Not cooking today": says which meals move to which day, then moves them. */
export function MoveMeal({ plan, planId, mealEntryId, name, onMoved, onClose }: {
  plan: MealPlanResponse;
  planId: number;
  mealEntryId: number;
  name: string;
  /** With the day the meal is on now, as it is written. */
  onMoved: (day: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const preview = useMoveMealPreview(planId, mealEntryId);
  const move = useMoveMeal();
  // 1-based, as the server counts them. The long name opens a line, the short one fits a sentence.
  const heading = (day: number) => dayTitleLabel(plan.start_date, day - 1, locale) ?? t("planner.day", { n: day });
  const dayName = (day: number) => dayDateLabel(plan.start_date, day - 1, locale) ?? t("planner.day", { n: day });
  const [first, ...others] = preview.data?.moves ?? [];
  const lastDay = Math.max(0, ...(preview.data?.moves ?? []).map((m) => m.to_day));
  const days = [...new Set(others.map((m) => m.to_day))];
  // Leftovers go with their source, and nothing takes their place.
  const empty = others.filter((m) => m.is_leftover
    && !others.concat(first ?? []).some((o) => o.to_day === m.from_day && mealOfDay(o.meal_type) === mealOfDay(m.meal_type)));
  return (
    <ConfirmDialog
      title={t("move.title")}
      message={first ? t("move.first", { name, day: dayName(first.to_day) }) : preview.isError ? name : t("move.loading")}
      confirmLabel={t("move.confirm")}
      loadingLabel={t("move.moving")}
      destructive={false}
      confirmDisabled={!first}
      loading={move.isPending}
      error={move.error?.message ?? preview.error?.message ?? null}
      onCancel={onClose}
      onConfirm={() => {
        if (!preview.data || !first) return;
        move.mutate(
          { planId, mealEntryId, contentVersion: preview.data.content_version },
          { onSuccess: () => onMoved(dayName(first.to_day)) },
        );
      }}
    >
      {first && (
        <div className={styles.body}>
          {others.length > 0 && (
            <>
              <p>{t("move.others")}</p>
              <ul>
                {days.map((day) => (
                  <li key={day}>
                    <span className={styles.day}>{heading(day)}</span>
                    {others.filter((m) => m.to_day === day).map((m, i) => <span key={i} className={styles.meal}>{m.name}</span>)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {empty.map((m) => (
            <p key={m.from_day}>
              {t("move.empty", { day: dayName(m.from_day), meal: mealTypeLabel(m.meal_type).toLocaleLowerCase(locale), button: t("addMeal.open") })}
            </p>
          ))}
          {lastDay > plan.days.length && <p>{t("move.longer", { day: dayName(lastDay) })}</p>}
          {preview.data!.taken_day !== null && (
            <p>{t("move.taken", { day: dayName(preview.data!.taken_day) })}</p>
          )}
          {preview.data!.expired.length > 0 && (
            <p className={styles.warning}>{t("move.expired", { foods: preview.data!.expired.join(", ") })}</p>
          )}
          {preview.data!.past_date.length > 0 && (
            <p className={styles.warning}>{t("move.pastDate", { foods: preview.data!.past_date.join(", ") })}</p>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}
