import { useId, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  PlanActionRefusedError,
  usePlanList,
  useDeletePlan,
  useReschedulePlan,
  useRepeatPlan,
} from "../hooks/useServerState";
import { fetchPlan } from "../api";
import { ConfirmDialog } from "./ConfirmDialog";
import { EaterPicker } from "./EaterPicker";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { useEaterChoice } from "../hooks/useEaterChoice";
import { Menu } from "./Menu";
import type { MealPlanResponse, MealPlanSummary } from "../types";
import { useI18n } from "../i18n";
import { localeTags } from "../i18n/localeFormat";
import { dayShortParts } from "../utils/planDates";
import ui from "../theme/ui.module.css";
import styles from "./PlanCatalog.module.css";

// Literal keys, so the check that every key is used can see them.
const GROUP_TITLE = { inProgress: "plans.inProgress", finished: "plans.finished" } as const;

/**
 * The start date, picked in the menu and applied by its own button. Applied
 * on every change, a typed year went out digit by digit (0002-12-03), which
 * the server refused and the reset wiped mid-typing. Emptied, the button
 * takes the date off the plan, as clearing the field always did.
 */
function StartDateField({ saved, onMove }: { saved: string; onMove: (startDate: string | null) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState(saved);
  // A half-typed date also reads "" (validity.badInput). That is not "no
  // date", so the button waits instead of offering to remove the date.
  const [halfTyped, setHalfTyped] = useState(false);
  return (
    <>
      {/* A date input is already YYYY-MM-DD: no UTC-shifting `new Date(str)`. */}
      <label className={styles.dateRow}>
        {t("planner.startDate")}
        <input
          type="date"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setHalfTyped(e.target.validity.badInput);
          }}
        />
      </label>
      <button
        type="button"
        onClick={() => onMove(value || null)}
        disabled={halfTyped || value === saved}
        className={ui.menuItem}
      >
        {value === "" && saved !== "" && !halfTyped ? t("plans.clearDate") : t("plans.move")}
      </button>
    </>
  );
}

interface PlanCatalogProps {
  onOpenPlan: (plan: MealPlanResponse, summary: MealPlanSummary) => void;
}

export function PlanCatalog({ onOpenPlan }: PlanCatalogProps) {
  const { t, tn, locale } = useI18n();
  const { userId, healthConsent } = useAuth();
  const isMobile = useIsMobile();
  const baseId = useId();
  const { data: plans, isLoading, isError, refetch } = usePlanList(userId);
  const deleteMutation = useDeletePlan();
  const rescheduleMutation = useReschedulePlan();
  const repeatMutation = useRepeatPlan();
  // Shared households: who a repeated plan is copied for (EaterPicker).
  const eaterChoice = useEaterChoice();
  // Your own saved data needs your consent while you are eating, as in the
  // planner; the server refuses the repeat without it.
  const repeatNeedsConsent = eaterChoice.youNeedConsent && !healthConsent;
  const [loadingPlanId, setLoadingPlanId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  // Bumped on a failed reschedule to remount the (uncontrolled) date inputs
  // back onto the server value.
  const [rescheduleNonce, setRescheduleNonce] = useState(0);
  const [repeatingPlanId, setRepeatingPlanId] = useState<number | null>(null);
  const [repeatError, setRepeatError] = useState<string | null>(null);

  if (!userId) return null;

  const handleOpen = async (summary: MealPlanSummary) => {
    setLoadingPlanId(summary.id);
    setOpenError(null);
    try {
      const data: MealPlanResponse = await fetchPlan(summary.id);
      onOpenPlan(data, summary);
    } catch (err) {
      console.error("Failed to load plan:", err);
      setOpenError(t("plans.openFailed"));
    } finally {
      setLoadingPlanId(null);
    }
  };

  // Repeat copies the plan's meals onto a new date and hands the copy to the
  // PLANNER, not back to this list. That is not a shortcut — the copy is
  // created unconfirmed, and this catalog is confirmed-only, so leaving the
  // user here would look like the button did nothing. The planner is where an
  // unconfirmed plan already lives: it is exactly where a freshly generated one
  // lands, and confirming it there is the same gesture.
  const handleRepeat = async (summary: MealPlanSummary, startDate: string | null) => {
    setRepeatingPlanId(summary.id);
    setRepeatError(null);
    try {
      const copy = await repeatMutation.mutateAsync({
        planId: summary.id,
        startDate,
        eaters: eaterChoice.eaters,
      });
      // Every field is DERIVED from the copy or the source, not invented: the
      // shape/size fields are copied server-side, the copy is by construction
      // uncooked and unfinished, and total_meals is what the plan will hold
      // once confirmed. The one guess-free unknown is created_at, which is now.
      onOpenPlan(copy, {
        id: copy.plan_id ?? summary.id,
        created_at: new Date().toISOString(),
        days: summary.days,
        meals_per_day: summary.meals_per_day,
        people_count: summary.people_count,
        start_date: copy.start_date ?? null,
        status: "planned",
        total_meals: summary.days * summary.meals_per_day,
        cooked_meals: 0,
        finished_at: null,
      });
    } catch (err) {
      console.error("Failed to repeat plan:", err);
      // "Try again" cannot fix a refusal; its own message says what will.
      setRepeatError(err instanceof PlanActionRefusedError ? err.message : t("plans.repeatFailed"));
    } finally {
      setRepeatingPlanId(null);
    }
  };

  const handleDelete = (planId: number) => {
    deleteMutation.mutate(planId, {
      onSuccess: () => setConfirmDeleteId(null),
    });
  };

  const cancelDelete = () => {
    if (deleteMutation.isPending) return;
    setConfirmDeleteId(null);
    // Clear any prior error so a future open doesn't render stale state.
    deleteMutation.reset();
  };

  const planPendingDelete = plans?.find((p) => p.id === confirmDeleteId) ?? null;
  const deleteError =
    deleteMutation.isError && deleteMutation.variables === confirmDeleteId
      ? deleteMutation.error instanceof Error
        ? deleteMutation.error.message
        : t("plans.deleteFailed")
      : null;

  // A fifth copy of the same `undefined`-locale bug, found by review after I
  // claimed planDates held the last one. Unlike the admin ones this renders a
  // plan's created-at date beside Czech copy in My Plans, on a screen every
  // regular user sees.
  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr);
    return d.toLocaleDateString(localeTags(locale), {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  // A plan's name is its first day ("From Dec 3"), or the day it was made
  // when it has no date yet. Finished plans are history and carry the year,
  // or two Decembers would read the same.
  const cardTitle = (plan: MealPlanSummary) => {
    const first = dayShortParts(plan.start_date, 0, locale, plan.status === "finished");
    return first ? t("plans.cardFrom", { date: first.date }) : t("plans.cardMade", { date: formatDate(plan.created_at) });
  };
  const cardRange = (plan: MealPlanSummary) => {
    const first = dayShortParts(plan.start_date, 0, locale);
    const last = dayShortParts(plan.start_date, plan.days - 1, locale);
    return first && last ? t("plans.range", { from: first.date, to: last.date }) : null;
  };
  const cardMeta = (plan: MealPlanSummary) =>
    [cardRange(plan), tn("plans.days", plan.days), tn("plans.meals", plan.total_meals), tn("plans.people", plan.people_count)]
      .filter(Boolean)
      .join(" · ");

  // The delete dialog names the plan the way its card does: by its dates, or
  // by the day it was made when it has none.
  const deleteBody = (plan: MealPlanSummary) => {
    const size = `${tn("plans.days", plan.days)}, ${tn("plans.meals", plan.total_meals)}`;
    const range = cardRange(plan);
    return range
      ? t("plans.deleteBody", { range, size })
      : t("plans.deleteBodyUndated", { date: formatDate(plan.created_at), size });
  };

  const reschedule = (planId: number, startDate: string | null) => {
    // A new move answers the last failure; its own outcome comes next.
    setRescheduleError(null);
    rescheduleMutation.mutate(
      { planId, startDate },
      {
        onSuccess: () => setRescheduleError(null),
        onError: () => {
          setRescheduleError(t("plans.dateFailed"));
          setRescheduleNonce((n) => n + 1);
        },
      },
    );
  };

  const card = (plan: MealPlanSummary) => {
    const title = cardTitle(plan);
    const inProgress = plan.status !== "finished";
    const opening = loadingPlanId === plan.id;
    const repeating = repeatingPlanId === plan.id;
    return (
      <li key={plan.id} className={inProgress ? `${styles.card} ${styles.current}` : styles.card}>
        {/* Not `disabled` while opening: that would drop the focus to <body>. */}
        <button
          type="button"
          onClick={() => loadingPlanId === null && handleOpen(plan)}
          aria-busy={opening || repeating}
          className={styles.open}
        >
          <span className={styles.title}>{title}</span>
          <span className={styles.meta}>{cardMeta(plan)}</span>
          {/* The card says what is under way: the menu that started a copy
              has closed by then. */}
          <span className={styles.status}>
            {opening
              ? t("plans.opening")
              : repeating
                ? t("plans.repeating")
                : t("plans.cooked", { cooked: plan.cooked_meals, total: plan.total_meals })}
          </span>
        </button>
        <div className={styles.menu}>
          <Menu label={t("plans.menu", { title })}>
            {/* Repeat copies this plan's meals onto its own start date (the
                field below), or unscheduled when it has none; the planner is
                where the copy is dated and confirmed. */}
            <button
              type="button"
              onClick={() => handleRepeat(plan, plan.start_date ?? null)}
              disabled={repeating || repeatNeedsConsent}
              className={ui.menuItem}
            >
              {t("plans.repeat")}
            </button>
            {/* Keyed on the server date and the nonce: a move that lands, or
                one that fails, starts the field again from the server value. */}
            <StartDateField
              key={`${plan.start_date}-${rescheduleNonce}`}
              saved={plan.start_date ?? ""}
              onMove={(startDate) => reschedule(plan.id, startDate)}
            />
            <button type="button" onClick={() => setConfirmDeleteId(plan.id)} className={`${ui.menuItem} ${styles.danger}`}>
              {t("plans.delete")}
            </button>
          </Menu>
        </div>
      </li>
    );
  };

  const group = (key: keyof typeof GROUP_TITLE, list: MealPlanSummary[]) =>
    list.length > 0 && (
      <section aria-labelledby={`${baseId}-${key}`} className={styles.group}>
        <h3 id={`${baseId}-${key}`} className={ui.eyebrow}>
          {t(GROUP_TITLE[key])}
        </h3>
        <ul className={styles.list}>{list.map(card)}</ul>
      </section>
    );

  return (
    <section aria-labelledby={`${baseId}-title`} className={styles.catalog}>
      {/* On a phone the section switch above already names the screen. */}
      <h2 id={`${baseId}-title`} className={isMobile ? ui.srOnly : styles.heading}>
        {t("plans.title")}
      </h2>
      {isLoading && <p className={styles.muted}>{t("plans.loading")}</p>}
      {/* Without it a failed load is an empty screen, wholly so on a phone,
          where the heading is for screen readers only. */}
      {isError && (
        <div role="alert" className={ui.alert}>
          {t("plans.loadFailed")}{" "}
          <button type="button" onClick={() => void refetch()} className={styles.retry}>
            {t("plans.retry")}
          </button>
        </div>
      )}
      {openError && <p role="alert" className={ui.alert}>{openError}</p>}
      {rescheduleError && <p role="alert" className={ui.alert}>{rescheduleError}</p>}
      {repeatError && <p role="alert" className={ui.alert}>{repeatError}</p>}
      {plans && plans.length === 0 && <p className={styles.muted}>{t("plans.empty")}</p>}

      {plans && plans.length > 0 && (
        <div>
          <EaterPicker choice={eaterChoice} purpose="repeat" />
          <HealthConsentCheckbox active={eaterChoice.youNeedConsent} id="health-consent-repeat" />
        </div>
      )}

      {group("inProgress", plans?.filter((p) => p.status !== "finished") ?? [])}
      {group("finished", plans?.filter((p) => p.status === "finished") ?? [])}

      {planPendingDelete && (
        <ConfirmDialog
          title={t("plans.deleteTitle")}
          // Deleting returns what Finish would. Only a plan that still holds
          // food for uncooked meals gets the note: a "cooked" plan has
          // nothing left to return and a "finished" one already returned it.
          message={
            deleteBody(planPendingDelete) +
            (planPendingDelete.status === "planned" || planPendingDelete.status === "active"
              ? ` ${t("plans.deleteReturnsFood")}`
              : "")
          }
          confirmLabel={t("plans.delete")}
          loadingLabel={t("plans.deleting")}
          loading={deleteMutation.isPending}
          error={deleteError}
          onConfirm={() => handleDelete(planPendingDelete.id)}
          onCancel={cancelDelete}
        />
      )}
    </section>
  );
}
