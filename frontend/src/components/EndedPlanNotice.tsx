import { useRef, useState } from "react";
import { useFocusAfterFinish } from "../hooks/useFocusAfterFinish";
import { usePlanNames } from "../hooks/usePlanNames";
import { useTodayISO } from "../hooks/useTodayISO";
import { useI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import type { MealPlanSummary } from "../types";
import { lastEnded } from "../utils/planDates";
import { FinishPlan } from "./FinishPlan";

/**
 * On New, before anything is asked for: a plan that is over with meals not
 * marked cooked. Their food is still in the fridge list, so what is made here
 * counts on it, eaten or not. Finishing one brings up the next such plan, if
 * there is another.
 */
export function EndedPlanNotice({ plans }: { plans: MealPlanSummary[] }) {
  const { t } = useI18n();
  const today = useTodayISO();
  const names = usePlanNames(plans);
  const [finishingId, setFinishingId] = useState<number | null>(null);
  const plan = lastEnded(plans.filter((p) => p.cooked_meals < p.meals_to_cook), today);
  const notice = useRef<HTMLDivElement>(null);
  const focusAfterFinish = useFocusAfterFinish(plan?.id, finishingId);
  if (!plan) return null;
  return (
    <div ref={notice} className={`${ui.banner} ${ui.bannerPlain}`} style={{ margin: 0 }}>
      <span>
        {t("today.ended", { range: names.range(plan) ?? "", cooked: plan.cooked_meals, total: plan.meals_to_cook })}{" "}
        {t("today.endedFood")}
      </span>
      <button type="button" data-used="finish_plan" onClick={() => setFinishingId(plan.id)} className={`${ui.secondary} ${ui.bannerAction}`}>
        {t("plans.finish")}
      </button>
      {finishingId !== null && (
        <FinishPlan
          planId={finishingId}
          onClose={() => setFinishingId(null)}
          // The notice may be gone by then: the screen's own open tab takes it.
          onFinished={() =>
            focusAfterFinish(
              notice.current?.parentElement?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null,
            )
          }
        />
      )}
    </div>
  );
}
