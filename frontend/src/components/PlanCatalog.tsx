import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  PlanActionRefusedError,
  usePlanList,
  useDeletePlan,
  useReschedulePlan,
  useRepeatPlan,
} from "../hooks/useServerState";
import { ConfirmDialog } from "./ConfirmDialog";
import { FinishPlan } from "./FinishPlan";
import { EaterPicker } from "./EaterPicker";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { useEaterChoice } from "../hooks/useEaterChoice";
import { usePreferencesStore } from "../store/usePreferencesStore";
import { Menu } from "./Menu";
import { useOpenPlan, type OnOpenPlan } from "../hooks/useOpenPlan";
import { usePlanNames } from "../hooks/usePlanNames";
import { useTodayISO } from "../hooks/useTodayISO";
import { focusIfLost } from "../hooks/useWait";
import { isConfirmed, isInProgress, isPast, isUpcoming } from "../utils/planDates";
import type { MealPlanSummary } from "../types";
import { useI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import styles from "./PlanCatalog.module.css";

// Literal keys, so the check that every key is used can see them.
const GROUP_TITLE = { inProgress: "plans.inProgress", upcoming: "plans.upcoming", drafts: "plans.drafts", ended: "plans.ended", finished: "plans.finished" } as const;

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
  onOpenPlan: OnOpenPlan;
}

export function PlanCatalog({ onOpenPlan }: PlanCatalogProps) {
  const { t, tn } = useI18n();
  const { userId, healthConsent } = useAuth();
  const isMobile = useIsMobile();
  const baseId = useId();
  const today = useTodayISO();
  const { data: plans, isLoading, isError, refetch } = usePlanList(userId);
  const deleteMutation = useDeletePlan();
  const rescheduleMutation = useReschedulePlan();
  const repeatMutation = useRepeatPlan();
  // Shared households: who a repeated plan is copied for (EaterPicker).
  const eaterChoice = useEaterChoice();
  // Alone, the copy is checked against the planner's form: an allergy added
  // since the plan was made. The server ignores it in a shared household.
  const { dietTypes, allergens } = usePreferencesStore();
  const formCarries = dietTypes.length + allergens.length > 0;
  // What the copy is checked against needs your consent, as in the planner:
  // your own saved data while you are eating, or that form while you are
  // alone. The server refuses the repeat without it.
  const needsConsent = eaterChoice.youNeedConsent || (eaterChoice.members.length === 0 && formCarries);
  const { open, openingId, error: openError } = useOpenPlan(onOpenPlan);
  const names = usePlanNames(plans);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  // The plan whose finish screen is open (FinishPlan).
  const [finishingId, setFinishingId] = useState<number | null>(null);
  // Finishing moves the card to Finished as a new element, so the ⋯ button
  // that opened the finish screen is gone with the old one and the focus
  // falls to <body>: it goes to the moved card's ⋯ instead, once the list
  // shows it there.
  const finishedId = useRef<number | null>(null);
  useEffect(() => {
    const id = finishedId.current;
    if (id === null || plans?.find((p) => p.id === id)?.status !== "finished") return;
    finishedId.current = null;
    focusIfLost(document.querySelector<HTMLElement>(`[data-plan-id="${id}"] summary`));
  }, [plans]);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  // Bumped on a failed reschedule to remount the (uncontrolled) date inputs
  // back onto the server value.
  const [rescheduleNonce, setRescheduleNonce] = useState(0);
  const [repeatingPlanId, setRepeatingPlanId] = useState<number | null>(null);
  const [repeatError, setRepeatError] = useState<string | null>(null);

  if (!userId) return null;

  // Repeat copies the plan's meals onto a new date and hands the copy to the
  // PLANNER, not back to this list. The copy is a draft: it also joins the
  // Drafts group here, but the planner is where a draft is reviewed and
  // confirmed, exactly where a freshly generated one lands.
  const handleRepeat = async (summary: MealPlanSummary, startDate: string | null) => {
    setRepeatingPlanId(summary.id);
    setRepeatError(null);
    try {
      const copy = await repeatMutation.mutateAsync({
        planId: summary.id,
        startDate,
        eaters: eaterChoice.eaters,
        now: formCarries && healthConsent ? { diet_types: dietTypes, allergens } : undefined,
      });
      onOpenPlan(copy);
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

  // A draft counts no meals until it is confirmed, so it says what it is and
  // how long ("Draft · 7 days") instead of "0 meals".
  const cardMeta = (plan: MealPlanSummary) =>
    (plan.status === "draft"
      ? [t("plans.draft"), tn("plans.days", plan.days)]
      : [names.range(plan), tn("plans.days", plan.days), tn("plans.meals", plan.total_meals), tn("plans.people", plan.people_count)]
    )
      .filter(Boolean)
      .join(" · ");

  // The delete dialog names the plan the way its card does: by its dates, or
  // by when it was made when it has none or another plan shares them.
  const deleteBody = (plan: MealPlanSummary) => {
    const size =
      plan.status === "draft"
        ? tn("plans.days", plan.days)
        : `${tn("plans.days", plan.days)}, ${tn("plans.meals", plan.total_meals)}`;
    const range = names.hasTwin(plan) ? null : names.range(plan);
    return range
      ? t("plans.deleteBody", { range, size })
      : t("plans.deleteBodyUndated", { date: names.made(plan), size });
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
    const title = names.title(plan);
    const draft = plan.status === "draft";
    const confirmed = isConfirmed(plan);
    const opening = openingId === plan.id;
    const repeating = repeatingPlanId === plan.id;
    // The card says what is under way: the menu that started a copy has
    // closed by then. A draft has cooked nothing to count.
    const status = opening
      ? t("plans.opening")
      : repeating
        ? t("plans.repeating")
        : draft
          ? null
          : t("plans.cooked", { cooked: plan.cooked_meals, total: plan.total_meals });
    return (
      <li key={plan.id} data-plan-id={plan.id} className={isInProgress(plan, today) ? `${styles.card} ${styles.current}` : styles.card}>
        {/* Not `disabled` while opening: that would drop the focus to <body>.
            A draft opens into its review: the planner shows any plan that is
            not confirmed yet as the draft. */}
        <button
          type="button"
          onClick={() => void open(plan)}
          aria-busy={opening || repeating}
          className={styles.open}
        >
          <span className={styles.title}>{title}</span>
          <span className={draft ? `${styles.meta} ${styles.draftMeta}` : styles.meta}>{cardMeta(plan)}</span>
          {status && <span className={styles.status}>{status}</span>}
        </button>
        <div className={styles.menu}>
          <Menu label={t("plans.menu", { title })}>
            {/* Repeat copies this plan's meals onto its own start date (the
                field below), or unscheduled when it has none; the planner is
                where the copy is dated and confirmed. */}
            <button
              type="button"
              onClick={() => handleRepeat(plan, plan.start_date ?? null)}
              disabled={repeating || (needsConsent && !healthConsent)}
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
            {/* Opens the finish screen, which says what finishing does
                before anything happens (board P-Plans). */}
            {confirmed && (
              <button type="button" onClick={() => setFinishingId(plan.id)} className={ui.menuItem}>
                {t("plans.finish")}
              </button>
            )}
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
          <button type="button" onClick={() => void refetch()} className={ui.alertButton}>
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
          <HealthConsentCheckbox active={needsConsent} id="health-consent-repeat" />
        </div>
      )}

      {group("inProgress", plans?.filter((p) => isInProgress(p, today)) ?? [])}
      {group("upcoming", plans?.filter((p) => isUpcoming(p, today)) ?? [])}
      {group("drafts", plans?.filter((p) => p.status === "draft") ?? [])}
      {group("ended", plans?.filter((p) => isPast(p, today)) ?? [])}
      {group("finished", plans?.filter((p) => p.status === "finished") ?? [])}

      {finishingId !== null && (
        <FinishPlan
          planId={finishingId}
          onFinished={() => {
            finishedId.current = finishingId;
          }}
          onClose={() => setFinishingId(null)}
        />
      )}

      {planPendingDelete && (
        <ConfirmDialog
          title={t("plans.deleteTitle")}
          // A shared household is told who else loses the plan. The others see
          // a draft only if they hold it too (kitchen.py, visible_to), which
          // this list does not say.
          // Deleting returns what Finish would. Only a plan that still holds
          // food for uncooked meals gets the note: a "cooked" plan has
          // nothing left to return and a "finished" one already returned it.
          message={
            deleteBody(planPendingDelete) +
            (eaterChoice.members.length > 1
              ? ` ${t(planPendingDelete.status === "draft" ? "plans.deleteSharedDraft" : "plans.deleteShared")}`
              : "") +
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
