import { useId, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { usePlanList, usePlanCalendar, useReschedulePlan } from "../hooks/useServerState";
import { useOpenPlan } from "../hooks/useOpenPlan";
import {
  todayISO,
  startOfMonthISO,
  addMonthsISO,
  monthLabelOf,
  monthLabelIn,
  monthMatrix,
  isSameMonthISO,
  dayOfMonth,
  parseISODateLocal,
  formatISODate,
  firstDayOfWeek,
  weekdayLabels,
} from "../utils/planDates";
import { calendarLeftoverTitle, lowerFirst } from "../utils/leftovers";
import type { CalendarMeal, MealPlanResponse, MealPlanSummary, PlanStatus } from "../types";
import { useI18n } from "../i18n";
import { localeTags } from "../i18n/localeFormat";
import type { Locale } from "../store/useLocaleStore";
import ui from "../theme/ui.module.css";
import styles from "./PlanCalendar.module.css";

/** "Sat Aug 1" — a short weekday+date label for the plan cards' day rows. */
function shortDayLabel(iso: string, locale: Locale): string {
  return parseISODateLocal(iso).toLocaleDateString(localeTags(locale), {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

const STATUSES: PlanStatus[] = ["draft", "planned", "active", "cooked", "finished"];

// Each class named, never looked up by a computed key: the CSS Modules guard
// checks every class a component reads exists, which needs a literal name.
const STATUS_CLASS: Record<PlanStatus, string> = {
  draft: styles.draft,
  planned: styles.planned,
  active: styles.active,
  cooked: styles.cooked,
  finished: styles.finished,
};

interface PlanCalendarProps {
  onOpenPlan: (plan: MealPlanResponse, summary: MealPlanSummary) => void;
}

interface DayChip {
  plan_id: number;
  status: PlanStatus;
  // Objects, not names: a leftover needs a marker and its provenance. Kept in
  // lockstep with CalendarDay.meals — widening one without the other renders
  // "[object Object]" with no type error at the join site.
  meals: CalendarMeal[];
}

/** The calendar section of Plans: a month grid on a desktop, and on both the
 *  list of that month's scheduled plans, where one opens or moves its start. */
export function PlanCalendar({ onOpenPlan }: PlanCalendarProps) {
  const { t, locale } = useI18n();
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

  const { data: calendar, isLoading } = usePlanCalendar(userId, from, to);
  // Shares the ['planList'] cache with PlanCatalog: the summary a click needs to
  // open a plan comes from here. Every calendar plan is listed too: the list
  // holds the household's confirmed plans and your own drafts, as this does.
  const { data: planList } = usePlanList(userId);
  const rescheduleMutation = useReschedulePlan();

  const plans = calendar?.plans ?? [];

  // date → chips, built from every plan's per-day cells.
  const byDate = new Map<string, DayChip[]>();
  for (const p of plans) {
    for (const day of p.days) {
      const arr = byDate.get(day.date) ?? [];
      arr.push({ plan_id: p.plan_id, status: p.status, meals: day.meals });
      byDate.set(day.date, arr);
    }
  }

  // The same open as the plan list and the sidebar, which now sit beside the
  // calendar: the newest click from any of them wins, an older fetch that
  // lands later is dropped.
  const { open, openingId, error } = useOpenPlan(onOpenPlan);
  const handleOpen = (planId: number) => {
    const summary = planList?.find((s) => s.id === planId);
    setNotListed(!summary);
    if (summary) void open(summary);
  };
  const openError = notListed ? t("plans.openFailed") : error;

  const leftoverTitle = (m: CalendarMeal) =>
    calendarLeftoverTitle(m.source_date, m.source_name, (iso) => formatISODate(iso, locale), t);

  const today = todayISO();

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

      {/* Desktop: the month grid, a chip per plan and day that opens the plan.
          A phone has only the list below: seven columns do not fit 375px. */}
      {!isMobile && (
        <>
          <ul className={styles.legend} aria-label={t("calendar.legend")}>
            {STATUSES.map((status) => (
              <li key={status}>
                <span className={`${styles.swatch} ${STATUS_CLASS[status]}`} aria-hidden />
                {t(`planStatus.${status}` as const)}
              </li>
            ))}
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
              const chips = byDate.get(date) ?? [];
              const cellClass = [
                styles.cell,
                inMonth ? "" : styles.outside,
                date === today ? styles.today : "",
              ].filter(Boolean).join(" ");
              return (
                <div key={date} className={cellClass}>
                  <span className={styles.date}>{dayOfMonth(date)}</span>
                  {chips.map((c, i) => (
                    <button
                      key={`${c.plan_id}-${i}`}
                      type="button"
                      className={`${styles.chip} ${STATUS_CLASS[c.status]}`}
                      onClick={() => handleOpen(c.plan_id)}
                      disabled={openingId === c.plan_id}
                      title={
                        c.meals
                          .map((m) => (m.is_leftover ? `${m.name} (${lowerFirst(leftoverTitle(m))})` : m.name))
                          .join(", ") || t("calendar.planNumbered", { id: c.plan_id })
                      }
                      // A draft's dashed border says "draft" to the eye only.
                      aria-label={
                        c.status === "draft"
                          ? t("calendar.draftChip", {
                              meals: c.meals.map((m) => m.name).join(", ") || t("calendar.plan"),
                            })
                          : undefined
                      }
                    >
                      {c.meals.length > 0 ? (
                        c.meals.map((m, j) => (
                          <span key={j} className={`${styles.meal}${m.is_leftover ? ` ${styles.leftover}` : ""}`}>
                            {m.is_leftover ? `↻ ${m.name}` : m.name}
                          </span>
                        ))
                      ) : (
                        <span>{t("calendar.plan")}</span>
                      )}
                    </button>
                  ))}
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
        {!isMobile && <h3 className={ui.eyebrow}>{t("calendar.scheduled")}</h3>}
        {isLoading && <p className={styles.muted}>{t("calendar.loading")}</p>}
        {!isLoading && plans.length === 0 && (
          <p className={styles.muted}>
            {/* monthLabelIN, not monthLabelOf: this one sits inside a sentence, and
                Czech needs the locative there ("V srpnu 2026", not "V srpen
                2026"). The heading above keeps the standalone form. */}
            {t("calendar.emptyMonth", { month: monthLabelIn(monthCursor, locale) })}
          </p>
        )}
        {plans.map((p) => (
          <div key={p.plan_id} className={styles.plan}>
            <div className={styles.planHead}>
              <span className={`${styles.status} ${STATUS_CLASS[p.status]}`}>
                {t(`planStatus.${p.status}` as const)}
              </span>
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
            {/* Every day's meals, in day-layout order (breakfast → dinner). On a
                phone this list is the whole calendar, so it carries the
                leftover marker too. */}
            <ul className={styles.days}>
              {p.days.map((d) => (
                <li key={d.day_index}>
                  <span className={styles.dayLabel}>{shortDayLabel(d.date, locale)}</span>
                  {d.meals.length
                    ? d.meals.map((m, j) => (
                        <span key={j}>
                          {j > 0 && " · "}
                          <span
                            className={m.is_leftover ? styles.leftover : undefined}
                            title={m.is_leftover ? leftoverTitle(m) : undefined}
                          >
                            {m.is_leftover ? `↻ ${m.name}` : m.name}
                          </span>
                        </span>
                      ))
                    : "—"}
                </li>
              ))}
            </ul>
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
