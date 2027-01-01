import { useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useFocusAfterFinish } from "../hooks/useFocusAfterFinish";
import { useOpenPlan, type OnOpenPlan } from "../hooks/useOpenPlan";
import { usePlanNames } from "../hooks/usePlanNames";
import { usePlanList } from "../hooks/useServerState";
import { useTodayISO } from "../hooks/useTodayISO";
import { useI18n } from "../i18n";
import { navigate } from "../navigation/view";
import { T } from "../theme/tokens";
import ui from "../theme/ui.module.css";
import type { MealPlanSummary } from "../types";
import { isUpcoming, lastEnded } from "../utils/planDates";
import { FinishPlan } from "./FinishPlan";

const byStart = (a: MealPlanSummary, b: MealPlanSummary) => (a.start_date ?? "").localeCompare(b.start_date ?? "");

/**
 * Today on a day no plan covers. It says why: the next plan has not started,
 * the last one is over, or there never was one. The food for the uncooked meals
 * of a plan that is over is still in the fridge list, eaten or not, and the
 * next one counts on it, so finishing is offered right here.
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
  const ended = next ? undefined : lastEnded(plans, today);
  const plan = next ?? ended;

  const firstButton = useRef<HTMLButtonElement>(null);
  const focusAfterFinish = useFocusAfterFinish(ended?.id, finishingId);

  const range = (plan && names.range(plan)) ?? "";
  const lines = next
    ? [t("today.notStarted", { range })]
    : ended
      ? [
          t("today.ended", { range, cooked: ended.cooked_meals, total: ended.meals_to_cook }),
          ...(ended.cooked_meals < ended.meals_to_cook ? [t("today.endedFood")] : []),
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
          <button type="button" data-used="finish_plan" onClick={() => setFinishingId(ended.id)} className={ui.secondary}>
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
          onFinished={() => focusAfterFinish(firstButton.current)}
        />
      )}
    </div>
  );
}
