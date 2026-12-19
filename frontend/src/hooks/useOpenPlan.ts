import { useState, useSyncExternalStore } from "react";
import { fetchPlan } from "../api";
import { useI18n } from "../i18n";
import type { MealPlanResponse, MealPlanSummary } from "../types";

/** Where an open lands: a meal of the plan (0-based day and meal), which
 *  the calendar knows and the lists do not. `planId` keeps it from landing in
 *  another plan the planner shows later. */
export interface PlanSpot {
  planId: number;
  day: number;
  meal: number;
}

/** What the user last asked Today for: a plan they opened (the lists, the
 *  calendar, Repeat), or with null the day itself (a tap on Today). A new
 *  object each time, so asking for the same again counts too. */
export interface TodayAsk {
  planId: number | null;
  /** The tap was made with Today open: its day view starts over, on today. */
  again?: boolean;
}

export type OnOpenPlan = (plan: MealPlanResponse, at?: PlanSpot) => void;

// The last open started from ANY list (the desktop shows the sidebar and the
// plan list side by side). Only that one may land: an older fetch that
// resolves later is dropped, and an older failure stops being shown.
let latest = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const startOpen = () => {
  latest += 1;
  for (const listener of listeners) listener();
  return latest;
};

/** A plan was opened some other way (the calendar, Repeat): it is the newest
 *  open, so the lists drop what they were still fetching and their errors. */
export function notePlanOpened(): void {
  startOpen();
}

/**
 * Opens a listed plan: fetches it whole and hands it to the screen that shows
 * it (App's openPlan). Shared by the plan list and the desktop sidebar. The
 * newest click wins across lists; within a list, a click while its own open
 * is still the newest is ignored.
 */
export function useOpenPlan(onOpenPlan: OnOpenPlan) {
  const { t } = useI18n();
  const newest = useSyncExternalStore(subscribe, () => latest);
  const [opening, setOpening] = useState<{ id: number; token: number } | null>(null);
  const [failed, setFailed] = useState<number | null>(null);

  const open = async (summary: MealPlanSummary, at?: PlanSpot) => {
    if (opening !== null && opening.token === latest) return;
    const token = startOpen();
    setOpening({ id: summary.id, token });
    try {
      const plan = await fetchPlan(summary.id);
      if (token === latest) onOpenPlan(plan, at);
    } catch (err) {
      console.error("Failed to load plan:", err);
      setFailed(token);
    } finally {
      setOpening((current) => (current?.token === token ? null : current));
    }
  };

  return {
    open,
    openingId: opening !== null && opening.token === newest ? opening.id : null,
    error: failed !== null && failed === newest ? t("plans.openFailed") : null,
  };
}
