import { useEffect, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useOpenPlan, type OnOpenPlan } from "../hooks/useOpenPlan";
import { usePlanNames } from "../hooks/usePlanNames";
import { usePlanList } from "../hooks/useServerState";
import { useTodayISO } from "../hooks/useTodayISO";
import { focusIfLost } from "../hooks/useWait";
import { useI18n } from "../i18n";
import { navigate } from "../navigation/view";
import { T } from "../theme/tokens";
import ui from "../theme/ui.module.css";
import type { MealPlanSummary } from "../types";
import { isPast, isUpcoming } from "../utils/planDates";
import { FinishPlan } from "./FinishPlan";

const byStart = (a: MealPlanSummary, b: MealPlanSummary) => (a.start_date ?? "").localeCompare(b.start_date ?? "");

/**
 * Today on a day no plan covers. It says why: the next plan has not started,
 * the last one is over, or there never was one. A plan that is over keeps the
 * food for its uncooked meals out of the fridge until it is finished, and the
 * next one would be made without it, so finishing is offered right here.
 */
export function TodayEmpty({ onOpenPlan }: { onOpenPlan: OnOpenPlan }) {
  const { t } = useI18n();
  const { userId } = useAuth();
  const today = useTodayISO();
  const { data: plans } = usePlanList(userId);
  const names = usePlanNames(plans);
  const { open, openingId, error } = useOpenPlan(onOpenPlan);
  const [finishingId, setFinishingId] = useState<number | null>(null);

  // Nobody can open "one of your plans" before the first one is made.
  const noPlans = plans?.length === 0;
  const next = plans?.filter((p) => isUpcoming(p, today)).sort(byStart)[0];
  const ended = next ? undefined : plans?.filter((p) => isPast(p, today)).sort(byStart).at(-1);
  const plan = next ?? ended;

  // Finishing takes the Finish button away, and the focus with it: it goes to
  // the first button once the finish screen and the plan are gone.
  const firstButton = useRef<HTMLButtonElement>(null);
  const finishedId = useRef<number | null>(null);
  useEffect(() => {
    if (finishedId.current === null || finishingId !== null || ended?.id === finishedId.current) return;
    finishedId.current = null;
    focusIfLost(firstButton.current);
  }, [ended?.id, finishingId]);

  const range = (plan && names.range(plan)) ?? "";
  const lines = next
    ? [t("today.notStarted", { range })]
    : ended
      ? [
          t("today.ended", { range, cooked: ended.cooked_meals, total: ended.total_meals }),
          ...(ended.cooked_meals < ended.total_meals ? [t("today.endedFood")] : []),
        ]
      : [t(noPlans ? "nav.todayFirst" : "nav.todayEmpty")];

  return (
    <div style={{ padding: "2rem 0" }}>
      {lines.map((line) => (
        <p key={line} style={{ margin: "0 0 1.25rem", maxWidth: "32rem", color: T.fg }}>{line}</p>
      ))}
      {error && <p role="alert" className={ui.alert}>{error}</p>}
      <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
        <button ref={firstButton} type="button" onClick={() => navigate("new")} className={next ? ui.secondary : ui.primary}>
          {t(ended ? "today.planNext" : "nav.newMeal")}
        </button>
        {ended && (
          <button type="button" onClick={() => setFinishingId(ended.id)} className={ui.secondary}>
            {t("plans.finish")}
          </button>
        )}
        {plan ? (
          <button
            type="button"
            onClick={() => void open(plan)}
            aria-busy={openingId === plan.id}
            className={next ? ui.primary : ui.secondary}
          >
            {t("today.openPlan")}
          </button>
        ) : (
          !noPlans && (
            <button type="button" onClick={() => navigate("plans")} className={ui.secondary}>
              {t("nav.mealPlans")}
            </button>
          )
        )}
      </div>
      {finishingId !== null && (
        <FinishPlan
          planId={finishingId}
          onClose={() => setFinishingId(null)}
          onFinished={() => {
            finishedId.current = finishingId;
          }}
        />
      )}
    </div>
  );
}
