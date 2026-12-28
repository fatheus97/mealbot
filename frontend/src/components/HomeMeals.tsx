import type { useHomeMeals } from "../hooks/useHomeMeals";
import { useI18n } from "../i18n";
import { dayDateLabel } from "../utils/planDates";
import { Chip } from "./DietarySelector";
import { SwitchRow } from "./NewFormParts";
import newForm from "./NewForm.module.css";

/** Which meals are cooked only from what is at home: a row of chips per day. */
export function HomeMeals({ choice, startDate }: { choice: ReturnType<typeof useHomeMeals>; startDate: string }) {
  const { t, locale } = useI18n();
  const { some, setSome, picked, toggle, days, asked } = choice;
  return (
    <>
      <SwitchRow
        label={t("planner.homeMeals")}
        note={t(some && asked === 0 ? "planner.homeMealsNone" : "planner.homeMealsHint")}
        checked={some}
        onChange={setSome}
      />
      {some && (
        <div className={newForm.homeDays} role="group" aria-label={t("planner.homeMeals")}>
          {days.map((day, d) => {
            const date = dayDateLabel(startDate, d, locale) ?? t("planner.day", { n: d + 1 });
            return (
              <div key={d} className={newForm.homeDay}>
                <span className={newForm.dayMeta}>{date}</span>
                <div className={newForm.homeChips}>
                  {day.map((type, i) => {
                    const meal = type ? t(`mealType.${type}` as const) : t("draft.mealN", { n: i + 1 });
                    const cell = `${d}:${i}`;
                    return (
                      <Chip key={cell} label={meal} about={date} selected={picked.has(cell)} onClick={() => toggle(cell)} />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
