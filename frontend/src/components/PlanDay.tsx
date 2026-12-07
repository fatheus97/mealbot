import { useEffect, useRef, useState, type FocusEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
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
  const menuRef = useRef<HTMLDetailsElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const wasOnRecipe = useRef(false);

  // The card that opened the recipe unmounts with the list, so the focus
  // moves to the recipe's Back, and coming back it goes to that card again.
  useEffect(() => {
    if (view === "recipe") {
      if (!wasOnRecipe.current) backRef.current?.focus();
      wasOnRecipe.current = true;
    } else if (wasOnRecipe.current) {
      wasOnRecipe.current = false;
      listRef.current?.querySelectorAll("button")[meal]?.focus();
    }
  }, [view, meal]);

  // <details> opens and closes itself but, unlike a menu, stays open on a
  // click elsewhere, Escape, or Tab out of it. Escape from inside hands focus
  // back to the ⋯ button; from anywhere else it leaves focus where it is.
  useEffect(() => {
    const close = (event: PointerEvent | KeyboardEvent) => {
      const menu = menuRef.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        const focusInside = menu.contains(document.activeElement);
        menu.open = false;
        if (focusInside) menu.querySelector("summary")?.focus();
      } else if (!menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  // A click on nothing focusable blurs to null; the pointerdown above has
  // already judged those, so only a real focus target outside closes here.
  const closeOnFocusOut = (event: FocusEvent<HTMLDetailsElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false;
  };
  // Choosing an action closes the menu; an "i" hint inside it does not.
  const closeAfterAction = (event: ReactMouseEvent) => {
    if ((event.target as Element).closest(`.${ui.menuItem}`) && menuRef.current) menuRef.current.open = false;
  };

  const goToDay = (next: number) => {
    setDay(next);
    setMeal(0);
  };
  const openRecipe = (index: number) => {
    setMeal(index);
    navigate("recipe");
  };
  // Opened from a screen of the app, Back steps back to it, so the arrow and
  // the system Back agree. An entry the app did not push has nothing to step
  // back to, so it is replaced with the day.
  const closeRecipe = () => {
    if (cameFrom() !== null) window.history.back();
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
        <div className={ui.subBar}>
          <button ref={backRef} type="button" onClick={closeRecipe} aria-label={t("today.back")} className={ui.iconButton}>
            <span aria-hidden="true">‹</span>
          </button>
          <h2 className={ui.subTitle}>{dayOf}</h2>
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
            {/* aria-disabled, not disabled: stepping onto the first or last
                day must not disable the button under the keyboard focus,
                which would drop focus to <body>. */}
            <button
              type="button"
              onClick={() => day > 0 && goToDay(day - 1)}
              aria-disabled={day === 0}
              aria-label={t("today.prevDay")}
              className={ui.iconButton}
            >
              <span aria-hidden="true">‹</span>
            </button>
            <button
              type="button"
              onClick={() => day < total - 1 && goToDay(day + 1)}
              aria-disabled={day === total - 1}
              aria-label={t("today.nextDay")}
              className={ui.iconButton}
            >
              <span aria-hidden="true">›</span>
            </button>
            {menu && (
              <details ref={menuRef} onBlur={closeOnFocusOut} className={ui.menu}>
                <summary aria-label={t("today.menu")} className={ui.iconButton}>
                  <span aria-hidden="true">⋯</span>
                </summary>
                <div className={ui.menuPanel} onClick={closeAfterAction}>
                  {menu}
                </div>
              </details>
            )}
          </div>
        </header>
      )}

      {isMobile && view !== "recipe" && (
        <ul ref={listRef} className={styles.list}>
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

      {meals.length === 0 && <p className={styles.empty}>{t("planner.dayEmpty")}</p>}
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
