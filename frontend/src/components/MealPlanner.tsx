import { useState, useCallback, useMemo, useRef, useEffect, useId, type CSSProperties, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AllergenWarning } from "../types";
import { AllergenEditWarning } from "./AllergenEditWarning";
import { useAuth, useShowPieces } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { formatAmount } from "../utils/pieces";
import { useGeneratePlan, useRegeneratePlan, useConfirmPlan, useUnconfirmPlan, useMealEntries, useCookMeal, useUncookMeal, useFinishPlan, useReopenPlan, useFavoriteMeal, useUpdateMeal, useFridge, useUpdateFridge, useRecordWaste, useUserProfile, usePlanNutrition, cachedShelf, ShelfChangedError, type ShelfData } from "../hooks/useServerState";
import { MealCard } from "./MealCard";
import { PlanDay } from "./PlanDay";
import { PlanDraft } from "./PlanDraft";
import { navigate, useView } from "../navigation/view";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import { DietChoice, MoreWishes, Stepper, SwitchRow } from "./NewFormParts";
import { T } from "../theme/tokens";
import { DayNutritionLine, DayNutritionPlaceholder, NutritionSources } from "./MealNutrition";
import { IngredientChipInput } from "./IngredientChipInput";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { DayLayoutEditor } from "./DayLayoutEditor";
import { useI18n } from "../i18n";
import { CookNowForm } from "./CookNowForm";
import { EaterPicker } from "./EaterPicker";
import { useEaterChoice } from "../hooks/useEaterChoice";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { InfoHint } from "./InfoHint";
import { usePreferencesStore } from "../store/usePreferencesStore";
import { type MealType } from "../constants/mealTypes";
import type { MealPlanRequest, MealPlanResponse, MealPlanSummary, FrozenMeal, PlannedMeal, IngredientAmount, StockItem, WasteEntry } from "../types";
import { todayISO, dayDateLabel, dayTitleLabel, addDaysISO } from "../utils/planDates";
import { Generating, type AskedRow } from "./Generating";
import { useFocusAfterWait, usePendingFor } from "../hooks/useWait";
import { ExpiredReviewDialog, type ExpiredDecision } from "./ExpiredReviewDialog";
import { isExpired, plannableNames, STILL_FINE_EXTENSION_DAYS } from "../utils/expiry";
import { leftoverSourceLabel, leftoverStorageOf, lockedWithLeftovers, storageOf } from "../utils/leftovers";

// Fallback seed for a single day when the user has no saved default layout.
// main_course is the least opinionated single-meal day; the editor lets the
// user add slots from there.
const FALLBACK_DAY: MealType[] = ["main_course"];

function resizeLayouts(
  current: MealType[][],
  targetLen: number,
  seed: MealType[],
): MealType[][] {
  if (current.length === targetLen) return current;
  if (current.length > targetLen) return current.slice(0, targetLen);
  const extra = Array.from({ length: targetLen - current.length }, () => [...seed]);
  return [...current, ...extra];
}

// Plain-text render of the shopping list for clipboard / share export, e.g.
// "Eggs — 200g\nMilk — 500g". Empty string when there's nothing to export so
// callers can bail without emitting a blank clipboard entry.
function shoppingListToText(
  items: IngredientAmount[] | undefined,
  showPieces: boolean,
): string {
  if (!items || items.length === 0) return "";
  // Copy/Share follow what is on screen — a list you copy to your phone and
  // then read in the aisle should not silently switch units on you.
  return items
    .map((i) => `${i.name} — ${formatAmount(i.quantity_grams, i.canonical_name, showPieces).text}`)
    .join("\n");
}

// Explicit light-surface buttons for the shopping-list card. The card is on the
// plan-output surface (which pins its own light background + dark text), so
// light-styled controls with an explicit colour stay legible in both OS colour
// schemes — per .claude/rules/frontend.md (set a colour whenever you set a bg).
/**
 * A label and its info hint on one baseline.
 *
 * `inline-flex` rather than `flex` so the row still sits in the normal text flow
 * above its field, and `gap` instead of a margin so the hint never touches the
 * label's underline on a focused field.
 */
const hintedLabelRow: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "0.35rem",
};

const shoppingListBtn: CSSProperties = {
  padding: "0.3rem 0.7rem",
  fontSize: "0.8rem",
  border: "1px solid #cbd5e1",
  borderRadius: 6,
  background: "#fff",
  color: "#111",
  cursor: "pointer",
};

interface MealPlannerProps {
  initialPlan?: MealPlanResponse | null;
  initialSummary?: MealPlanSummary;
  // Invoked when the user switches mode while viewing an opened plan, so
  // the parent can clear openedPlan and MealPlanner remounts cleanly with
  // no initialPlan. Optional so the non-opened path works without a prop.
  onExitPlan?: () => void;
  /** Told the confirmed plan this planner holds (null: none, or a draft), so
   *  the desktop sidebar can mark it among the plans. */
  onShownPlan?: (planId: number | null) => void;
  /**
   * Which part this screen shows (docs/visual-remake-build.md, step 3). ONE
   * instance serves New ("all": the forms with the result under them, as
   * before), Today ("plan": the open plan) and Shopping ("shopping": its
   * list), so a running generation, ticks and form input survive moving
   * between them; two instances would also fight over the persisted form store.
   */
  show?: "all" | "plan" | "shopping";
  /** What "plan" and "shopping" show when there is nothing to show. */
  empty?: ReactNode;
}

export function MealPlanner({ initialPlan, initialSummary, onExitPlan, onShownPlan, show = "all", empty }: MealPlannerProps) {
  const { userId, healthConsent } = useAuth();
  // Shared households: who this plan is for (EaterPicker).
  const eaterChoice = useEaterChoice();
  const { t, tn, locale } = useI18n();
  const showPieces = useShowPieces();
  const isMobile = useIsMobile();
  const generatePlanMutation = useGeneratePlan();
  const generateRef = useRef<HTMLButtonElement>(null);
  useFocusAfterWait(generatePlanMutation.isPending, generateRef);
  const waiting = usePendingFor(generatePlanMutation.isPending, generatePlanMutation.submittedAt);
  const regenerateMutation = useRegeneratePlan();
  const confirmMutation = useConfirmPlan();
  const unconfirmMutation = useUnconfirmPlan();
  const cookMutation = useCookMeal();
  const uncookMutation = useUncookMeal();
  const finishMutation = useFinishPlan();
  const reopenMutation = useReopenPlan();
  const favoriteMutation = useFavoriteMeal();
  const updateMealMutation = useUpdateMeal();

  // Which meal (if any) is currently open in the inline editor, keyed by
  // "day-meal" (0-based, matching the render indices).
  const [editingMeal, setEditingMeal] = useState<string | null>(null);
  // Allergens the user's own edit reintroduced. Warn, never block — this is
  // their recipe and their declared allergy; the save has already happened.
  const [allergenWarnings, setAllergenWarnings] = useState<AllergenWarning[]>([]);
  const [editUnchecked, setEditUnchecked] = useState(false);
  // Which meal (if any) is open in real-time cooking mode, same "day-meal" key.
  const [cookingMeal, setCookingMeal] = useState<string | null>(null);

  // Derive initial state directly from the initialPlan prop. The parent
  // (App.tsx) remounts this component via its `key` on every plan it opens
  // (unless this one already holds it), so prop→state sync via useEffect is
  // unnecessary and was flagged by react-hooks/set-state-in-effect.
  const [currentPlan, setCurrentPlan] = useState<MealPlanResponse | null>(initialPlan ?? null);
  // Calendar start date (YYYY-MM-DD) sent at generation and confirm. A fresh
  // plan defaults to today; an opened plan seeds from its own scheduled date.
  const [startDate, setStartDate] = useState<string>(initialPlan?.start_date ?? todayISO());
  const [frozenMeals, setFrozenMeals] = useState<Set<string>>(new Set());
  // What a regenerate keeps, so the cards and the count match the server. The
  // request still sends only the clicked meals; the server expands them itself.
  const lockedMeals = useMemo(
    () => lockedWithLeftovers(frozenMeals, currentPlan),
    [frozenMeals, currentPlan],
  );
  // From the server: a repeated copy opens as a draft to confirm, not as a
  // plan that can never be confirmed.
  const [isConfirmed, setIsConfirmed] = useState(initialPlan?.confirmed ?? false);
  const [isFinished, setIsFinished] = useState(initialSummary?.finished_at != null);
  // /app/recipe is a meal of the open plan (PlanDay) or of the draft
  // (PlanDraft). With no plan to show (a reload drops the open plan) a phone
  // would get a screen with no bars and no way back, so it is Today.
  const view = useView();
  useEffect(() => {
    if (view === "recipe" && !currentPlan) navigate("today", { replace: true });
  }, [view, currentPlan]);
  // Per-run only: intentionally not persisted in the preferences store —
  // "use these ingredients" is a one-shot hint for THIS plan generation.
  const [ingredientsToUse, setIngredientsToUse] = useState<string[]>([]);
  // Stable ids so each hinted label can bind to its field with htmlFor: a
  // wrapping label could not hold an InfoHint as well (see the planForm).
  const tastesId = useId();
  const avoidId = useId();

  // Scroll the rendered plan into view when the component mounts with an
  // opened plan (via App.tsx's key-based remount on Open). We only scroll
  // on mount — not when the user generates a new plan on the same mount —
  // because that view is already at the form and a jump would be disorienting.
  const planContainerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (initialPlan != null) {
      planContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [initialPlan]);

  const { data: fridgeItems, refetch: refetchFridge } = useFridge(userId);
  const { data: profile } = useUserProfile(userId);
  // Opt-in, so the fallback is false: an unloaded profile prompts nothing.
  const wasteTrackingEnabled = profile?.waste_tracking_enabled ?? false;
  const updateFridgeMutation = useUpdateFridge();
  const queryClient = useQueryClient();
  // The list and token the expired-items dialog was built from. Rows renumber on
  // every write, so its answers' ids mean nothing against any later list.
  const expiredBase = useRef<ShelfData<StockItem> | null>(null);
  const recordWasteMutation = useRecordWaste();
  // Expired items to review after a finish. Snapshotted (not derived from the
  // live fridge query) so the list the user is answering about can't shift
  // underneath them mid-dialog.
  const [expiredReview, setExpiredReview] = useState<StockItem[] | null>(null);
  const fridgeSuggestions = useMemo(() => plannableNames(fridgeItems), [fridgeItems]);
  const userDefaultLayout: MealType[] = useMemo(
    () => (profile?.default_day_layout && profile.default_day_layout.length > 0
      ? profile.default_day_layout
      : FALLBACK_DAY),
    [profile],
  );

  // Per-day customization: off by default so the existing meals_per_day path
  // stays intact for users who haven't opted in. When toggled on, each day is
  // seeded from the user's default_day_layout (or the single-main_course
  // fallback if they haven't set one).
  const [customizeDays, setCustomizeDays] = useState(false);
  const [dayLayouts, setDayLayouts] = useState<MealType[][]>([]);
  const [expandedDays, setExpandedDays] = useState<Set<number>>(new Set([0]));

  // Shopping-list check-off (ephemeral — index-keyed, reset whenever the list
  // changes) plus the transient "Copied ✓" affordance for the copy button.
  const [checkedItems, setCheckedItems] = useState<Set<number>>(new Set());
  const [copiedList, setCopiedList] = useState(false);
  // Web Share is feature-detected, NOT gated on mobile: a capable desktop
  // browser should get the Share button too, and unsupported contexts simply
  // fall back to the always-present Copy button.
  const canShareList = typeof navigator.share === "function";

  // Clear the "Copied ✓" label a moment after a copy. A timer side-effect
  // (not prop→state sync), so an effect is the right tool here.
  useEffect(() => {
    if (!copiedList) return;
    const timer = setTimeout(() => setCopiedList(false), 1500);
    return () => clearTimeout(timer);
  }, [copiedList]);

  const planId = currentPlan?.plan_id ?? null;
  useEffect(() => {
    onShownPlan?.(isConfirmed ? planId : null);
  }, [onShownPlan, isConfirmed, planId]);
  const { data: mealEntries } = useMealEntries(isConfirmed ? planId : null);
  // Opt-in (Settings): while off, the query never runs and nothing renders.
  // Read from the profile query, not an AuthContext mirror, so a Settings save
  // shows on the open plan without a reload.
  const showNutrition = profile?.show_nutrition ?? false;
  const { data: nutrition, isLoading: nutritionLoading } = usePlanNutrition(planId, showNutrition);
  // Positional, like the plan's own arrays: the server builds both from the
  // same stored days. Gated on the setting too: a disabled query still hands
  // back its cached answer, which would outlive switching the setting off.
  const nutritionDays =
    showNutrition && nutrition?.available ? nutrition.days : null;

  // Bind to Global Zustand Store
  const {
    days, setDays,
    dietTypes, allergens, toggleDietType, toggleAllergen,
    mealsPerDay, setMealsPerDay,
    peopleCount, setPeopleCount,
    tastePreferences, setTastePreferences,
    avoidIngredients, setAvoidIngredients,
    stockOnly, setStockOnly,
    mode, setMode,
  } = usePreferencesStore();

  // When the user opens an existing plan (initialPlan passed in), force the
  // Plan Ahead tab so the rendered plan view is visible — a Cook Now tab
  // wouldn't render the opened plan at all.
  //
  // The tabs stay interactive even while viewing an opened plan: a click on
  // either one calls onExitPlan to dismiss the plan and land on that mode's
  // entry screen. That includes clicking the currently-highlighted Plan
  // Ahead tab, which deliberately resets to a fresh form rather than being a
  // no-op — the tab semantically means "go to the plan form", and the user's
  // only way out of an opened plan via the bar is to click a tab.
  const effectiveMode = initialPlan != null ? "plan_ahead" : mode;

  // Keep dayLayouts aligned with (days, userDefaultLayout) while per-day
  // customization is on. Uses the "adjust state while rendering" pattern
  // (same as DayLayoutEditor) so eslint's set-state-in-effect rule stays
  // happy and we avoid an extra commit per resize.
  //
  // syncedSeed tracks the seed we last populated with. Important for the
  // cold-load race: the user can toggle customize ON *before* the /users
  // fetch resolves, at which point userDefaultLayout is still FALLBACK_DAY.
  // When the profile lands, userDefaultLayout changes and we must re-seed
  // any un-grown days — otherwise the user silently gets main_course-only
  // days instead of their saved default. resizeLayouts only fills new
  // positions, so days the user has already touched are preserved.
  const [syncedDays, setSyncedDays] = useState(days);
  const [syncedCustomize, setSyncedCustomize] = useState(customizeDays);
  const [syncedSeed, setSyncedSeed] = useState<MealType[]>(userDefaultLayout);
  if (
    customizeDays &&
    (syncedDays !== days || !syncedCustomize || syncedSeed !== userDefaultLayout)
  ) {
    setSyncedDays(days);
    setSyncedCustomize(true);
    setSyncedSeed(userDefaultLayout);
    setDayLayouts((prev) => resizeLayouts(prev, days, userDefaultLayout));
  } else if (!customizeDays && syncedCustomize) {
    setSyncedCustomize(false);
  }

  const setDayLayoutAt = useCallback((idx: number, next: MealType[]) => {
    setDayLayouts((prev) => {
      const arr = [...prev];
      arr[idx] = next;
      return arr;
    });
  }, []);

  const toggleDayExpanded = useCallback((idx: number) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx); else next.add(idx);
      return next;
    });
  }, []);

  const toggleFreeze = useCallback((dayIdx: number, mealIdx: number) => {
    const key = `${dayIdx}-${mealIdx}`;
    setFrozenMeals((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  // Comma-separated string inputs → strict arrays for the API. Also adapts the
  // persisted avoid string to/from the chip input's string[] at the widget boundary.
  const parseList = (input: string) =>
    input.split(",").map((s) => s.trim()).filter((s) => s.length > 0);

  const tasteCount = parseList(tastePreferences).length;
  // Diets, allergens and ingredients to avoid need explicit consent before
  // they are sent (HealthConsentCheckbox; the server 403s without it).
  const carriesHealthData =
    dietTypes.length > 0 || allergens.length > 0 || parseList(avoidIngredients).length > 0;
  // Your own saved profile needs it too when you are eating (EaterPicker).
  const needsConsent = carriesHealthData || eaterChoice.youNeedConsent;

  const handleGenerate = () => {
    if (!userId) return;

    const request: MealPlanRequest = {
      ingredients: [],
      taste_preferences: parseList(tastePreferences),
      avoid_ingredients: parseList(avoidIngredients),
      ingredients_to_use: ingredientsToUse,
      diet_types: dietTypes,
      allergens,
      ...(eaterChoice.eaters !== null && { eaters: eaterChoice.eaters }),
      meals_per_day: mealsPerDay,
      people_count: peopleCount,
      past_meals: [],
      stock_only: stockOnly,
      // Only send day_layouts when the user has opted into per-day
      // customization — otherwise backend falls back to user.default_day_layout
      // or the legacy meals_per_day path.
      day_layouts: customizeDays
        ? resizeLayouts(dayLayouts, days, userDefaultLayout)
        : null,
    };

    setCurrentPlan(null);
    setFrozenMeals(new Set());
    setCheckedItems(new Set());
    // An editor left open on the old plan would hold the new draft's Confirm
    // and Regenerate with nothing on screen to close it.
    setEditingMeal(null);
    setIsConfirmed(false);
    setIsFinished(false);
    // An edit notice describes the plan being replaced, not the new one.
    setAllergenWarnings([]);
    setEditUnchecked(false);
    generatePlanMutation.mutate({ userId, days, startDate, request }, {
      onSuccess: (data) => setCurrentPlan(data),
    });
  };

  const handleRegenerate = () => {
    if (!currentPlan?.plan_id) return;

    const frozen: FrozenMeal[] = [];
    frozenMeals.forEach((key) => {
      const [d, m] = key.split("-").map(Number);
      frozen.push({ day_index: d, meal_index: m });
    });

    regenerateMutation.mutate(
      { planId: currentPlan.plan_id, request: { frozen_meals: frozen } },
      {
        onSuccess: (data) => {
          setCurrentPlan(data);
          setAllergenWarnings([]);
          setEditUnchecked(false);
          // A regenerated plan is a new shopping list, so drop stale ticks —
          // an index must never point at a different item than the user
          // checked off.
          setCheckedItems(new Set());
        },
      },
    );
  };

  // Shopping-list check-off + export (frontend-only; ticks live in component
  // state, never the backend).
  const toggleShoppingItem = (i: number) => {
    setCheckedItems((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };

  const copyShoppingList = () => {
    const text = shoppingListToText(currentPlan?.shopping_list, showPieces);
    if (!text) return;
    // Best-effort — optional chaining short-circuits the whole chain (incl.
    // .then) when the Clipboard API is unavailable, so this never throws.
    void navigator.clipboard?.writeText(text).then(
      () => setCopiedList(true),
      () => undefined,
    );
  };

  const shareShoppingList = () => {
    const text = shoppingListToText(currentPlan?.shopping_list, showPieces);
    if (!text) return;
    // Only reachable from a button rendered when navigator.share exists.
    // Swallow rejections, including the user dismissing the share sheet.
    void navigator.share({ title: t("planner.shoppingList"), text }).catch(() => undefined);
  };

  const handleConfirm = () => {
    if (!currentPlan?.plan_id) return;
    confirmMutation.mutate({ planId: currentPlan.plan_id, startDate }, {
      onSuccess: () => {
        setIsConfirmed(true);
        // Sync currentPlan.start_date with what confirm persisted, so the
        // confirmed-plan day headers (which switch to reading currentPlan once
        // isConfirmed) match the server: a real date overrides; a cleared date
        // ("" -> null) is a no-op that keeps the existing date — mirroring the
        // backend confirm semantics.
        setCurrentPlan((prev) =>
          prev ? { ...prev, start_date: startDate || prev.start_date } : prev,
        );
        // Freezing is only meaningful pre-confirm (as a regenerate hint).
        // Clear the set so the frozen-blue styling doesn't mask the
        // cooked-green styling on the same meal post-confirm.
        setFrozenMeals(new Set());
      },
    });
  };

  const handleFinish = () => {
    if (!planId) return;
    finishMutation.mutate(planId, {
      onSuccess: async () => {
        setIsFinished(true);
        if (!wasteTrackingEnabled) return;
        // Refetch rather than reading `fridgeItems`: finishing RESTORES the
        // uncooked meals' ingredients, and those restored batches carry their
        // original expiry dates — so items that are past their date can appear
        // only after the finish lands. Reading the pre-finish snapshot would
        // miss exactly the ones this dialog exists for.
        //
        // Awaited inside onSuccess, never in front of setIsFinished: a failed
        // refetch must leave the plan finished (it is, server-side) and simply
        // skip the prompt.
        try {
          const { data } = await refetchFridge();
          const expired = (data ?? []).filter(isExpired);
          if (expired.length > 0 && userId) {
            expiredBase.current = cachedShelf<StockItem>(queryClient, "fridge", userId) ?? null;
            setExpiredReview(expired);
          }
        } catch {
          // Prompting is best-effort; the finish already succeeded.
        }
      },
    });
  };

  /**
   * Apply the user's answers: bin some items, push the dates of the rest.
   *
   * Both halves are ONE fridge write. PUT /fridge replaces the whole list, so
   * issuing two writes would make the second clobber the first. It is made from
   * the list the dialog was built from and carries that list's token, so if the
   * fridge moved on meanwhile the server refuses it and nothing is reverted.
   */
  const handleExpiredApply = (decisions: ExpiredDecision[]) => {
    setExpiredReview(null);
    const base = expiredBase.current;
    if (!userId || !base || decisions.length === 0) return;

    // Rows are matched by server id. An item with no id never round-tripped
    // through the API and cannot be identified against the list, so it
    // is dropped up front rather than matched by name — two batches of the same
    // ingredient share a name, and binning the wrong one destroys real data.
    // Filtering here (rather than tolerating a stray null inside the Sets) is
    // what makes that rule readable in one place instead of three.
    const identified = decisions.filter(
      (d): d is ExpiredDecision & { item: { id: number } } => d.item.id != null,
    );
    const binnedIds = new Set(
      identified.filter((d) => d.choice === "thrown_out").map((d) => d.item.id),
    );
    const stillFineIds = new Set(
      identified.filter((d) => d.choice === "still_fine").map((d) => d.item.id),
    );
    const next = base.items
      .filter((it) => it.id == null || !binnedIds.has(it.id))
      .map((it) =>
        it.id != null && stillFineIds.has(it.id) && it.expiration_date
          ? { ...it, expiration_date: addDaysISO(todayISO(), STILL_FINE_EXTENSION_DAYS) }
          : it,
      );

    // Both dispositions are recorded, and still_fine is not an afterthought:
    // it is the denominator. A count of binned items has no base rate to be
    // read against without it.
    const entries: WasteEntry[] = decisions
      .filter((d) => d.item.id != null)
      .map((d) => ({
        name: d.item.name,
        quantity_grams: d.item.quantity_grams,
        expiration_date: d.item.expiration_date ?? null,
        date_kind: d.item.date_kind ?? null,
        reason: d.choice,
        source: "finish_plan",
      }));
    // Recorded only once the save is accepted: a refused one changed nothing, and
    // its alert sends the user to the Fridge panel, which asks and records again.
    // A failure shows through updateFridgeMutation.isError below.
    updateFridgeMutation.mutateAsync({ userId, items: next, token: base.token }).then(
      () => {
        if (entries.length > 0) recordWasteMutation.mutate(entries);
      },
      () => {},
    );
  };

  const handleUnconfirm = () => {
    if (!planId) return;
    unconfirmMutation.mutate(planId, {
      onSuccess: () => setIsConfirmed(false),
    });
  };

  const handleReopen = () => {
    if (!planId) return;
    reopenMutation.mutate(planId, {
      onSuccess: () => setIsFinished(false),
    });
  };

  // Find the meal entry for a given day/meal index (1-based in entries, 0-based in UI)
  const findEntry = (dayIdx: number, mealIdx: number) => {
    if (!mealEntries) return null;
    return mealEntries.find(
      (e) => e.day_index === dayIdx + 1 && e.meal_index === mealIdx + 1
    ) ?? null;
  };

  const handleFavoriteToggle = (dayIdx: number, mealIdx: number, next: boolean) => {
    if (!planId) return;
    const entry = findEntry(dayIdx, mealIdx);
    if (!entry) return;
    favoriteMutation.mutate({ planId, mealEntryId: entry.id, isFavorite: next });
  };

  const handleCookToggle = (dayIdx: number, mealIdx: number) => {
    if (!planId) return;
    const entry = findEntry(dayIdx, mealIdx);
    if (!entry) return;

    if (entry.cooked_at) {
      uncookMutation.mutate({ planId, mealEntryId: entry.id });
    } else {
      cookMutation.mutate({ planId, mealEntryId: entry.id });
    }
  };

  const handleSaveEdit = (dayIdx: number, mealIdx: number, updated: PlannedMeal) => {
    if (!currentPlan?.plan_id) return;
    updateMealMutation.mutate(
      {
        planId: currentPlan.plan_id,
        dayIndex: dayIdx,
        mealIndex: mealIdx,
        body: {
          name: updated.name,
          ingredients: updated.ingredients,
          steps: updated.steps,
          total_time_minutes: updated.total_time_minutes ?? null,
        },
      },
      {
        onSuccess: (serverMeal) => {
          setAllergenWarnings(serverMeal.allergen_warnings ?? []);
          setEditUnchecked(serverMeal.health_data_removed === true);
          // Replace the edited meal in local plan state with the server's
          // canonical version (echoes back preserved meal_type etc.).
          setCurrentPlan((prev) =>
            prev
              ? {
                  ...prev,
                  days: prev.days.map((d, di) =>
                    di === dayIdx
                      ? { ...d, meals: d.meals.map((m, mi) => (mi === mealIdx ? serverMeal : m)) }
                      : d,
                  ),
                }
              : prev,
          );
          setEditingMeal(null);
        },
      },
    );
  };

  // Finish real-time cooking: mark the meal cooked (idempotent). Cook mode is
  // closed and its saved progress cleared only after the mutation succeeds — a
  // failed request keeps the overlay open for a retry.
  const handleFinishCooking = (dayIdx: number, mealIdx: number) => {
    if (!planId) return;
    const entry = findEntry(dayIdx, mealIdx);
    if (!entry) return;
    const finish = () => {
      try {
        localStorage.removeItem(`cookmode:${planId}:${dayIdx}:${mealIdx}`);
      } catch {
        // ignore
      }
      setCookingMeal(null);
    };
    // Close cook mode + drop its saved progress only after the cook mutation
    // succeeds — a failed request keeps the overlay open for a retry. An
    // already-cooked meal just closes.
    if (entry.cooked_at) {
      finish();
    } else {
      cookMutation.mutate({ planId, mealEntryId: entry.id }, { onSuccess: finish });
    }
  };

  // One meal's recipe card, for the draft list and for Today alike.
  const renderMeal = (idx: number, mealIdx: number) => {
    if (!currentPlan) return null;
    const meal = currentPlan.days[idx].meals[mealIdx];
    const isFrozen = lockedMeals.has(`${idx}-${mealIdx}`);
    const entry = findEntry(idx, mealIdx);
    const isCooked = entry?.cooked_at != null;
    const isEditing = editingMeal === `${idx}-${mealIdx}`;
    const isCooking = cookingMeal === `${idx}-${mealIdx}`;
    return (
      <MealCard
        key={mealIdx}
        meal={meal}
        entry={entry}
        isFrozen={isFrozen}
        isCooked={isCooked}
        isEditing={isEditing}
        isCooking={isCooking}
        isConfirmed={isConfirmed}
        isFinished={isFinished}
        // SAME start-date expression as the day header above, or
        // the badge and the header disagree while the user is
        // editing the date pre-confirm.
        leftoverSource={leftoverSourceLabel(
          currentPlan,
          meal.leftover_of,
          isConfirmed ? currentPlan.start_date : startDate,
          locale,
          t,
        )}
        leftoverStorage={
          meal.leftover_of
            ? storageOf(meal.leftover_of)
            : leftoverStorageOf(currentPlan, idx, mealIdx)
        }
        isMobile={isMobile}
        cookStorageKey={`cookmode:${planId}:${idx}:${mealIdx}`}
        nutrition={nutritionDays?.[idx]?.meals[mealIdx] ?? null}
        nutritionSource={nutrition?.source ?? null}
        nutritionPending={showNutrition && nutritionLoading}
        cookTogglePending={cookMutation.isPending || uncookMutation.isPending}
        cookPending={cookMutation.isPending}
        favoritePending={favoriteMutation.isPending}
        savePending={updateMealMutation.isPending}
        saveError={
          updateMealMutation.isError
            ? (updateMealMutation.error?.message ?? t("planner.saveFailed"))
            : null
        }
        cookFailed={cookMutation.isError}
        onToggleFreeze={() => toggleFreeze(idx, mealIdx)}
        onCookToggle={() => handleCookToggle(idx, mealIdx)}
        onStartEdit={() => setEditingMeal(`${idx}-${mealIdx}`)}
        onCancelEdit={() => setEditingMeal(null)}
        onSave={(updated) => handleSaveEdit(idx, mealIdx, updated)}
        onStartCooking={() => {
          cookMutation.reset(); // clear any prior cook error so it can't bleed into this session
          setEditingMeal(null);
          setCookingMeal(`${idx}-${mealIdx}`);
        }}
        onStopCooking={() => setCookingMeal(null)}
        onFinishCooking={() => handleFinishCooking(idx, mealIdx)}
        onFavoriteToggle={(next) => handleFavoriteToggle(idx, mealIdx, next)}
      />
    );
  };

  // A day's nutrition total under its name: the short line on a phone, the
  // full one (with protein, fat and carbohydrate) on a desktop. Null when
  // there is none, so the draft adds no empty row for it.
  const dayExtra = (d: number) => {
    const loading = showNutrition && nutritionLoading;
    const day = nutritionDays?.[d];
    if (!loading && !day) return null;
    return (
      <>
        {loading && <DayNutritionPlaceholder isMobile={isMobile} block />}
        {day && <DayNutritionLine day={day} isMobile={isMobile} block />}
      </>
    );
  };

  // Today's ⋯ menu: the actions on the plan as a whole.
  const planMenu = (
    <>
      {/*
        Defensive default: hide Un-confirm until mealEntries has actually
        loaded. `?? true` would flash it on a freshly-opened stale plan
        (mealEntries undefined) and let the user click into a backend 409 if a
        meal turns out to be cooked.
      */}
      {!isFinished && (mealEntries?.every((e) => e.cooked_at == null) ?? false) && (
        <>
        <div className={ui.menuRow}>
          <button
            type="button"
            onClick={handleUnconfirm}
            disabled={unconfirmMutation.isPending || editingMeal != null}
            title={t("planner.unconfirmTitle")}
            className={ui.menuItem}
          >
            {unconfirmMutation.isPending ? t("planner.unconfirming") : t("planner.unconfirm")}
          </button>
        </div>
        {/* Un-confirm swaps Today for the draft list, which remounts every
            card, and an open editor would lose what was typed. */}
        {editingMeal != null && <p style={{ margin: "0 14px 10px", fontSize: "0.85em" }}>{t("planner.finishEditFirst")}</p>}
        </>
      )}
      {!isFinished && (
        <div className={ui.menuRow}>
          <button type="button" onClick={handleFinish} disabled={finishMutation.isPending} className={ui.menuItem}>
            {finishMutation.isPending ? t("planner.finishing") : t("planner.finish")}
          </button>
          <InfoHint text={t("planner.finishHint")} label={t("planner.finishHintLabel")} />
        </div>
      )}
      {isFinished && (
        <div className={ui.menuRow}>
          <button
            type="button"
            onClick={handleReopen}
            disabled={reopenMutation.isPending}
            title={t("planner.reopenTitle")}
            className={ui.menuItem}
          >
            {reopenMutation.isPending ? t("planner.reopening") : t("planner.reopen")}
          </button>
        </div>
      )}
    </>
  );

  if (!userId) {
    return null; // Don't render the planner if logged out
  }

  const showForm = show === "all";
  const nothingToShow = show === "plan" ? !currentPlan : show === "shopping" && !currentPlan?.shopping_list.length;

  const planForm = (
    <>
      <p className={newForm.intro}>{t("planner.intro")}</p>
      <div className={isMobile ? newForm.fields : `${newForm.fields} ${newForm.panel}`}>
        <div className={newForm.column}>
          {/* Day 1 is this real-world date. */}
          <div className={newForm.row}>
            <label htmlFor="plan-start-date" className={newForm.rowLabel}>
              {t("planner.startDate")}
            </label>
            <input
              id="plan-start-date"
              type="date"
              className={`${newForm.field} ${newForm.inline}`}
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
          <Stepper
            label={t("planner.days")}
            value={days}
            min={1}
            max={7}
            onChange={setDays}
            fewerLabel={t("form.fewerDays")}
            moreLabel={t("form.moreDays")}
          />
          {/* The hint sits OUTSIDE the <label>: a <button> inside a label makes
              it address two controls (the browser hands label clicks to the
              first, and getByLabelText resolves to the hint). */}
          <Stepper
            label={t("planner.mealsPerDay")}
            hint={<InfoHint text={t("planner.mealsPerDayHint")} label={t("planner.mealsPerDayHintLabel")} />}
            value={mealsPerDay}
            min={1}
            max={5}
            onChange={setMealsPerDay}
            fewerLabel={t("form.fewerMeals")}
            moreLabel={t("form.moreMeals")}
          />
          <Stepper
            label={t("planner.people")}
            value={peopleCount}
            min={1}
            max={10}
            onChange={setPeopleCount}
            fewerLabel={t("form.fewerPeople")}
            moreLabel={t("form.morePeople")}
          />
          <SwitchRow
            label={t("planner.customizeDays")}
            note={t("planner.customizeDaysHint")}
            checked={customizeDays}
            onChange={setCustomizeDays}
          />
          {customizeDays && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem", paddingBottom: "12px" }}>
              {Array.from({ length: days }).map((_, dayIdx) => {
                const layout = dayLayouts[dayIdx] ?? userDefaultLayout;
                const expanded = expandedDays.has(dayIdx);
                return (
                  <div
                    key={dayIdx}
                    style={{
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      padding: "0.5rem 0.75rem",
                      // Explicit light SURFACE, so the fixed #666 labels below (and
                      // DayLayoutEditor's) are measured against #fcfcfc in both
                      // themes. `color` is not optional here: without it "Day N"
                      // and the ▼ caret inherit the adaptive default and go
                      // white-on-white in dark mode.
                      backgroundColor: "#fcfcfc",
                      color: "#111",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleDayExpanded(dayIdx)}
                      aria-expanded={expanded}
                      style={{
                        display: "flex",
                        width: "100%",
                        alignItems: "center",
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        padding: 0,
                        fontSize: "0.95rem",
                        // A <button> does NOT inherit `color` — with none set it
                        // uses the UA `buttontext`, and `color-scheme: light dark`
                        // in index.css makes that WHITE under an OS dark theme.
                        // So "Day N" and the caret rendered white on the #fcfcfc
                        // card above (1.03:1) even though the card pins #111.
                        color: "inherit",
                      }}
                    >
                      <span style={{ marginRight: "0.4rem" }}>{expanded ? "▼" : "▶"}</span>
                      <strong>{t("planner.day", { n: dayIdx + 1 })}</strong>
                      {dayDateLabel(startDate, dayIdx, locale) && (
                        <span style={{ marginLeft: "0.5rem", color: "#666", fontSize: "0.85rem", fontWeight: 400 }}>
                          {dayDateLabel(startDate, dayIdx, locale)}
                        </span>
                      )}
                      <span style={{ marginLeft: "0.75rem", color: "#666", fontSize: "0.85rem" }}>
                        {layout.map((mt) => t(`mealType.${mt}` as const)).join(" · ")}
                      </span>
                    </button>
                    {expanded && (
                      <div style={{ marginTop: "0.5rem" }}>
                        <DayLayoutEditor
                          value={layout}
                          onChange={(next) => setDayLayoutAt(dayIdx, next)}
                          ariaLabel={t("planner.dayLayoutLabel", { n: dayIdx + 1 })}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {eaterChoice.members.length > 1 && (
            <div className={newForm.block}>
              <EaterPicker choice={eaterChoice} />
            </div>
          )}
        </div>

        <div className={newForm.column}>
          <label className={newForm.block}>
            <span className={newForm.label}>{t("planner.useUp")}</span>
            <IngredientChipInput
              values={ingredientsToUse}
              onChange={setIngredientsToUse}
              suggestions={fridgeSuggestions}
              placeholder={t("planner.useUpPlaceholder")}
              maxItems={FIELD_LIMITS.ingredientsToUse}
            />
          </label>
          <SwitchRow
            label={t("planner.stockOnly")}
            hint={<InfoHint text={t("planner.stockOnlyHint")} label={t("planner.stockOnlyHintLabel")} />}
            checked={stockOnly}
            onChange={setStockOnly}
          />
          <DietChoice
            dietTypes={dietTypes}
            allergens={allergens}
            onToggleDiet={toggleDietType}
            onToggleAllergen={toggleAllergen}
          />
          <MoreWishes summary={t("form.morePlan")}>
            <div className={newForm.block}>
              <span className={newForm.label}>
                <label htmlFor={tastesId}>{t("planner.tastes")}</label>
                <InfoHint text={t("planner.tastesHint")} label={t("planner.tastesHintLabel")} />
              </span>
              <input
                id={tastesId}
                type="text"
                className={newForm.field}
                value={tastePreferences}
                onChange={(e) => setTastePreferences(e.target.value)}
                placeholder={t("planner.tastesPlaceholder")}
              />
              {/* Free text cannot be hard-capped like the chip inputs (the
                  user is mid-sentence), so say what the server will do. Always
                  rendered, so appearing shifts nothing below (CLS). */}
              <div aria-live="polite" className={`${newForm.note} ${newForm.limit}`}>
                {tasteCount > FIELD_LIMITS.tastePreferences
                  ? t("fields.tastesOverLimit", {
                      max: String(FIELD_LIMITS.tastePreferences),
                      count: String(tasteCount),
                    })
                  : ""}
              </div>
            </div>
            <div className={newForm.block}>
              <span className={newForm.label}>
                <label htmlFor={avoidId}>{t("planner.avoid")}</label>
                <InfoHint text={t("fields.avoidHint")} label={t("fields.avoidHintLabel")} />
              </span>
              <IngredientChipInput
                id={avoidId}
                values={parseList(avoidIngredients)}
                onChange={(next) => setAvoidIngredients(next.join(", "))}
                suggestions={[]}
                placeholder={t("planner.avoidPlaceholder")}
                maxItems={FIELD_LIMITS.avoidIngredients}
              />
            </div>
          </MoreWishes>
        </div>
      </div>

      <div className={newForm.footer}>
        <HealthConsentCheckbox active={needsConsent} />
        <button
          ref={generateRef}
          type="button"
          onClick={handleGenerate}
          disabled={generatePlanMutation.isPending || (needsConsent && !healthConsent)}
          className={isMobile ? `${ui.primary} ${ui.tall} ${newForm.wide}` : ui.primary}
        >
          {generatePlanMutation.isPending ? t("planner.generating") : t("planner.generate")}
        </button>
        {generatePlanMutation.isError && (
          <div role="alert" className={ui.alert}>
            <strong>{t("planner.errorPrefix")}</strong>{" "}
            {generatePlanMutation.error?.message}
          </div>
        )}
      </div>
    </>
  );

  // What was sent, read from the request itself rather than the form, which
  // nothing can change while it is hidden anyway.
  const sentPlan = waiting ? generatePlanMutation.variables : undefined;
  const askedPlan = (sent: NonNullable<typeof sentPlan>): AskedRow[] => {
    const req = sent.request;
    const diets = [
      ...(req.diet_types ?? []).map((d) => t(`diet.${d}` as const)),
      ...(req.allergens ?? []).map((a) => t(`allergen.${a}` as const)),
    ];
    // Without day layouts the server takes the saved default layout, or the
    // count when there is none (the customize-days hint says the same).
    const savedLayout = profile?.default_day_layout ?? [];
    const meals = req.day_layouts
      ? t("generating.perDay")
      : savedLayout.length > 0
        ? savedLayout.map((m) => t(`mealType.${m}` as const)).join(", ")
        : String(req.meals_per_day);
    const start = sent.startDate ? dayTitleLabel(sent.startDate, 0, locale) : null;
    return [
      ...(start ? [{ label: t("generating.start"), value: start }] : []),
      { label: t("generating.length"), value: tn("generating.days", sent.days) },
      { label: t("generating.mealsEachDay"), value: meals },
      { label: t("planner.people"), value: String(req.people_count) },
      ...(req.ingredients_to_use.length > 0
        ? [{ label: t("generating.useUp"), value: req.ingredients_to_use.join(", ") }]
        : []),
      { label: t("generating.stockOnly"), value: t(req.stock_only ? "generating.yes" : "generating.no") },
      { label: t("form.dietTitle"), value: diets.length > 0 ? diets.join(", ") : t("form.dietNone") },
    ];
  };

  return (
    <section style={{ marginBottom: "2rem" }}>
      {nothingToShow && empty}
      <AllergenEditWarning
        warnings={allergenWarnings}
        unchecked={editUnchecked}
        onDismiss={() => {
          setAllergenWarnings([]);
          setEditUnchecked(false);
        }}
      />
      <div hidden={!showForm}>
        <div className={newForm.screen}>
          <div className={newForm.head}>
            <h2 className={newForm.title}>{t("planner.heading")}</h2>
            {/* Either tab leaves an opened plan for that mode's fresh form,
                the highlighted one included: the bar's only way out of it. */}
            <div
              role="tablist"
              aria-label={t("form.modes")}
              className={isMobile ? newForm.modes : `${newForm.modes} ${newForm.modesWide}`}
            >
              {(["cook_now", "plan_ahead"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={effectiveMode === m}
                  className={newForm.mode}
                  onClick={() => {
                    setMode(m);
                    if (initialPlan != null) onExitPlan?.();
                  }}
                >
                  {t(m === "cook_now" ? "planner.cookNow" : "planner.planAhead")}
                </button>
              ))}
            </div>
          </div>
          {effectiveMode === "cook_now" ? <CookNowForm /> : (
            <>
              {/* Hidden, not unmounted: a failed run comes back to the form
                  exactly as it was, folds and half-typed chips included. */}
              <div hidden={sentPlan !== undefined}>
                <div className={newForm.screen}>{planForm}</div>
              </div>
              {sentPlan && (
                <Generating
                  title={t("generating.planTitle")}
                  explainer={t("generating.planExplainer")}
                  rows={askedPlan(sentPlan)}
                  note={t("generating.planNote")}
                />
              )}
            </>
          )}
        </div>
      </div>

      {(effectiveMode === "plan_ahead" || !showForm) && (<>
      {/* Plan Render Output: a confirmed plan is Today's day view (PlanDay),
          a draft its review (PlanDraft), both on the page ground. */}
      {currentPlan && (
        <div
          ref={planContainerRef}
          hidden={nothingToShow}
          style={{ marginTop: showForm ? "2rem" : 0 }}
        >
          <div hidden={show === "shopping"}>
          {/* Regenerate lives in the draft review and un-confirm / reopen in
              Today's menu, so their failures show here: the generate error box
              sits in the form, hidden on Today. */}
          {(regenerateMutation.isError || unconfirmMutation.isError || reopenMutation.isError) && (
            <div role="alert" className={ui.alert}>
              {(regenerateMutation.error ?? unconfirmMutation.error ?? reopenMutation.error)?.message}
            </div>
          )}
          {/* The expired-review dialog closes the moment the user answers, so a
              failed fridge write would otherwise be invisible: the item is not
              binned, the date is not pushed, and the surface that would have
              said so is gone. Self-healing (the item stays past its date and is
              re-offered next finish) is not the same as visible. The waste POST
              is deliberately NOT surfaced here — it is optional metadata whose
              failure changes nothing the user asked for. */}
          {updateFridgeMutation.isError && (
            <div role="alert" className={ui.alert}>
              {/* Not the server's sentence for a refusal ("make your change
                  again"): the dialog that made the change has closed for good. */}
              {updateFridgeMutation.error instanceof ShelfChangedError
                ? t("expired.changedElsewhere")
                : t("expired.saveFailed")}
            </div>
          )}
          {(currentPlan.past_dated_left_out ?? 0) > 0 && (
            <p style={{ fontSize: "0.85em", color: T.fgMuted, margin: "0 0 1rem 0" }}>
              {tn("expired.leftOut", currentPlan.past_dated_left_out ?? 0)}
            </p>
          )}
          {isConfirmed ? (
            <PlanDay
              // Another plan opened here starts on its own today, not on the
              // day the last one was showing (which it may not even have).
              key={currentPlan.plan_id}
              plan={currentPlan}
              isFinished={isFinished}
              isCooked={(d, m) => findEntry(d, m)?.cooked_at != null}
              renderMeal={renderMeal}
              dayExtra={dayExtra}
              menu={planMenu}
            />
          ) : (
            <PlanDraft
              plan={currentPlan}
              startDate={startDate || null}
              locked={lockedMeals}
              onToggleLock={toggleFreeze}
              onRegenerate={handleRegenerate}
              regenerating={regenerateMutation.isPending}
              onConfirm={handleConfirm}
              confirming={confirmMutation.isPending}
              editing={editingMeal}
              renderMeal={renderMeal}
              dayExtra={dayExtra}
            />
          )}
          </div>
          {/* Shopping has its own screen now; Today shows the day only. */}
          {show !== "plan" && currentPlan.shopping_list.length > 0 && (
            <div style={{ marginTop: "1.5rem", padding: "1rem", backgroundColor: "#fff", color: "#111", border: "1px solid #ddd", borderRadius: "6px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem", marginBottom: "0.75rem", flexWrap: "wrap" }}>
                <span style={hintedLabelRow}>
                  <h4 style={{ margin: 0 }}>{t("planner.shoppingList")}</h4>
                  <InfoHint text={t("planner.shoppingListHint")} label={t("planner.shoppingListHintLabel")} />
                </span>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button
                    type="button"
                    onClick={copyShoppingList}
                    aria-label={t("planner.copyLabel")}
                    style={{ ...shoppingListBtn, minWidth: "5.5rem" }}
                  >
                    {copiedList ? t("planner.copied") : t("planner.copy")}
                  </button>
                  {canShareList && (
                    <button
                      type="button"
                      onClick={shareShoppingList}
                      aria-label={t("planner.shareLabel")}
                      style={shoppingListBtn}
                    >
                      {t("planner.share")}
                    </button>
                  )}
                </div>
              </div>
              <ul style={{ margin: 0, padding: 0, listStyle: "none", fontSize: "0.9em" }}>
                {currentPlan.shopping_list.map((item, i) => {
                  const checked = checkedItems.has(i);
                  return (
                    <li key={i} style={{ marginBottom: "0.25rem" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleShoppingItem(i)}
                          aria-label={`Mark ${item.name} as bought`}
                        />
                        {(() => {
                          // The shopping list is where a piece count earns its
                          // keep: "8 eggs" is what you count into the trolley,
                          // "480g" is not. Exact grams stay in the title, since
                          // the count comes from a typical piece weight.
                          const a = formatAmount(item.quantity_grams, item.canonical_name, showPieces);
                          return (
                            <span
                              title={a.isPieces ? a.exactGrams : undefined}
                              style={{ textDecoration: checked ? "line-through" : "none", color: checked ? "#6b7280" : "inherit" }}
                            >
                              {item.name} — {a.text}
                            </span>
                          );
                        })()}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {/* Last in the plan block: it appears when the figures arrive, and
              anywhere above the cards or the shopping list it would shift
              controls the user may be reaching for. A Cook Now plan needs no
              line (it never shows figures anywhere). */}
          {show !== "shopping" && nutritionDays && nutrition && <NutritionSources days={nutritionDays} source={nutrition.source} />}
          {show !== "shopping" && showNutrition && nutrition && !nutrition.available &&
            (nutrition.unavailable_reason === "infant" || nutrition.unavailable_reason === "health_data_removed") && (
            <p style={{ fontSize: "0.85em", color: T.fgMuted, margin: "1rem 0 0 0" }}>
              <span style={hintedLabelRow}>
                {t("nutrition.unavailable")}
                <InfoHint
                  text={t(nutrition.unavailable_reason === "infant"
                    ? "nutrition.unavailableInfantHint"
                    : "nutrition.unavailableRemovedHint")}
                  label={t("nutrition.unavailableHintLabel")}
                />
              </span>
            </p>
          )}
        </div>
      )}
      </>)}

      {expiredReview && (
        <ExpiredReviewDialog
          items={expiredReview}
          onApply={handleExpiredApply}
          onSkip={() => setExpiredReview(null)}
          applying={updateFridgeMutation.isPending}
        />
      )}
    </section>
  );
}
