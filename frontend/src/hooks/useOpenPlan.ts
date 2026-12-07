import { useState } from "react";
import { fetchPlan } from "../api";
import { useI18n } from "../i18n";
import type { MealPlanResponse, MealPlanSummary } from "../types";

export type OnOpenPlan = (plan: MealPlanResponse, summary: MealPlanSummary) => void;

/**
 * Opens a listed plan: fetches it whole and hands it to the screen that shows
 * it (App's openPlan). Shared by the plan list and the desktop sidebar. One
 * open at a time per list: a click while one loads is ignored.
 */
export function useOpenPlan(onOpenPlan: OnOpenPlan) {
  const { t } = useI18n();
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async (summary: MealPlanSummary) => {
    if (openingId !== null) return;
    setOpeningId(summary.id);
    setError(null);
    try {
      onOpenPlan(await fetchPlan(summary.id), summary);
    } catch (err) {
      console.error("Failed to load plan:", err);
      setError(t("plans.openFailed"));
    } finally {
      setOpeningId(null);
    }
  };

  return { open, openingId, error };
}
