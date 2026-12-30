import { useId, useState } from "react";
import { useAddMeal } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { MEAL_TYPES, lackingMeal, type MealType } from "../constants/mealTypes";
import type { MealPlanResponse } from "../types";
import { dayDateLabel } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import newForm from "./NewForm.module.css";

/** One more meal for a day of a running plan, for the people and wishes the
 *  plan was made for, or another one in place of a meal it has: what they say
 *  they feel like, or whatever Mealbot thinks of. */
export function AddMeal({ plan, planId, day, insteadOf, onAdded, onClose }: {
  plan: MealPlanResponse;
  planId: number;
  /** 0-based. */
  day: number;
  /** The meal of the day (0-based) to try another one for; it keeps its kind. */
  insteadOf?: number;
  /** With where in the day the new meal stands, and whether they said what they want. */
  onAdded: (index: number, now: MealPlanResponse, asked: boolean) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const typeId = useId();
  const add = useAddMeal();
  const [mealType, setMealType] = useState<MealType>(() => lackingMeal(plan.days, day));
  const old = insteadOf === undefined ? undefined : plan.days[day].meals[insteadOf];
  const wishId = useId();
  const [wish, setWish] = useState("");
  const asked = wish.trim() || undefined;
  const dayName = (index: number) => dayDateLabel(plan.start_date, index, locale) ?? t("planner.day", { n: index + 1 });
  const later = plan.days.flatMap(({ meals }, index) => (
    old && meals.some(({ leftover_of: of }) => of?.day_index === day && of.meal_index === insteadOf) ? [dayName(index)] : []
  ));
  return (
    <ConfirmDialog
      title={t(old ? "addMeal.anotherTitle" : "addMeal.title")}
      message={old
        ? t("addMeal.anotherMessage", { name: old.name })
        : t("addMeal.message", { day: dayName(day) })}
      confirmLabel={t("addMeal.confirm")}
      loadingLabel={t("addMeal.making")}
      destructive={false}
      loading={add.isPending}
      error={add.error?.message ?? null}
      onCancel={onClose}
      // Not the callback of mutate(): the plan with the new meal arrives first,
      // and the dialog for the old one is gone before that would run.
      onConfirm={() => void add.mutateAsync({
        planId, day, mealType: old?.meal_type ?? mealType, contentVersion: plan.content_version ?? "", insteadOf, wish: asked,
      }).then((now) => {
        const had = new Set(plan.entry_ids?.[day]);
        onAdded(Math.max(0, (now.entry_ids?.[day] ?? []).findIndex((id) => !had.has(id))), now, !!asked);
      }, () => undefined)}
    >
      {old && <div className={`${newForm.block} ${newForm.asked}`}>
        <label htmlFor={wishId} className={newForm.label}>{t("addMeal.wish")}</label>
        <textarea
          id={wishId}
          className={newForm.field}
          rows={3}
          value={wish}
          maxLength={FIELD_LIMITS.mealWish}
          placeholder={t("addMeal.wishPlaceholder")}
          aria-describedby={`${wishId}-note${later.length ? ` ${wishId}-later` : ""}`}
          disabled={add.isPending}
          onChange={(e) => setWish(e.target.value)}
        />
        <p id={`${wishId}-note`} className={newForm.note}>{t("addMeal.wishNote")}</p>
        {later.length > 0 && <p id={`${wishId}-later`} className={newForm.note}>
          {t("addMeal.anotherRest", { days: new Intl.ListFormat(locale).format(later) })}
        </p>}
      </div>}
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
