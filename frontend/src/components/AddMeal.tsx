import { useId, useState } from "react";
import { useAddMeal } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { MEAL_TYPES, lackingMeal, type MealType } from "../constants/mealTypes";
import type { MealPlanResponse } from "../types";
import { dayDateLabel } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import newForm from "./NewForm.module.css";

/** One more meal for a day of a running plan, for the people and wishes the
 *  plan was made for. */
export function AddMeal({ plan, planId, day, onAdded, onClose }: {
  plan: MealPlanResponse;
  planId: number;
  /** 0-based. */
  day: number;
  /** With where in the day the new meal stands. */
  onAdded: (index: number) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const typeId = useId();
  const add = useAddMeal();
  const [mealType, setMealType] = useState<MealType>(() => lackingMeal(plan.days, day));
  return (
    <ConfirmDialog
      title={t("addMeal.title")}
      message={t("addMeal.message", { day: dayDateLabel(plan.start_date, day, locale) ?? t("planner.day", { n: day + 1 }) })}
      confirmLabel={t("addMeal.confirm")}
      loadingLabel={t("addMeal.making")}
      destructive={false}
      loading={add.isPending}
      error={add.error?.message ?? null}
      onCancel={onClose}
      onConfirm={() => add.mutate({ planId, day, mealType, contentVersion: plan.content_version ?? "" }, {
        onSuccess: (now) => {
          const had = new Set(plan.entry_ids?.[day]);
          onAdded(Math.max(0, (now.entry_ids?.[day] ?? []).findIndex((id) => !had.has(id))));
        },
      })}
    >
      <div className={newForm.row}>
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
      </div>
    </ConfirmDialog>
  );
}
