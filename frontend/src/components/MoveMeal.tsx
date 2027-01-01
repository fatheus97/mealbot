import { useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useMoveMeal, useMoveMealPreview, useRests, useSetRest } from "../hooks/useServerState";
import { useTodayISO } from "../hooks/useTodayISO";
import { useI18n, useMealTypeLabel } from "../i18n";
import { mealOfDay } from "../constants/mealTypes";
import type { MealPlanResponse } from "../types";
import { addDaysISO, dayInSentence, dayTitleLabel } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import { Stepper } from "./NewFormParts";
import styles from "./MoveMeal.module.css";

/** "Not cooking today": says which meals move to which day, then moves them. */
export function MoveMeal({ plan, planId, mealEntryId, name, onMoved, onClose }: {
  plan: MealPlanResponse;
  planId: number;
  mealEntryId: number;
  name: string;
  /** With the day the meal is on now, as it is written, and whether what they
   *  eat instead was saved too. */
  onMoved: (day: string, restsSaved: boolean) => void;
  onClose: () => void;
}) {
  const { t, tn, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const preview = useMoveMealPreview(planId, mealEntryId);
  const move = useMoveMeal();
  // The usual reason not to cook: something is left. What they eat of it instead.
  const { userId } = useAuth();
  const today = useTodayISO();
  const rests = (useRests(userId).data ?? []).filter((r) => r.until === null || r.until >= today);
  const eat = useSetRest();
  const [eaten, setEaten] = useState<Record<number, number>>({});
  const [saving, setSaving] = useState(false);
  // 1-based, as the server counts them. One opens a line, the others stand in a sentence.
  const heading = (day: number) => dayTitleLabel(plan.start_date, day - 1, locale) ?? t("planner.day", { n: day });
  const onto = (day: number) => dayInSentence(plan.start_date, day - 1, locale, true) ?? t("planner.day", { n: day });
  const dayName = (day: number) => dayInSentence(plan.start_date, day - 1, locale) ?? t("planner.day", { n: day });
  const [first, ...others] = preview.data?.moves ?? [];
  // Not for a later day's meal: by then most of it is past its time.
  const isDue = !!first && !!plan.start_date && addDaysISO(plan.start_date, first.from_day - 1) <= today;
  const save = async () => {
    if (!preview.data || !first || saving) return;
    setSaving(true);
    try {
      await move.mutateAsync({ planId, mealEntryId, contentVersion: preview.data.content_version });
    } catch {
      setSaving(false); // move.error says it
      return;
    }
    const told = await Promise.allSettled(rests.filter((r) => eaten[r.meal_entry_id]).map((r) =>
      eat.mutateAsync({ mealEntryId: r.meal_entry_id, portions: r.portions - eaten[r.meal_entry_id], frozen: r.until === null })));
    onMoved(onto(first.to_day), told.every((one) => one.status === "fulfilled"));
  };
  const lastDay = Math.max(0, ...(preview.data?.moves ?? []).map((m) => m.to_day));
  const days = [...new Set(others.map((m) => m.to_day))];
  // Leftovers go with their source, and nothing takes their place.
  const empty = others.filter((m) => m.is_leftover
    && !others.concat(first ?? []).some((o) => o.to_day === m.from_day && mealOfDay(o.meal_type) === mealOfDay(m.meal_type)));
  return (
    <ConfirmDialog
      title={t("move.title")}
      message={first ? t("move.first", { name, day: onto(first.to_day) }) : preview.isError ? name : t("move.loading")}
      confirmLabel={t("move.confirm")}
      loadingLabel={t("move.moving")}
      destructive={false}
      confirmDisabled={!first}
      loading={saving}
      error={move.error?.message ?? preview.error?.message ?? null}
      onCancel={onClose}
      onConfirm={() => void save()}
    >
      {first && (
        <div className={styles.body}>
          {isDue && rests.length > 0 && (
            <fieldset className={styles.rests}>
              <legend>{t("move.rests")}</legend>
              {rests.map((r) => (
                <Stepper
                  key={r.meal_entry_id}
                  label={`${r.name} · ${tn("rests.portions", r.portions)}`}
                  value={eaten[r.meal_entry_id] ?? 0}
                  min={0}
                  max={r.portions}
                  onChange={(count) => setEaten({ ...eaten, [r.meal_entry_id]: count })}
                  fewerLabel={`${r.name}: ${t("rests.fewer")}`}
                  moreLabel={`${r.name}: ${t("rests.moreOf")}`}
                />
              ))}
            </fieldset>
          )}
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
            <p>{t("move.taken", { day: onto(preview.data!.taken_day) })}</p>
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
