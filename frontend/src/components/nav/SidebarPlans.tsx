import { useId } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { usePlanList } from "../../hooks/useServerState";
import { useOpenPlan, type OnOpenPlan } from "../../hooks/useOpenPlan";
import { usePlanNames } from "../../hooks/usePlanNames";
import { useTodayISO } from "../../hooks/useTodayISO";
import { useI18n } from "../../i18n";
import { isActive, useMainView } from "../../navigation/view";
import { isInProgress, isPast, isUpcoming } from "../../utils/planDates";
import ui from "../../theme/ui.module.css";
import { SidebarLink } from "./Navigation";
import styles from "./SidebarPlans.module.css";

/** How many plans the sidebar lists; "All plans" holds every one. */
const SHOWN = 5;

/**
 * Desktop: the plans in the sidebar (boards Ux-D-*), each one click from
 * Today. In progress, then those still to start, then your drafts to approve,
 * then those whose days are over, then finished, newest first within each (the
 * list comes newest first). The plan Today shows is marked, a draft too. The
 * plan menus (repeat, date, delete) stay on the Plans screen, which "All plans"
 * opens.
 */
export function SidebarPlans({ onOpenPlan, shownPlanId }: { onOpenPlan: OnOpenPlan; shownPlanId: number | null }) {
  const { t } = useI18n();
  const { userId } = useAuth();
  // The middle screen: on a wide computer /app/shopping shows Today there.
  const view = useMainView();
  const headingId = useId();
  const today = useTodayISO();
  const { data: plans = [] } = usePlanList(userId);
  const names = usePlanNames(plans);
  const { open, openingId, error } = useOpenPlan(onOpenPlan);
  const currentId = isActive("today", view) ? shownPlanId : null;
  const drafts = plans.filter((p) => p.status === "draft");
  const ahead = [...plans.filter((p) => isInProgress(p, today)), ...plans.filter((p) => isUpcoming(p, today))];
  const listed = [
    // A draft waits for your answer, so the plans ahead of it leave it a place.
    ...ahead.slice(0, drafts.length > 0 ? SHOWN - 1 : SHOWN),
    ...drafts,
    ...plans.filter((p) => isPast(p, today)),
    ...plans.filter((p) => p.status === "finished"),
  ].slice(0, SHOWN);

  return (
    <section aria-labelledby={headingId} className={styles.plans}>
      <h2 id={headingId} className={`${ui.eyebrow} ${styles.heading}`}>
        {t("nav.mealPlans")}
      </h2>
      {listed.length > 0 && (
        <ul className={styles.list}>
          {listed.map((plan) => {
            const current = plan.id === currentId;
            const opening = openingId === plan.id;
            return (
              <li key={plan.id}>
                {/* Not `disabled` while opening: that would drop the focus to <body>. */}
                <button
                  type="button"
                  onClick={() => void open(plan)}
                  aria-current={current ? "page" : undefined}
                  aria-busy={opening}
                  className={current ? `${styles.row} ${styles.current}` : styles.row}
                >
                  <span className={styles.title}>{names.title(plan)}</span>
                  <span className={plan.status === "draft" ? `${styles.meta} ${styles.draftMeta}` : styles.meta}>
                    {opening
                      ? t("plans.opening")
                      : plan.status === "draft"
                        ? t("draft.toApprove")
                        : plan.status === "finished"
                          ? t("nav.planFinished")
                          : isUpcoming(plan, today)
                            ? t("plans.upcoming")
                            : t(isPast(plan, today) ? "nav.planEnded" : "nav.planInProgress", {
                                cooked: plan.cooked_meals,
                                total: plan.meals_to_cook,
                              })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className={ui.alert}>
          {error}
        </p>
      )}
      <SidebarLink view="plans" current={view}>
        {t("nav.allPlans")}
      </SidebarLink>
    </section>
  );
}
