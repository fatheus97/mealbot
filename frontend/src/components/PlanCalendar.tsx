import { useId, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { usePlanList, usePlanCalendar, useReschedulePlan } from "../hooks/useServerState";
import { useOpenPlan, type OnOpenPlan, type PlanSpot } from "../hooks/useOpenPlan";
import {
  todayISO,
  startOfMonthISO,
  addMonthsISO,
  monthLabelOf,
  monthLabelIn,
  monthMatrix,
  isSameMonthISO,
  dayOfMonth,
  dayTitleLabel,
  formatISODate,
  firstDayOfWeek,
  weekdayLabels,
  isPast,
} from "../utils/planDates";
import { calendarLeftoverTitle, lowerFirst } from "../utils/leftovers";
import type { CalendarMeal, CalendarPlanEntry, PlanStatus } from "../types";
import { useI18n, useMealTypeLabel, type TranslationKey } from "../i18n";
import ui from "../theme/ui.module.css";
import styles from "./PlanCalendar.module.css";

/** A meal's own status, from its plan's and its cooked flag. Not a stored
 *  state: a draft's meals are drafts, a cooked meal is cooked whatever its
 *  plan, and an uncooked meal of a finished plan can no longer be cooked
 *  (finishing returned its food to the fridge). */
type MealState = "draft" | "planned" | "cooked" | "notCooked";

function mealState(plan: PlanStatus, cooked: boolean): MealState {
  if (plan === "draft") return "draft";
  if (cooked) return "cooked";
  return plan === "finished" ? "notCooked" : "planned";
}

// Each class named, never looked up by a computed key: the CSS Modules guard
// checks every class a component reads exists, which needs a literal name.
const STATUS_CLASS: Record<PlanStatus, string> = {
  draft: styles.draft,
  planned: styles.planned,
  active: styles.active,
  cooked: styles.cooked,
  finished: styles.finished,
};

const STATE_CLASS: Record<MealState, string> = {
  draft: styles.draft,
  planned: styles.planned,
  cooked: styles.cooked,
  notCooked: styles.notCooked,
};

/** The legend's words, in the board's order, and a chip's status in its name. */
const STATE_WORD: Record<MealState, TranslationKey> = {
  cooked: "calendar.mealCooked",
  planned: "calendar.mealPlanned",
  draft: "calendar.mealDraft",
  notCooked: "calendar.mealNotCooked",
};
const LEGEND = Object.keys(STATE_WORD) as MealState[];

/** Leftovers were cooked with their source meal, so theirs is eaten or not. */
function stateWord(state: MealState, m: CalendarMeal): TranslationKey {
  if (m.is_leftover && state === "cooked") return "meal.eaten";
  if (m.is_leftover && state === "notCooked") return "meal.notEaten";
  return STATE_WORD[state];
}

interface PlanCalendarProps {
  onOpenPlan: OnOpenPlan;
}

/** One plan's day, as the grid cell and the phone's day card place it. */
interface PlanDayCell {
  plan_id: number;
  status: PlanStatus;
  day_index: number; // 1-based, as the API sends it
  // Objects, not names: a chip needs the meal's type, status and leftover
  // provenance. Kept in lockstep with CalendarDay.meals.
  meals: CalendarMeal[];
}

/** The calendar section of Plans: a chip per meal in a month grid on a
 *  desktop, a card per day on a phone, and on both the month's scheduled
 *  plans, where one opens or moves its start. A chip or a row opens its plan
 *  on that meal's day. */
export function PlanCalendar({ onOpenPlan }: PlanCalendarProps) {
  const { t, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const weekdays = weekdayLabels(locale);
  const { userId } = useAuth();
  const isMobile = useIsMobile();
  const headingId = useId();
  const [monthCursor, setMonthCursor] = useState<string>(() => startOfMonthISO(todayISO()));
  // A plan the list does not hold (yet): the only failure the shared open
  // cannot see, since it starts from a summary.
  const [notListed, setNotListed] = useState(false);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  // Bumped on a failed reschedule so the (uncontrolled) date inputs remount on
  // the server value — otherwise a failed input keeps showing the unsaved date.
  const [inputNonce, setInputNonce] = useState(0);

  const weeks = monthMatrix(monthCursor, firstDayOfWeek(locale));
  const from = weeks[0][0];
  const to = weeks[5][6];

  const { data: calendar, isLoading, isError, refetch } = usePlanCalendar(userId, from, to);
  // Shares the ['planList'] cache with PlanCatalog: the summary a click needs to
  // open a plan comes from here. Every calendar plan is listed too: the list
  // holds the household's confirmed plans and the drafts you hold, as this does.
  const { data: planList } = usePlanList(userId);
  const rescheduleMutation = useReschedulePlan();

  const plans = calendar?.plans ?? [];

  // date → each plan's day on it, built from every plan's per-day cells.
  const byDate = new Map<string, PlanDayCell[]>();
  for (const p of plans) {
    for (const day of p.days) {
      const arr = byDate.get(day.date) ?? [];
      arr.push({ plan_id: p.plan_id, status: p.status, day_index: day.day_index, meals: day.meals });
      byDate.set(day.date, arr);
    }
  }

  // The same open as the plan list and the sidebar, which now sit beside the
  // calendar: the newest click from any of them wins, an older fetch that
  // lands later is dropped.
  const { open, openingId, error } = useOpenPlan(onOpenPlan);
  const handleOpen = (planId: number, at?: PlanSpot) => {
    const summary = planList?.find((s) => s.id === planId);
    setNotListed(!summary);
    if (summary) void open(summary, at);
  };
  const openError = notListed ? t("plans.openFailed") : error;

  const today = todayISO();
  const dayLabel = (iso: string) => dayTitleLabel(iso, 0, locale) ?? iso;

  /** The status tag of a scheduled plan. "Planned" and "active" stop being true
   *  after its last day; "cooked" does not. The server sends every day of a
   *  plan, those outside the grid too. */
  const planTag = (p: CalendarPlanEntry) =>
    p.status !== "cooked" && isPast({ ...p, days: p.days.length }, today)
      ? { word: lowerFirst(t("plans.ended")), look: styles.notCooked }
      : { word: t(`planStatus.${p.status}` as const), look: STATUS_CLASS[p.status] };

  /** What a meal is called in full: its name, and where a leftover came from. */
  const fullName = (m: CalendarMeal) =>
    m.is_leftover
      ? `${m.name} (${lowerFirst(calendarLeftoverTitle(m.source_date, m.source_name, (iso) => formatISODate(iso, locale), t))})`
      : m.name;

  /** Everything a chip or a row shows, for one meal of a plan's day. */
  const describe = (date: string, cell: PlanDayCell, m: CalendarMeal) => {
    const state = mealState(cell.status, m.cooked);
    const type = mealTypeLabel(m.meal_type);
    return {
      state,
      type,
      title: fullName(m),
      // The chip says its status in colour and dashes, the row in a word that a
      // plain planned meal leaves out: the name says all of it, every time.
      label: t("calendar.mealLabel", {
        date: dayLabel(date),
        type: lowerFirst(type),
        status: lowerFirst(t(stateWord(state, m))),
        name: fullName(m),
      }),
      open: () => handleOpen(cell.plan_id, { planId: cell.plan_id, day: cell.day_index - 1, meal: m.meal_index - 1 }),
    };
  };

  /** A phone row's status word. A plain planned meal has none (board
   *  P-Calendar), so the exceptions stand out. */
  const rowWord = (state: MealState, m: CalendarMeal): string | null => {
    if (state === "draft") return t("calendar.mealDraftShort");
    if (state !== "planned") return t(stateWord(state, m));
    return m.is_leftover ? t("calendar.fromLeftovers") : null;
  };

  // A phone lists the month's days that have meals, in date order.
  const monthDays = [...byDate.keys()].filter((d) => isSameMonthISO(d, monthCursor)).sort();

  return (
    <section
      className={`${styles.calendar}${isMobile ? ` ${styles.phone}` : ""}`}
      aria-labelledby={headingId}
    >
      <div className={styles.head}>
        <h2 id={headingId} className={styles.month} aria-live="polite">
          {monthLabelOf(monthCursor, locale)}
        </h2>
        <div className={styles.monthNav}>
          <button
            type="button"
            className={ui.iconButton}
            aria-label={t("calendar.previousMonth")}
            onClick={() => setMonthCursor(addMonthsISO(monthCursor, -1))}
          >
            ‹
          </button>
          <button
            type="button"
            className={`${ui.secondary} ${styles.todayButton}`}
            onClick={() => setMonthCursor(startOfMonthISO(today))}
          >
            {t("calendar.today")}
          </button>
          <button
            type="button"
            className={ui.iconButton}
            aria-label={t("calendar.nextMonth")}
            onClick={() => setMonthCursor(addMonthsISO(monthCursor, 1))}
          >
            ›
          </button>
        </div>
      </div>

      {isMobile ? (
        /* Phone (P-Calendar): a card per day with meals, a row per meal. Seven
           columns do not fit 375px. */
        <ol className={styles.dayCards}>
          {monthDays.map((date) => (
            <li
              key={date}
              className={`${styles.dayCard}${date === today ? ` ${styles.todayCard}` : ""}`}
              aria-current={date === today ? "date" : undefined}
            >
              <h3 className={styles.dayHead}>
                <span className={styles.dayName}>{dayLabel(date)}</span>
                {date === today && <span className={styles.todayTag}>{t("calendar.today")}</span>}
              </h3>
              <ul className={styles.rows}>
                {(byDate.get(date) ?? []).flatMap((cell) =>
                  cell.meals.length > 0
                    ? cell.meals.map((m) => {
                        const meal = describe(date, cell, m);
                        const word = rowWord(meal.state, m);
                        return (
                          <li key={`${cell.plan_id}-${m.meal_index}`}>
                            <button
                              type="button"
                              className={`${styles.row} ${ui.focusInside}`}
                              onClick={meal.open}
                              disabled={openingId === cell.plan_id}
                              aria-label={meal.label}
                            >
                              <span className={styles.rowType}>{meal.type}</span>
                              <span className={`${styles.rowName}${meal.state === "cooked" ? ` ${styles.rowDone}` : ""}`}>
                                {m.is_leftover && <span aria-hidden="true">↻ </span>}
                                {m.name}
                              </span>
                              {word && <span className={`${styles.rowWord} ${STATE_CLASS[meal.state]}`}>{word}</span>}
                            </button>
                          </li>
                        );
                      })
                    : [
                        <li key={`${cell.plan_id}-plan`}>
                          <button
                            type="button"
                            className={`${styles.row} ${ui.focusInside}`}
                            onClick={() => handleOpen(cell.plan_id)}
                            disabled={openingId === cell.plan_id}
                          >
                            <span className={styles.rowName}>{t("calendar.plan")}</span>
                          </button>
                        </li>,
                      ],
                )}
              </ul>
            </li>
          ))}
        </ol>
      ) : (
        /* Desktop (D-Calendar): the month grid, a chip per meal. */
        <>
          <ul className={styles.legend} aria-label={t("calendar.legend")}>
            {LEGEND.map((state) => (
              <li key={state}>
                <span className={`${styles.swatch} ${STATE_CLASS[state]}`} aria-hidden />
                {t(STATE_WORD[state])}
              </li>
            ))}
            <li>
              <span className={styles.glyph} aria-hidden>
                ↻
              </span>
              {t("calendar.fromLeftovers")}
            </li>
          </ul>
          <div className={styles.weekdays} aria-hidden>
            {weekdays.map((w) => (
              <span key={w} className={`${ui.eyebrow} ${styles.weekday}`}>
                {w}
              </span>
            ))}
          </div>
          <div className={styles.grid}>
            {weeks.flat().map((date) => {
              const inMonth = isSameMonthISO(date, monthCursor);
              const cellClass = [
                styles.cell,
                inMonth ? "" : styles.outside,
                date === today ? styles.today : "",
              ].filter(Boolean).join(" ");
              return (
                <div key={date} className={cellClass}>
                  <span className={styles.date}>{dayOfMonth(date)}</span>
                  {(byDate.get(date) ?? []).flatMap((cell) =>
                    cell.meals.length > 0
                      ? cell.meals.map((m) => {
                          const meal = describe(date, cell, m);
                          return (
                            <button
                              key={`${cell.plan_id}-${m.meal_index}`}
                              type="button"
                              className={`${styles.chip} ${STATE_CLASS[meal.state]}`}
                              onClick={meal.open}
                              disabled={openingId === cell.plan_id}
                              title={meal.title}
                              aria-label={meal.label}
                            >
                              {/* The glyphs sit in the name, not beside it: the
                                  second line then has the chip's whole width. */}
                              <span className={styles.chipName}>
                                {meal.state === "cooked" && (
                                  <span className={styles.glyph} aria-hidden>
                                    ✓
                                  </span>
                                )}
                                {m.is_leftover && (
                                  <span className={styles.glyph} aria-hidden>
                                    ↻
                                  </span>
                                )}
                                {m.name}
                              </span>
                            </button>
                          );
                        })
                      : [
                          // A day the plan holds no meals for (an unreadable
                          // draft): the plan itself, so it still opens.
                          <button
                            key={`${cell.plan_id}-plan`}
                            type="button"
                            className={`${styles.chip} ${STATE_CLASS[mealState(cell.status, false)]}`}
                            onClick={() => handleOpen(cell.plan_id)}
                            disabled={openingId === cell.plan_id}
                          >
                            <span className={styles.chipName}>{t("calendar.plan")}</span>
                          </button>,
                        ],
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* The scheduled plans: open one, or move or clear its start date. The
          loading line and the errors come after the grid and the cards, so
          neither pushes down what the user is about to click. */}
      <div className={styles.plans}>
        <h3 className={ui.eyebrow}>{t("calendar.scheduled")}</h3>
        {isLoading && <p className={styles.muted}>{t("calendar.loading")}</p>}
        {isError && !calendar && (
          <div role="alert" className={ui.alert}>
            {t("plans.loadFailed")}{" "}
            <button type="button" onClick={() => void refetch()} className={ui.alertButton}>
              {t("plans.retry")}
            </button>
          </div>
        )}
        {calendar && plans.length === 0 && (
          <p className={styles.muted}>
            {/* monthLabelIN, not monthLabelOf: this one sits inside a sentence, and
                Czech needs the locative there ("V srpnu 2026", not "V srpen
                2026"). The heading above keeps the standalone form. */}
            {t("calendar.emptyMonth", { month: monthLabelIn(monthCursor, locale) })}
          </p>
        )}
        {plans.map((p) => (
          <div key={p.plan_id} className={styles.plan}>
            <span className={`${styles.status} ${planTag(p).look}`}>{planTag(p).word}</span>
            <label className={styles.start}>
              {t("calendar.start")}
              {/* Uncontrolled + keyed on the server value: picking a new
                  date fires reschedule; when the refetch lands, the key
                  flips and the input remounts on the new date — no
                  snap-back flicker. */}
              <input
                key={`${p.start_date}-${inputNonce}`}
                type="date"
                className={styles.startInput}
                aria-label={t("calendar.reschedulePlan", { id: p.plan_id })}
                defaultValue={p.start_date}
                onChange={(e) =>
                  rescheduleMutation.mutate(
                    { planId: p.plan_id, startDate: e.target.value || null },
                    {
                      onSuccess: () => setRescheduleError(null),
                      onError: () => {
                        setRescheduleError(t("calendar.rescheduleFailed"));
                        // Remount the inputs so the failed one snaps back
                        // to the server date instead of an unsaved value.
                        setInputNonce((n) => n + 1);
                      },
                    },
                  )
                }
              />
            </label>
            <button
              type="button"
              className={styles.open}
              onClick={() => handleOpen(p.plan_id)}
              disabled={openingId === p.plan_id}
            >
              {openingId === p.plan_id ? t("calendar.openingPlan") : t("calendar.openPlan")}
            </button>
          </div>
        ))}
        {openError && (
          <p role="alert" className={`${ui.alert} ${styles.alert}`}>
            {openError}
          </p>
        )}
        {rescheduleError && (
          <p role="alert" className={`${ui.alert} ${styles.alert}`}>
            {rescheduleError}
          </p>
        )}
      </div>
    </section>
  );
}
