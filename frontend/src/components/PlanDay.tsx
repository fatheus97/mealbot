import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useI18n, useMealTypeLabel } from "../i18n";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTodayISO } from "../hooks/useTodayISO";
import { cameFrom, navigate, useView } from "../navigation/view";
import { AddMeal } from "./AddMeal";
import { Menu } from "./Menu";
import { dayTitleLabel, formatISODate, isDayOver, planDayIndex } from "../utils/planDates";
import { formatDuration } from "../utils/duration";
import type { MealPlanResponse } from "../types";
import type { PlanSpot } from "../hooks/useOpenPlan";
import ui from "../theme/ui.module.css";
import styles from "./PlanDay.module.css";

interface PlanDayProps {
  plan: MealPlanResponse;
  isFinished: boolean;
  isCooked: (day: number, meal: number) => boolean;
  /** A meal to show (a calendar chip opened it): its day and, on a desktop,
   *  its recipe. Only for this plan; a new spot moves an open day too. */
  spot?: PlanSpot | null;
  /** The recipe of one meal (MealCard). Every meal is rendered and only the
   *  selected one is shown: a card registers itself as the way back into cook
   *  mode for its running timers, and keeps an open editor, so unmounting the
   *  others would lose both. */
  renderMeal: (day: number, meal: number) => ReactNode;
  /** Under the day heading, e.g. the day's nutrition total. */
  dayExtra?: (day: number) => ReactNode;
  /** The plan's secondary actions (un-confirm, reopen), in the ⋯ menu. */
  menu?: ReactNode;
  /** The plan's primary action (Finish plan): shown next to Add meal,
   *  not tucked into the ⋯ menu (ticket #20) — null once the plan is
   *  finished, when Reopen in the menu takes its place. */
  finishAction?: ReactNode;
  /** The day's heading, which takes the focus when Confirm brings the plan
   *  here (MealPlanner). */
  titleRef?: Ref<HTMLHeadingElement>;
  /** A meal is being edited or cooked: the day on screen stays under it. */
  busy?: boolean;
  /** A meal was added to the day on screen. */
  onAdded?: () => void;
}

/** The spot as indices into this plan, or null when it names another plan
 *  or a meal the plan does not have (a stale calendar). */
function spotIn(plan: MealPlanResponse, spot: PlanSpot | null): { day: number; meal: number } | null {
  if (spot === null || spot.planId !== plan.plan_id) return null;
  return plan.days[spot.day]?.meals[spot.meal] ? { day: spot.day, meal: spot.meal } : null;
}

/**
 * Today: a confirmed plan one day at a time (boards P-Today, P-Recipe,
 * D-Today). A phone lists the day's meals and opens one as its own screen
 * (`/app/recipe`, so Back returns to the day); a desktop shows the day's meals
 * as tabs over the open recipe.
 */
export function PlanDay({ plan, isFinished, isCooked, spot = null, renderMeal, dayExtra, menu, finishAction, titleRef, busy = false, onAdded }: PlanDayProps) {
  const { t, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const isMobile = useIsMobile();
  const view = useView();
  const total = plan.days.length;
  // Opens on the spot a calendar chip names, else on the calendar's today
  // when the plan covers it, else on day 1.
  const target = spotIn(plan, spot);
  const today = useTodayISO();
  const todayIndex = planDayIndex(plan.start_date, today, total);
  const [day, setDay] = useState(target?.day ?? todayIndex ?? 0);
  const [meal, setMeal] = useState(target?.meal ?? 0);
  // The plan's today moved (the app left open over midnight, or the plan given
  // another date): a screen showing today goes along. A day the user turned to
  // stays, and so do the last day of a plan that is over, a recipe open on a
  // phone and a meal being edited or cooked.
  const [seenToday, setSeenToday] = useState(todayIndex);
  if (todayIndex !== seenToday && view !== "recipe" && !busy) {
    setSeenToday(todayIndex);
    if (todayIndex !== null && day === (seenToday ?? 0)) {
      setDay(todayIndex);
      setMeal(0);
    }
  }
  // A chip opened the plan this already shows: turn to its meal, no remount
  // (that would drop an edit or a cook mode in progress).
  const [seenSpot, setSeenSpot] = useState(spot);
  if (spot !== seenSpot) {
    setSeenSpot(spot);
    if (target) {
      setDay(target.day);
      setMeal(target.meal);
    }
  }
  const meals = plan.days[day]?.meals ?? [];
  // The last meal of the day was moved to another one.
  if (meal > 0 && meal >= meals.length) setMeal(0);
  const recipeOpen = !isMobile || view === "recipe";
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

  const [adding, setAdding] = useState(false);
  // A meal for a day that is over helps nobody, and a new one moves the places
  // that an open editor and the cook mode go by.
  const over = isDayOver(plan.start_date, day, today);
  const planId = isFinished || busy || over ? null : plan.plan_id;
  const canAddMeal = planId !== null && !!plan.content_version;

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
          className={`${styles.tab} ${ui.focusInside}`}
        >
          {mealTypeLabel(m.meal_type, m.meal_type_label)}
          {isCooked(day, i) && (
            <>
              <span aria-hidden="true"> ✓</span>
              <span className={ui.srOnly}>, {t(m.leftover_of ? "meal.eaten" : "meal.cooked")}</span>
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
          <h2 className={ui.subTitle} style={{ flex: 1 }}>{dayTitleLabel(plan.start_date, day, locale) ?? dayOf}</h2>
          {/* Lets the recipe screen itself switch days (ticket #19): the same
              goToDay the desktop header and the phone's day list already use,
              so a day change here lands on the new day's first meal exactly
              as it does everywhere else. */}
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
        </div>
      ) : (
        <header className={styles.header}>
          <div className={styles.headText}>
            <p className={ui.eyebrow}>
              {eyebrow}
              {isFinished && <span className={`${ui.tag} ${styles.finished}`}>{t("planner.badgeFinished")}</span>}
            </p>
            <h2 ref={titleRef} tabIndex={-1} className={styles.title}>{dayTitleLabel(plan.start_date, day, locale) ?? t("planner.day", { n: day + 1 })}</h2>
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
            {menu && <Menu label={t("today.menu")}>{menu}</Menu>}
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
                      {m.total_time_minutes != null && ` · ${formatDuration(m.total_time_minutes)}`}
                    </span>
                    {cooked && <span className={styles.status}>✓ {t(m.leftover_of ? "meal.eaten" : "meal.cooked")}</span>}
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
      {!(isMobile && view === "recipe") && (canAddMeal || finishAction) && (
        <div className={styles.dayActions}>
          {canAddMeal && (
            <button type="button" data-used="add_meal" onClick={() => setAdding(true)} className={`${ui.secondary} ${styles.add}`}>{t("addMeal.open")}</button>
          )}
          {finishAction}
        </div>
      )}
      {adding && planId !== null && (
        <AddMeal
          plan={plan}
          planId={planId}
          day={day}
          onClose={() => setAdding(false)}
          onAdded={(index) => {
            setAdding(false);
            setMeal(index);
            onAdded?.();
          }}
        />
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
