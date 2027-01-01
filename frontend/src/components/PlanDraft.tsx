import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { useI18n, useMealTypeLabel } from "../i18n";
import { useIsMobile } from "../hooks/useIsMobile";
import { cameFrom, navigate, useView } from "../navigation/view";
import { dayShortParts, dayTitleLabel } from "../utils/planDates";
import { formatDuration } from "../utils/duration";
import { InfoHint } from "./InfoHint";
import type { MealPlanResponse, PlannedMeal } from "../types";
import type { PlanSpot } from "../hooks/useOpenPlan";
import ui from "../theme/ui.module.css";
import styles from "./PlanDraft.module.css";

interface PlanDraftProps {
  plan: MealPlanResponse;
  /** The form's start date: a draft's days follow it until it is confirmed. */
  startDate: string | null;
  /** What a regenerate keeps ("day-meal"), leftovers of a locked meal included. */
  locked: ReadonlySet<string>;
  onToggleLock: (day: number, meal: number) => void;
  onRegenerate: () => void;
  regenerating: boolean;
  onConfirm: () => void;
  confirming: boolean;
  /** The meal open in the recipe editor ("day-meal"), if any. */
  editing: string | null;
  /** A meal a calendar chip opened: a phone unfolds its day. Only for this
   *  draft. */
  spot?: PlanSpot | null;
  /** The recipe of one meal (MealCard). */
  renderMeal: (day: number, meal: number) => ReactNode;
  /** Under a day's name, e.g. the day's nutrition total. */
  dayExtra?: (day: number) => ReactNode;
  /** The review's heading, which takes the focus when a draft just made
   *  replaces the form (useWaitScreen). */
  titleRef?: Ref<HTMLHeadingElement>;
  /** Opens the draft's shopping list (B9). Left out where the right panel
   *  shows it beside the review. */
  onShopping?: () => void;
}

// The bag of board P-Result-Draft's "Nákup" button.
function BagIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9h16l-1.6 9.2a2 2 0 0 1-2 1.8H7.6a2 2 0 0 1-2-1.8zM8.5 9l3.5-5 3.5 5" />
    </svg>
  );
}

function LockIcon({ open }: { open: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5" y="10.5" width="14" height="10" rx="1.5" />
      <path d={open ? "M8 10.5V8a4 4 0 0 1 7.6-1.8" : "M8 10.5V8a4 4 0 0 1 8 0v2.5"} />
    </svg>
  );
}

/**
 * The draft review (boards P-Result-Draft, D-Draft): a phone lists the days
 * and opens one at a time, a desktop lays the days out against their meals.
 * A meal opens its recipe as a screen of its own (`/app/recipe`), where it can
 * be edited, so Back returns to the review.
 */
export function PlanDraft({
  plan, startDate, locked, onToggleLock, onRegenerate, regenerating, onConfirm, confirming, editing, spot = null, renderMeal, dayExtra, titleRef, onShopping,
}: PlanDraftProps) {
  const { t, tn, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const isMobile = useIsMobile();
  const onRecipe = useView() === "recipe";
  const baseId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const spotDay = spot !== null && spot.planId === plan.plan_id && plan.days[spot.day] ? spot.day : null;
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set([spotDay ?? 0]));
  // A chip opened the draft this already shows: unfold its day too.
  const [seenSpot, setSeenSpot] = useState(spot);
  if (spot !== seenSpot) {
    setSeenSpot(spot);
    if (spotDay !== null) setExpanded((prev) => new Set(prev).add(spotDay));
  }
  const reviewRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const wasOnRecipe = useRef(false);
  // A forward step back into /app/recipe with nothing chosen shows the first meal.
  const firstDay = Math.max(0, plan.days.findIndex((d) => d.meals.length > 0));
  const shownKey = selected ?? `${firstDay}-0`;
  const shown = onRecipe ? shownKey : null;

  // The meal button that opened the recipe is hidden with the review, so the
  // focus moves to the recipe's Back. Coming back, it returns to that meal,
  // but only when it was lost with the recipe (Back, the system Back): a
  // sidebar link the user chose keeps it.
  useEffect(() => {
    if (onRecipe) {
      if (!wasOnRecipe.current) backRef.current?.focus();
      wasOnRecipe.current = true;
    } else if (wasOnRecipe.current) {
      wasOnRecipe.current = false;
      const active = document.activeElement;
      if (active === null || active === document.body) {
        reviewRef.current?.querySelector<HTMLElement>(`[data-meal="${shownKey}"]`)?.focus();
      }
    }
  }, [onRecipe, shownKey]);

  const openRecipe = (key: string) => {
    // Confirm swaps the draft for Today: a recipe opened meanwhile would land
    // on a different meal of the confirmed plan.
    if (confirming) return;
    setSelected(key);
    navigate("recipe");
  };
  // As on Today: Back steps back to the screen that opened the recipe, and an
  // entry the app did not push is replaced with the day.
  const closeRecipe = () => {
    if (cameFrom() !== null) window.history.back();
    else navigate("today", { replace: true });
  };
  const toggleDay = (day: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(day)) next.delete(day);
      else next.add(day);
      return next;
    });

  const dayName = (d: number) => dayTitleLabel(startDate, d, locale) ?? t("planner.day", { n: d + 1 });
  const dayShort = (d: number) => {
    const parts = dayShortParts(startDate, d, locale);
    return parts ? `${parts.weekday} ${parts.date}` : t("planner.day", { n: d + 1 });
  };
  const typeOf = (m: PlannedMeal) => mealTypeLabel(m.meal_type, m.meal_type_label);
  // "Only from what you have · 25 min": which dishes wait for no shopping.
  const facts = (m: PlannedMeal) => [
    m.from_home ? t("meal.fromHome") : m.home_asked && t("meal.homeShort"),
    m.from_cookbook && t("meal.fromCookbook"),
    m.total_time_minutes != null && formatDuration(m.total_time_minutes),
  ].filter(Boolean).join(" · ");
  // Where a leftover comes from, e.g. "Thu Dec 10 · Lunch".
  const sourceOf = (m: PlannedMeal) => {
    const ref = m.leftover_of;
    const source = ref ? plan.days[ref.day_index]?.meals[ref.meal_index] : undefined;
    return ref && source ? `${dayShort(ref.day_index)} · ${typeOf(source)}` : null;
  };

  const first = plan.days[0]?.meals ?? [];
  // Columns are meal types when every day has the same ones in the same order
  // (the usual plan), else positions, and each cell names its own type.
  const uniform = plan.days.every(
    (d) => d.meals.length === first.length && d.meals.every((m, i) => m.meal_type === first[i].meal_type),
  );
  const columns = plan.days.reduce((n, d) => Math.max(n, d.meals.length), 0);
  const template = { gridTemplateColumns: columns > 0 ? `72px repeat(${columns}, minmax(0, 1fr))` : "72px" };
  // Each meal column keeps room for a readable name beside its lock; past
  // that the grid scrolls sideways rather than squeezing.
  const gridWidth = { minWidth: Math.max(640, 72 + columns * 186) };
  const mealCount = plan.days.reduce((sum, d) => sum + d.meals.length, 0);
  const madeFor = [
    ...(plan.diet_types ?? []).map((d) => t(`diet.${d}` as const)),
    ...(plan.allergens ?? []).map((a) => t(`allergen.${a}` as const)),
    ...(plan.allergens?.length && plan.traces?.length ? [t("diet.tracesToo")] : []),
  ];

  const lockButton = (d: number, mi: number, m: PlannedMeal) => {
    const on = locked.has(`${d}-${mi}`);
    return (
      <button
        type="button"
        aria-pressed={on}
        // The name too: a day can hold two meals of one type.
        aria-label={t("draft.lock", { meal: `${m.name} (${typeOf(m)}, ${dayShort(d)})` })}
        data-used="lock"
        onClick={() => onToggleLock(d, mi)}
        className={`${ui.iconButton} ${styles.lock}`}
      >
        <LockIcon open={!on} />
      </button>
    );
  };

  // The meal as a button that opens its recipe. A phone row names its type
  // and time on top; a desktop cell has the type in its column.
  const mealButton = (d: number, mi: number, m: PlannedMeal) => {
    const key = `${d}-${mi}`;
    const leftover = m.leftover_of != null;
    const top = [
      (isMobile || !uniform) && typeOf(m),
      leftover ? t("meal.leftovers") : isMobile && facts(m),
    ].filter(Boolean).join(" · ");
    const meta = leftover ? sourceOf(m) : isMobile ? null : facts(m);
    return (
      <button type="button" data-meal={key} onClick={() => openRecipe(key)} className={styles.open}>
        {top && <span className={leftover ? `${ui.eyebrow} ${styles.leftover}` : ui.eyebrow}>{top}</span>}
        <span className={styles.name}>{m.name}</span>
        {meta && <span className={styles.meta}>{meta}</span>}
        {/* A leftover has no lock to say so, and the server keeps it with
            the meal it comes from. */}
        {leftover && locked.has(key) && <span className={`${ui.tag} ${styles.wrapTag}`}>{t("meal.lockedWithSource")}</span>}
        {editing === key && <span className={`${ui.tag} ${styles.wrapTag}`}>{t("draft.editing")}</span>}
      </button>
    );
  };

  const lockStatus = (
    <>
      <p role="status" className={styles.lockStatus}>
        {locked.size > 0
          ? `${tn("planner.frozenCount", locked.size)} ${t("planner.unfrozenRegenerated")}`
          : t("draft.nothingLocked")}
      </p>
      <InfoHint text={t("planner.regenerateHint")} label={t("planner.regenerateHintLabel")} />
      {/* Always there, so the first lock does not push the days down. */}
      <button
        type="button"
        data-used="draft_again"
        onClick={onRegenerate}
        // Nothing to keep yet; and a regenerate swaps the meals under an open editor.
        disabled={locked.size === 0 || regenerating || editing != null}
        className={ui.secondary}
      >
        {regenerating ? t("planner.regenerating") : t("planner.regenerate")}
      </button>
    </>
  );

  const confirm = (
    <div className={isMobile ? `${styles.confirm} ${styles.confirmWide}` : styles.confirm}>
      <button
        type="button"
        data-used="confirm_plan"
        onClick={onConfirm}
        // Confirm swaps the draft for Today, which remounts every card.
        disabled={confirming || editing != null}
        className={isMobile ? `${ui.primary} ${ui.tall} ${styles.confirmWide}` : ui.primary}
      >
        {confirming ? t("planner.confirming") : t("planner.confirm")}
      </button>
      <InfoHint text={t("planner.confirmHint")} label={t("planner.confirmHintLabel")} />
    </div>
  );

  const days = (
    <div className={styles.days}>
      {plan.days.map((dayPlan, d) => {
        const open = expanded.has(d);
        const panel = `${baseId}-day-${d}`;
        return (
          <section key={d}>
            <h3 className={styles.dayHeading}>
              <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => toggleDay(d)} className={styles.dayButton}>
                <span className={styles.dayName}>{dayName(d)}</span>
                <span className={styles.daySummary}>
                  {open ? tn("draft.meals", dayPlan.meals.length) : dayPlan.meals.map((m) => m.name).join(", ")}
                </span>
                <span aria-hidden="true">{open ? "▴" : "▾"}</span>
              </button>
            </h3>
            <div id={panel} hidden={!open}>
              {dayExtra?.(d)}
              <ul className={styles.rows}>
                {dayPlan.meals.map((m, mi) => (
                  <li key={mi} className={styles.row}>
                    {mealButton(d, mi, m)}
                    {m.leftover_of == null && lockButton(d, mi, m)}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        );
      })}
    </div>
  );

  const grid = (
    <div className={styles.gridScroll}>
      <div role="table" aria-label={t("draft.gridLabel")} className={styles.grid} style={gridWidth}>
        <div role="row" className={styles.gridRow} style={template}>
          <span role="columnheader" className={styles.columnHeader}>{t("draft.dayColumn")}</span>
          {Array.from({ length: columns }, (_, i) => (
            <span key={i} role="columnheader" className={styles.columnHeader}>
              {uniform ? typeOf(first[i]) : t("draft.mealN", { n: i + 1 })}
            </span>
          ))}
        </div>
        {plan.days.map((dayPlan, d) => {
          const parts = dayShortParts(startDate, d, locale);
          const extra = dayExtra?.(d);
          return (
            <Fragment key={d}>
            <div role="row" className={styles.gridRow} style={template}>
              <span role="rowheader" className={styles.rowHeader}>
                <span className={styles.weekday}>{parts?.weekday ?? t("planner.day", { n: d + 1 })}</span>
                {parts && <span className={styles.date}>{parts.date}</span>}
              </span>
              {Array.from({ length: columns }, (_, mi) => {
                const m = dayPlan.meals[mi];
                if (!m) return <span key={mi} role="cell" />;
                const leftover = m.leftover_of != null;
                const cell = leftover
                  ? `${styles.cell} ${styles.cellLeftover}`
                  : locked.has(`${d}-${mi}`) ? `${styles.cell} ${styles.cellLocked}` : styles.cell;
                return (
                  <div key={mi} role="cell" className={cell}>
                    {mealButton(d, mi, m)}
                    {!leftover && lockButton(d, mi, m)}
                  </div>
                );
              })}
            </div>
            {/* The day's total runs under its meals: the day column is too
                narrow for it, and a desktop has room for the full line. */}
            {extra != null && (
              <div role="row" className={styles.extraRow}>
                <span role="cell" aria-colspan={columns + 1} className={styles.extra}>
                  {extra}
                </span>
              </div>
            )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );

  const [shownDay, shownMeal] = shown ? shown.split("-").map(Number) : [0, 0];
  // The model can return a day with no meals; never leave the screen blank.
  const nothingShown = shown != null && plan.days[shownDay]?.meals[shownMeal] == null;
  const [editDay, editMeal] = editing ? editing.split("-").map(Number) : [-1, -1];
  const editedName = plan.days[editDay]?.meals[editMeal]?.name;
  const startParts = dayShortParts(startDate, 0, locale);

  return (
    <div>
      <div ref={reviewRef} hidden={onRecipe}>
        <div className={styles.review}>
          <header className={styles.header}>
            <div className={styles.heading}>
              <p className={`${ui.eyebrow} ${styles.context}`}>
                {`${t("draft.toApprove")} · ${tn("draft.days", plan.days.length)} · ${tn("draft.meals", mealCount)}`}
              </p>
              <h2 ref={titleRef} tabIndex={-1} className={styles.title}>
                {startParts ? t("draft.from", { date: startParts.date }) : t("draft.title")}
              </h2>
              {plan.diet_types && plan.allergens && (
                <p className={styles.madeFor}>
                  {madeFor.length > 0 ? t("draft.madeFor", { list: madeFor.join(", ") }) : t("draft.madeForNone")}
                </p>
              )}
            </div>
            {onShopping && (
              <button type="button" onClick={onShopping} className={`${ui.secondary} ${styles.shopping}`}>
                <BagIcon />
                {t("nav.shopping")}
              </button>
            )}
          </header>
          {isMobile ? (
            <>
              <div className={`${styles.lockBar} ${styles.strip}`}>{lockStatus}</div>
              {days}
            </>
          ) : (
            grid
          )}
          <div className={styles.footer}>
            {editing != null && (
              <p className={styles.note}>
                {t("planner.finishEditFirst")}{" "}
                <button type="button" onClick={() => openRecipe(editing)} className={styles.noteLink}>
                  {t("draft.openEditing", { meal: editedName ?? "" })}
                </button>
              </p>
            )}
            <div className={styles.footerRow}>
              {!isMobile && <div className={styles.lockBar}>{lockStatus}</div>}
              {confirm}
            </div>
          </div>
        </div>
      </div>

      <div className={styles.recipe}>
        {shown && (
          <div className={ui.subBar}>
            <button ref={backRef} type="button" onClick={closeRecipe} aria-label={t("draft.back")} className={ui.iconButton}>
              <span aria-hidden="true">‹</span>
            </button>
            <h2 className={ui.subTitle}>{dayName(shownDay)}</h2>
          </div>
        )}
        {nothingShown && <p className={styles.note}>{t("planner.dayEmpty")}</p>}
        {/* Only the shown recipe is mounted, and the one open in the editor,
            which keeps what was typed while the review is back on screen. */}
        {plan.days.map((dayPlan, d) =>
          dayPlan.meals.map((_, mi) => {
            const key = `${d}-${mi}`;
            if (key !== shown && key !== editing) return null;
            return (
              <div key={key} hidden={key !== shown}>
                {renderMeal(d, mi)}
              </div>
            );
          }),
        )}
      </div>
    </div>
  );
}
