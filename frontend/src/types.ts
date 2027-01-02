// src/types.ts

import type { MealType } from "./constants/mealTypes";
import type { Locale } from "./store/useLocaleStore";
import type { Allergen, DietType } from "./constants/dietary";

export type { MealType } from "./constants/mealTypes";
export type { Allergen, DietType } from "./constants/dietary";

export type MeasurementSystem = "none" | "imperial" | "metric";
export type Variability = "traditional" | "experimental";

/** The usual tin of a tinned food (backend app/core/tins.py): what the cook gets
 *  out of it, and what it holds with its liquid. The two differ only when the
 *  liquid is poured off. Every weight of such a food is without the liquid. */
export interface Tin {
  grams: number;
  total_grams: number;
}

export interface IngredientAmount {
  name: string;
  quantity_grams: number;
  is_spice?: boolean;
  // Lowercase-singular ENGLISH lookup key for the piece-weight table, set only
  // for countable whole items. `name` is in the user's language, so it can't be
  // the key. Absent on plans generated before the field existed — those simply
  // show grams. See utils/pieces.ts.
  canonical_name?: string | null;
  // The model's English name, written on non-English plans. The server keys
  // nutrition and the cook-mode temperature lines on it there. An edit in
  // the Cook Now editor drops it.
  name_en?: string | null;
  // Tinned foods only. The server works it out from the name.
  tin?: Tin;
}

export interface MealPlanRequest {
  ingredients: IngredientAmount[];
  taste_preferences: string[];
  avoid_ingredients: string[];
  ingredients_to_use: string[];
  // Combinable dietary patterns + structured allergens (dietary differentiator).
  // The legacy single `diet_type` is optional and no longer sent by the client;
  // the backend derives it from diet_types for backward-compat. Both new lists
  // are optional at the type level (backend defaults them to []).
  diet_types?: DietType[];
  allergens?: Allergen[];
  // Those of them of which even traces must be avoided (dietBody).
  traces?: Allergen[];
  diet_type?: DietType | null;
  meals_per_day: number;
  people_count: number;
  past_meals: string[];
  stock_only?: boolean;
  // Which meals stock_only is about: per day the 0-based slots. Null = all.
  home_meals?: number[][] | null;
  // Phase 3+: per-day slot override. Outer length must equal `days` query
  // param. Null/undefined = fall back to user.default_day_layout → meals_per_day.
  day_layouts?: MealType[][] | null;
  // Who the plan is cooked for: members, and saved people without an account.
  // A missing list means all of them (useEaterChoice).
  eaters?: number[];
  people?: number[];
}

// Pointer to the meal a leftover was cooked as part of. 0-BASED, addressing
// positions inside MealPlanResponse.days — mirrors the backend LeftoverRef.
export interface LeftoverRef {
  day_index: number;
  meal_index: number;
  // Where the extra portions wait until this meal: "freezer" for baby food,
  // which is planned up to 3 days later. Absent in plans stored before the
  // backend stamped it; read that as "fridge".
  storage?: LeftoverStorage;
}

export type LeftoverStorage = "fridge" | "freezer";

/** One allergen the user's own edit reintroduced. A warning, never a block. */
export interface AllergenWarning {
  /** An allergen, or "child": food that is not for the age of the youngest who eats. */
  allergen: string;
  label: string;
  /** Ingredient name, or the step text when `source` is "step". */
  ingredient: string;
  source: "ingredient" | "step";
}

export interface PlannedMeal {
  name: string;
  // The server returns its MealType enum. The string keeps a value this build
  // does not know yet renderable.
  meal_type: MealType | string;
  meal_type_label?: string;
  ingredients: IngredientAmount[];
  steps: string[];
  total_time_minutes?: number | null;
  // Set only by the server when this meal is a reheat of an earlier one in the
  // same plan; null/absent for an ordinary meal. Optional so plans fetched
  // before the field existed still parse.
  leftover_of?: LeftoverRef | null;
  // Set only by the server: cooked only from what is at home, nothing to buy.
  from_home?: boolean;
  // It was asked for as such a meal; without from_home it takes shopping.
  home_asked?: boolean;
  // Taken from the household's cookbook as it is; an edit makes it theirs again.
  from_cookbook?: boolean;
  // Added to the running plan on its own: another one can be tried in its place.
  added?: boolean;
  // The dishes that stood here before and were turned down.
  tried?: { name: string }[];
}

/** A dish to say yes or no to: the plan does not have it yet. `proposal` is the same
 *  dish signed by the server, sent back with the answer (POST /plan/{id}/days/{day}/meals). */
export interface MealProposal {
  meal: PlannedMeal;
  proposal: string;
}

// GET /plan/{id}/nutrition (backend/app/models/plan_models.py, PlanNutrition).
// Values are unrounded so the arithmetic can be redone; the UI rounds.
export interface NutrientValues {
  kcal: number;
  kj: number;
  protein: number;
  fat: number;
  carbohydrate: number;
}

export type NutritionIngredientStatus = "counted" | "seasoning" | "water" | "not_counted";
export type NotCountedReason = "not_recognised" | "not_in_table" | "amount_not_given" | "frying_fat";
export type MealWithheldReason = "legacy" | "coverage" | "leftover_unresolved";
export type PlanNutritionUnavailableReason = "cook_now" | "infant" | "health_data_removed";
// The table a provenance row comes from: Ciqual 2025, an Open Food Facts label median, USDA FoodData Central
// or the Norwegian Matvaretabellen.
export type NutritionFoodSource = "ciqual" | "off" | "usda" | "mvt";

// POST /plan/cook-temperatures (backend CookTemperatures). Only categories
// with a figure come back, so whole cuts of beef never do. The CI job
// "locale parity" checks both unions against backend/data/storage.
export type CookCategory = "poultry" | "minced" | "pork" | "egg" | "fish";
export type CookSource = "szu" | "fsa" | "efsa" | "usda";
export interface CookTemperatureLine {
  category: CookCategory;
  core_c: number;
  hold_c: number | null;
  hold_min: number | null;
  us_only: boolean;
  sources: CookSource[];
}
export interface CookTemperatures {
  lines: CookTemperatureLine[];
}

export interface IngredientNutrition {
  name: string;
  grams: number;
  // Its weight without the bone. Null for food without one; a server from before a deploy sends none.
  eaten_grams?: number | null;
  status: NutritionIngredientStatus;
  reason: NotCountedReason | null;
  // Which of the ids is set says the source. A server from before a deploy
  // sends no mvt_id.
  alim_code: number | null;
  off_id: string | null;
  usda_id?: string | null;
  mvt_id?: string | null;
  // Open Food Facts only: how many labels the medians are of.
  label_products: number | null;
  // The matched row's English name, shown as provenance: the table's own, or
  // ours for an Open Food Facts row.
  source_name: string | null;
  // The nightly job matched the name to its row; nobody checked it.
  matched_by_ai: boolean;
  state: string | null;
  // Ciqual confidence code, A (best) to D.
  confidence: string | null;
  per_100g: NutrientValues | null;
  // What this ingredient adds to the whole dish, not per serving.
  contribution: NutrientValues | null;
}

export interface MealNutrition {
  // 0-based, like the plan's days/meals arrays.
  day_index: number;
  meal_index: number;
  // null when no figure is shown; withheld_reason then says why.
  per_serving: NutrientValues | null;
  withheld_reason: MealWithheldReason | null;
  servings: number;
  // Children eat less of it: the figure is an adult's serving.
  by_age?: boolean;
  // Nothing was left out; false means the figure is an "at least".
  complete: boolean;
  coverage: number;
  // Empty on a leftover, whose figure is its source's.
  ingredients: IngredientNutrition[];
  leftover_of: LeftoverRef | null;
  // Sorted distinct sources of the counted and seasoning rows; a leftover carries its source dish's.
  sources: NutritionFoodSource[];
}

export interface DayNutrition {
  day_index: number;
  per_person: NutrientValues | null;
  partial: boolean;
  meals: MealNutrition[];
}

export interface SourceAttribution {
  name: string;
  publisher: string;
  // "YYYY-MM-DD"
  published: string;
  // Bare DOI, no https://doi.org/ prefix.
  doi: string;
}

export interface PlanNutrition {
  available: boolean;
  unavailable_reason: PlanNutritionUnavailableReason | null;
  days: DayNutrition[];
  /** MealPlanResponse.entry_ids for these days. */
  entry_ids?: (number | null)[][] | null;
  source: SourceAttribution;
}

export interface SingleDayPlan {
  meals: PlannedMeal[];
}

export interface MealPlanResponse {
  plan_id: number;
  // Real-world date of Day 1 as "YYYY-MM-DD" (null = unscheduled). Day N falls
  // on start_date + (N - 1). See utils/planDates.
  start_date: string | null;
  // Confirmed on the server (shopped for, its meals cookable). A plan opened
  // from a list is; a repeated copy is not until it is confirmed.
  confirmed: boolean;
  /** For how many people its amounts are; missing from a server before a deploy. */
  people_count?: number | null;
  // When it was finished (null = it was not).
  finished_at?: string | null;
  // Which version of the meals this is. Regenerate and Confirm send it back:
  // the server refuses them once the meals are no longer the ones on screen.
  content_version?: string | null;
  /** The meal entry of every meal, day by day; null for a draft. Positions
   *  change when a meal moves, on another phone too: this is how it is known. */
  entry_ids?: (number | null)[][] | null;
  days: SingleDayPlan[];
  shopping_list: IngredientAmount[];
  // What it was made for; null once the plan no longer knows.
  diet_types?: DietType[] | null;
  allergens?: Allergen[] | null;
  // The allergens somebody it is for must avoid even in traces, as saved now
  // (TracesNote).
  traces?: string[];
  // Fridge rows left out of THIS generation because their date had passed.
  // Only the answer to a generate or to a dish made again carries it; reads say 0.
  past_dated_left_out?: number;
}

// Body for PATCH /api/plan/{id}/days/{day}/meals/{meal}. meal_type is not
// editable — the endpoint preserves the existing slot — so it's absent here.
export interface MealEditRequest {
  name: string;
  ingredients: IngredientAmount[];
  steps: string[];
  total_time_minutes?: number | null;
  // The meal the edit was made from: the server refuses to replace another.
  seen?: PlannedMeal;
  // The answer to "something's missing" this edit takes over.
  suggestion_id?: number | null;
  /** entry_ids of the meal: the edit follows it when somebody moved it. */
  meal_entry_id?: number | null;
}

/** What is missing of a recipe, by the names it has there. */
export interface MissingFoods {
  missing: string[];
  // Grams at home of a food there is some of, and how many pieces that is when
  // it was counted.
  have: Record<string, number>;
  pieces: Record<string, number>;
  // The planned meal it is about, wherever it stands by now.
  meal_entry_id?: number;
}

export interface MissingIngredientAnswer {
  missing: string;
  // What there is of it when it is only short: the solution is about the rest.
  have_grams: number | null;
  solution: "replace" | "leave_out" | "needed";
  // The replacement; null when the food is left out, or the dish needs it.
  use: string | null;
  use_grams: number | null; // null for a spice, whose weight is a placeholder
  at_home: boolean;
  // The fridge still lists the missing food, or more of it than there is.
  on_fridge_list: boolean;
  note: string;
}

/** What to do without the missing foods. Nothing is saved by asking. */
export interface MissingIngredientResponse {
  answers: MissingIngredientAnswer[];
  recipe: PlannedMeal | null; // null: the dish does not work without one of them
  // Foods new in the recipe that no answer names.
  also_added: string[];
  // The whole recipe got smaller, to match a food there is too little of.
  makes_less: boolean;
  suggestion_id: number | null;
}

export interface MealHistoryItem {
  meal_entry_id: number;
  meal_plan_id: number;
  day_index: number;
  meal_index: number;
  name: string;
  meal_type: string;
  created_at: string;
}

// "draft": not confirmed yet. The list and the calendar show only your own.
export type PlanStatus = "draft" | "planned" | "active" | "cooked" | "finished";

export interface MealPlanSummary {
  id: number;
  created_at: string;
  days: number;
  meals_per_day: number;
  people_count: number;
  // Scheduled real-world date of Day 1 as "YYYY-MM-DD" (null = unscheduled).
  start_date: string | null;
  status: PlanStatus;
  // Meal entries exist from confirm on: a draft reads 0 here.
  total_meals: number;
  // Leftovers are eaten, not cooked: neither of these counts them.
  meals_to_cook: number;
  cooked_meals: number;
  finished_at: string | null;
}

// Result of PATCH /api/plan/{id} — the plan's new (possibly cleared) schedule.
export interface PlanScheduleResponse {
  plan_id: number;
  start_date: string | null;
}

// GET /api/plan/calendar — scheduled plans overlapping a window, each expanded
// into per-day cells the calendar places on the grid.
// One meal on a calendar day. An OBJECT, not a bare name — a leftover needs a
// marker and its provenance. `source_date` is resolved server-side because the
// source day can fall outside the rendered month; nullable, so the UI degrades
// to an unadorned marker rather than breaking.
export interface CalendarMeal {
  name: string;
  // 1-based place in its day, as on MealEntry: a chip opens meals[meal_index - 1],
  // never its own position in the list (an entry can be gone from the middle).
  meal_index: number;
  // The raw slot value: useMealTypeLabel names it.
  meal_type: string;
  // This meal's own cooked flag; a draft's are always false.
  cooked: boolean;
  is_leftover: boolean;
  source_date: string | null; // "YYYY-MM-DD"
  source_name: string | null;
}

export interface CalendarDay {
  date: string; // "YYYY-MM-DD"
  day_index: number; // 1-based day within the plan
  meals: CalendarMeal[];
}
export interface CalendarPlanEntry {
  plan_id: number;
  start_date: string;
  status: PlanStatus;
  days: CalendarDay[];
}
export interface CalendarResponse {
  plans: CalendarPlanEntry[];
}

/** GET /plan/cooked-figures: one serving of a cooked meal, for the phone's health store. */
export interface CookedMealFigures {
  meal_entry_id: number;
  name: string;
  meal_type: string;
  // null in a plan without dates
  day: string | null;
  cooked_at: string;
  per_serving: NutrientValues;
}

export interface CookedFigures {
  meals: CookedMealFigures[];
  // Cooked too, but without figures or with incomplete ones.
  incomplete: number;
}

/** GET /plan/past-meals: a meal of a past day nobody marked as cooked. */
export interface PastMeal {
  meal_entry_id: number;
  day: string; // "YYYY-MM-DD"
  name: string;
  meal_type: string;
}

/** Portions left of a cooked meal. */
export interface Rest {
  meal_entry_id: number;
  name: string;
  portions: number;
  until: string | null; // "YYYY-MM-DD", the last day to eat it; null in the freezer
}

export interface FinishPlanResponse {
  status: "finished";
  finished_at: string;
  returned_meals: number;
}

/** GET /plan/{id}/finish/preview (backend FinishPreview): what finishing would
 *  do, for the finish screen to say before anything happens. */
export interface FinishPreview {
  /** Uncooked meals that are not leftovers: their food stays in the fridge. */
  returned_meals: number;
  /** Fridge rows past their date, all of them dated. */
  past_date: (StockItem & { expiration_date: string })[];
  /** The fridge's version token when this was read: the finish applies the
   *  answers only while it is still current. */
  fridge_version: string;
}

/** The finish screen's answer for ONE row of the preview's past_date list,
 *  sent one per row in its order, with the row as shown: two rows can share a
 *  name and a date, and the server refuses the lot if any row has changed
 *  (backend PastDateAnswer). */
export interface PastDateAnswer {
  name: string;
  expiration_date: string;
  quantity_grams: number;
  date_kind: DateKind | null;
  /** null leaves the row as it is. */
  choice: WasteReason | null;
}

export interface MealEntrySummary {
  id: number;
  day_index: number;
  meal_index: number;
  name: string;
  meal_type: string;
  cooked_at: string | null;
  is_favorite: boolean;
  /** What it holds of the allergies saved since its plan was made, or that is not
   *  for a child younger than the plan knew of. Only in the
   *  plan's list of meals, never in the answer to cook or favourite. */
  allergen_warnings?: AllergenWarning[];
}

export interface CookbookItem {
  meal_entry_id: number;
  name: string;
  meal_type: string;
  meal_type_label: string;
  total_time_minutes: number | null;
  ingredients: IngredientAmount[];
  steps: string[];
  created_at: string;
  cooked_at: string | null;
  /** What it holds of the allergies saved in the household now, or that is not for its youngest child. */
  allergen_warnings?: AllergenWarning[];
}

export interface CookbookListResponse {
  total: number;
  items: CookbookItem[];
  /** Where the next page starts; null on the last page. */
  next_offset: number | null;
}

export interface CookbookCountResponse {
  count: number;
}

export interface FavoriteRecipeRequest {
  meal_type: MealType;
  people_count: number;
  recipe: PlannedMeal;
  // id from the /recipe/generate response, echoed back for edit telemetry.
  generation_id: number | null;
}

// Phase 4: Cook Now request/response
export interface SingleRecipeRequest {
  meal_type: MealType;
  diet_types?: DietType[];
  allergens?: Allergen[];
  traces?: Allergen[];
  diet_type?: DietType | null;
  people_count: number;
  taste_preferences: string[];
  avoid_ingredients: string[];
  ingredients_to_use: string[];
  stock_only: boolean;
  note: string | null;
  // Who the recipe is cooked for: members, and saved people without an account.
  // A missing list means all of them (useEaterChoice).
  eaters?: number[];
  people?: number[];
}

export interface CookRecipeRequest extends SingleRecipeRequest {
  recipe: PlannedMeal;
  // id from the /recipe/generate response, echoed back for edit telemetry.
  generation_id: number | null;
}

export interface SingleRecipeResponse {
  recipe: PlannedMeal;
  generation_id: number | null;
  // Fridge rows left out of this recipe's stock because their date had passed.
  past_dated_left_out?: number;
}

export type ScannedItemType = "ingredient" | "ready_to_eat";

/**
 * What a fridge date is (StockItem.date_kind on the server): printed on the
 * pack as use-by or best-before, or an estimate from the storage table or the
 * scan. null is legacy or unknown, and every check treats it as use-by.
 */
export type DateKind = "use_by" | "best_before" | "estimated_table" | "estimated_ai";

// The unit a fridge item is shown and typed in (StockItem.unit). Display only:
// quantity_grams stays the stored amount. "ml" is the grams number (1 ml = 1 g),
// "ks" is quantity_grams / piece_grams pieces. See utils/fridgeUnits.ts.
export type FridgeUnit = "g" | "ml" | "ks";

/**
 * How long an unopened food usually keeps in a fridge, from USDA FoodKeeper
 * (POST /fridge/keep-time, GET /shopping). Only day-precise times come back; the client
 * adds `low_days` to its own today.
 */
export interface KeepTime {
  low: number;
  high: number;
  unit: "Days" | "Weeks";
  low_days: number;
}

/** A line of the household's shopping list, with the time its food keeps. */
export interface SharedShoppingItem extends IngredientAmount { keeps?: KeepTime | null }

/** POST /fridge/keep-time, about a name typed by hand. */
export interface FoodLookup {
  keeps: KeepTime | null;
  tin?: Tin | null;
}

export interface StockItem {
  // Round-tripped GET -> edit -> PUT so the backend can match an edited item
  // back to its row even if name/expiration_date (its only other identity)
  // changed in the same edit — see StockItemDTO.id / fridge_service.
  // Absent/null for a not-yet-persisted (add-mode) item.
  id?: number | null;
  name: string;
  quantity_grams: number;
  need_to_use: boolean;
  item_type?: ScannedItemType;
  expiration_date?: string | null;
  // Absent only from fixtures and pre-field caches; the server always sends it.
  date_kind?: DateKind | null;
  // Absent only from fixtures and pre-field caches, like date_kind; a PUT
  // without them keeps the stored unit. piece_grams is set only for "ks".
  unit?: FridgeUnit;
  piece_grams?: number | null;
  // The day the pack was opened, null for a closed one: set by a cook that
  // took part of it, or by a food photo. A PUT without it keeps the stored day.
  opened_on?: string | null;
  // Grams of one pack, when a scan counted them. A PUT without it keeps the
  // stored size.
  pack_grams?: number | null;
  // How much of the row the confirmed plans' meals still to cook will use
  // (GET /fridge and every answer with the fridge). Read only: the server
  // works it out on each read and ignores it in a PUT.
  planned_grams?: number;
  // Tinned foods only. Read only, like planned_grams.
  tin?: Tin;
}

// GET /fridge/restock (mirrors backend RestockStatus): whether to ask once to
// start the fridge list fresh. days_since_write is null when there is no write.
export interface RestockStatus {
  due: boolean;
  days_since_write: number | null;
}

// A per-user "always have" pantry staple (salt, oil, flour…). Name-only — its
// job is to be excluded from generated shopping lists. Mirrors PantryStapleDTO.
export interface PantryStaple {
  name: string;
}

// What the image sent to POST /api/fridge/scan shows: a shopping receipt, or
// the food itself (produce, packages, a shelf). Mirrors the `source` query param.
export type ScanSource = "receipt" | "food_photo";

// Response of POST /api/fridge/scan. generation_id is echoed back on merge
// (as a query param) for edit telemetry; null when it was not recorded.
export interface ScannedItem extends StockItem {
  // Food photos only: an opened package. quantity_grams is the FULL package
  // size; the review step asks how much is left.
  opened?: boolean;
}

export interface ScannedItemsResponse {
  items: ScannedItem[];
  generation_id: number | null;
  // At most one row to ask about: `read` is what the scan read there.
  question?: { index: number; read: string } | null;
}

// Server-side response of POST /api/auth/login. Same shape as
// GET /api/users — the SPA stores the relevant fields and lets the user
// keep working without a follow-up profile fetch.
// Loose string (mirrors Stripe's subscription.status, which the backend stores
// verbatim). The known values we render specially are the four below; anything
// else falls through to the generic "not subscribed" path.
export type SubscriptionStatus =
  | "none"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | string;

/** A live subscription from the App Store or Google Play (mirrors
 *  StoreSubscriptionRead). The store sells, charges and cancels it; neither we
 *  nor Stripe can. */
export interface StoreSubscription {
  plan: BillingPlan | null;
  expires_at: string;
  will_renew: boolean;
  /** The store could not collect the renewal and is trying again. */
  payment_failed: boolean;
}

/** The billing half of the profile, on every answer that carries the profile. */
export type BillingProfile = Partial<
  Pick<
    AuthLoginResponse,
    | "subscription_status"
    | "current_period_end"
    | "cancel_at_period_end"
    | "is_subscribed"
    | "household_access_email"
    | "household_access_lasts"
    | "is_comped"
    | "has_stripe_customer"
    | "trial_refused"
    | "trial_available"
    | "trial_without_card"
    | "apple_subscription"
    | "google_subscription"
    | "apple_purchase_token"
    | "apple_product_ids"
    | "google_account_token"
    | "google_product_id"
    | "google_base_plan_ids"
  >
>;

export interface AuthLoginResponse {
  id: number;
  email: string;
  country: string | null;
  language: string;
  measurement_system: MeasurementSystem;
  variability: Variability;
  include_spices: boolean;
  track_snacks: boolean;
  show_pieces: boolean;
  show_nutrition: boolean;
  need_to_use_enabled: boolean;
  waste_tracking_enabled: boolean;
  onboarding_completed: boolean;
  is_admin: boolean;
  default_day_layout: MealType[] | null;
  // Billing (mirror of Stripe). is_subscribed is the server-computed entitlement
  // the SPA gates paid UI on; the raw status + period end drive the banner copy.
  subscription_status: SubscriptionStatus;
  current_period_end: string | null;
  // True once canceled but still active until current_period_end (status stays
  // trialing/active) — drives "ends" vs "renews" wording.
  cancel_at_period_end: boolean;
  is_subscribed: boolean;
  // Another member of the household whose access covers this account too. Optional:
  // an older payload reads as nobody.
  household_access_email?: string | null;
  // Such access goes on past the current period: "one subscription is enough".
  household_access_lasts?: boolean;
  // Complimentary ("friendlist") access — the SPA hides subscription billing UI,
  // unless a subscription of theirs still bills (subscriptionView.ts).
  is_comped: boolean;
  // A Stripe customer is on record, so the Customer Portal can open. Optional:
  // an older payload reads as false, which keeps a comped account's billing UI hidden.
  has_stripe_customer?: boolean;
  // The card already had a free trial on another account, so the server
  // cancelled this trial uncharged. Optional: an older payload reads as false.
  trial_refused?: boolean;
  // Whether Checkout would offer a free trial (one per account). Optional: an
  // older payload reads as true, the paywall's original copy.
  trial_available?: boolean;
  // It starts here with one tap, without a card. Optional: an older payload reads
  // as false, and Checkout starts it.
  trial_without_card?: boolean;
  // Set while the account has a live App Store subscription.
  apple_subscription?: StoreSubscription | null;
  // The same for Google Play.
  google_subscription?: StoreSubscription | null;
  // For the iPhone app: what a purchase is bought with, and what it can buy.
  // Null and empty when the app must not offer one (has access already,
  // unconfirmed address, or a server without Apple). The token can change, so it
  // is read from a fresh profile right before buying and is not kept in AuthState.
  apple_purchase_token?: string | null;
  apple_product_ids?: string[];
  // The same for the Android app. Google has one product with a base plan per length.
  google_account_token?: string | null;
  google_product_id?: string | null;
  google_base_plan_ids?: string[];
  // Whether the address has been confirmed. Drives the confirm-your-email
  // banner and the disabled generate controls; the server's 403 on
  // generation/checkout is only the backstop, exactly as is_subscribed relates
  // to the 402. Optional so a pre-verification cached payload (or a test mock
  // without the field) degrades to "verified" rather than nagging wrongly.
  email_verified?: boolean;
  // Set while the user has not accepted the latest MATERIAL change to the
  // Terms / Privacy Policy; drives TermsUpdateBanner. Optional for the same
  // reason as email_verified: an older payload or a mock reads as "nothing due".
  terms_update?: TermsUpdate | null;
  // Explicit consent to process diets, allergens and ingredients to avoid
  // (server: UserRead.health_consent), to the CURRENT consent text. Optional
  // so an older payload or a mock reads as "no consent": the checkbox then
  // asks, and the server's 403 is the backstop either way.
  health_consent?: boolean;
  health_consent_at?: string | null;
  /** Whether the feedback widget shows (server: feedback on and the user in FEEDBACK_AUDIENCE). */
  can_send_feedback?: boolean;
}

/** A legal change the user has not accepted yet (server: UserRead.terms_update).
 *  The summary comes in every UI locale, because the server cannot know which
 *  one this tab shows (that is the SPA's choice, not User.language). Partial
 *  because the render hint it may be seeded from is only shape-checked. */
export interface TermsUpdate {
  version: string;
  summary: Partial<Record<Locale, string>>;
}

/** Admin "Notices" tab: the policy-change email dry run (GET /admin/policy-notice). */
export interface PolicyNoticePreview {
  campaign: string;
  counts: {
    eligible: number;
    sent: number;
    unconfirmed: number;
    accepted_in_app: number;
    excluded: number;
  };
  daily_limit: number;
  sent_last_24h: number;
  email_configured: boolean;
  previews: { locale: string; subject: string; html: string }[];
}

export interface PolicyNoticeSendResponse {
  campaign: string;
  queued: number;
}

/** Subscription plan the user can pick at checkout. */
export type BillingPlan = "monthly" | "annual";

export interface AuthState {
  userId: number | null;
  email: string;
  onboardingCompleted: boolean;
  // Mirrored profile display preference — see utils/pieces.ts. Lives here so a
  // leaf renderer can read it without its own react-query subscription.
  showPieces: boolean;
  isAdmin: boolean;
  // null until /api/config resolves, then boolean. Using null as the
  // unresolved sentinel lets the UI avoid a flash of the wrong copy
  // (e.g. rendering a "closed alpha" notice before registration_enabled
  // resolves to true).
  registrationEnabled: boolean | null;
  // Whether the annual plan is offered at checkout (from /config). Defaults false
  // (monthly-only) until config resolves, so the paywall never shows a toggle that
  // would 400 on submit.
  annualBillingAvailable: boolean;
  // Whether shared households are on (from /config). False until config
  // resolves, so nothing about households shows before the server says so.
  householdsEnabled: boolean;
  // Whether people without an account can be saved in a household (from /config).
  peopleEnabled: boolean;
  // Billing state, sourced from the same profile payload as the rest. null-ish
  // defaults ("none"/null/false) hold until the profile resolves.
  subscriptionStatus: SubscriptionStatus;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  isSubscribed: boolean;
  /** Another member of the household whose access covers this account too. */
  householdAccessEmail: string | null;
  /** Such access goes on past the current period. */
  householdAccessLasts: boolean;
  isComped: boolean;
  /** A Stripe customer is on record (UserRead.has_stripe_customer): the Portal can open. */
  hasStripeCustomer: boolean;
  /** The card already had a free trial, so this one was cancelled uncharged. */
  trialRefused: boolean;
  /** Whether Checkout would offer the free trial (one per account). */
  trialAvailable: boolean;
  /** It starts with one tap and without a card, not on Checkout. */
  trialWithoutCard: boolean;
  appleSubscription: StoreSubscription | null;
  googleSubscription: StoreSubscription | null;
  /** What this account may buy in the phone's store, in our apps; empty: nothing. */
  storeProductIds: string[];
  /** Show the feedback widget (server-computed, see UserRead.can_send_feedback). */
  canSendFeedback: boolean;
  // False only once the profile has resolved AND says unconfirmed — defaults
  // true so a slow /users call never flashes a "confirm your email" nag at
  // someone who already has.
  emailVerified: boolean;
  // The legal change awaiting this user's "I agree", or null when none is due.
  termsUpdate: TermsUpdate | null;
  // Record agreement to `termsUpdate.version`. Rejects with
  // TermsVersionStaleError when the server has moved on (the profile is
  // refreshed first, so the banner already shows the newer summary).
  acceptTerms: (version: string) => Promise<void>;
  // Explicit consent (GDPR Art. 9) to process diets, allergens and ingredients
  // to avoid. False until the profile says otherwise: the checkbox asking for
  // it is the safe thing to show while unsure.
  healthConsent: boolean;
  healthConsentAt: string | null;
  // Record consent to HEALTH_CONSENT_VERSION. Rejects with
  // HealthConsentStaleError when the server wants a newer text (the profile is
  // refreshed first).
  grantHealthConsent: () => Promise<void>;
  // Withdraw it; the server empties those fields in saved plans.
  withdrawHealthConsent: () => Promise<void>;
  // Re-send the confirmation link to the caller's own address. Always resolves
  // (the endpoint is 204 even when already verified or inside the cooldown).
  resendVerification: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  // Ends first run (Welcome): the flag now, the server's copy in the
  // background, taken back if that save fails.
  completeOnboarding: () => void;
  register: (email: string, password: string, acceptTerms: boolean) => Promise<void>;
  // Redeem an admin invite token: create the account (bypassing the closed
  // registration gate) then auto-login, so the invitee lands signed in.
  registerViaInvite: (token: string, email: string, password: string, acceptTerms: boolean) => Promise<void>;
  // Re-fetch /users to re-sync subscription state (used after returning from
  // Stripe Checkout, where the webhook may land a beat after the redirect).
  // Resolves to the profile read, or null when it could not be.
  refreshProfile: () => Promise<AuthLoginResponse | null>;
}

/** The weekdays a meal should be quick on: 1 is Monday, 7 Sunday. */
export interface QuickMeals {
  breakfasts: number[];
  lunches: number[];
  dinners: number[];
}

/** What a person likes to eat (server: plan_models.Tastes). */
export interface Tastes {
  breakfasts: string[];
  lunches: string[];
  dinners: string[];
  likes: string[];
  /** null: no meal has to be quick. */
  quick?: QuickMeals | null;
}

export interface UserProfile extends BillingProfile {
  id: number;
  email: string;
  country: string | null;
  language: string;
  measurement_system: MeasurementSystem;
  variability: Variability;
  include_spices: boolean;
  track_snacks: boolean;
  show_pieces: boolean;
  show_nutrition: boolean;
  need_to_use_enabled: boolean;
  waste_tracking_enabled: boolean;
  onboarding_completed: boolean;
  is_admin: boolean;
  // Preferred shape of a single day's meals. null = user hasn't set one;
  // plan generation falls back to the legacy meals_per_day counter.
  default_day_layout: MealType[] | null;
  /** null = never said. Optional: an older payload has none. */
  tastes?: Tastes | null;
  /** Which version of the first-run questions they have had (utils/tastes.ts). */
  questions_seen?: number;
  /** The plan of the subscription on record (server: UserRead.subscription_plan),
   *  null without one. Optional: an older payload names no plan. */
  subscription_plan?: BillingPlan | null;
}

// --- Food waste capture (mirror backend WasteEntryDTO / WasteRecordedResponse) ---

/**
 * What happened to an item that reached the end of its stated life.
 *
 * `still_fine` is NOT waste — the item stays in the fridge with a pushed date.
 * Those rows are the denominator: a count of binned items has no base rate to
 * be read against without them.
 */
export type WasteReason = "thrown_out" | "eaten" | "still_fine";

/**
 * The subset the fridge's remove dialog can produce.
 *
 * `still_fine` is excluded because that dialog only runs when an item is being
 * REMOVED, and an item that is still fine is not being removed at all. The
 * backend enforces the same pairing (`WasteEntryDTO._reason_fits_source`), so
 * this alias is what turns violating it into a build error here rather than a
 * 422 at runtime.
 */
export type RemovalWasteReason = Exclude<WasteReason, "still_fine">;

/** Which surface asked the question. */
export type WasteSource = "fridge_delete" | "finish_plan";

export interface WasteEntry {
  name: string;
  quantity_grams: number;
  /** The item's expiry at the moment it left, when it had one. */
  expiration_date: string | null;
  /** The item's date kind as it left, for calibrating the storage table later. */
  date_kind: DateKind | null;
  reason: WasteReason;
  source: WasteSource;
}

export interface WasteRecordedResponse {
  /**
   * Rows actually written — NOT necessarily the number posted. The server
   * enforces `waste_tracking_enabled` itself, so a user with the preference off
   * gets 0 back for a non-empty post.
   */
  recorded: number;
}

// --- Admin stats API (mirror backend app/models/admin_schemas.py) ---

export type StatGranularity = "day" | "week" | "month";

export interface SurfaceCount {
  surface: string;
  count: number;
}

export interface OverviewStats {
  total_users: number;
  active_users_30d: number;
  admin_users: number;
  llm_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  generations_by_surface: SurfaceCount[];
}

// GET /admin/stats/workflows (backend workflow_schemas.WorkflowsResponse).
export type WorkflowBy = "person" | "rule" | "ai" | "job" | "outside";
export type WorkflowState = "live" | "ready" | "planned";

export interface WorkflowLive {
  label: string;
  value: number;
  of: number | null;
  unit: "count" | "czk" | "seconds";
  /** As it is today, whatever days were asked for. */
  ever: boolean;
}

export interface WorkflowEval {
  day: string; // ISO date
  what: string;
  before: string | null;
  after: string;
  how: string;
  pr: number | null;
}

export interface WorkflowStep {
  id: string;
  name: string;
  what: string;
  by: WorkflowBy;
  state: WorkflowState;
  path: string | null;
  function: string | null;
  back: string | null;
  live: WorkflowLive[];
  measured: WorkflowEval[];
}

export interface Workflow {
  id: string;
  group: string;
  name: string;
  why: string;
  stages: WorkflowStep[][];
}

export interface WorkflowsResponse {
  since: string;
  flows: Workflow[];
}

// GET /admin/stats/usage (backend cost_schemas.UsageStatsResponse).
export interface UsageTotals {
  calls: number;
  prompt_tokens: number;
  total_tokens: number;
  czk: number;
}

export interface UsageBucket extends UsageTotals {
  period: string; // ISO date
}

export interface UsageShare extends UsageTotals {
  key: string;
}

export interface PersonUsage extends UsageTotals {
  user_id: number;
  email: string;
  payer: string;
}

export interface UsageStatsResponse {
  from_date: string;
  to_date: string;
  granularity: StatGranularity;
  totals: UsageTotals;
  previous: UsageTotals;
  people: number;
  series: UsageBucket[];
  by_surface: UsageShare[];
  by_model: UsageShare[];
  by_payer: UsageShare[];
  top_people: PersonUsage[];
  /** Our own tests: by the bills, so only whole months, of every month the window touches. */
  tests: { month: string; provider: string; czk: number; read_on: string }[];
}

export interface ActivityBucket {
  period: string; // ISO date
  generations: number;
}

export interface ActivityStatsResponse {
  from_date: string;
  to_date: string;
  granularity: string;
  series: ActivityBucket[];
  by_surface: SurfaceCount[];
}

// --- Activation funnel (mirror backend admin_schemas FunnelStatsResponse) ---

export interface FunnelStage {
  key: string;
  label: string;
  count: number;
}

export interface FunnelBySource {
  source: string;
  signed_up: number;
  verified: number;
  generated: number;
  confirmed: number;
  cooked: number;
  /** Checkout completed — includes trials, so this is the only conversion
   *  number that is non-zero during a cohort's first 10 days. */
  subscribed: number;
  /** A paid invoice in the SaleRecord ledger. Structurally zero for the first
   *  10 days of any cohort: the trial-opening invoice is zero-amount and
   *  revenue_service rejects it by design. */
  paid: number;
}

export interface FunnelStatsResponse {
  stages: FunnelStage[];
  by_source: FunnelBySource[];
}

// GET /admin/stats/ads (backend AdMoneyRow): one ad tag, judged on money.
export interface AdMoneyRow {
  ad: string;
  access_requests: number;
  signups: number;
  trials: number;
  judged: number;
  paid_eur: number;
  refunded_eur: number;
  ai_cost_eur: number;
  net_eur: number;
}

export interface AdMoneyResponse {
  window_days: number;
  ads: AdMoneyRow[];
}

// GET /admin/food-names (backend FoodNameRow): a food name waiting for a decision.
export interface FoodNameRow {
  lang: "cs" | "en";
  name: string;
  shelf: string;
  seen: number;
  good: number;
  bad: number;
}

export interface FoodNamesResponse {
  rows: FoodNameRow[];
  total: number;
}

// A month at one AI provider, in crowns (backend cost_schemas.AiCostRow).
export interface AiCostRow {
  month: string; // its first day, YYYY-MM-DD
  provider: string;
  app_czk: number;
  tests_czk: number | null; // of the bill, what the app had not used
  billed_czk: number | null;
  billed_on: string | null;
  final: boolean; // read after the month had ended
}

// GET /admin/stats/costs (backend cost_schemas.CostStatsResponse), all in crowns.
export type CostCategory = "servers" | "tools" | "accounts" | "other" | "ads";
export type CostEvery = "once" | "month" | "year";

export interface CostItemBody {
  name: string;
  category: CostCategory;
  every: CostEvery;
  czk: number;
  starts: string;
  ends: string | null;
  note: string;
}

export interface CostItem extends CostItemBody {
  id: number;
}

export interface CostMonth {
  month: string;
  revenue: number;
  ai_app: number;
  fees: number;
  ads: number;
  ai_tests: number;
  servers: number;
  tools: number;
  accounts: number;
  other: number;
  variable: number;
  fixed: number;
  result: number;
  not_final: string[]; // providers whose bill is missing or was read too early
}

export interface PlanMargin {
  plan: "monthly" | "yearly";
  price_czk: number;
  fee_czk: number;
  ai_czk: number;
  left_czk: number;
  needed: number | null; // customers on this plan alone, to cover the fixed costs
  missing: number | null; // on top of those who pay now
}

export interface CostStatsResponse {
  months: CostMonth[];
  items: CostItem[];
  bills: AiCostRow[];
  break_even: { fixed_czk: number; plans: PlanMargin[]; paying: number; covered_czk: number; in_profit_by: string | null };
  eur_czk_rate: number;
  other_currency_sales: number;
}

// GET /admin/stats/steps (backend PageStepRow): anonymous daily totals.
export interface PageStepRow {
  day: string; // Prague calendar day, YYYY-MM-DD
  locale: string;
  utm_source: string; // "" = the link had none, "other" = not a tag we store
  utm_campaign: string;
  utm_content: string;
  landing: number;
  register_open: number;
  register_sent: number;
}

export interface PageStepsResponse {
  days: number;
  rows: PageStepRow[];
}

// --- Revenue & VAT (mirror backend admin_schemas RevenueStats) ---

export interface ThresholdProgress {
  key: "eu_oss" | "cz_domestic" | string;
  label: string;
  current: number;
  threshold: number;
  unit: "EUR" | "CZK" | string;
  pct: number; // current/threshold, uncapped
  note: string;
}

export interface CountryRevenue {
  country: string | null;
  is_eu: boolean;
  amount_cents: number;
  sales: number;
}

export interface SaleRow {
  occurred_at: string;
  amount_cents: number;
  currency: string;
  country: string | null;
  is_business: boolean;
}

export interface RevenueStats {
  currency: string;
  total_cents: number;
  sales_count: number;
  eu_cross_border_b2c_cents: number;
  cz_domestic_cents: number;
  non_eur_sales_count: number;
  eur_czk_rate: number;
  thresholds: ThresholdProgress[];
  by_country: CountryRevenue[];
  recent: SaleRow[];
}

// --- User management (mirror backend admin_schemas AdminUserRead) ---

export interface AdminUser {
  id: number;
  email: string;
  created_at: string;
  is_active: boolean;
  is_admin: boolean;
  is_comped: boolean;
  onboarding_completed: boolean;
  country: string | null;
  subscription_status: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  /** Apple goes on charging them unless they cancel it there; no action here can. */
  apple_will_charge: boolean;
  /** The same at Google Play. */
  google_will_charge: boolean;
  /** Confirmed email address. False ⇒ the user is 403'd out of generation and
   *  checkout until they follow the link (or an admin force-verifies them). */
  email_verified: boolean;
}

export interface AdminUserListResponse {
  total: number;
  limit: number;
  offset: number;
  users: AdminUser[];
}

/** `unverified` filters on email confirmation, not enablement — orthogonal to
 *  active/disabled, but sharing the select (same precedent as the role filter,
 *  whose values are likewise independent booleans). */
export type AdminUserStatusFilter = "all" | "active" | "disabled" | "unverified";
export type AdminUserRoleFilter = "all" | "admin" | "comped";

/** Partial flag update sent to PATCH /admin/users/{id}. */
export interface AdminUserUpdate {
  is_active?: boolean;
  is_admin?: boolean;
  is_comped?: boolean;
}

// --- Admin invite links ---

export type InviteStatus = "live" | "used" | "expired" | "revoked";

/** Body for POST /admin/invites. All optional — the server defaults comp to true
 *  and the TTL to invite_token_expire_hours. */
export interface InviteCreateRequest {
  note?: string | null;
  is_comped?: boolean;
  expires_in_hours?: number | null;
}

/** Response of POST /admin/invites — the freshly minted link. `invite_url`
 *  carries the plaintext token and is shown to the admin exactly once. */
export interface InviteCreateResponse {
  id: number;
  invite_url: string;
  expires_at: string;
  is_comped: boolean;
  note: string | null;
}

export interface InviteListItem {
  id: number;
  note: string | null;
  is_comped: boolean;
  status: InviteStatus;
  created_at: string;
  expires_at: string;
  redeemed_by_email: string | null;
}

export interface InviteListResponse {
  invites: InviteListItem[];
}

// --- Access requests (public landing form → admin queue) ---

export type AccessRequestStatus = "pending" | "handled" | "dismissed";

export interface AccessRequestItem {
  id: number;
  email: string;
  message: string;
  status: AccessRequestStatus;
  created_at: string;
  handled_at: string | null;
  /** Whether this address already has an account. Admin-only signal — the
   *  public submit endpoint deliberately never reveals it. */
  has_account: boolean;
}

export interface AccessRequestListResponse {
  requests: AccessRequestItem[];
  /** Pending total regardless of the active filter, for the tab badge. */
  pending_count: number;
}

// --- User feedback (bug reports / feature requests) ---

export type FeedbackKind = "bug" | "feature" | "other";

/** Content types the backend accepts for a feedback screenshot (FeedbackCreate). */
export type FeedbackScreenshotContentType = "image/png" | "image/jpeg";

/** What the reporter pointed at (backend FeedbackElement). */
export interface FeedbackElement {
  tag: string;
  description: string;
  selector: string;
}

/** The picked rectangle, CSS px of the viewport (backend FeedbackArea). */
export interface FeedbackArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where on the screen a report was made (backend FeedbackContext). */
export interface FeedbackContext {
  heading: string | null;
  element: FeedbackElement | null;
  area: FeedbackArea | null;
  viewport_width: number;
  viewport_height: number;
  language: "en" | "cs";
  app_version?: string | null;
  errors: string[];
}

/** Body for POST /feedback (authenticated). `page` is optional client context.
 *  The screenshot pair is both-or-neither — the backend 422s a mismatch. */
export interface FeedbackCreateRequest {
  kind: FeedbackKind;
  message: string;
  page?: string | null;
  screenshot_base64?: string | null;
  screenshot_content_type?: FeedbackScreenshotContentType | null;
  context?: FeedbackContext | null;
  /** The box in the form: Claude may read it and Anthropic train on it. */
  ai_consent: boolean;
}

export interface FeedbackSubmitResponse {
  id: number;
  status: string;
}

/** Moderation states an admin may SET (the 6a subset — "accepted" is the
 *  money-moving 6b action and isn't offered here). */
export type FeedbackModerationStatus = "new" | "reviewing" | "rejected" | "spam";

/** The advisory LLM triage attached to a report (admin-only). Never authoritative —
 *  a human reviews every report; this only pre-sorts the queue. */
export interface FeedbackTriage {
  is_actionable: boolean;
  type: "bug" | "feature" | "question" | "praise" | "spam" | "other";
  severity: "low" | "medium" | "high";
  title: string;
  summary: string;
  repro: string | null;
  dedupe_hint: string | null;
}

/** One row in the admin moderation queue (list projection — preview, not the full
 *  body; denormalized triage summary fields). */
export interface AdminFeedbackItem {
  id: number;
  user_id: number;
  user_email: string | null;
  kind: string;
  status: string;
  created_at: string;
  preview: string;
  triage_status: string | null;
  triage_is_actionable: boolean | null;
  triage_type: string | null;
  triage_severity: string | null;
  triage_title: string | null;
}

export interface AdminFeedbackListResponse {
  total: number;
  limit: number;
  offset: number;
  items: AdminFeedbackItem[];
}

/** Full report for the admin detail view: verbatim body + parsed advisory triage. */
export interface AdminFeedbackDetail {
  id: number;
  user_id: number;
  user_email: string | null;
  kind: string;
  message: string;
  page: string | null;
  screenshot_base64: string | null;
  screenshot_content_type: string | null;
  /** Where on the screen it was sent from; null for reports before the widget. */
  context?: FeedbackContext | null;
  status: string;
  created_at: string;
  triage_status: string | null;
  triage: FeedbackTriage | null;
  reviewed_by_admin_id: number | null;
  reviewed_at: string | null;
  /** What the admin typed next to Accept; it stands at the top of the ticket. */
  admin_comment: string | null;
  // 6b: credit + ticket outcomes (set on admin Accept).
  credit_cents: number | null;
  credit_granted_at: string | null;
  ticket_url: string | null;
  ai_consent: boolean;
}

/** Status filter for the admin feedback list. "accepted" is read-only here (the
 *  queue can show it, but only the 6b money slice sets it). */
export type FeedbackStatusFilter =
  | "all"
  | "new"
  | "reviewing"
  | "accepted"
  | "rejected"
  | "spam";


/**
 * PATCH meal response: the saved meal plus anything the allergen screen found.
 * The backend subclasses PlannedMeal, so this is PlannedMeal + one array.
 */
export interface MealEditResponse extends PlannedMeal {
  allergen_warnings?: AllergenWarning[];
  /** The edit could not be checked at all: in a shared household, the plan's
   *  diets and allergies are gone (a withdrawal, a deleted account). */
  health_data_removed?: boolean;
  /** The plan's content_version after the edit, and the one it replaced. */
  content_version?: string;
  previous_content_version?: string;
}

// --- Households (docs/household-design.md, "Join and leave") ---

export interface HouseholdMember {
  id: number;
  email: string;
  /** Their saved diets and allergies, which a shared plan is cooked with.
   *  Null without a current consent, when the server will not use it. */
  profile: DietaryProfile | null;
  /** Their saved profile carries health data but their consent is not
   *  current, so Generate refuses them by email. */
  needs_consent: boolean;
}

export interface HouseholdInvite {
  id: number;
  email: string;
  expires_at: string;
}

/** Returned once, by the mint: the code exists nowhere else afterwards. */
export interface HouseholdInviteCreated extends HouseholdInvite {
  code: string;
}

export interface Household {
  members: HouseholdMember[];
  invites: HouseholdInvite[];
  max_members: number;
  max_live_invites: number;
  /** Whoever they cook for without an account. Optional: a server from before
   *  them leaves both out. */
  people?: HouseholdPerson[];
  max_people?: number;
}

/** Somebody a household cooks for who has no account (docs/who-we-cook-for.md). */
export interface HouseholdPerson {
  id: number;
  name: string;
  /** The first day of a child's month of birth; null for an adult. */
  born: string | null;
  /** What they eat of a dish, as a part of an adult's portion. */
  portion?: number;
  /** What they must avoid. Null while nobody has said, or while diet_hidden. */
  diet: DietaryProfile | null;
  /** Something is saved, but whoever saved it has no current consent. */
  diet_hidden: boolean;
  /** You saved it: it leaves the household with you. */
  diet_yours: boolean;
}

export interface PersonBody {
  name: string;
  born: string | null;
}

export interface PersonDietBody extends DietaryProfileBody {
  vouched: true;
  /** The saved version this one replaces. */
  updated_at: string | null;
}

/** A person's own saved diets, allergies and ingredients to avoid, as stored:
 *  plain strings, so a value a later release dropped still reads. */
export interface DietaryProfile {
  diet_types: string[];
  allergens: string[];
  avoid_ingredients: string[];
  /** Those of the allergens of which even traces must be avoided. */
  traces?: string[];
  updated_at: string | null;
}

export interface DietaryProfileBody {
  diet_types: string[];
  allergens: string[];
  avoid_ingredients: string[];
  traces: string[];
}

/** What moving a meal to the next day of its kind would do (GET .../later). Days are 1-based. */
export interface MoveMealPreview {
  /** The meal itself first, then the later ones that move with it. */
  moves: { name: string; meal_type: string; is_leftover: boolean; from_day: number; to_day: number }[];
  /** Food at home that a moved meal needs and that passes its date meanwhile. */
  past_date: string[];
  /** Such food that is past its date already. */
  expired: string[];
  /** The first day the plan gets that another plan covers. */
  taken_day: number | null;
  content_version: string;
}
