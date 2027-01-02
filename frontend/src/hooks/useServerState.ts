import { keepPreviousData, matchMutation, notifyManager, onlineManager, queryOptions, skipToken, useInfiniteQuery, useIsMutating, useMutationState, useQuery, useMutation, useQueryClient, type InfiniteData, type MutationStatus, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { DietaryProfileBody, IngredientAmount, SharedShoppingItem, RestockStatus, StockItem, PantryStaple, MealPlanRequest, MealPlanResponse, MealProposal, MealPlanSummary, MealEntrySummary, MealEditRequest, MealEditResponse, UserProfile, FinishPlanResponse, FinishPreview, PastMeal, CookedFigures, Rest, PastDateAnswer, PlanScheduleResponse, MoveMealPreview, CalendarResponse, SingleRecipeRequest, CookRecipeRequest, FavoriteRecipeRequest, CookbookListResponse, CookbookCountResponse, AdminUserUpdate, InviteCreateRequest, FeedbackCreateRequest, FeedbackModerationStatus, AccessRequestStatus, ScanSource, WasteEntry } from '../types';
import { acceptAdminFeedback, answerRestockPrompt, authFetch, checkEditedRecipe, cookRecipe, createAdminUser, fetchCookTemperatures, fetchPlanNutrition, createHouseholdInvite, createInvite, deleteDietaryProfile, fetchDietaryProfile, fetchHousehold, fetchMealsAtHome, fetchRestockStatus, revokeHouseholdInvite, saveDietaryProfile, type RequestCopy, deleteAccessRequest, fetchAccessRequests, updateAccessRequest, deleteAdminUser, favoriteRecipe, fetchAdminFeedback, fetchAdminFeedbackDetail, fetchInvites, fetchPolicyNotice, fetchUserProfile, forceLogoutAdminUser, generateRecipe, mergeFridgeItems, resetAdminUserOnboarding, retriageAdminFeedback, revokeInvite, recordWaste, scanReceipt, sendPolicyNotice, submitFeedback, updateAdminFeedback, updateAdminUser, updateMeal, updateUserProfile, verifyAdminUserEmail, type AdminFeedbackQuery } from '../api';
import { allowAi } from '../aiYes';
import { ConflictError, extractErrorDetail, PaywallError } from '../utils/httpError';
import { getI18n } from '../i18n';
import { dropKeptList, keepList, keepTicks, readKeptList, readKeptTicks } from '../utils/keptShopping';
import { todayISO } from '../utils/planDates';
import { addTastes, NO_TASTES, type TasteField } from '../utils/tastes';

// --- Queries (Data Fetching) ---

// Queries a household member can change from another phone: refetched when the
// window regains focus, so a partner's edit shows up without a reload. The
// app-wide default (main.tsx) is 5 min and no focus refetch.
const SHARED = { refetchOnWindowFocus: true, staleTime: 30_000 } as const;

// The fridge and the staples are each saved as a whole list, so a save made
// from an out-of-date copy would overwrite a partner's change. The server
// counts every write and hands out a version token, `<household>:<count>`; a
// PUT carrying an old one is refused with 409 and writes nothing.
const SHELVES = {
  fridge: { path: '/fridge', header: 'X-Fridge-Version' },
  staples: { path: '/staples', header: 'X-Staples-Version' },
} as const;
type Shelf = keyof typeof SHELVES;

/** Identifies a shelf's saves, for a component that must wait for them. */
export const shelfSaveKey = (shelf: Shelf) => [shelf, 'put'] as const;

/** A shelf as cached: the list and the token it was read or written at. null
 *  when the server sent none. Components see only `items` (the queries select
 *  it). */
export interface ShelfData<T> {
  items: T[];
  token: string | null;
}

/** The server refused a save because the list changed since it was loaded
 *  (409 fridge_changed / staples_changed). The message is the server's
 *  localized sentence; the hook has already reloaded the list. */
export class ShelfChangedError extends Error {}

/** The cached list and its token, read together: what a save must send is the
 *  token of the very list its items were made from. */
export function cachedShelf<T>(
  queryClient: QueryClient,
  shelf: Shelf,
  userId: number,
): ShelfData<T> | undefined {
  return queryClient.getQueryData<ShelfData<T>>([shelf, userId]);
}

function itemsOf<T>(data: ShelfData<T>): T[] {
  return data.items;
}

function useShelf<T>(shelf: Shelf, userId: number | null) {
  const { path, header } = SHELVES[shelf];
  return useQuery({
    queryKey: [shelf, userId],
    queryFn: async (): Promise<ShelfData<T>> => {
      const res = await authFetch(path);
      if (res.status === 404) return { items: [], token: null };
      if (!res.ok) throw new Error(await extractErrorDetail(res));
      // Optional chaining: test doubles of Response often carry no headers.
      return { items: (await res.json()) as T[], token: res.headers?.get(header) ?? null };
    },
    select: itemsOf<T>,
    enabled: userId !== null,
    ...SHARED,
  });
}

interface ShelfSave<T> {
  userId: number;
  items: T[];
  /** The token of the list these items were made from. */
  token: string | null;
  /** /fridge/scan ids behind these items (Start fresh), for edit telemetry. */
  generationIds?: number[];
}

function useUpdateShelf<T>(shelf: Shelf) {
  const queryClient = useQueryClient();
  const { path, header } = SHELVES[shelf];
  // This caller's last accepted save. A save it made from the same list before
  // that one returned carries that one's edits too (the caller's copy has them),
  // so it follows it, with the token that save got back. It is per caller on
  // purpose: a save from another component is NOT in this caller's list, so its
  // token must not be adopted, and the server refuses the old one instead.
  const lastSave = useRef<{ base: string | null; latest: string | null } | null>(null);

  return useMutation({
    mutationKey: shelfSaveKey(shelf),
    // One save at a time per shelf, across every component: each waits for the
    // previous one to return, so two quick edits on one phone never refuse each
    // other.
    scope: { id: shelf },
    mutationFn: async ({ items, token, generationIds = [] }: ShelfSave<T>): Promise<ShelfData<T>> => {
      const sent = lastSave.current?.base === token ? lastSave.current.latest : token;
      const qs = new URLSearchParams(generationIds.map((id) => ["generation_id", String(id)])).toString();
      const res = await authFetch(qs ? `${path}?${qs}` : path, {
        method: "PUT",
        body: JSON.stringify(items),
        // No header at all without a token (accepted, like an older bundle).
        ...(sent !== null ? { headers: { [header]: sent } } : {}),
      });
      if (res.status === 409) {
        throw new ShelfChangedError(await extractErrorDetail(res));
      }
      if (!res.ok) throw new Error(await extractErrorDetail(res));
      return { items: (await res.json()) as T[], token: res.headers?.get(header) ?? null };
    },
    onSuccess: async (data, { userId, token }) => {
      lastSave.current = { base: token, latest: data.token };
      // The fridge and the staples are what the shared list subtracts.
      refreshShopping(queryClient);
      const key = [shelf, userId];
      // A GET that left before this save must not land after it and roll it back.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<ShelfData<T>>(key, data);
    },
    onError: (error, { userId }) => {
      // Not awaited, or this save would hold the queue until the GET settles. A
      // GET that failed on a hidden page waits for focus, focus first waits for
      // queued saves (resumePausedMutations), and nothing would ever move again.
      if (error instanceof ShelfChangedError) {
        void queryClient.invalidateQueries({ queryKey: [shelf, userId] });
      }
    },
  });
}

export function useFridge(userId: number | null) {
  return useShelf<StockItem>('fridge', userId);
}

// Keyed on when the fridge was last read or saved: whatever changes it, or what
// the plans will use of it, reads it again, and this count with it.
export function useMealsAtHome(userId: number | null, people: number, enabled: boolean) {
  const { dataUpdatedAt } = useFridge(userId);
  return useQuery({
    queryKey: ['mealsAtHome', userId, people, dataUpdatedAt],
    queryFn: () => fetchMealsAtHome(people),
    enabled: enabled && userId !== null && dataUpdatedAt > 0,
    placeholderData: keepPreviousData,
    ...SHARED,
  });
}

// Whether to ask once to start the fridge list fresh. Focus-refetched like the
// fridge: a partner's restock clears it for both (docs/restock-design.md).
export function useRestockStatus(userId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ['restock', userId],
    queryFn: fetchRestockStatus,
    enabled: enabled && userId !== null,
    ...SHARED,
  });
}

export function useAnswerRestock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => answerRestockPrompt(),
    // Never shown (the prompt is gone either way), but a household that keeps
    // being asked again would otherwise leave no trace of why.
    onError: (err) => console.warn('Restock answer failed:', err),
    onSuccess: () =>
      queryClient.setQueriesData<RestockStatus>(
        { queryKey: ['restock'] },
        (old) => old && { ...old, due: false },
      ),
  });
}

export function useHousehold(userId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ['household', userId],
    queryFn: fetchHousehold,
    enabled: enabled && userId !== null,
    // It carries every member's profile and consent, which a partner changes
    // from their own phone; the eater summary must not lag behind Generate.
    ...SHARED,
  });
}

export function useCreateHouseholdInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ email, copy }: { email: string; copy: RequestCopy }) =>
      createHouseholdInvite(email, copy),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['household'] }),
  });
}

export function useRevokeHouseholdInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, copy }: { id: number; copy: RequestCopy }) =>
      revokeHouseholdInvite(id, copy),
    // A revoke that refused (already gone) still means the list is stale.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['household'] }),
  });
}

/** After what somebody must avoid has changed: the cookbook, the plans and the
 *  shopping list warn about it. */
function readWarningsAgain(queryClient: QueryClient) {
  for (const queryKey of [['cookbook'], ['mealEntries'], ['openPlan']]) void queryClient.invalidateQueries({ queryKey });
  void refreshShopping(queryClient);
}

/** Any write about the people without an account: the list comes again whatever
 *  the answer, since a refusal mostly means somebody else changed it. */
export function usePeopleWrite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (send: () => Promise<unknown>) => send(),
    onSettled: () => {
      readWarningsAgain(queryClient);
      return queryClient.invalidateQueries({ queryKey: ['household'] });
    },
  });
}

export function useDietaryProfile(userId: number | null) {
  return useQuery({
    queryKey: ['dietaryProfile', userId],
    queryFn: fetchDietaryProfile,
    enabled: userId !== null,
  });
}

export function useSaveDietaryProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    // Settings saves on every chip: one PUT at a time, in order, so the last
    // one sent is the one that stays.
    scope: { id: 'dietaryProfile' },
    mutationFn: ({ body, copy }: { body: DietaryProfileBody; copy: RequestCopy }) =>
      saveDietaryProfile(body, copy),
    onSuccess: (saved) => {
      queryClient.setQueriesData({ queryKey: ['dietaryProfile'] }, saved);
      // The household carries every member's profile (EaterPicker's summary).
      void queryClient.invalidateQueries({ queryKey: ['household'] });
      readWarningsAgain(queryClient);
    },
  });
}

export function useDeleteDietaryProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (copy: RequestCopy) => deleteDietaryProfile(copy),
    onSuccess: () => {
      queryClient.setQueriesData({ queryKey: ['dietaryProfile'] }, null);
      void queryClient.invalidateQueries({ queryKey: ['household'] });
      readWarningsAgain(queryClient);
    },
  });
}

// The account's settings. SHARED, because the user changes them from their
// other devices too, and a page that stays open (the iPhone app, a background
// tab) kept the copy it loaded until a reload: nutrition switched on in a
// desktop browser never reached the phone. `passive` never fetches, only reads
// the cache: AuthProvider follows what the screens' reads bring. The arrow
// keeps it from touching fetchUserProfile at all, so a test mocking the api
// without it can still render AuthProvider.
export function useUserProfile(userId: number | null, { passive = false } = {}) {
  return useQuery({
    queryKey: ['userProfile', userId],
    queryFn: () => fetchUserProfile(),
    enabled: !passive && userId !== null,
    ...SHARED,
  });
}

/** A country on the server's list: `name` is the canonical English value PATCH
 *  stores and the prompt reads; `code` (ISO 3166-1) only names it for the
 *  reader. */
export interface Country {
  code: string;
  name: string;
}

// The countries the preference may take. They change only with a deploy, so
// they are read once and shared: the Preferences form offers them, the Settings
// index names the stored one with them. Fails on any unusable answer, so
// `isSuccess` is the form's "list loaded" (without it, the server's validation
// is all there is).
export function useCountries() {
  return useQuery({
    queryKey: ['countries'],
    queryFn: async (): Promise<Country[]> => {
      const res = await authFetch('/countries');
      if (!res.ok) throw new Error(`/countries fetch failed: ${res.status}`);
      const data = (await res.json()) as { entries?: unknown };
      if (!Array.isArray(data.entries)) throw new Error('/countries: no entries');
      return data.entries as Country[];
    },
    staleTime: Infinity,
  });
}

// Approximate energy and macros for one stored plan (docs/nutrition-design.md).
// The figures are positional against the plan MealPlanner holds, so they must
// never be older than it:
// * gcTime 0 ties the cache to the planner's mount, the same lifetime as the
//   plan it fetched. Reopening a plan (which always refetches the plan) starts
//   empty instead of serving figures cached before a partner's edit.
// * Not SHARED: the plan's own refetch (useOpenPlanData) resets this when the
//   meals it brings are not the ones shown.
// * An edit or a dish made again RESETS it (see those hooks), never invalidates.
// Not fetched while the user's show_nutrition setting is off, except in the
// phone apps, which write cooked meals to the phone's health data.
export const planNutritionKey = (planId: number) => ['plan', planId, 'nutrition'] as const;

/** `version` is the plan's content_version: the figures go by position, and
 *  those of another version would stand under other meals. */
export function usePlanNutrition(planId: number | null, version: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['plan', planId, 'nutrition', version],
    queryFn: enabled && planId !== null ? () => fetchPlanNutrition(planId) : skipToken,
    gcTime: 0,
  });
}

// The cooking-temperature lines for the dish in cook mode
// (docs/food-storage-design.md, slice 7). Keyed on what the server matches
// on: names, English keys and the meal whose plan language decides. A
// change of amount alone does not refetch.
// gcTime 0 ties the answer to the open cook mode, so the next opening after
// a language change (Cook Now matches in the user's language) asks again.
// On for everyone, unlike nutrition (owner decision 9).
export function useCookTemperatures(ingredients: IngredientAmount[], mealEntryId: number | null) {
  return useQuery({
    queryKey: [
      'cookTemperatures',
      mealEntryId,
      ingredients.map((i) => [i.name, i.name_en ?? null, i.is_spice ?? false]),
    ],
    queryFn: ingredients.length > 0 ? () => fetchCookTemperatures(ingredients, mealEntryId) : skipToken,
    gcTime: 0,
  });
}

// --- Mutations (Data Manipulation) ---

export function useUpdateUserProfile() {
  const queryClient = useQueryClient();

  return useMutation({
    // Settings saves on every switch: one PATCH at a time, in the order they
    // were made, so two quick taps on one switch cannot land the wrong way round.
    scope: { id: 'userProfile' },
    mutationFn: (data: Partial<Pick<UserProfile, "country" | "language" | "measurement_system" | "variability" | "include_spices" | "track_snacks" | "show_pieces" | "show_nutrition" | "need_to_use_enabled" | "waste_tracking_enabled" | "onboarding_completed" | "default_day_layout" | "tastes" | "questions_seen">>) =>
      updateUserProfile(data),
    // Settled, not success: Settings puts a failed change back to what the
    // server holds, and a request that failed on the way back may have landed.
    onSettled: () => {
      // ['fridge'] too: need_to_use_enabled changes what GET /fridge masks, and
      // with a 30 s staleTime (SHARED) the cached fridge would otherwise keep
      // serving the PRE-toggle masking until the next focus refetch. That's not just cosmetic — Fridge.tsx's persistFridge PUTs
      // its entire local array back on any edit, so an edit against that stale
      // cache would write the wrong-masking values as the new stored truth.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['userProfile'] }),
        queryClient.invalidateQueries({ queryKey: ['fridge'] }),
      ]);
    },
  });
}

/** One more entry for a list of tastes. They are stored all at once, so into the
 *  lists as the server has them now: another phone may have changed them. */
export function useRememberTaste() {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: 'userProfile' },
    mutationFn: async ({ field, words }: { field: TasteField; words: string }) => {
      const tastes = (await fetchUserProfile()).tastes ?? NO_TASTES;
      return updateUserProfile({ tastes: { ...tastes, [field]: addTastes(tastes[field], words) } });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['userProfile'] }),
  });
}

/**
 * Post "ate it / threw it out" answers.
 *
 * Invalidates NOTHING: WasteRecord is write-only today, so no query in the app
 * reads it and there is no cache that could go stale. Add invalidation with the
 * first consumer, not before.
 */
export function useRecordWaste() {
  return useMutation({
    mutationFn: (entries: WasteEntry[]) => recordWaste(entries),
  });
}

/** A refused request may name somebody a partner has added or deleted since. */
function readHouseholdAgain(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: ['household'] });
}

export function useGenerateRecipe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: SingleRecipeRequest) => generateRecipe(payload),
    onError: () => readHouseholdAgain(queryClient),
  });
}

export function useCheckEditedRecipe() {
  return useMutation({
    mutationFn: (payload: Parameters<typeof checkEditedRecipe>[0]) => checkEditedRecipe(payload),
  });
}

export function useCookRecipe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CookRecipeRequest) => cookRecipe(payload),
    onSuccess: () => {
      // Fridge is debited and a new 1-day plan row is created. Invalidate
      // both so the sidebar catalog (usePlanList → ['planList']) and the
      // fridge UI (useFridge → ['fridge']) pick up the side effects.
      // MealEntry queries are keyed by planId so there's no cross-plan
      // cache to invalidate here.
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      refreshShopping(queryClient);
    },
  });
}

export function useUpdateFridge() {
  return useUpdateShelf<StockItem>('fridge');
}

export function useScanReceipt() {
  return useMutation({
    mutationFn: ({ file, source, copy }: { file: File; source: ScanSource; copy: RequestCopy }) =>
      scanReceipt(file, source, copy),
  });
}

// Pantry staples — the per-user "always have" list, excluded from generated
// shopping lists. Same shelf plumbing as the fridge; the PUT primes the cache
// so the panel stays in sync.
export function useStaples(userId: number | null) {
  return useShelf<PantryStaple>('staples', userId);
}

export function useUpdateStaples() {
  return useUpdateShelf<PantryStaple>('staples');
}

export function useMergeFridge() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (vars: {
      items: StockItem[];
      generationIds: number[];
      copy: RequestCopy & { connectionLost: string };
    }) => mergeFridgeItems(vars.items, vars.generationIds, vars.copy),
    // Settled, not success: after a dropped connection only a refetch shows
    // whether the merge landed. Waited for, so the shopping list does not show
    // the amounts from before it.
    onSettled: () => Promise.all([
      refreshShopping(queryClient),
      queryClient.invalidateQueries({ queryKey: ['fridge'] }),
    ]),
  });
}

const openPlanKey = (planId: number | null) => ['openPlan', planId] as const;
type OpenPlan = MealPlanResponse | null;
/** What the plan's nutrition figures are worked out from, by position. */
const ingredientsOf = (plan: MealPlanResponse) => JSON.stringify(plan.days.map((d) => d.meals.map((m) => m.ingredients)));

/** A change this app made to the plan the planner holds, put on it at once. No
 *  read that left before it may land after it and undo it: one still getting
 *  the plan for the first time starts again. Nothing happens when the planner
 *  holds another plan. */
function changeOpenPlan(queryClient: QueryClient, planId: number, change: (plan: MealPlanResponse) => OpenPlan) {
  const queryKey = openPlanKey(planId);
  if (queryClient.getQueryData(queryKey) === undefined) {
    void queryClient.resetQueries({ queryKey });
    return;
  }
  void queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<OpenPlan>(queryKey, (old) => old && change(old));
}

/** A write on the plan on screen was refused, or its answer never came: that
 *  plan may be behind the server's, so read it again. Nothing is sent again;
 *  the person decides, looking at the new one. Not awaited: the reason shows at
 *  once, and offline the read only waits. */
function readOpenPlanAgain(queryClient: QueryClient, planId: number) {
  void queryClient.invalidateQueries({ queryKey: openPlanKey(planId) });
}

// The plan the planner holds, as the server has it now. Shared like the
// fridge: a partner cooks from it, moves, edits or deletes it on their own
// phone, and the planner showed the copy it had opened until a reload. Null:
// the plan is gone (deleted, or unconfirmed back into a partner's draft).
// `held` is the planner's copy, so opening a plan reads it once, and gcTime 0
// drops this copy with it.
export function useOpenPlanData(planId: number | null, held: MealPlanResponse | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: openPlanKey(planId),
    queryFn: planId === null ? skipToken : async (): Promise<OpenPlan> => {
      const res = await authFetch(`/plan/${planId}`);
      if (res.status === 404) {
        queryClient.invalidateQueries({ queryKey: ['planList'] });
        return null;
      }
      if (!res.ok) throw new Error(`Failed to load plan: ${res.status}`);
      const plan = (await res.json()) as MealPlanResponse;
      const before = queryClient.getQueryData<OpenPlan>(openPlanKey(planId));
      if (before && ingredientsOf(before) !== ingredientsOf(plan)) {
        void queryClient.resetQueries({ queryKey: planNutritionKey(planId) });
      }
      // Only the answer to a generate or to a dish made again says what was left out.
      return { ...plan, past_dated_left_out: before?.past_dated_left_out };
    },
    initialData: held ?? undefined,
    gcTime: 0,
    ...SHARED,
  });
}

export function usePlanList(userId: number | null) {
  return useQuery({
    queryKey: ['planList', userId],
    queryFn: async (): Promise<MealPlanSummary[]> => {
      const res = await authFetch('/plan');
      if (!res.ok) throw new Error(`Plan list fetch failed: ${res.status}`);
      return res.json();
    },
    enabled: userId !== null,
    ...SHARED,
  });
}

// Scheduled plans overlapping [from, to] (YYYY-MM-DD), for the calendar grid.
export function usePlanCalendar(
  userId: number | null,
  from: string,
  to: string,
) {
  return useQuery({
    queryKey: ['planCalendar', userId, from, to],
    queryFn: async (): Promise<CalendarResponse> => {
      const res = await authFetch(`/plan/calendar?from=${from}&to=${to}`);
      if (!res.ok) throw new Error(`Calendar fetch failed: ${res.status}`);
      return res.json();
    },
    // Always refetch when the calendar (re)opens. The app-wide default is a
    // 5-min staleTime (main.tsx), which otherwise leaves the calendar showing a
    // stale month for minutes after a plan is confirmed/rescheduled elsewhere.
    staleTime: 0,
    refetchOnWindowFocus: SHARED.refetchOnWindowFocus,
    enabled: userId !== null && !!from && !!to,
  });
}

// Reschedule (or unschedule, with start_date null) a plan's calendar date.
export function useReschedulePlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId, startDate }: { planId: number; startDate: string | null }): Promise<PlanScheduleResponse> => {
      const res = await authFetch(`/plan/${planId}`, {
        method: "PATCH",
        body: JSON.stringify({ start_date: startDate }),
      });
      if (!res.ok) throw new Error(`Reschedule failed: ${res.status}`);
      return res.json();
    },
    onSuccess: (_data, { planId, startDate }) => {
      changeOpenPlan(queryClient, planId, (plan) => ({ ...plan, start_date: startDate }));
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
      // A new date moves meals onto past days or back off them, so what the
      // plans will use of the fridge changes, and what is to buy.
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      refreshShopping(queryClient);
    },
  });
}

// "Repeat this week": copy a plan's meals onto a new start date. No LLM call,
// so this returns immediately and costs nothing — but it DOES create a plan, so
// the catalog and calendar both have to re-fetch, same as a reschedule.
//
// The copy comes back UNCONFIRMED: a draft, which the catalog lists and the
// calendar shows (when dated) among your own drafts.
/** A plan action the server refused for a reason the user can act on (a 403
 *  gate, such as missing consent for diet data, a 402 without a subscription,
 *  which also opens the paywall dialog, a 409, such as a plan whose
 *  diet data was removed, or a 422 that explains itself, such as too many
 *  ingredients to avoid for everyone eating); its message is the server's
 *  localized explanation, safe to show as is. */
export class PlanActionRefusedError extends Error {}

export function useRepeatPlan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      planId,
      startDate,
      who,
      now,
    }: {
      planId: number;
      startDate: string | null;
      // Who the copy is for (useEaterChoice's request).
      who?: Pick<MealPlanRequest, "eaters" | "people">;
      // What the planner's form says now: for someone alone the server checks
      // the copied meals against whatever of it the plan was not made for.
      now?: Pick<MealPlanRequest, "diet_types" | "allergens" | "traces">;
    }): Promise<MealPlanResponse> => {
      const res = await authFetch(`/plan/${planId}/repeat`, {
        method: "POST",
        body: JSON.stringify({ start_date: startDate, ...who, ...now }),
      });
      if (res.status === 402 || res.status === 403 || res.status === 409) {
        throw new PlanActionRefusedError(await extractErrorDetail(res));
      }
      if (res.status === 422) {
        // The server's own 422s carry a sentence; a body-validation 422 (a bad
        // date) carries a list and keeps the generic message below.
        const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
        if (typeof body?.detail === "string") throw new PlanActionRefusedError(body.detail);
      }
      if (!res.ok) throw new Error(`Repeat failed: ${res.status}`);
      return res.json();
    },
    onError: () => readHouseholdAgain(queryClient),
    onSuccess: () => {
      // The copy is a new draft, which both lists show.
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
    },
  });
}

/** Not `live`: what was read stays, whatever the server has now. Cook mode
 *  needs its meal's entry until it closes; a partner's un-confirm deletes it. */
export function useMealEntries(planId: number | null, live = true) {
  return useQuery({
    queryKey: ['mealEntries', planId],
    queryFn: async (): Promise<MealEntrySummary[]> => {
      const res = await authFetch(`/plan/${planId}/meals`);
      if (!res.ok) throw new Error(`Meal entries fetch failed: ${res.status}`);
      return res.json();
    },
    enabled: planId !== null && live,
    // Who cooked what is the household's, like the plan itself.
    ...SHARED,
  });
}

// The household's one shopping list (Q86): what the meals still to cook need,
// worked out by the server on every read, and its ticked lines. Shared like
// the fridge. Every mutation that changes the meals, the fridge or the staples
// refreshes it (refreshShopping). Both calls send the user's local day
// (useTodayISO): the server's clock is UTC, and "from today on" is the user's
// today. The day is part of the key, so a new day reads a new list.
export const sharedShoppingKey = ['sharedShopping'] as const;
const sharedShoppingDayKey = (today: string) => [...sharedShoppingKey, today];
export interface SharedShopping {
  items: SharedShoppingItem[];
  ticked: string[];
  /** The allergens somebody the list is for must avoid even in traces (TracesNote). */
  traces?: string[];
}
/** A tick save's answer: the list, and the lines that save itself ticked or
 *  unticked (a line a partner had ticked meanwhile is not among them). */
export interface SharedTickResult extends SharedShopping { changed: string[] }
/** A line to tick or untick, with the amount the list showed for it: the server
 *  keeps a tick only while the line needs no more than that. */
export interface ShoppingLine { name: string; quantity_grams: number; ticked: boolean }

// A draft's own list (B9): what confirming it would add to the household's
// list, worked out by the server on every read. The writes that change the
// shared list change it too, so refreshShopping refreshes both.
export const draftShoppingKey = (planId: number) => ['draftShopping', planId] as const;

/** Settles once the lists on screen are read again. */
function readShoppingAgain(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: sharedShoppingKey }),
    queryClient.invalidateQueries({ queryKey: ['draftShopping'] }),
  ]);
}

/** After a change to the meals, the fridge or the staples. The list kept on the
 *  phone is out of date with it, so a new one is read even when none is on
 *  screen: on a phone it has a tab of its own, and the next look at it can be in
 *  a shop without a signal. */
export function refreshShopping(queryClient: QueryClient) {
  dropKeptList();
  // A read that left before the change: nobody watches it, so the one below
  // would wait for its answer and keep that.
  void queryClient.cancelQueries({ queryKey: sharedShoppingKey });
  const read = readShoppingAgain(queryClient);
  // The same changes make a past meal cooked, or its plan finished or gone.
  void queryClient.invalidateQueries({ queryKey: ['pastMeals'] });
  void queryClient.invalidateQueries({ queryKey: ['rests'] });
  // The same request as the one above when a list is on screen.
  void queryClient.prefetchQuery({ ...sharedShoppingQuery(queryClient, todayISO()), staleTime: 0 });
  return read;
}

/** Reads the list as the app opens, also on a phone that shows another tab: the
 *  first look at it can be in a shop without a signal. */
export function useReadShoppingAtStart(userId: number | null) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (userId !== null) void queryClient.prefetchQuery(sharedShoppingQuery(queryClient, todayISO()));
  }, [userId, queryClient]);
}

/** Null asks for nothing: no draft is open. */
export function useDraftShopping(planId: number | null, today: string) {
  return useQuery({
    queryKey: [...draftShoppingKey(planId ?? 0), today],
    queryFn: async (): Promise<IngredientAmount[]> => {
      const res = await authFetch(`/plan/${planId}/shopping?today=${today}`);
      if (!res.ok) throw new Error(`Draft shopping list fetch failed: ${res.status}`);
      return res.json();
    },
    enabled: planId !== null,
    ...SHARED,
  });
}

const withTicks = (ticked: string[], lines: ShoppingLine[]) => {
  const names = new Set(lines.map((l) => l.name));
  return [...ticked.filter((n) => !names.has(n)), ...lines.filter((l) => l.ticked).map((l) => l.name)];
};

const ticksOnTheWay = { mutationKey: sharedShoppingKey, status: 'pending' } as const;

/** Ticks can wait for a signal for minutes, and coming back to the page reads
 *  the list: what is ticked here stays ticked over that answer. */
const withTicksOnTheWay = (queryClient: QueryClient, list: SharedShopping): SharedShopping => ({
  ...list,
  ticked: queryClient.getMutationCache().findAll(ticksOnTheWay)
    .reduce((ticked, m) => withTicks(ticked, m.state.variables as ShoppingLine[]), list.ticked),
});

/** No answer at all, as authFetch reports it, or none in time. */
const isNoSignal = (err: Error | null) => err instanceof TypeError || err?.name === 'TimeoutError';
/** A weak signal can hold a request for minutes before it fails. Safari before 16
 *  has no such function, and waits. */
const inTime = () => AbortSignal.timeout?.(15_000);

/** Keeps on the phone what is still on its way. `settled`: a save that has just
 *  got its answer, and still counts as on its way. */
function keepTicksOnTheWay(queryClient: QueryClient, settled?: ShoppingLine[]) {
  const waiting = queryClient.getMutationCache().findAll(ticksOnTheWay)
    .map((m) => m.state.variables as ShoppingLine[])
    .filter((lines) => lines !== settled);
  // One line per name, as last wanted.
  keepTicks([...new Map(waiting.flat().map((line) => [line.name, line])).values()]);
}

/** Ticks made here have not reached the server yet for want of a signal. */
export function useTicksWaiting() {
  return useMutationState({
    filters: ticksOnTheWay,
    // Paused alone is not enough: a tick behind another waits its turn so too.
    select: (m) => m.state.failureCount > 0 || (m.state.isPaused && !onlineManager.isOnline()),
  }).some(Boolean);
}

/** What is held back until the phone is online again: something else to send, or
 *  a screen with nothing to show yet. A request that fails on a weak signal is
 *  not held back: its own screen says so. */
export function useWaitingForSignal(): 'send' | 'read' | null {
  const send = useMutationState({
    filters: { status: 'pending', predicate: (m) => !matchMutation(ticksOnTheWay, m) },
    select: (m) => m.state.isPaused && !onlineManager.isOnline(),
  }).some(Boolean);
  const queries = useQueryClient().getQueryCache();
  const read = useSyncExternalStore(
    useCallback((onChange) => queries.subscribe(notifyManager.batchCalls(onChange)), [queries]),
    () => queries.findAll({ type: 'active', fetchStatus: 'paused' }).some((q) => q.state.data === undefined),
  );
  return send ? 'send' : read ? 'read' : null;
}

const sharedShoppingQuery = (queryClient: QueryClient, today: string) => queryOptions({
  queryKey: sharedShoppingDayKey(today),
  queryFn: async ({ signal }): Promise<SharedShopping> => {
    const res = await authFetch(`/shopping?today=${today}`, { signal: inTime() });
    if (!res.ok) throw new Error(`Shopping list fetch failed: ${res.status}`);
    const list = (await res.json()) as SharedShopping;
    // Cancelled: by a tick made since, or by the sign-out.
    if (!signal.aborted) keepList(list);
    return withTicksOnTheWay(queryClient, list);
  },
  // Opened without a signal: the list as last read here. From no time at all,
  // so it is read again at once, and `notReadYet` tells it from an answer.
  initialData: () => {
    const kept = readKeptList();
    return kept && withTicksOnTheWay(queryClient, kept);
  },
  initialDataUpdatedAt: 0,
});

export function useSharedShopping(today: string) {
  const queryClient = useQueryClient();
  const saving = useIsMutating({ mutationKey: sharedShoppingKey }) > 0;
  const list = useQuery({
    ...sharedShoppingQuery(queryClient, today),
    ...SHARED,
    // Two people tick it off in one shop, each with it open all along, so the
    // focus refetch never comes. Not while a tick is being saved: a read from
    // before it would clear the box. A page in the background does not ask.
    // ponytail: on a computer the right panel keeps the list mounted behind its
    // Fridge tab, so it asks there too; hand the tab down if that load shows.
    refetchInterval: saving ? false : 15_000,
  });
  return {
    ...list,
    /** What shows is the list kept on the phone: nothing was read here yet. */
    notReadYet: list.data !== undefined && list.dataUpdatedAt === 0,
    noSignal: isNoSignal(list.error) || isNoSignal(list.failureReason) || list.fetchStatus === 'paused',
  };
}

/** Ticks or unticks lines at once on screen, one or the whole list ("Bought
 *  everything" and its Undo). Without a signal (a shop's basement) the save
 *  waits and tries again until it gets through; if the server refuses it, the
 *  lines go back. Each line says the state wanted, never a toggle, so sending
 *  one twice does no harm. What waits is kept on the phone too (keptShopping), and
 *  useSendKeptTicks sends it from the next page.
 *  ponytail: two tabs waiting at once keep only the later one's ticks. */
export function useTickSharedShopping(today: string) {
  const queryClient = useQueryClient();
  const key = sharedShoppingDayKey(today);
  const set = (lines: ShoppingLine[]) =>
    queryClient.setQueryData<SharedShopping>(
      key,
      (old) => old && { ...old, ticked: withTicks(old.ticked, lines) },
      // A tick is not a read of the list: it stays as old as it was.
      { updatedAt: queryClient.getQueryState(key)?.dataUpdatedAt },
    );
  return useMutation({
    mutationKey: sharedShoppingKey,
    // One save at a time, as useUpdateShelf: two quick ticks reach the server
    // in the order they were made, and an Undo after the save it undoes.
    scope: { id: 'sharedShopping' },
    mutationFn: async (lines: ShoppingLine[]): Promise<SharedTickResult> => {
      const res = await authFetch(`/shopping/ticks?today=${today}`, {
        method: 'PUT',
        body: JSON.stringify({ lines }),
        signal: inTime(),
      });
      if (!res.ok) throw new Error(`Shopping tick failed: ${res.status}`);
      return (await res.json()) as SharedTickResult;
    },
    retry: (_failures, err) => isNoSignal(err),
    retryDelay: (failures) => Math.min(1000 * 2 ** failures, 15_000),
    onMutate: async (lines) => {
      keepTicksOnTheWay(queryClient); // first: the page can be closed any moment
      // A read that left before this tick must not land after it and undo it.
      await queryClient.cancelQueries({ queryKey: sharedShoppingKey });
      const ticked = new Set(queryClient.getQueryData<SharedShopping>(key)?.ticked);
      set(lines);
      return { was: lines.map((l) => ({ ...l, ticked: ticked.has(l.name) })) };
    },
    // Only these lines go back: a snapshot of the whole list would also undo
    // ticks made while this save was in flight.
    onError: (_err, _lines, context) => {
      if (context) set(context.was);
    },
    // The last save in flight reads the truth back; an earlier one would
    // overwrite the later ticks still on their way.
    onSettled: (saved, _err, lines) => {
      // Before they leave the kept ticks: the page can be closed right after.
      if (saved) keepList({ items: saved.items, ticked: saved.ticked, traces: saved.traces });
      keepTicksOnTheWay(queryClient, lines);
      if (queryClient.isMutating({ mutationKey: sharedShoppingKey }) === 1) void readShoppingAgain(queryClient);
    },
  });
}

/** Sends, once, the ticks a page closed without a signal left on the phone. Not
 *  before the list is `read`: a tick stops a read on its way (onMutate). */
export function useSendKeptTicks(read: boolean, send: (lines: ShoppingLine[]) => void) {
  const queryClient = useQueryClient();
  const looked = useRef(false);
  useEffect(() => {
    if (!read || looked.current) return;
    looked.current = true;
    // The list came back on this page: what is kept is on its way already.
    if (queryClient.isMutating({ mutationKey: sharedShoppingKey }) > 0) return;
    const kept = readKeptTicks();
    if (kept.length > 0) send(kept);
  }, [read, send, queryClient]);
}

export function useDeletePlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (planId: number) => {
      const res = await authFetch(`/plan/${planId}`, { method: "DELETE" });
      // Backend now returns 409 with a detail message when the plan contains
      // cookbook entries. Use extractErrorDetail (same as useUnconfirmPlan /
      // useReopenPlan) so the user sees "This plan contains N cookbook
      // recipes…" instead of a bare status code.
      if (!res.ok) throw new Error(await extractErrorDetail(res));
    },
    onSuccess: (_data, planId) => {
      changeOpenPlan(queryClient, planId, () => null);
      // A delete takes the plan (or the draft) off the calendar too — refresh
      // it (belt-and-suspenders with usePlanCalendar's staleTime:0).
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
      // Its meals no longer plan on the fridge's food.
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      refreshShopping(queryClient);
      return queryClient.invalidateQueries({ queryKey: ['planList'] });
    },
  });
}

export function useConfirmPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ planId, startDate, contentVersion }: {
      planId: number;
      startDate?: string | null;
      /** Of the plan on screen (MealPlanResponse.content_version). */
      contentVersion?: string | null;
    }): Promise<StockItem[]> => {
      // Always send a JSON body. The backend body is optional, but authFetch sets
      // Content-Type: application/json unconditionally, so a bodyless POST would
      // still carry that header with an empty payload. `|| null` coerces BOTH
      // undefined AND "" (the date input cleared) to null: a null start_date is
      // a no-op server-side (keeps any date set at generation), whereas "" would
      // be rejected as an invalid date (422).
      const res = await authFetch(`/plan/${planId}/confirm`, {
        method: "POST",
        body: JSON.stringify({ start_date: startDate || null, content_version: contentVersion }),
      });
      if (!res.ok) {
        const detail = await extractErrorDetail(res);
        throw res.status === 409 ? new ConflictError(detail) : new Error(detail);
      }
      return res.json();
    },
    onError: (_, { planId }) => readOpenPlanAgain(queryClient, planId),
    onSuccess: (_, { planId, startDate }) => {
      changeOpenPlan(queryClient, planId, (plan) => ({
        // A cleared date ("") keeps the one the plan has, as on the server.
        ...plan, confirmed: true, start_date: startDate || plan.start_date,
        // Every meal gets a new entry.
        entry_ids: null,
      }));
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      // A confirm turns a draft on the calendar into a plan (and a partner's
      // draft, never shown, into one everybody sees), so refresh it too
      // (belt-and-suspenders alongside usePlanCalendar's staleTime:0 — covers
      // the case where the calendar is already mounted).
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
      // Confirm creates the meal entry rows server-side. Without this,
      // an un-confirm → regenerate → re-confirm cycle leaves the cache
      // holding the empty array refetched during un-confirm, so per-meal
      // cook buttons and rating UI never appear.
      queryClient.invalidateQueries({ queryKey: ['mealEntries', planId] });
      // Its meals join the shared list.
      refreshShopping(queryClient);
    },
  });
}

/** A refused cook or uncook: the partner may have deleted the plan, or
 *  un-confirmed it and confirmed it again, which gives every meal a new entry. */
function readCookingAgain(queryClient: QueryClient, planId: number) {
  readOpenPlanAgain(queryClient, planId);
  void queryClient.invalidateQueries({ queryKey: ['mealEntries', planId] });
}

/** Which meals move when this one is not cooked on its day. Read each time it is asked. */
export function useMoveMealPreview(planId: number, mealEntryId: number) {
  return useQuery({
    queryKey: ['moveMeal', planId, mealEntryId],
    queryFn: async (): Promise<MoveMealPreview> => {
      const res = await authFetch(`/plan/${planId}/meals/${mealEntryId}/later`);
      if (!res.ok) throw new Error(await extractErrorDetail(res, getI18n().t("move.failed")));
      return res.json();
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** After meals changed places: by position the old answers would name other meals. */
function takeNewPlaces(queryClient: QueryClient, planId: number, plan: MealPlanResponse) {
  changeOpenPlan(queryClient, planId, () => plan);
  queryClient.invalidateQueries({ queryKey: ['mealEntries', planId] });
  void queryClient.resetQueries({ queryKey: planNutritionKey(planId) });
  queryClient.invalidateQueries({ queryKey: ['planList'] });
  queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
  // What is planned for which day.
  refreshShopping(queryClient);
  queryClient.invalidateQueries({ queryKey: ['fridge'] });
}

/** A dish for one more meal of a day. Nothing of the plan changes before `useAddMeal`. */
export function useProposeMeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId, day, mealType, contentVersion, insteadOf, wish, rejected }: {
      planId: number; day: number; mealType: string; contentVersion: string;
      /** The meal of the day (0-based) whose place the new one takes. */
      insteadOf?: number;
      /** What they feel like instead, or what was wrong with `rejected`, in their own words. */
      wish?: string;
      /** The proposal they said no to. */
      rejected?: string;
    }): Promise<MealProposal> => {
      await allowAi();
      const res = await authFetch(`/plan/${planId}/days/${day}/meals/proposal`, {
        method: "POST",
        body: JSON.stringify({ meal_type: mealType, content_version: contentVersion, instead_of: insteadOf, wish, rejected }),
      });
      if (!res.ok) throw new Error(await extractErrorDetail(res, getI18n().t("addMeal.notWritten")));
      return res.json();
    },
    onError: (_, { planId }) => readCookingAgain(queryClient, planId),
  });
}

/** The yes to a proposed dish. */
export function useAddMeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId, day, proposal }: { planId: number; day: number; proposal: string }): Promise<MealPlanResponse> => {
      const res = await authFetch(`/plan/${planId}/days/${day}/meals`, { method: "POST", body: JSON.stringify({ proposal }) });
      if (!res.ok) throw new Error(await extractErrorDetail(res, getI18n().t("addMeal.failed")));
      return res.json();
    },
    onError: (_, { planId }) => readCookingAgain(queryClient, planId),
    onSuccess: (plan, { planId }) => takeNewPlaces(queryClient, planId, plan),
  });
}

export function useMoveMeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId, mealEntryId, contentVersion }: {
      planId: number; mealEntryId: number; contentVersion: string;
    }): Promise<MealPlanResponse> => {
      const res = await authFetch(`/plan/${planId}/meals/${mealEntryId}/later`, {
        method: "POST",
        body: JSON.stringify({ content_version: contentVersion }),
      });
      if (!res.ok) throw new Error(await extractErrorDetail(res, getI18n().t("move.failed")));
      return res.json();
    },
    onError: (_, { planId }) => {
      readCookingAgain(queryClient, planId);
      // What it would do now, to be agreed to again.
      void queryClient.invalidateQueries({ queryKey: ['moveMeal', planId] });
    },
    onSuccess: (plan, { planId }) => takeNewPlaces(queryClient, planId, plan),
  });
}

export function useCookMeal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ planId, mealEntryId }: { planId: number; mealEntryId: number }): Promise<MealEntrySummary> => {
      const res = await authFetch(`/plan/${planId}/meals/${mealEntryId}/cook`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(`Cook meal failed: ${res.status}`);
      return res.json();
    },
    onError: (_, { planId }) => readCookingAgain(queryClient, planId),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['mealEntries', variables.planId] });
      // A cooked meal's lines leave the shared list, and its food the fridge.
      refreshShopping(queryClient);
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
    },
  });
}

/** The meals of the last days nobody marked as cooked: the fridge still lists their food. */
export function usePastMeals(userId: number | null, today: string) {
  return useQuery({
    queryKey: ['pastMeals', userId, today],
    queryFn: async (): Promise<PastMeal[]> => {
      const res = await authFetch('/plan/past-meals');
      if (!res.ok) throw new Error(`Past meals fetch failed: ${res.status}`);
      return res.json();
    },
    enabled: userId !== null,
    ...SHARED,
  });
}

/** Every cooked meal with complete figures, asked for by a tap: a mutation, so nothing keeps an old answer. */
export function useCookedFigures() {
  return useMutation({
    mutationFn: async (): Promise<CookedFigures> => {
      const res = await authFetch('/plan/cooked-figures');
      if (!res.ok) throw new Error(`Cooked figures fetch failed: ${res.status}`);
      return res.json();
    },
  });
}

/** What is left at home of the meals cooked. */
export function useRests(userId: number | null) {
  return useQuery({
    queryKey: ['rests', userId],
    queryFn: async (): Promise<Rest[]> => {
      const res = await authFetch('/plan/rests');
      if (!res.ok) throw new Error(`Rests fetch failed: ${res.status}`);
      return res.json();
    },
    enabled: userId !== null,
    ...SHARED,
  });
}

export function useSetRest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ mealEntryId, ...body }: {
      mealEntryId: number; portions: number; frozen?: boolean; cooked_today?: boolean;
    }): Promise<Rest[]> => {
      const res = await authFetch(`/plan/rests/${mealEntryId}`, { method: "PUT", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await extractErrorDetail(res, getI18n().t("rests.failed")));
      return res.json();
    },
    onSuccess: (rests) => queryClient.setQueriesData<Rest[]>({ queryKey: ['rests'] }, rests),
    // Settled, not success: only a read shows whether it landed when the answer was lost.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['rests'] }),
  });
}

export function useCookPastMeals() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (mealEntryIds: number[]): Promise<PastMeal[]> => {
      const res = await authFetch('/plan/past-meals/cook', {
        method: "POST",
        body: JSON.stringify({ meal_entry_ids: mealEntryIds }),
      });
      if (!res.ok) throw new Error(`Cook past meals failed: ${res.status}`);
      return res.json();
    },
    // The ones still not marked, at once: the notice is not to come back with
    // the meals just marked while it is read again.
    onSuccess: (rest) => queryClient.setQueriesData<PastMeal[]>({ queryKey: ['pastMeals'] }, rest),
    // Settled, not success: only a read shows whether it landed when the answer was lost.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['mealEntries'] });
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      void refreshShopping(queryClient);
    },
  });
}

export function useUncookMeal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ planId, mealEntryId }: { planId: number; mealEntryId: number }): Promise<MealEntrySummary> => {
      const res = await authFetch(`/plan/${planId}/meals/${mealEntryId}/uncook`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(`Uncook meal failed: ${res.status}`);
      return res.json();
    },
    onError: (_, { planId }) => readCookingAgain(queryClient, planId),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['mealEntries', variables.planId] });
      refreshShopping(queryClient);
      // Its food goes back.
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
    },
  });
}

// Toggle cookbook membership for an existing plan meal entry. Server flips
// the embedding to match (added on True, cleared on False). The cookbook
// list/count caches are invalidated so the FAB badge and modal stay live.
export function useFavoriteMeal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ planId, mealEntryId, isFavorite }: { planId: number; mealEntryId: number; isFavorite: boolean }): Promise<MealEntrySummary> => {
      const res = await authFetch(`/plan/${planId}/meals/${mealEntryId}/favorite`, {
        method: "POST",
        body: JSON.stringify({ is_favorite: isFavorite }),
      });
      if (!res.ok) throw new Error(`Favorite toggle failed: ${res.status}`);
      return res.json();
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['mealEntries', variables.planId] });
      queryClient.invalidateQueries({ queryKey: ['cookbook'] });
      queryClient.invalidateQueries({ queryKey: ['cookbookCount'] });
    },
  });
}

// Save a Cook Now recipe straight into the cookbook (creates the MealEntry).
// Used when the user taps the heart on a freshly generated recipe before any cook
// action — server creates a kind="cook_now" plan and a MealEntry with
// is_favorite=True and cooked_at=NULL.
export function useFavoriteRecipe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: FavoriteRecipeRequest) => favoriteRecipe(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cookbook'] });
      queryClient.invalidateQueries({ queryKey: ['cookbookCount'] });
    },
  });
}

interface UseCookbookParams {
  q?: string;
  mealType?: string;
  enabled?: boolean;
}

const COOKBOOK_PAGE_SIZE = 50;

/** The loaded pages as one list. The count comes from the newest page, the
 *  last one loaded; an entry a later page repeats (a partner saved a recipe
 *  between two loads, shifting the offsets) is kept once. */
function flattenCookbook({ pages }: InfiniteData<CookbookListResponse, number>): Pick<CookbookListResponse, 'total' | 'items'> {
  const byId = new Map(pages.flatMap((page) => page.items).map((item) => [item.meal_entry_id, item]));
  return { total: pages[pages.length - 1]?.total ?? 0, items: [...byId.values()] };
}

// Pages of COOKBOOK_PAGE_SIZE, newest first; fetchNextPage loads the next one
// from the offset the server hands back.
export function useCookbook({ q, mealType, enabled = true }: UseCookbookParams = {}) {
  return useInfiniteQuery({
    queryKey: ['cookbook', { q, mealType }],
    queryFn: async ({ pageParam }): Promise<CookbookListResponse> => {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (mealType) params.set('meal_type', mealType);
      params.set('limit', String(COOKBOOK_PAGE_SIZE));
      params.set('offset', String(pageParam));
      const res = await authFetch(`/cookbook?${params.toString()}`);
      if (!res.ok) throw new Error(`Cookbook fetch failed: ${res.status}`);
      return res.json();
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.next_offset ?? undefined,
    select: flattenCookbook,
    // A new search keeps the last results on screen until its own arrive,
    // instead of blanking the list to "Loading" on every keystroke pause.
    placeholderData: keepPreviousData,
    enabled,
    ...SHARED,
  });
}

export function useCookbookCount(userId: number | null) {
  return useQuery({
    queryKey: ['cookbookCount', userId],
    queryFn: async (): Promise<CookbookCountResponse> => {
      const res = await authFetch('/cookbook/count');
      if (!res.ok) throw new Error(`Cookbook count failed: ${res.status}`);
      return res.json();
    },
    enabled: userId !== null,
    ...SHARED,
  });
}

export function useRemoveFromCookbook() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mealEntryId: number): Promise<CookbookCountResponse> => {
      const res = await authFetch(`/cookbook/${mealEntryId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`Remove from cookbook failed: ${res.status}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cookbook'] });
      queryClient.invalidateQueries({ queryKey: ['cookbookCount'] });
      // The plan-side meals query holds is_favorite, so the star next to a
      // meal in the plan view re-syncs to false after a delete from the
      // cookbook modal.
      queryClient.invalidateQueries({ queryKey: ['mealEntries'] });
    },
  });
}

export function useUnconfirmPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (planId: number): Promise<StockItem[]> => {
      const res = await authFetch(`/plan/${planId}/unconfirm`, { method: "POST" });
      if (!res.ok) throw new Error(await extractErrorDetail(res));
      return res.json();
    },
    onSuccess: (_, planId) => {
      changeOpenPlan(queryClient, planId, (plan) => ({ ...plan, confirmed: false }));
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      // Un-confirm turns the plan back into a draft, for its creator and whoever
      // un-confirmed it: it shows as a draft on the calendar, so refresh it
      // (with usePlanCalendar's staleTime:0).
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
      // Server deletes all meal entries; clear the cache so any reader
      // outside the isConfirmed gate doesn't see stale rows.
      queryClient.invalidateQueries({ queryKey: ['mealEntries', planId] });
      refreshShopping(queryClient);
    },
  });
}

export function useReopenPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (planId: number): Promise<StockItem[]> => {
      const res = await authFetch(`/plan/${planId}/reopen`, { method: "POST" });
      if (!res.ok) throw new Error(await extractErrorDetail(res));
      return res.json();
    },
    onSuccess: (_, planId) => {
      changeOpenPlan(queryClient, planId, (plan) => ({ ...plan, finished_at: null }));
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      queryClient.invalidateQueries({ queryKey: ['mealEntries', planId] });
      refreshShopping(queryClient);
    },
  });
}

// What finishing a plan would do, for the finish screen, on the user's `today`.
// Read once per open and kept still while it is up (never stale, no refetch on
// focus, reconnect or mount): the user answers its rows by position. It is read
// again only when asked: a finish anywhere (useFinishPlan) or a refused one.
// gcTime 0, so the next open reads the fridge as it is then. `enabled` false
// once the plan is finished: there is nothing left to preview.
export function useFinishPreview(planId: number, today: string, enabled = true) {
  return useQuery({
    queryKey: ['finishPreview', planId, today],
    queryFn: async (): Promise<FinishPreview> => {
      const res = await authFetch(`/plan/${planId}/finish/preview?today=${today}`);
      if (!res.ok) throw new Error(await extractErrorDetail(res));
      return res.json();
    },
    enabled,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  });
}

/** Finishes a plan. `pastDate` carries the finish screen's answers, one per
 *  preview row, which the server applies in the finish's own transaction and
 *  only to the fridge `fridgeVersion` names; none finishes as before. */
export function useFinishPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      planId,
      today,
      fridgeVersion,
      pastDate = [],
    }: {
      planId: number;
      /** The user's day, for "past its date" and Keep's week (useTodayISO). */
      today?: string;
      fridgeVersion?: string;
      pastDate?: PastDateAnswer[];
    }): Promise<FinishPlanResponse> => {
      const res = await authFetch(`/plan/${planId}/finish`, {
        method: "POST",
        body: JSON.stringify({ today, fridge_version: fridgeVersion, past_date: pastDate }),
      });
      // A refusal (a draft, a plan a partner deleted) is the server's own
      // localized sentence, safe to show as is.
      if (res.status === 404 || res.status === 409) {
        throw new PlanActionRefusedError(await extractErrorDetail(res));
      }
      if (!res.ok) throw new Error(`Finish plan failed: ${res.status}`);
      return res.json();
    },
    onSuccess: ({ finished_at }, { planId }) => {
      changeOpenPlan(queryClient, planId, (plan) => ({ ...plan, finished_at }));
      queryClient.invalidateQueries({ queryKey: ['planList'] });
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
      // The calendar colours a plan by its status.
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
      // This plan has nothing left to preview; any other open finish screen
      // was read from a fridge this finish may have changed.
      queryClient.removeQueries({ queryKey: ['finishPreview', planId] });
      queryClient.invalidateQueries({ queryKey: ['finishPreview'] });
      refreshShopping(queryClient);
    },
  });
}

/** The draft of a Generate whose answer never came. A phone drops the
 *  connection of a page it put to sleep (locked, another app opened), and the
 *  server finishes and saves the plan all the same: asking for it again would
 *  be a second wait and a second paid run. `known`: the plans there were before
 *  it. Null once the server must be done and has no new draft. */
async function findLostDraft(known: Set<number>, sentAt: number): Promise<MealPlanResponse | null> {
  // Ten seconds at least: a phone just woken may not be online again yet.
  const until = Math.max(sentAt + 60_000, Date.now() + 10_000);
  while (Date.now() < until) {
    try {
      const list = await authFetch("/plan");
      // The session ended (logged out here or elsewhere): stop asking. A
      // poll would only meet the next account's login with another logout.
      if (list.status === 401) return null;
      const plans = list.ok ? ((await list.json()) as MealPlanSummary[]) : [];
      const draft = plans.find((p) => p.status === "draft" && !known.has(p.id));
      const res = draft && (await authFetch(`/plan/${draft.id}`));
      if (res?.ok) return await res.json();
    } catch {
      // Still offline: the next look may get through.
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return null;
}

export function useGeneratePlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, days, startDate, request }: { userId: number; days: number; startDate?: string | null; request: MealPlanRequest }): Promise<MealPlanResponse> => {
      await allowAi();
      const dateParam = startDate ? `&start_date=${startDate}` : "";
      const before = queryClient.getQueryData<MealPlanSummary[]>(['planList', userId]);
      const sentAt = Date.now();
      let res: Response;
      try {
        res = await authFetch(`/plan?days=${days}${dateParam}`, {
          method: "POST",
          body: JSON.stringify(request),
        });
      } catch (err) {
        // Failed at once: it never left the phone. Say so now.
        if (!(err instanceof TypeError) || !before || Date.now() - sentAt < 2_000) throw err;
        const plan = await findLostDraft(new Set(before.map((p) => p.id)), sentAt);
        if (!plan) throw err;
        return plan;
      }
      if (res.status === 402) throw new PaywallError();
      if (!res.ok) {
        // Surface the backend `detail` — including the fail-closed allergen
        // 422 — instead of dumping the raw JSON body into the error banner.
        throw new Error(await extractErrorDetail(res, getI18n().t("planner.generateFailed")));
      }
      return res.json();
    },
    onError: () => readHouseholdAgain(queryClient),
    onSuccess: () => {
      // A new draft, and the sweep of your previous drafts that generation
      // does server-side (clear_unconfirmed_plans): both lists show drafts.
      queryClient.invalidateQueries({ queryKey: ['planCalendar'] });
      return queryClient.invalidateQueries({ queryKey: ['planList'] });
    },
  });
}

// Edit one meal's content in place. Addressed positionally (0-based day/meal),
// which works pre- and post-confirm. Server keeps response_json and (once
// confirmed) the MealEntry in sync, so we invalidate the meal-entry and
// cookbook caches — a favorited meal's name may have changed.
export function useUpdateMeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ planId, dayIndex, mealIndex, body }: {
      planId: number;
      dayIndex: number;
      mealIndex: number;
      body: MealEditRequest;
    }): Promise<MealEditResponse> => updateMeal(planId, dayIndex, mealIndex, body),
    onError: (_, { planId }) => readOpenPlanAgain(queryClient, planId),
    onSuccess: (meal, variables) => {
      changeOpenPlan(queryClient, variables.planId, (plan) => ({
        ...plan,
        // Only a copy that was not behind is the new version now. One that was
        // lacks a change of somebody else's: called the new version, it would
        // let Confirm act on meals that were never on screen.
        content_version: plan.content_version === meal.previous_content_version
          ? meal.content_version : plan.content_version,
        days: plan.days.map((day, d) => ({
          ...day,
          // Read again since, the plan can have the meal in another place.
          meals: day.meals.map((m, i) => {
            const id = plan.entry_ids?.[d]?.[i];
            const edited = id != null && variables.body.meal_entry_id != null
              ? id === variables.body.meal_entry_id
              : d === variables.dayIndex && i === variables.mealIndex;
            return edited ? meal : m;
          }),
        })),
      }));
      // For what the answer does not carry: that other change, and the text of
      // the leftovers of a meal that was renamed.
      readOpenPlanAgain(queryClient, variables.planId);
      queryClient.invalidateQueries({ queryKey: ['mealEntries', variables.planId] });
      // The edited meal's figure, and any leftover that copies it. Reset, not
      // invalidate, for the reason given on useDishAgain: an invalidated
      // query keeps the pre-edit figure on the edited meal until (or, if the
      // refetch fails, after) the new one lands.
      void queryClient.resetQueries({ queryKey: planNutritionKey(variables.planId) });
      queryClient.invalidateQueries({ queryKey: ['cookbook'] });
      queryClient.invalidateQueries({ queryKey: ['cookbookCount'] });
      // A confirmed meal's new ingredients count on the shared list and in
      // what the fridge has planned; missing food leaves the fridge.
      refreshShopping(queryClient);
      queryClient.invalidateQueries({ queryKey: ['fridge'] });
    },
  });
}

const dishAgain = ['dishAgain'] as const;

export interface DishAgain {
  planId: number;
  /** Where it stands, 0-based. */
  day: number;
  meal: number;
  /** The dish they see there. */
  dish: string;
  /** What they feel like instead, or what is wrong with it, in their own words. */
  wish?: string;
  /** A date picked for the draft that Confirm has not saved yet. */
  startDate?: string;
}

/** Another dish in place of one of a draft's, at once. They go down the plan and tap:
 *  one is made after the other, so that the next is told what the last one became and
 *  two taps do not bring the same dish twice. */
export function useDishAgain() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: dishAgain,
    scope: { id: 'dishAgain' },
    mutationFn: async ({ planId, day, meal, dish, wish, startDate }: DishAgain): Promise<MealPlanResponse> => {
      await allowAi();
      const res = await authFetch(`/plan/${planId}/days/${day}/meals/${meal}/again`, {
        method: "POST",
        body: JSON.stringify({ dish, wish, start_date: startDate }),
      });
      if (res.status === 402) throw new PaywallError();
      if (!res.ok) {
        // With the backend's `detail`: the fail-closed allergen 422 names what it could not avoid.
        const detail = await extractErrorDetail(res, getI18n().t("draft.againFailed"));
        throw res.status === 409 ? new ConflictError(detail) : new Error(detail);
      }
      return res.json();
    },
    onError: (_, { planId }) => readOpenPlanAgain(queryClient, planId),
    onSuccess: (data, { planId }) => {
      changeOpenPlan(queryClient, planId, () => data);
      // Reset, not invalidate: the same plan id now holds another meal, and an
      // invalidated query keeps showing the OLD figures on it until the
      // refetch lands. Not awaited, so the new dish appears without waiting.
      void queryClient.resetQueries({ queryKey: planNutritionKey(planId) });
      // The draft's list too, for the same reason: the old list under the
      // new meal would read as its own, and stay if the refetch failed.
      void queryClient.resetQueries({ queryKey: draftShoppingKey(planId) });
    },
  });
}

export type DishAgainState = DishAgain & { status: MutationStatus; error: Error | null; submittedAt: number };

/** How the last tap on each dish of the plan went, by "day-meal", the latest tap last. Not
 *  one whose dish is gone since: the answer got lost on the way and the new dish is there
 *  all the same, or somebody wrote another one. A refusal over such a change stays. */
export function useDishesAgain(plan: MealPlanResponse | null): ReadonlyMap<string, DishAgainState> {
  const taps = useMutationState({
    filters: { mutationKey: dishAgain },
    select: ({ state: { variables, data, status, error, submittedAt } }) => {
      const tap = variables as DishAgain;
      const made = (data as MealPlanResponse | undefined)?.days[tap.day]?.meals[tap.meal]?.name;
      return { ...tap, made, status, error, submittedAt };
    },
  });
  const last = new Map<string, DishAgainState>();
  for (const { made, ...tap } of taps) {
    if (tap.planId !== plan?.plan_id) continue;
    const at = `${tap.day}-${tap.meal}`;
    last.delete(at);
    // No subscription: the dialog about it is open, and says so.
    if (tap.error instanceof PaywallError) continue;
    const stands = plan.days[tap.day]?.meals[tap.meal]?.name === (made ?? tap.dish);
    if (stands || tap.status === 'pending' || tap.error instanceof ConflictError) last.set(at, tap);
  }
  return last;
}

// --- Admin: user management (every endpoint is 403-gated server-side; each
// mutation invalidates the ['admin','users'] list so the table refetches) ---

export function useCreateAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    // Wrap (rather than passing createAdminUser bare) so react-query's second
    // mutationFn context arg isn't forwarded to the api helper — consistent with
    // the update/reset/logout hooks below.
    mutationFn: (body: { email: string; password: string; is_admin?: boolean; is_comped?: boolean }) =>
      createAdminUser(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

export function useUpdateAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, update }: { id: number; update: AdminUserUpdate }) =>
      updateAdminUser(id, update),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

export function useResetAdminUserOnboarding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => resetAdminUserOnboarding(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

export function useVerifyAdminUserEmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => verifyAdminUserEmail(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

export function useForceLogoutAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => forceLogoutAdminUser(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

export function useDeleteAdminUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteAdminUser(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

// --- Admin: invite links (each mutation invalidates ['admin','invites']) ---

export function useInvites(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'invites'],
    queryFn: fetchInvites,
    enabled,
  });
}

export function useCreateInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: InviteCreateRequest) => createInvite(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'invites'] }),
  });
}

export function useRevokeInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => revokeInvite(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'invites'] }),
  });
}

// --- Policy-change notice email (admin "Notices" tab) ---

export function usePolicyNotice(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'policy-notice'],
    queryFn: fetchPolicyNotice,
    enabled,
  });
}

export function useSendPolicyNotice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (confirmRecipients: number) => sendPolicyNotice(confirmRecipients),
    // The sends run in the background on the server, so this refetch only
    // shows the first of them; the panel offers a Refresh for the rest.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['admin', 'policy-notice'] }),
  });
}

// --- Access requests (admin triage of the public landing form) ---

export function useAccessRequests(enabled: boolean, status?: AccessRequestStatus) {
  return useQuery({
    queryKey: ['admin', 'access-requests', status ?? 'all'],
    queryFn: () => fetchAccessRequests(status),
    enabled,
  });
}

export function useUpdateAccessRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: number; status: "handled" | "dismissed" }) =>
      updateAccessRequest(id, status),
    // Every status filter shares the prefix, so one invalidate refreshes the
    // list whichever tab the admin is on (and the pending badge with it).
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'access-requests'] }),
  });
}

export function useDeleteAccessRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteAccessRequest(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'access-requests'] }),
  });
}

// --- User feedback: submit (any logged-in user) + admin moderation ---

export function useSubmitFeedback() {
  return useMutation({
    mutationFn: (body: FeedbackCreateRequest) => submitFeedback(body),
  });
}

// The admin moderation queue. Keyed on the query so status/kind/page changes
// refetch; disabled until the tab is active (enabled) to keep it lazy.
export function useAdminFeedback(query: AdminFeedbackQuery, enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'feedback', query],
    queryFn: () => fetchAdminFeedback(query),
    enabled,
  });
}

export function useAdminFeedbackDetail(id: number | null) {
  return useQuery({
    queryKey: ['admin', 'feedback', 'detail', id],
    queryFn: () => fetchAdminFeedbackDetail(id as number),
    enabled: id !== null,
  });
}

// Both mutations invalidate the list AND the open detail so the queue and the
// drawer re-sync after a status change / re-triage.
export function useModerateFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: number; status: FeedbackModerationStatus }) =>
      updateAdminFeedback(id, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'feedback'] }),
  });
}

export function useRetriageFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => retriageAdminFeedback(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'feedback'] }),
  });
}

// The money-mover: Accept → €1 credit (if eligible) + private-repo ticket.
export function useAcceptFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, comment }: { id: number; comment: string | null }) =>
      acceptAdminFeedback(id, comment),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'feedback'] }),
  });
}
