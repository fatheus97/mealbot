import { Fragment, useState, useCallback, useMemo, useRef, useEffect, useId, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import type { AllergenWarning } from "../types";
import { AllergenEditWarning } from "./AllergenEditWarning";
import { useAuth } from "../contexts/AuthContext";
import { useHasTimer } from "../contexts/CookTimerContext";
import { useHomeMeals } from "../hooks/useHomeMeals";
import { useIsMobile, useIsWide } from "../hooks/useIsMobile";
import { useUseUpChips } from "../hooks/useUseUpChips";
import { useTodayISO } from "../hooks/useTodayISO";
import { useGeneratePlan, useDishAgain, useDishesAgain, useConfirmPlan, useUnconfirmPlan, useMealEntries, useCookMeal, useUncookMeal, useReopenPlan, useFavoriteMeal, useUpdateMeal, useFridge, useUserProfile, usePlanList, useOpenPlanData, usePlanNutrition, useDraftShopping } from "../hooks/useServerState";
import { MealCard } from "./MealCard";
import { AddMeal } from "./AddMeal";
import { MissingIngredients, type SuggestedRecipe } from "./MissingIngredients";
import { MoveMeal } from "./MoveMeal";
import { RememberDish } from "./RememberDish";
import { RestButton } from "./Rests";
import { missingFromMeal } from "../api";
import { PlanDay } from "./PlanDay";
import { PlanDraft } from "./PlanDraft";
import { WishInstead } from "./WishInstead";
import { currentView, navigate, useView } from "../navigation/view";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import { useEnoughAtHome } from "./EnoughAtHome";
import { DietChoice, MoreWishes, Stepper, SwitchRow } from "./NewFormParts";
import { TastesLink } from "./Tastes";
import { T } from "../theme/tokens";
import { DayNutritionLine, DayNutritionPlaceholder, NutritionSources } from "./MealNutrition";
import { IngredientChipInput } from "./IngredientChipInput";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { DayLayoutEditor } from "./DayLayoutEditor";
import { useI18n } from "../i18n";
import { CookNowForm } from "./CookNowForm";
import { NotCookedFor, WhoEats } from "./EaterPicker";
import { EndedPlanNotice } from "./EndedPlanNotice";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { NotChecked } from "./NotChecked";
import { headCount, savedAbout, useEaterChoice } from "../hooks/useEaterChoice";
import type { PlanSpot, TodayAsk } from "../hooks/useOpenPlan";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { HomeMeals } from "./HomeMeals";
import { InfoHint } from "./InfoHint";
import { DraftShoppingList, SharedShoppingList } from "./ShoppingList";
import { parseList, usePreferencesStore } from "../store/usePreferencesStore";
import { DAY_OF, type MealType } from "../constants/mealTypes";
import type { MealPlanRequest, MealPlanResponse, PlannedMeal } from "../types";
import { ConflictError, PaywallError } from "../utils/httpError";
import { addDaysISO, dayDateLabel, dayTitleLabel, isDayOver, planDayIndex, todayISO } from "../utils/planDates";
import { Generating, type AskedRow } from "./Generating";
import { focusIfLost, planCalls, useWaitScreen } from "../hooks/useWait";
import { FinishPlan } from "./FinishPlan";
import { FloatingAlert } from "./FloatingAlert";
import { plannableNames } from "../utils/expiry";
import { leftoverSourceLabel, leftoverStorageOf, mealsCookedFor, storageOf } from "../utils/leftovers";
import { listFor, NO_TASTES } from "../utils/tastes";
import { canSaveMeals, eatenAt, firstMealSaved, removeCookedMeal, saveCookedMeal } from "../health/appleHealth";
import { useHealthStore } from "../store/useHealthStore";
import { thisShop } from "../appstore/mealbotStore";
import { Toast } from "./auth/Toast";

// Fallback seed for a single day when the user has no saved default layout.
// main_course is the least opinionated single-meal day; the editor lets the
// user add slots from there.
const FALLBACK_DAY: MealType[] = ["main_course"];

/** For the plan's error, above the plan: Confirm is below all its days. */
const intoView = (box: HTMLElement | null) => box?.scrollIntoView({ block: "nearest" });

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

/** Confirmed, not finished, and `day` is one of its days. */
function covers(plan: MealPlanResponse, day: string): boolean {
  return plan.confirmed === true && plan.finished_at == null
    && planDayIndex(plan.start_date, day, plan.days.length) !== null;
}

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

interface MealPlannerProps {
  initialPlan?: MealPlanResponse | null;
  // Invoked when the user switches mode while viewing an opened plan, so
  // the parent can clear openedPlan and MealPlanner remounts cleanly with
  // no initialPlan. Optional so the non-opened path works without a prop.
  onExitPlan?: () => void;
  /** Told the confirmed plan this planner holds (null: none, or a draft), so
   *  the desktop sidebar can mark it among the plans. */
  onShownPlan?: (planId: number | null) => void;
  /** Told how many lines the open draft's list has (null: no draft open, or
   *  not loaded), for the panel's tab ("Nákup · 13", board D-Draft). Asked
   *  only while there is a panel. */
  onDraftShopping?: (lines: number | null) => void;
  /** The meal an open landed on (a calendar chip): Today and the draft
   *  review turn to its day. Ignored for any other plan. */
  spot?: PlanSpot | null;
  /** What the user last asked Today for. */
  asked?: TodayAsk | null;
  /**
   * Which part this screen shows (docs/visual-remake-build.md, step 3). ONE
   * instance serves New ("all": the forms, their wait, then the result in
   * their place), Today ("plan": the open plan) and Shopping ("shopping": its
   * list), so a running generation and form input survive moving
   * between them; two instances would also fight over the persisted form store.
   */
  show?: "all" | "plan" | "shopping";
  /** What Today ("plan") shows with no plan open. Shopping always has a
   *  list, the draft's or the household's, each with its own empty line. */
  empty?: ReactNode;
  /** The right panel's slot on a wide computer: the shopping list lives
   *  there instead of on a screen of its own. */
  panel?: HTMLElement | null;
}

export function MealPlanner({ initialPlan, onExitPlan, onShownPlan, onDraftShopping, spot = null, asked = null, show = "all", empty, panel = null }: MealPlannerProps) {
  const { userId, healthConsent, onboardingCompleted } = useAuth();
  // Who this plan is for (EaterPicker).
  const eaterChoice = useEaterChoice();
  const { t, tn, locale } = useI18n();
  const isMobile = useIsMobile();
  const generatePlanMutation = useGeneratePlan();
  const generateRef = useRef<HTMLButtonElement>(null);
  const draftTitleRef = useRef<HTMLHeadingElement>(null);
  const dayTitleRef = useRef<HTMLHeadingElement>(null);
  const introRef = useRef<HTMLParagraphElement>(null);
  const wait = useWaitScreen(generatePlanMutation, generateRef, draftTitleRef);
  // New is the form, its wait, then the draft in the form's place
  // (docs/visual-remake-inventory.md), not under it, below a phone's fold.
  // A plan opened from elsewhere is Today's, and so is one confirmed: New
  // shows the form for it.
  const [showResult, setShowResult] = useState(false);
  const dishAgainMutation = useDishAgain();
  const confirmMutation = useConfirmPlan();
  const unconfirmMutation = useUnconfirmPlan();
  const cookMutation = useCookMeal();
  const uncookMutation = useUncookMeal();
  const reopenMutation = useReopenPlan();
  const favoriteMutation = useFavoriteMeal();
  const updateMealMutation = useUpdateMeal();
  // Its own: the editor shows how updateMealMutation went.
  const takeOverMutation = useUpdateMeal();

  // Which meal (if any) is currently open in the inline editor, keyed by
  // "day-meal" (0-based, matching the render indices).
  const [editingMeal, setEditingMeal] = useState<string | null>(null);
  // The meal as the editor opened on it: the plan is read again under it.
  const editedFrom = useRef<PlannedMeal | null>(null);
  // Allergens the user's own edit reintroduced. Warn, never block — this is
  // their recipe and their declared allergy; the save has already happened.
  const [allergenWarnings, setAllergenWarnings] = useState<AllergenWarning[]>([]);
  const [editUnchecked, setEditUnchecked] = useState(false);
  /** The meal ("day-meal") the two are about. */
  const warnedOf = useRef<string | null>(null);
  // Which meal (if any) is open in real-time cooking mode, same "day-meal" key.
  const [cookingMeal, setCookingMeal] = useState<string | null>(null);
  // The meal "something's missing" is open on, as it was then.
  const [missingFrom, setMissingFrom] = useState<
    { at: string; meal: PlannedMeal; entryId: number | null; view: string } | null
  >(null);

  // Derive initial state directly from the initialPlan prop. The parent
  // (App.tsx) remounts this component via its `key` on every plan it opens
  // (unless this one already holds it), so prop→state sync via useEffect is
  // unnecessary and was flagged by react-hooks/set-state-in-effect.
  // Only a generate and useOpenPlanData's answer (below) set it: an action on
  // the plan writes its change into that query, never here.
  const [currentPlan, setCurrentPlan] = useState<MealPlanResponse | null>(initialPlan ?? null);
  const isConfirmed = currentPlan?.confirmed ?? false;
  const isFinished = currentPlan?.finished_at != null;
  const dishesAgain = useDishesAgain(currentPlan);
  // The window of the third tap on one dish's arrow, and what they wrote there.
  const [askedAgain, setAskedAgain] = useState<{ day: number; meal: number } | null>(null);
  const [saidAgain, setSaidAgain] = useState<Readonly<Record<string, string>>>({});
  // Calendar start date (YYYY-MM-DD) sent at generation and, for a draft, at
  // confirm. Until the user picks one it is the held draft's own date (the form
  // dates a draft until Confirm saves it), else today: never a confirmed plan's
  // date, nor the day this screen mounted. "" is a cleared field: unscheduled.
  const today = useTodayISO();
  const [pickedStartDate, setStartDate] = useState<string | null>(null);
  const startDate = pickedStartDate ?? (isConfirmed ? null : currentPlan?.start_date) ?? today;
  // /app/recipe is a meal of the open plan (PlanDay) or of the draft
  // (PlanDraft). With no plan to show (a reload drops the open plan) a phone
  // would get a screen with no bars and no way back, so it is Today.
  const view = useView();
  useEffect(() => {
    if (view === "recipe" && !currentPlan) navigate("today", { replace: true });
  }, [view, currentPlan]);
  // Stable ids so each hinted label can bind to its field with htmlFor: a
  // wrapping label could not hold an InfoHint as well (see the planForm).
  const tastesId = useId();
  const avoidId = useId();
  const useUpId = useId();

  // Scroll the rendered plan into view when the component mounts with an
  // opened plan (via App.tsx's key-based remount on Open). Only on mount: a
  // plan generated here takes the form's place, and the page goes to its top
  // instead (useWaitScreen).
  const planContainerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (initialPlan != null) {
      planContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [initialPlan]);

  const { data: fridgeItems } = useFridge(userId);
  const { data: profile } = useUserProfile(userId);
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

  const planId = currentPlan?.plan_id ?? null;
  const busy = editingMeal !== null || cookingMeal !== null;
  // The finish screen (FinishPlan), open from Today's ⋯ menu.
  const [finishOpen, setFinishOpen] = useState(false);
  // Not to be taken from under: a meal, the finish screen, or a recipe whose
  // timer still leads back to it (cookStorageKey).
  const timerOn = useHasTimer(`cookmode:${planId}:`);
  const held = busy || finishOpen || timerOn;
  // Today is the day's own plan (docs/visual-remake-inventory.md): the
  // confirmed, unfinished one that covers today, newest first. Holding no plan,
  // or a confirmed one that is not it, it looks for that one and takes it into
  // this planner (App's open would remount it and drop the New form). A draft
  // stays, whatever its dates: it is under review, and would look lost. So does
  // a plan the user put here (opened, confirmed or finished), until they ask
  // for Today again: its tab, a fresh load, or the app opened on another day.
  // Not while a new plan is being made: it would take the place of this one
  // mid-edit or mid-cook.
  const [chosen, setChosen] = useState(initialPlan != null);
  const [seenAsk, setSeenAsk] = useState(asked);
  const [dayTurn, setDayTurn] = useState(0);
  if (asked !== seenAsk) {
    setSeenAsk(asked);
    if (asked?.again && !held && currentPlan && covers(currentPlan, today)) setDayTurn(dayTurn + 1);
    // A tap made while a meal is under way only shows the meal: it must not
    // take the plan away later, on Save.
    setChosen(asked?.planId != null || (chosen && held));
  }
  useEffect(() => {
    let left = todayISO();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") left = todayISO();
      else if (left !== todayISO()) setChosen(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const planList = usePlanList(userId);
  const plans = Array.isArray(planList.data) ? planList.data : [];
  const lookForRunning = show === "plan" && !generatePlanMutation.isPending
    && (currentPlan === null
      || (isConfirmed && !covers(currentPlan, today) && !chosen && !held && view !== "recipe"));
  // Holding nothing, a draft whose days are not over stands in: one made just
  // before the page was closed or reloaded would look lost.
  const runningId = lookForRunning
    ? ((plans.find((p) => p.status !== "draft" && p.status !== "finished"
        && planDayIndex(p.start_date, today, p.days) !== null)
      ?? (currentPlan === null
        ? plans.find((p) => p.status === "draft" && p.start_date !== null && addDaysISO(p.start_date, p.days) > today)
        : undefined))?.id ?? null)
    : null;
  // The plan on screen is the server's (useOpenPlanData): confirmed, moved,
  // edited, finished or deleted, here or by a partner. One that is gone,
  // confirmed or no longer confirmed waits while a meal is edited or cooked: it
  // would take what was typed and the steps with it.
  const { data: heldPlan, dataUpdatedAt: heldReadAt, refetch: readHeldAgain } = useOpenPlanData(planId, currentPlan);
  const runningRead = useOpenPlanData(runningId, null);
  const runningPlan = runningRead.data;
  // Chosen from the list, which can be days old on a page left open: one that
  // was finished or un-confirmed since is not taken.
  const serverPlan = runningPlan && (covers(runningPlan, today) || (currentPlan === null && !runningPlan.confirmed))
    ? runningPlan : heldPlan;
  const { data: mealEntries, refetch: readEntriesAgain } = useMealEntries(isConfirmed ? planId : null, cookingMeal === null);
  // A partner un-confirmed the plan and confirmed it again: its meals have new
  // entries, and none of the ones read before.
  const entriesOld = mealEntries !== undefined
    && (currentPlan?.entry_ids?.flat().some((id) => id !== null && !mealEntries.some((e) => e.id === id)) ?? false);
  useEffect(() => {
    if (entriesOld) void readEntriesAgain();
  }, [entriesOld, readEntriesAgain]);
  // The entry of a meal on screen. A plan with no ids, just confirmed or kept
  // offline from before them, finds it by place (1-based in entries) and name.
  const entryIdAt = (dayIdx: number, mealIdx: number) =>
    currentPlan?.entry_ids?.[dayIdx]?.[mealIdx] ?? mealEntries?.find((e) =>
      e.day_index === dayIdx + 1 && e.meal_index === mealIdx + 1
      && e.name === currentPlan?.days[dayIdx]?.meals[mealIdx]?.name)?.id ?? null;
  // So does one in which that meal, or the one something is missing for, stands
  // somewhere else. That question only on its own screen: Back on a phone
  // leaves it open behind the others.
  const askedFor = missingFrom?.view === view && serverPlan?.plan_id === planId ? missingFrom?.at : undefined;
  const [busyDay, busyMeal] = (editingMeal ?? cookingMeal ?? askedFor ?? "").split("-").map(Number);
  const busyId = entryIdAt(busyDay, busyMeal);
  const takesPlanAway = (busy && serverPlan?.confirmed !== isConfirmed)
    || (busyId !== null && serverPlan?.confirmed && serverPlan.entry_ids
      && serverPlan.entry_ids[busyDay]?.[busyMeal] !== busyId);
  if (serverPlan !== undefined && serverPlan !== currentPlan && !takesPlanAway) {
    setCurrentPlan(serverPlan);
    // Nothing left to finish.
    if (!serverPlan?.confirmed || serverPlan.finished_at != null) setFinishOpen(false);
    if (serverPlan?.confirmed) setAskedAgain(null);
    else setMissingFrom(null);
    if (serverPlan?.plan_id !== planId) {
      setChosen(false);
      setShowResult(false);
      setEditingMeal(null);
      setMissingFrom(null);
      setAskedAgain(null);
      setSaidAgain({});
      setAllergenWarnings([]);
      setEditUnchecked(false);
    }
    // A draft moved in the calendar: the date picked in the form is the old
    // one. Beside a confirmed plan it is the next plan's, and stays, unless
    // that plan is un-confirmed: Confirm would move it to the next one's date.
    const unconfirmed = isConfirmed && serverPlan?.confirmed === false;
    const movedDraft = currentPlan !== null && !isConfirmed && serverPlan?.start_date !== currentPlan.start_date;
    if (unconfirmed || movedDraft) setStartDate(null);
  }
  // The list heard first of a finish, a reopen or a move made elsewhere (it is
  // read again on every screen that shows it, and after a Confirm, which keeps
  // a date moved elsewhere): read the plan itself again.
  const listed = plans.find((p) => p.id === planId);
  const listKnowsMore = listed !== undefined && planList.dataUpdatedAt > heldReadAt
    && ((listed.finished_at != null) !== isFinished || listed.start_date !== (currentPlan?.start_date ?? null));
  useEffect(() => {
    if (listKnowsMore) void readHeldAgain();
  }, [listKnowsMore, readHeldAgain]);
  const findingPlan = lookForRunning && (planList.isPending || (runningId !== null && runningRead.isPending));
  // Said here, and not as no plan: `empty` reads the list as well, and mounting
  // a reader of a failed query asks again, which would bring "loading" back in
  // its place, then `empty`, and so on, twice a second.
  const planNotRead = lookForRunning && (planList.isLoadingError || runningRead.isLoadingError);
  // A draft too: the sidebar lists your drafts, and opening the one held here
  // must show it as it is, unsaved locks included, not reload it.
  useEffect(() => {
    onShownPlan?.(planId);
  }, [onShownPlan, planId]);
  const draftId = currentPlan && !isConfirmed ? planId : null;
  // The same query as the list's own: one request between them.
  const draftLines = useDraftShopping(panel ? draftId : null, today).data?.length ?? null;
  useEffect(() => {
    onDraftShopping?.(panel ? draftLines : null);
  }, [onDraftShopping, panel, draftLines]);
  // Opt-in (Settings): while off, nothing renders, and the query runs only in
  // the phone apps, where a cooked meal goes to the phone's health data either way. Read
  // from the profile query, not an AuthContext mirror, so a Settings save shows
  // on the open plan without a reload.
  const showNutrition = profile?.show_nutrition ?? false;
  const healthOn = useHealthStore((s) => s.on);
  const { data: nutrition, isLoading: nutritionLoading } = usePlanNutrition(planId, currentPlan?.content_version ?? null, showNutrition || (canSaveMeals() && healthOn));
  // What shows is gated on the setting too: a disabled query still hands back
  // its cached answer, which would outlive switching it off.
  const mealFigures = nutrition?.available ? nutrition.days : null;
  const nutritionDays = showNutrition ? mealFigures : null;

  // Bind to Global Zustand Store
  const {
    days, setDays,
    dietTypes, allergens, toggleDietType, toggleAllergen,
    avoidTraces, setAvoidTraces,
    mealsPerDay, setMealsPerDay,
    peopleCount: byHand, peopleCountFor, setPeopleCount,
    tastePreferences, setTastePreferences,
    avoidIngredients, setAvoidIngredients,
    stockOnly, setStockOnly,
    mode, setMode,
  } = usePreferencesStore();
  const peopleCount = headCount(eaterChoice, byHand, peopleCountFor);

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
  // "Use these first" for THIS generation, never saved: prefilled from the
  // fridge's use-soon food (B6), kept outside this component, which remounts
  // on every plan opened. The right panel's "+" adds here while the form is
  // on screen.
  const isWide = useIsWide();
  const { chips: ingredientsToUse, setChips: setIngredientsToUse, soon } = useUseUpChips(
    "plan_ahead",
    view === "new" && effectiveMode === "plan_ahead" && !wait.shown && !showResult,
  );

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

  const tasteCount = parseList(tastePreferences).length;
  // Diets, allergens and ingredients to avoid need explicit consent before
  // they are sent (HealthConsentCheckbox; the server 403s without it).
  const carriesHealthData =
    dietTypes.length > 0 || allergens.length > 0 || parseList(avoidIngredients).length > 0;
  // So does what you saved about whoever is ticked, yourself included (EaterPicker).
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
      traces: avoidTraces ? allergens : [],
      ...eaterChoice.request,
      meals_per_day: mealsPerDay,
      people_count: peopleCount,
      past_meals: [],
      ...homeMeals.request,
      // Only send day_layouts when the user has opted into per-day
      // customization — otherwise backend falls back to user.default_day_layout
      // or the legacy meals_per_day path.
      day_layouts: customizeDays
        ? resizeLayouts(dayLayouts, days, userDefaultLayout)
        : null,
    };

    setCurrentPlan(null);
    setSaidAgain({});
    // An editor left open on the old plan would hold the new draft's Confirm
    // with nothing on screen to close it. The finish screen,
    // left by the system's Back, would open over the new plan, and so would
    // "something's missing".
    setEditingMeal(null);
    setFinishOpen(false);
    setMissingFrom(null);
    // An edit notice describes the plan being replaced, not the new one.
    setAllergenWarnings([]);
    setEditUnchecked(false);
    generatePlanMutation.mutate({ userId, days, startDate, request }, {
      onSuccess: (data) => {
        setCurrentPlan(data);
        // The draft has that date now, so it is no change to the draft. A
        // cleared one stays cleared: a draft without a date would show today's.
        setStartDate((picked) => (picked === "" ? "" : null));
        setShowResult(true);
      },
    });
  };

  // The form comes back as it was left, read from its top. The draft stays
  // the one held, on Today and in the plans. Committed first, so the intro
  // is on screen to take the focus.
  const backToForm = () => {
    flushSync(() => setShowResult(false));
    introRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };

  // The plan is read again, and may be confirmed by now: it stays here, with
  // the reason, also on a day that has a plan of its own.
  const keepAfterConflict = (error: Error) => {
    if (error instanceof ConflictError) setChosen(true);
  };

  // As the server reads it: the saved layout before the count.
  const everyDay: MealType[] = profile?.default_day_layout?.length
    ? profile.default_day_layout
    : DAY_OF[Math.min(Math.max(mealsPerDay, 1), DAY_OF.length) - 1];
  const homeMeals = useHomeMeals(
    customizeDays ? resizeLayouts(dayLayouts, days, userDefaultLayout) : Array.from({ length: days }, () => everyDay),
    stockOnly,
  );
  const atHome = useEnoughAtHome({
    on: stockOnly,
    people: peopleCount,
    asked: homeMeals.asked,
    plan: true,
  });

  const makeAgain = (day: number, meal: number, wish?: string) => {
    if (!planId || !currentPlan) return;
    const at = `${day}-${meal}`;
    // The promise, not the callbacks of mutate(): those run for the last tap only.
    dishAgainMutation.mutateAsync({
      planId, day, meal, dish: currentPlan.days[day].meals[meal].name, wish: wish || undefined, startDate: pickedStartDate || undefined,
    }).then(() => {
      // What was said of an edited meal goes with that meal, and no other.
      if (warnedOf.current !== at) return;
      setAllergenWarnings([]);
      setEditUnchecked(false);
    }, keepAfterConflict);
  };

  // At once, without a question. Only when that did not do twice, they are asked.
  const handleAgain = (day: number, meal: number) => {
    if ((currentPlan?.days[day].meals[meal].tried?.length ?? 0) < 2) makeAgain(day, meal);
    else setAskedAgain({ day, meal });
  };
  const askedDish = askedAgain && !isConfirmed ? currentPlan?.days[askedAgain.day]?.meals[askedAgain.meal] : undefined;

  const handleConfirm = () => {
    if (!currentPlan?.plan_id) return;
    // The last choice wins: a date picked here is sent. One nobody touched here
    // may be behind a move in the calendar, by a partner or on another device,
    // so the plan keeps the server's. A plan without one takes the one shown.
    const chosenDate = pickedStartDate ?? (currentPlan.start_date ? null : startDate);
    confirmMutation.mutate({ planId: currentPlan.plan_id, startDate: chosenDate, contentVersion: currentPlan.content_version }, {
      onError: keepAfterConflict,
      onSuccess: () => {
        // A confirmed plan is Today's: Confirm on New goes on to Today with it
        // ("Potvrdit jídelníček, then Dnes", docs/visual-remake-inventory.md),
        // and New has the form for the next plan. A user who has left New
        // meanwhile stays where they are. Committed at once, so Today's day is
        // on screen to take the focus from Confirm, which went with the draft.
        const onNew = currentView() === "new";
        flushSync(() => {
          // The plan has its date now; the form's next plan starts today.
          setStartDate(null);
          setShowResult(false);
          setChosen(true);
          if (onNew) navigate("today");
        });
        focusIfLost(dayTitleRef.current, true);
      },
    });
  };

  const handleUnconfirm = () => {
    if (planId) unconfirmMutation.mutate(planId);
  };

  const handleReopen = () => {
    if (planId) reopenMutation.mutate(planId);
  };

  // By its id: the list of entries can be older or newer than the plan, and a
  // moved meal has another place in it.
  const findEntry = (dayIdx: number, mealIdx: number) =>
    mealEntries?.find((e) => e.id === entryIdAt(dayIdx, mealIdx)) ?? null;

  // Cook mode's saved steps and timers go with the meal, wherever it moves.
  const cookKeyAt = (dayIdx: number, mealIdx: number) =>
    `cookmode:${planId}:${entryIdAt(dayIdx, mealIdx) ?? `${dayIdx}:${mealIdx}`}`;

  // The figures can be of a plan newer than the one on screen, when that one
  // waits (takesPlanAway): by entry too, and by place while there are no ids.
  const figuresAt = (dayIdx: number, mealIdx: number) => {
    const id = entryIdAt(dayIdx, mealIdx);
    const ids = nutrition?.entry_ids;
    return (id === null || !ids
      ? mealFigures?.[dayIdx]?.meals[mealIdx]
      : mealFigures?.flatMap((d) => d.meals)[ids.flat().indexOf(id)]) ?? null;
  };

  const handleFavoriteToggle = (dayIdx: number, mealIdx: number, next: boolean) => {
    if (!planId) return;
    const entry = findEntry(dayIdx, mealIdx);
    if (!entry) return;
    favoriteMutation.mutate({ planId, mealEntryId: entry.id, isFavorite: next });
  };

  // In the phone apps a cooked serving goes to Apple Health or Health Connect; in a browser
  // this does nothing (health/appleHealth.ts).
  const [healthTold, setHealthTold] = useState(false);
  const [moving, setMoving] = useState<{ planId: number; entryId: number; name: string } | null>(null);
  const [another, setAnother] = useState<{ planId: number; entryId: number } | null>(null);
  // The dish made by their own words, for "remember it?".
  const [wished, setWished] = useState<Omit<ComponentProps<typeof RememberDish>, "onClose"> | null>(null);
  // Its place now: somebody else can have moved it.
  const anotherDay = another?.planId === planId ? currentPlan?.entry_ids?.findIndex((d) => d.includes(another.entryId)) ?? -1 : -1;
  // One notice for all, so that a second one never lies over the first.
  const [planChange, setPlanChange] = useState<string | null>(null);
  const recordCooked = async (dayIdx: number, mealIdx: number, entry: { id: number; name: string; meal_type: string }) => {
    const start = currentPlan?.start_date;
    const at = eatenAt(start ? addDaysISO(start, dayIdx) : null, entry.meal_type, new Date());
    const saved = await saveCookedMeal(entry.id, entry.name, figuresAt(dayIdx, mealIdx), at);
    if (saved && firstMealSaved()) setHealthTold(true);
  };

  const handleCookToggle = (dayIdx: number, mealIdx: number) => {
    if (!planId) return;
    const entry = findEntry(dayIdx, mealIdx);
    if (!entry) return;

    if (entry.cooked_at) {
      setHealthTold(false); // "is now in Health Connect" is not true any more
      uncookMutation.mutate(
        { planId, mealEntryId: entry.id },
        { onSuccess: () => void removeCookedMeal(entry.id) },
      );
    } else {
      cookMutation.mutate(
        { planId, mealEntryId: entry.id },
        { onSuccess: () => void recordCooked(dayIdx, mealIdx, entry) },
      );
    }
  };

  const handleSaveEdit = (dayIdx: number, mealIdx: number, updated: PlannedMeal) => {
    if (!currentPlan?.plan_id) return;
    const id = entryIdAt(dayIdx, mealIdx);
    const onScreen = currentPlan.days[dayIdx]?.meals[mealIdx];
    const inPlace = heldPlan?.days[dayIdx]?.meals[mealIdx];
    // Its entry is gone when the plan was confirmed anew since: then only the
    // same meal in its place may be saved over.
    const newest = id === null ? inPlace
      : heldPlan?.days.flatMap((d) => d.meals)[heldPlan.entry_ids?.flat().indexOf(id) ?? -1]
        ?? (inPlace?.name === onScreen?.name ? inPlace : onScreen);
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
          seen: editedFrom.current ?? newest,
          meal_entry_id: id,
        },
      },
      {
        // Told that the meal changed, and what Save does now: it goes over the
        // newest one read, also while that plan waits for the editor to close.
        onError: (error) => {
          if (error instanceof ConflictError) editedFrom.current = null;
        },
        onSuccess: (serverMeal) => {
          warnedOf.current = `${dayIdx}-${mealIdx}`;
          setAllergenWarnings(serverMeal.allergen_warnings ?? []);
          setEditUnchecked(serverMeal.health_data_removed === true);
          setEditingMeal(null);
        },
      },
    );
  };

  // "Something's missing": the recipe rewritten without it takes the meal's place.
  const takeOver = async (
    dayIdx: number, mealIdx: number, { meal: seen, entryId }: NonNullable<typeof missingFrom>, suggested: SuggestedRecipe,
  ) => {
    if (!planId) return;
    const { name, ingredients, steps, total_time_minutes } = suggested.recipe;
    const saved = await takeOverMutation.mutateAsync({
      planId,
      dayIndex: dayIdx,
      mealIndex: mealIdx,
      body: { name, ingredients, steps, total_time_minutes, seen, suggestion_id: suggested.suggestion_id, meal_entry_id: entryId },
    });
    warnedOf.current = `${dayIdx}-${mealIdx}`;
    setAllergenWarnings(saved.allergen_warnings ?? []);
    setEditUnchecked(saved.health_data_removed === true);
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
        localStorage.removeItem(cookKeyAt(dayIdx, mealIdx));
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
      cookMutation.mutate(
        { planId, mealEntryId: entry.id },
        { onSuccess: () => { finish(); void recordCooked(dayIdx, mealIdx, entry); } },
      );
    }
  };

  // One meal's recipe card, for the draft list and for Today alike.
  const renderMeal = (idx: number, mealIdx: number) => {
    if (!currentPlan) return null;
    const meal = currentPlan.days[idx].meals[mealIdx];
    const entry = findEntry(idx, mealIdx);
    const isCooked = entry?.cooked_at != null;
    const isEditing = editingMeal === `${idx}-${mealIdx}`;
    const isCooking = cookingMeal === `${idx}-${mealIdx}`;
    const failed = (tap: typeof cookMutation) => tap.isError && tap.variables.mealEntryId === entry?.id;
    return (
      <Fragment key={mealIdx}>
      <MealCard
        meal={meal}
        entry={entry}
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
        cookStorageKey={cookKeyAt(idx, mealIdx)}
        nutrition={showNutrition ? figuresAt(idx, mealIdx) : null}
        nutritionSource={nutrition?.source ?? null}
        nutritionPending={showNutrition && nutritionLoading}
        traces={currentPlan.traces}
        people={currentPlan.people_count}
        meals={mealsCookedFor(currentPlan, idx, mealIdx)}
        cookTogglePending={cookMutation.isPending || uncookMutation.isPending}
        cookPending={cookMutation.isPending}
        favoritePending={favoriteMutation.isPending}
        savePending={updateMealMutation.isPending}
        saveError={
          updateMealMutation.isError
            ? (updateMealMutation.error?.message ?? t("planner.saveFailed"))
            : null
        }
        cookFailed={failed(cookMutation)}
        uncookFailed={failed(uncookMutation)}
        onAgain={() => handleAgain(idx, mealIdx)}
        again={dishesAgain.get(`${idx}-${mealIdx}`)}
        onCookToggle={() => handleCookToggle(idx, mealIdx)}
        // Not of leftovers: warmed up once, they are not kept again.
        rest={entry?.cooked_at && !meal.leftover_of ? <RestButton mealEntryId={entry.id} dayOver={isDayOver(currentPlan?.start_date, idx, today)} /> : null}
        onStartEdit={() => {
          // The last edit's refusal is not about this one.
          if (updateMealMutation.isError) updateMealMutation.reset();
          editedFrom.current = meal;
          setEditingMeal(`${idx}-${mealIdx}`);
        }}
        onCancelEdit={() => setEditingMeal(null)}
        onSave={(updated) => handleSaveEdit(idx, mealIdx, updated)}
        onMissing={() => setMissingFrom({ at: `${idx}-${mealIdx}`, meal, entryId: entryIdAt(idx, mealIdx), view })}
        isToday={planDayIndex(currentPlan.start_date, today, currentPlan.days.length) === idx}
        onMove={planId && entry && !meal.leftover_of
          ? () => setMoving({ planId, entryId: entry.id, name: meal.name }) : undefined}
        // Not where the server keeps the meal, for its star. Nor on a day that
        // is over, whose food nobody buys (as "Add a meal" in PlanDay).
        onAnother={planId && entry && !entry.is_favorite && !meal.leftover_of && !isDayOver(currentPlan.start_date, idx, today)
          ? () => setAnother({ planId, entryId: entry.id }) : undefined}
        onStartCooking={() => {
          cookMutation.reset(); // clear any prior cook error so it can't bleed into this session
          setEditingMeal(null);
          setCookingMeal(`${idx}-${mealIdx}`);
        }}
        onStopCooking={() => setCookingMeal(null)}
        onFinishCooking={() => handleFinishCooking(idx, mealIdx)}
        onFavoriteToggle={(next) => handleFavoriteToggle(idx, mealIdx, next)}
      />
      {planId && missingFrom?.at === `${idx}-${mealIdx}` && (
        <MissingIngredients
          ingredients={missingFrom.meal.ingredients}
          starred={entry?.is_favorite ?? false}
          feedsLeftovers={leftoverStorageOf(currentPlan, idx, mealIdx) != null}
          ask={(asked) => missingFromMeal(planId, idx, mealIdx, { ...asked, meal_entry_id: missingFrom.entryId ?? undefined })}
          take={(suggested) => takeOver(idx, mealIdx, missingFrom, suggested)}
          onClose={() => setMissingFrom(null)}
        />
      )}
      </Fragment>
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

  // Finish, moved out of the ⋯ menu and next to Add meal (ticket #20 — it was
  // too easy to miss there for an action this significant). Opens the finish
  // screen, which says what finishing does before anything happens: no
  // confirmation needed beside it.
  // Green once it is the next thing to do: on the plan's last day, or with all
  // of it cooked. Before that the green is the cooking's.
  const toFinish = !currentPlan?.start_date
    || isDayOver(currentPlan.start_date, currentPlan.days.length - 2, today)
    || (mealEntries?.length ? mealEntries.every((e) => e.cooked_at != null) : false);
  const finishAction = !isFinished ? (
    <button type="button" data-used="finish_plan" onClick={() => setFinishOpen(true)} className={toFinish ? ui.primary : ui.secondary}>
      {t("planner.finish")}
    </button>
  ) : null;

  if (!userId) {
    return null; // Don't render the planner if logged out
  }

  const showForm = show === "all";
  // While a draft is open, Shopping and the panel show its own list (B9): what
  // confirming it would add. Otherwise the household's one list for every
  // confirmed plan (Q86). Each has an empty line of its own.
  const shoppingList = draftId !== null ? (
    // A draft's dates are the form's until Confirm saves them, as in PlanDraft.
    <DraftShoppingList planId={draftId} startDate={startDate || null} traces={currentPlan?.traces} />
  ) : (
    <SharedShoppingList />
  );
  const nothingToShow = show === "plan" && !currentPlan;
  // What the last action tried on this plan was refused with (the planner can
  // move on to another without a remount). Gone with the next action, and once
  // the plan is past it, confirmed from another phone for one. A conflict says
  // just that, to somebody who pressed the button on an older plan: it stands
  // until they ask for Today again. An edit's own refusal is in its editor.
  const lastTried = [
    { action: updateMealMutation, on: updateMealMutation.variables?.planId, stands: false },
    // Beside the dish while the plan is a draft.
    ...[...dishesAgain.values()].map((tap) => ({ action: tap, on: tap.planId, stands: isConfirmed && chosen && tap.error instanceof ConflictError })),
    { action: confirmMutation, on: confirmMutation.variables?.planId, stands: !isConfirmed || (chosen && confirmMutation.error instanceof ConflictError) },
    { action: unconfirmMutation, on: unconfirmMutation.variables, stands: isConfirmed && !isFinished },
    { action: reopenMutation, on: reopenMutation.variables, stands: isFinished },
  ].filter(({ on }) => on === planId).sort((a, b) => b.action.submittedAt - a.action.submittedAt)[0];
  const planError = lastTried?.stands ? lastTried.action.error : null;

  const planForm = (
    <>
      <p ref={introRef} tabIndex={-1} className={newForm.intro}>{t("planner.intro")}</p>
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
            note={customizeDays ? undefined : everyDay.map((type) => t(`mealType.${type}` as const)).join(", ")}
            value={mealsPerDay}
            min={1}
            max={5}
            onChange={setMealsPerDay}
            fewerLabel={t("form.fewerMeals")}
            moreLabel={t("form.moreMeals")}
          />
          <Stepper
            label={t("planner.people")}
            note={eaterChoice.childrenInPart && peopleCount === eaterChoice.portions ? t("eaters.childrenInPart") : undefined}
            value={peopleCount}
            min={1}
            max={10}
            onChange={(count) => setPeopleCount(count, eaterChoice.who)}
            fewerLabel={t("form.fewerPeople")}
            moreLabel={t("form.morePeople")}
          />
          <DietChoice
            dietTypes={dietTypes}
            allergens={allergens}
            onToggleDiet={toggleDietType}
            onToggleAllergen={toggleAllergen}
            traces={avoidTraces}
            onTraces={setAvoidTraces}
            unused={eaterChoice.unusedProfile}
          />
          <SwitchRow
            used="own_days"
            label={t("planner.customizeDays")}
            note={t(profile?.default_day_layout?.length ? "planner.customizeDaysSaved" : "planner.customizeDaysHint")}
            checked={customizeDays}
            onChange={setCustomizeDays}
          />
          {customizeDays && (
            <div className={newForm.days}>
              {Array.from({ length: days }).map((_, dayIdx) => {
                const layout = dayLayouts[dayIdx] ?? userDefaultLayout;
                const expanded = expandedDays.has(dayIdx);
                return (
                  <div key={dayIdx} className={newForm.dayCard}>
                    <button
                      type="button"
                      onClick={() => toggleDayExpanded(dayIdx)}
                      aria-expanded={expanded}
                      className={newForm.dayToggle}
                    >
                      <span aria-hidden="true">{expanded ? "▼" : "▶"}</span>
                      <strong>{t("planner.day", { n: dayIdx + 1 })}</strong>
                      {dayDateLabel(startDate, dayIdx, locale) && (
                        <span className={newForm.dayMeta}>{dayDateLabel(startDate, dayIdx, locale)}</span>
                      )}
                      <span className={newForm.dayMeta}>
                        {layout.map((mt) => t(`mealType.${mt}` as const)).join(" · ")}
                      </span>
                    </button>
                    {expanded && (
                      <div className={newForm.dayEditor}>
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
          <WhoEats choice={eaterChoice} />
        </div>

        <div className={newForm.column}>
          <div className={newForm.block}>
            {/* A label beside the field, not around it: wrapped, it addressed the
                first chip's x, so a click on these words removed that chip. */}
            <label htmlFor={useUpId} className={newForm.label}>
              {t("planner.useUp")}
            </label>
            <IngredientChipInput
              id={useUpId}
              values={ingredientsToUse}
              onChange={setIngredientsToUse}
              suggestions={fridgeSuggestions}
              placeholder={t("planner.useUpPlaceholder")}
              maxItems={FIELD_LIMITS.ingredientsToUse}
            />
            {isWide && soon.length > 0 && <p className={newForm.note}>{t("form.useUpPanelHint")}</p>}
          </div>
          <SwitchRow
            used="only_from_home"
            label={t("planner.stockOnly")}
            hint={<InfoHint text={t("planner.stockOnlyHint")} label={t("planner.stockOnlyHintLabel")} />}
            note={atHome.note}
            checked={stockOnly}
            onChange={setStockOnly}
          />
          {stockOnly && <HomeMeals choice={homeMeals} startDate={startDate} />}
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
              <TastesLink />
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
        <NotCookedFor choice={eaterChoice} />
        {/* The server deletes the drafts this account holds when it saves the
            new plan (clear_unconfirmed_plans); the list holds exactly those. */}
        {plans.some((p) => p.status === "draft") && <p className={newForm.note}>{t("planner.replacesDraft")}</p>}
        <button
          ref={generateRef}
          type="button"
          data-used="new_plan"
          onClick={() => atHome.start(handleGenerate)}
          disabled={generatePlanMutation.isPending || (needsConsent && !healthConsent)}
          className={isMobile ? `${ui.primary} ${ui.tall} ${newForm.wide}` : ui.primary}
        >
          {generatePlanMutation.isPending ? t("planner.generating") : t("planner.generate")}
        </button>
        {atHome.dialog}
        {generatePlanMutation.isError && !(generatePlanMutation.error instanceof PaywallError) && (
          <div role="alert" {...FEEDBACK_PRIVATE} className={ui.alert}>
            <strong>{t("planner.errorPrefix")}</strong>{" "}
            {generatePlanMutation.error?.message}
          </div>
        )}
      </div>
    </>
  );

  // What was sent, read from the request itself rather than the form, which
  // nothing can change while it is hidden anyway.
  const sentPlan = wait.shown ? generatePlanMutation.variables : undefined;
  const askedPlan = (sent: NonNullable<typeof sentPlan>): AskedRow[] => {
    const req = sent.request;
    // The server adds what is saved about whoever eats.
    const saved = savedAbout(eaterChoice.all.filter((e) => e.ticked), t);
    const diets = [...new Set([
      ...(req.diet_types ?? []).map((d) => t(`diet.${d}` as const)), ...saved.diets,
      ...(req.allergens ?? []).map((a) => t(`allergen.${a}` as const)), ...saved.allergens,
    ])];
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
      { label: t("generating.stockOnly"), value: t(req.home_meals ? "generating.someMeals" : req.stock_only ? "generating.yes" : "generating.no") },
      { label: t("form.dietTitle"), value: diets.length > 0 ? diets.join(", ") : t("form.dietNone") },
    ];
  };

  return (
    <section style={{ marginBottom: "2rem" }}>
      {/* A new user's list is empty: Welcome at once, not a line before it. */}
      {nothingToShow && (!onboardingCompleted ? empty
        : findingPlan ? <p role="status">{t("plans.loading")}</p>
        : planNotRead ? (
          <div role="alert" className={ui.alert}>
            {t("plans.loadFailed")}{" "}
            <button
              type="button"
              onClick={() => void (planList.isLoadingError ? planList : runningRead).refetch()}
              className={ui.alertButton}
            >
              {t("plans.retry")}
            </button>
          </div>
        ) : empty)}
      {healthTold && (
        <Toast success onClose={() => setHealthTold(false)}>{t(`phoneHealth.${thisShop()}.added`)}</Toast>
      )}
      {planChange && <Toast success onClose={() => setPlanChange(null)}>{planChange}</Toast>}
      {moving && moving.planId === planId && currentPlan && (
        <MoveMeal
          plan={currentPlan}
          planId={planId}
          mealEntryId={moving.entryId}
          name={moving.name}
          onClose={() => setMoving(null)}
          onMoved={(day, restsSaved) => {
            setPlanChange(t(restsSaved ? "move.done" : "move.doneNotRests", { name: moving.name, day }));
            flushSync(() => {
              setMoving(null);
              if (currentView() === "recipe") navigate("today", { replace: true });
            });
            focusIfLost(dayTitleRef.current, true);
          }}
        />
      )}
      {another && planId && currentPlan?.entry_ids && anotherDay >= 0 && (
        <AddMeal
          plan={currentPlan}
          planId={planId}
          day={anotherDay}
          insteadOf={currentPlan.entry_ids[anotherDay].indexOf(another.entryId)}
          onClose={() => setAnother(null)}
          onAdded={(index, now, byWish) => {
            const made = now.days[anotherDay].meals[index];
            setAnother(null);
            const field = byWish && profile ? listFor(made, profile.tastes ?? NO_TASTES) : null;
            if (field) setWished({ name: made.name, field }); // which names it too
            else setPlanChange(t("addMeal.anotherDone", { name: made.name }));
          }}
        />
      )}
      {wished && <RememberDish {...wished} onClose={() => setWished(null)} />}
      {askedAgain && askedDish && (
        <WishInstead
          dish={askedDish.name}
          said={saidAgain[`${askedAgain.day}-${askedAgain.meal}`] ?? ""}
          onClose={() => setAskedAgain(null)}
          onAsk={(wish) => {
            setSaidAgain((all) => ({ ...all, [`${askedAgain.day}-${askedAgain.meal}`]: wish }));
            setAskedAgain(null);
            makeAgain(askedAgain.day, askedAgain.meal, wish);
          }}
        />
      )}
      <AllergenEditWarning
        warnings={allergenWarnings}
        unchecked={editUnchecked}
        onDismiss={() => {
          setAllergenWarnings([]);
          setEditUnchecked(false);
        }}
      />
      {favoriteMutation.isError && (
        <FloatingAlert dismissLabel={t("cookNow.dismissError")} onDismiss={favoriteMutation.reset}>
          {t(favoriteMutation.variables.isFavorite ? "cookNow.favoriteFailed" : "cookNow.unfavoriteFailed")}
        </FloatingAlert>
      )}
      <div hidden={!showForm}>
        <div className={newForm.screen}>
          <div className={newForm.head}>
            <h2 className={newForm.title}>{t(mode === "cook_now" ? "nav.newMeal" : "planner.heading")}</h2>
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
          {(effectiveMode === "cook_now" || (!sentPlan && !showResult)) && <EndedPlanNotice plans={plans} />}
          {effectiveMode === "cook_now" ? <CookNowForm /> : (
            <>
              {/* Hidden, not unmounted: a failed run comes back to the form
                  exactly as it was, folds and half-typed chips included. */}
              <div hidden={sentPlan !== undefined || showResult}>
                <div className={newForm.screen}>{planForm}</div>
              </div>
              {sentPlan && (
                <Generating
                  title={t("generating.planTitle")}
                  explainer={t("generating.planExplainer")}
                  rows={askedPlan(sentPlan)}
                  note={t("generating.planNote")}
                  startedAt={generatePlanMutation.submittedAt}
                  calls={planCalls(sentPlan.days, sentPlan.request.stock_only === true)}
                  done={wait.done}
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
          // A new plan waits while the wait's bar fills up (useWaitScreen).
          // On New it is the result, in the form's place. Shopping shows
          // only a list (below).
          hidden={nothingToShow || wait.done || (showForm && !showResult) || show === "shopping"}
          style={{ marginTop: showForm ? 14 : 0 }}
        >
          {showForm && (
            <button type="button" onClick={backToForm} className={`${ui.secondary} ${newForm.back}`}>
              <span aria-hidden="true">‹ </span>{t("planner.newPlan")}
            </button>
          )}
          {/* Confirm lives in the draft review and un-confirm / reopen in
              Today's menu, so their failures show here: the generate error box
              sits in the form, hidden on Today. */}
          {planError && <div ref={intoView} role="alert" {...FEEDBACK_PRIVATE} className={ui.alert}>{planError.message}</div>}
          <NotChecked />
          {(currentPlan.past_dated_left_out ?? 0) > 0 && (
            <p style={{ fontSize: "0.85em", color: T.fgMuted, margin: "0 0 1rem 0" }}>
              {tn("expired.leftOut", currentPlan.past_dated_left_out ?? 0)}
            </p>
          )}
          {isConfirmed ? (
            <PlanDay
              // Another plan opened here starts on its own today, not on the
              // day the last one was showing (which it may not even have).
              // So does this one when Today is tapped with it open.
              key={`${currentPlan.plan_id}:${dayTurn}`}
              titleRef={dayTitleRef}
              plan={currentPlan}
              isFinished={isFinished}
              isCooked={(d, m) => findEntry(d, m)?.cooked_at != null}
              spot={spot}
              renderMeal={renderMeal}
              dayExtra={dayExtra}
              menu={planMenu}
              finishAction={finishAction}
              busy={busy}
              onAdded={() => setPlanChange(t("addMeal.done"))}
            />
          ) : (
            <PlanDraft
              titleRef={draftTitleRef}
              plan={currentPlan}
              startDate={startDate || null}
              again={dishesAgain}
              onAgain={handleAgain}
              onConfirm={handleConfirm}
              confirming={confirmMutation.isPending}
              editing={editingMeal}
              spot={spot}
              renderMeal={renderMeal}
              dayExtra={dayExtra}
              // The panel shows its list beside it on a wide computer.
              onShopping={panel ? undefined : () => navigate("shopping")}
            />
          )}
          {/* Last in the plan block: it appears when the figures arrive, and
              anywhere above the cards it would shift controls the user may be
              reaching for. A Cook Now plan needs no line (it never shows
              figures anywhere). */}
          {nutritionDays && nutrition && <NutritionSources days={nutritionDays} source={nutrition.source} />}
          {showNutrition && nutrition && !nutrition.available &&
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

      {/* Shopping has a screen of its own, or the right panel, never a place
          under the plan: the draft's review has a Shopping button for it. */}
      {show === "shopping" && !panel && shoppingList}
      {/* Outside the plan block: the panel shows the list on every screen,
          New's Cook now form included, where that block is not rendered. */}
      {panel && createPortal(shoppingList, panel)}

      {/* Today's: it goes with Today and comes back with it. */}
      {finishOpen && planId != null && show === "plan" && (
        <FinishPlan planId={planId} onClose={() => setFinishOpen(false)} onFinished={() => setChosen(true)} />
      )}
    </section>
  );
}
