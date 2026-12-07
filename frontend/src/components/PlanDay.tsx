import { useState, type ReactNode } from "react";
import { useI18n, useMealTypeLabel } from "../i18n";
import { useIsMobile } from "../hooks/useIsMobile";
import { cameFrom, navigate, useView } from "../navigation/view";
import { dayTitleLabel, formatISODate, planDayIndex, todayISO } from "../utils/planDates";
import type { MealPlanResponse } from "../types";
import ui from "../theme/ui.module.css";
import styles from "./PlanDay.module.css";

interface PlanDayProps {
  plan: MealPlanResponse;
  isFinished: boolean;
  isCooked: (day: number, meal: number) => boolean;
  /** The recipe of one meal (MealCard). Every meal is rendered and only the
   *  selected one is shown: a card registers itself as the way back into cook
   *  mode for its running timers, and keeps an open editor, so unmounting the
   *  others would lose both. */
  renderMeal: (day: number, meal: number) => ReactNode;
  /** Under the day heading, e.g. the day's nutrition total. */
  dayExtra?: (day: number) => ReactNode;
  /** The plan's actions (finish, un-confirm, reopen), in the ⋯ menu. */
  menu?: ReactNode;
}

/**
 * Today: a confirmed plan one day at a time (boards P-Today, P-Recipe,
 * D-Today). A phone lists the day's meals and opens one as its own screen
 * (`/app/recipe`, so Back returns to the day); a desktop shows the day's meals
 * as tabs over the open recipe.
 */
export function PlanDay({ plan, isFinished, isCooked, renderMeal, dayExtra, menu }: PlanDayProps) {
  const { t, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const isMobile = useIsMobile();
  const view = useView();
  const total = plan.days.length;
  // Opens on the calendar's today when the plan covers it, else on day 1.
  const [day, setDay] = useState(() => planDayIndex(plan.start_date, todayISO(), total) ?? 0);
  const [meal, setMeal] = useState(0);
  const meals = plan.days[day]?.meals ?? [];
  const recipeOpen = !isMobile || view === "recipe";

  const goToDay = (next: number) => {
    setDay(next);
    setMeal(0);
  };
  const openRecipe = (index: number) => {
    setMeal(index);
    navigate("recipe");
  };
  // Opened from the day, Back steps back to it; a reload or a deep link of
  // /app/recipe has nothing in the app to step back to, so it is replaced.
  const closeRecipe = () => {
    if (cameFrom() === "today") window.history.back();
    else navigate("today", { replace: true });
  };

  const dayOf = t("today.dayOf", { n: day + 1, total });
  const eyebrow = plan.start_date
    ? `${t("today.planFrom", { date: formatISODate(plan.start_date, locale) })} · ${dayOf}`
    : dayOf;

  const tabs = (
    <div role="group" aria-label={t("today.mealsLabel")} className={styles.tabs}>
      {meals.map((m, i) => (
        <button
          key={i}
          type="button"
          aria-pressed={i === meal}
          onClick={() => setMeal(i)}
          className={styles.tab}
        >
          {mealTypeLabel(m.meal_type, m.meal_type_label)}
          {isCooked(day, i) && (
            <>
              <span aria-hidden="true"> ✓</span>
              <span className={ui.srOnly}>, {t("meal.cooked")}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <div className={styles.day}>
      {isMobile && view === "recipe" ? (
        <div className={styles.subBar}>
          <button type="button" onClick={closeRecipe} aria-label={t("today.back")} className={ui.iconButton}>
            <span aria-hidden="true">‹</span>
          </button>
          <span className={styles.subTitle}>{dayOf}</span>
        </div>
      ) : (
        <header className={styles.header}>
          <div className={styles.headText}>
            <p className={ui.eyebrow}>
              {eyebrow}
              {isFinished && <span className={`${ui.tag} ${styles.finished}`}>{t("planner.badgeFinished")}</span>}
            </p>
            <h2 className={styles.title}>{dayTitleLabel(plan.start_date, day, locale) ?? t("planner.day", { n: day + 1 })}</h2>
            {dayExtra?.(day)}
          </div>
          <div className={styles.nav}>
            <button
              type="button"
              onClick={() => goToDay(day - 1)}
              disabled={day === 0}
              aria-label={t("today.prevDay")}
              className={ui.iconButton}
            >
              <span aria-hidden="true">‹</span>
            </button>
            <button
              type="button"
              onClick={() => goToDay(day + 1)}
              disabled={day === total - 1}
              aria-label={t("today.nextDay")}
              className={ui.iconButton}
            >
              <span aria-hidden="true">›</span>
            </button>
            {menu && (
              <details className={ui.menu}>
                <summary aria-label={t("today.menu")} className={ui.iconButton}>
                  <span aria-hidden="true">⋯</span>
                </summary>
                <div className={ui.menuPanel}>{menu}</div>
              </details>
            )}
          </div>
        </header>
      )}

      {isMobile && view !== "recipe" && (
        <ul className={styles.list}>
          {meals.map((m, i) => {
            const cooked = isCooked(day, i);
            return (
              <li key={i}>
                <button type="button" onClick={() => openRecipe(i)} className={styles.card}>
                  <span className={styles.cardTop}>
                    <span className={ui.eyebrow}>
                      {mealTypeLabel(m.meal_type, m.meal_type_label)}
                      {m.total_time_minutes != null && ` · ${m.total_time_minutes} min`}
                    </span>
                    {cooked && <span className={styles.status}>✓ {t("meal.cooked")}</span>}
                  </span>
                  <span className={cooked ? `${styles.name} ${styles.nameDone}` : styles.name}>{m.name}</span>
                  {m.leftover_of != null && <span className={ui.tag}>{t("meal.leftoversShort")}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {recipeOpen && meals.length > 1 && tabs}

      {plan.days.map((d, di) =>
        d.meals.map((_, mi) => (
          <div key={`${di}-${mi}`} hidden={!(recipeOpen && di === day && mi === meal)}>
            {renderMeal(di, mi)}
          </div>
        )),
      )}
    </div>
  );
}
