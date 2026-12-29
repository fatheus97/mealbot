import { useId, useState } from "react";
import { useAddMeal } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { MEAL_TYPES, lackingMeal, type MealType } from "../constants/mealTypes";
import type { MealPlanResponse } from "../types";
import { dayDateLabel } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import newForm from "./NewForm.module.css";

/** One more meal for a day of a running plan, for the people and wishes the
 *  plan was made for, or another one in place of a meal it has. */
export function AddMeal({ plan, planId, day, insteadOf, onAdded, onClose }: {
  plan: MealPlanResponse;
  planId: number;
  /** 0-based. */
  day: number;
  /** The meal of the day (0-based) to try another one for; it keeps its kind. */
  insteadOf?: number;
  /** With where in the day the new meal stands. */
  onAdded: (index: number, now: MealPlanResponse) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const typeId = useId();
  const add = useAddMeal();
  const [mealType, setMealType] = useState<MealType>(() => lackingMeal(plan.days, day));
  const old = insteadOf === undefined ? undefined : plan.days[day].meals[insteadOf];
  return (
    <ConfirmDialog
      title={t(old ? "addMeal.anotherTitle" : "addMeal.title")}
      message={old
        ? t("addMeal.anotherMessage", { name: old.name })
        : t("addMeal.message", { day: dayDateLabel(plan.start_date, day, locale) ?? t("planner.day", { n: day + 1 }) })}
      confirmLabel={t("addMeal.confirm")}
      loadingLabel={t("addMeal.making")}
      destructive={false}
      loading={add.isPending}
      error={add.error?.message ?? null}
      onCancel={onClose}
      // Not the callback of mutate(): the plan with the new meal arrives first,
      // and the dialog for the old one is gone before that would run.
      onConfirm={() => void add.mutateAsync({
        planId, day, mealType: old?.meal_type ?? mealType, contentVersion: plan.content_version ?? "", insteadOf,
      }).then((now) => {
        const had = new Set(plan.entry_ids?.[day]);
        onAdded(Math.max(0, (now.entry_ids?.[day] ?? []).findIndex((id) => !had.has(id))), now);
      }, () => undefined)}
    >
      {!old && <div className={newForm.row}>
        <label htmlFor={typeId} className={newForm.rowLabel}>{t("cookNow.mealType")}</label>
        <select
          id={typeId}
          className={`${newForm.field} ${newForm.inline}`}
          value={mealType}
          disabled={add.isPending}
          onChange={(e) => setMealType(e.target.value as MealType)}
        >
          {MEAL_TYPES.map((mt) => <option key={mt} value={mt}>{t(`mealType.${mt}` as const)}</option>)}
        </select>
      </div>}
    </ConfirmDialog>
  );
}
