import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { useI18n, useMealTypeLabel } from "../i18n";
import { useIsMobile } from "../hooks/useIsMobile";
import { cameFrom, navigate, useView } from "../navigation/view";
import { dayShortParts, dayTitleLabel } from "../utils/planDates";
import { formatDuration } from "../utils/duration";
import { AgainIcon } from "./AgainIcon";
import { InfoHint } from "./InfoHint";
import type { MealPlanResponse, PlannedMeal } from "../types";
import type { PlanSpot } from "../hooks/useOpenPlan";
import type { DishAgainState } from "../hooks/useServerState";
import ui from "../theme/ui.module.css";
import styles from "./PlanDraft.module.css";

interface PlanDraftProps {
  plan: MealPlanResponse;
  /** The form's start date: a draft's days follow it until it is confirmed. */
  startDate: string | null;
  /** How the last tap on a dish's arrow went, by "day-meal", the latest tap last. */
  again: ReadonlyMap<string, DishAgainState>;
  /** Another dish in the place of this one. */
  onAgain: (day: number, meal: number) => void;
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

/**
 * The draft review (boards P-Result-Draft, D-Draft): a phone lists the days
 * and opens one at a time, a desktop lays the days out against their meals.
 * A meal opens its recipe as a screen of its own (`/app/recipe`), where it can
 * be edited, so Back returns to the review.
 */
export function PlanDraft({
  plan, startDate, again, onAgain, onConfirm, confirming, editing, spot = null, renderMeal, dayExtra, titleRef, onShopping,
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

  // A new dish on the recipe screen is read from its top.
  const landed = shown !== null && again.get(shown)?.status === "success" ? again.get(shown)?.submittedAt : undefined;
  useEffect(() => {
    if (landed !== undefined) window.scrollTo(0, 0);
  }, [landed]);

  // Lit up already: the animation would play again each time the list comes back.
  const [lit, setLit] = useState<ReadonlySet<number>>(new Set());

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
  // Each meal column keeps room for a readable name beside its arrow; past
  // that the grid scrolls sideways rather than squeezing.
  const gridWidth = { minWidth: Math.max(640, 72 + columns * 186) };
  const mealCount = plan.days.reduce((sum, d) => sum + d.meals.length, 0);
  const madeFor = [
    ...(plan.diet_types ?? []).map((d) => t(`diet.${d}` as const)),
    ...(plan.allergens ?? []).map((a) => t(`allergen.${a}` as const)),
    ...(plan.allergens?.length && plan.traces?.length ? [t("diet.tracesToo")] : []),
  ];

  const taps = [...again.values()];
  const making = taps.some((tap) => tap.status === "pending");
  // Of a leftover too: it will be of the new dish.
  const isMaking = (d: number, mi: number, m: PlannedMeal) =>
    again.get(m.leftover_of ? `${m.leftover_of.day_index}-${m.leftover_of.meal_index}` : `${d}-${mi}`)?.status === "pending";

  // None on a leftover: it follows the meal it comes from.
  const againButton = (d: number, mi: number, m: PlannedMeal) => {
    const busy = isMaking(d, mi, m);
    // The new dish would come under the open editor.
    const off = busy || confirming || editing === `${d}-${mi}`;
    return (
      <button
        type="button"
        // Not `disabled`: it would lose the focus in the middle of the wait.
        aria-disabled={off}
        // The name too: a day can hold two meals of one type.
        aria-label={t("draft.again", { meal: `${m.name} (${typeOf(m)}, ${dayShort(d)})` })}
        title={t("meal.again")}
        data-used="draft_again"
        onClick={() => { if (!off) onAgain(d, mi); }}
        className={busy ? `${ui.iconButton} ${styles.making}` : ui.iconButton}
      >
        <AgainIcon turning={busy} />
      </button>
    );
  };

  // The meal as a button that opens its recipe. A phone row names its type
  // and time on top; a desktop cell has the type in its column.
  const mealButton = (d: number, mi: number, m: PlannedMeal) => {
    const key = `${d}-${mi}`;
    const leftover = m.leftover_of != null;
    const wait = isMaking(d, mi, m) && !leftover ? t("draft.making") : null;
    const top = [
      (isMobile || !uniform) && typeOf(m),
      leftover ? t("meal.leftovers") : isMobile && (wait ?? facts(m)),
    ].filter(Boolean).join(" · ");
    const meta = leftover ? sourceOf(m) : isMobile ? null : wait ?? facts(m);
    const tap = again.get(key);
    return (
      <button type="button" data-meal={key} onClick={() => openRecipe(key)} className={styles.open}>
        {top && <span className={leftover ? `${ui.eyebrow} ${styles.leftover}` : ui.eyebrow}>{top}</span>}
        {/* By its name, so that a dish that has just landed is a new element and lights up. */}
        <span
          key={m.name}
          className={[
            styles.name, isMaking(d, mi, m) && styles.goes, tap?.status === "success" && !lit.has(tap.submittedAt) && styles.lands,
          ].filter(Boolean).join(" ")}
          onAnimationEnd={() => tap && setLit((seen) => new Set(seen).add(tap.submittedAt))}
        >
          {m.name}
        </span>
        {meta && <span className={styles.meta}>{meta}</span>}
        {editing === key && <span className={`${ui.tag} ${styles.wrapTag}`}>{t("draft.editing")}</span>}
      </button>
    );
  };

  const last = taps.at(-1);
  const now = last && plan.days[last.day]?.meals[last.meal]?.name;
  const saidAgain = making ? t("draft.making") : last?.status === "success" && now ? t("draft.made", { old: last.dish, new: now }) : null;
  const againStatus = <p role="status" className={styles.againStatus}>{saidAgain ?? t("draft.againHint")}</p>;
  // Where they tapped: they may be at the other end of the week.
  const failure = (d: number, mi: number) => {
    const tap = again.get(`${d}-${mi}`);
    return tap?.status === "error" && <p role="alert" {...FEEDBACK_PRIVATE} className={styles.failed}>{tap.error?.message}</p>;
  };

  const confirm = (
    <div className={isMobile ? `${styles.confirm} ${styles.confirmWide}` : styles.confirm}>
      <button
        type="button"
        data-used="confirm_plan"
        onClick={onConfirm}
        // Confirm swaps the draft for Today, which remounts every card.
        disabled={confirming || making || editing != null}
        className={isMobile ? `${ui.primary} ${ui.tall} ${styles.confirmWide}` : ui.primary}
      >
        {confirming ? t("planner.confirming") : making ? t("draft.making") : t("planner.confirm")}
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
                    {m.leftover_of == null && againButton(d, mi, m)}
                    {failure(d, mi)}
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
                return (
                  <div key={mi} role="cell" className={leftover ? `${styles.cell} ${styles.cellLeftover}` : styles.cell}>
                    {mealButton(d, mi, m)}
                    {!leftover && againButton(d, mi, m)}
                    {failure(d, mi)}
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
              {againStatus}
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
              {!isMobile && againStatus}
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
        {/* The line in the review is out of sight here, and so not read out. */}
        {shown && <p role="status" className={ui.srOnly}>{saidAgain}</p>}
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
