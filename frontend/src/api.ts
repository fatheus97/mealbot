// frontend/src/api.ts
import type {
  CookTemperatures,
  FoodLookup,
  IngredientAmount,
  PlanNutrition,
  AccessRequestItem,
  AccessRequestListResponse,
  AccessRequestStatus,
  ActivityStatsResponse,
  AdminFeedbackDetail,
  AdminFeedbackListResponse,
  AdminUser,
  AdminUserListResponse,
  AdminUserRoleFilter,
  AdminUserStatusFilter,
  AdminUserUpdate,
  AllergenWarning,
  AuthLoginResponse,
  BillingPlan,
  PolicyNoticePreview,
  PolicyNoticeSendResponse,
  CookRecipeRequest,
  FeedbackCreateRequest,
  FeedbackModerationStatus,
  FeedbackStatusFilter,
  FeedbackSubmitResponse,
  FunnelStatsResponse,
  AdMoneyResponse,
  FoodNamesResponse,
  FeatureUseResponse,
  PageStepsResponse,
  FavoriteRecipeRequest,
  InviteCreateRequest,
  InviteCreateResponse,
  InviteListItem,
  InviteListResponse,
  MealEditRequest,
  MissingFoods,
  MissingIngredientResponse,
  PlannedMeal,
  MealEntrySummary,
  MealPlanResponse,
  OverviewStats,
  MealEditResponse,
  RevenueStats,
  ScanSource,
  ScannedItemsResponse,
  SingleRecipeRequest,
  SingleRecipeResponse,
  StatGranularity,
  StockItem,
  CostItemBody,
  CostStatsResponse,
  UsageStatsResponse,
  WorkflowsResponse,
  UserProfile,
  WasteEntry,
  WasteRecordedResponse,
  DietaryProfile,
  DietaryProfileBody,
  PersonBody,
  PersonDietBody,
  Household,
  HouseholdInviteCreated,
  HouseholdPerson,
  RestockStatus,
} from "./types";
import { ResetLinkDeadError } from "./contexts/authErrors";
import { allowAi } from "./aiYes";
import { ConflictError, extractErrorDetail, PaywallError } from "./utils/httpError";
export { PaywallError };
import { DEFAULT_LOCALE, useLocaleStore, type Locale } from "./store/useLocaleStore";
import { getI18n } from "./i18n";
import { todayISO } from "./utils/planDates";
import { saveFile } from "./utils/saveFile";

const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CSRF_COOKIE_NAME = "mealbot_csrf";

function readCsrfCookie(): string | null {
  // Non-HttpOnly cookie set by /auth/login + /auth/refresh.
  // Mirrored back as X-CSRF-Token on mutations (double-submit cookie pattern).
  const match = document.cookie.match(
    new RegExp(`(?:^|;\\s*)${CSRF_COOKIE_NAME}=([^;]+)`),
  );
  return match ? decodeURIComponent(match[1]) : null;
}

// Single-flight refresh so N concurrent 401s share one /auth/refresh call.
// Without this, the very first action after access expiry would issue N
// refreshes in parallel — every one rotates the chain, all but the last
// look like reuse, and the user gets force-logged-out.
//
// What a refresh learned about the session:
// - "ok": fresh cookies are set.
// - "ended": the server answered 401, so this session is over (expired,
//   revoked, or a password change on another device bumped token_version).
// - "unreachable": no verdict on the session. The request failed, or something
//   other than the auth code answered (a 502 while the backend restarts, a 429).
type RefreshOutcome = "ok" | "ended" | "unreachable";

let refreshPromise: Promise<RefreshOutcome> | null = null;

function refreshSession(): Promise<RefreshOutcome> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async (): Promise<RefreshOutcome> => {
    try {
      const resp = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      if (resp.ok) return "ok";
      return resp.status === 401 ? "ended" : "unreachable";
    } catch {
      return "unreachable";
    } finally {
      // Reset AFTER the awaiters have resolved so a new burst can start fresh.
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export async function authFetch(
  endpoint: string,
  options: RequestInit = {},
  _retry = false,
): Promise<Response> {
  const isFormData = options.body instanceof FormData;
  const method = (options.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    // The picked UI locale: the server answers in it, errors as well as the
    // plans, recipes and scanned names the model writes. Without it the backend
    // falls back to the BROWSER's Accept-Language, which is wrong for exactly
    // the person this feature is for: someone running a Czech UI on an
    // English-language machine. Sent on every request, signed in too: the
    // server prefers it to User.language, which follows the app only once
    // AuthContext's save has landed.
    "Accept-Language": useLocaleStore.getState().locale ?? DEFAULT_LOCALE,
    // The user's calendar day. The server's clock is UTC, and a write that
    // prunes shopping ticks must judge them on the list the user sees.
    "X-User-Date": todayISO(),
    ...(options.headers as Record<string, string>) || {},
  };

  if (!SAFE_METHODS.has(method)) {
    const csrf = readCsrfCookie();
    if (csrf) headers["X-CSRF-Token"] = csrf;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      method,
      credentials: "include",
      headers,
    });
  } catch (err) {
    // No Response at all (offline, the phone put the page to sleep mid-request).
    // The browser words it in English ("Failed to fetch", "Load failed"), and
    // most screens show the message they get. Still a TypeError: the fridge and
    // the staples tell a dropped connection apart by it. An abort stays as is.
    if (!(err instanceof TypeError)) throw err;
    throw new TypeError(getI18n().t("error.connection"), { cause: err });
  }

  // Auth endpoints handle their own 401 semantics — recursing into refresh
  // here would either loop (refresh → 401 → refresh) or paper over a real
  // login failure with a refresh attempt.
  if (response.status === 401 && !_retry && !endpoint.startsWith("/auth/")) {
    const refreshed = await refreshSession();
    if (refreshed === "ok") {
      return authFetch(endpoint, options, true);
    }
    // No verdict: a weak signal, or the backend restarting for a deploy. The
    // session is most likely fine, so it is a dropped connection like the one
    // above, and nobody is sent to the login form for standing in a cellar.
    if (refreshed === "unreachable") throw new TypeError(getI18n().t("error.connection"));
    // The server ended the session. Tell the SPA to drop UI state.
    window.dispatchEvent(new Event("mealbot:logout"));
  }

  // 402 = paywall (billing on + caller not entitled). Open the modal globally so
  // any current or future gated call surfaces it without per-call-site wiring.
  // Callers still see the 402 response and throw their own (Paywall)Error. The
  // profile is re-read below as well: it may still say that somebody in the
  // household covers them, and the dialog would then sell them nothing.
  if (response.status === 402) {
    window.dispatchEvent(new Event("mealbot:paywall"));
  }

  // 403 = a gate refused: email not confirmed, or no current consent for diet
  // data. The profile this tab holds may be stale (consent withdrawn on another
  // device, a newer consent text deployed), which would leave the consent
  // checkbox hidden while the server keeps refusing. AuthContext re-reads the
  // profile on this event, so the UI catches up with whatever the server said.
  if (response.status === 402 || response.status === 403) {
    window.dispatchEvent(new Event("mealbot:forbidden"));
  }

  return response;
}

/**
 * authFetch for the signed-in /auth/* endpoints (change password, change email,
 * delete account, resend the confirmation link).
 *
 * authFetch never refreshes on a 401 from /auth/*, so an access cookie that
 * expired while the user was typing came back as "Not authenticated" on every
 * resubmit. Refreshing on that 401 and retrying is not an option: the client
 * cannot tell it from a wrong current password, and retrying THAT verifies it
 * twice against the endpoint's 5/minute limit. So the session is refreshed
 * BEFORE the request: the access cookie is then fresh, and the only 401 left
 * is the one the user can fix.
 *
 * - Refresh "ended": the session is gone, so the request is NOT sent (it could
 *   only earn get_current_user's unlocalized 401). The SPA is logged out with
 *   the same event authFetch raises, and this throws `fallback`.
 * - Refresh "unreachable": the request goes out anyway; the server's answer,
 *   or the network failure below, is what the caller shows.
 * - A network failure throws `fallback` (already translated by the caller)
 *   instead of the browser's English "Failed to fetch".
 */
async function authFetchWithFreshSession(
  endpoint: string,
  options: RequestInit,
  fallback: string,
): Promise<Response> {
  if ((await refreshSession()) === "ended") {
    window.dispatchEvent(new Event("mealbot:logout"));
    throw new Error(fallback);
  }
  try {
    return await authFetch(endpoint, options);
  } catch {
    throw new Error(fallback);
  }
}

/** Stripe knows a running subscription of theirs, so the server sold nothing. */
export class AlreadySubscribedError extends Error {}

/** They may not buy, for a reason this page does not know of yet: their household
 *  is covered, the account has free access now, the address is not confirmed. */
export class CheckoutRefusedError extends Error {}

export async function createCheckoutSession(plan: BillingPlan): Promise<string> {
  const res = await authFetch("/billing/checkout", {
    method: "POST",
    body: JSON.stringify({ plan }),
  });
  if (res.status === 409) throw new AlreadySubscribedError();
  if (!res.ok) {
    const detail = await extractErrorDetail(res, getI18n().t("error.checkout"));
    throw res.status === 403 ? new CheckoutRefusedError(detail) : new Error(detail);
  }
  const data = (await res.json()) as { url: string };
  return data.url;
}

// Runs the server's one-trial-per-card check for the Checkout the browser has
// just come back from, so the profile read next already shows its outcome.
export async function confirmCheckout(sessionId: string): Promise<void> {
  const res = await authFetch("/billing/checkout/confirm", {
    method: "POST",
    body: JSON.stringify({ session_id: sessionId }),
  });
  if (!res.ok) {
    throw new Error(await extractErrorDetail(res));
  }
}

export async function createPortalSession(): Promise<string> {
  const res = await authFetch("/billing/portal", { method: "POST" });
  if (!res.ok) {
    throw new Error(await extractErrorDetail(res, getI18n().t("error.billingPortal")));
  }
  const data = (await res.json()) as { url: string };
  return data.url;
}

/** The server did not take a purchase from a store; the status says whether
 *  posting it again can help (docs/mobile-apps.md). */
export class StoreTransactionError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** `move`: take the subscription off the Mealbot account it is on now. Only
 *  after the person has agreed that the other account loses access. */
export async function postStoreTransaction(shop: "apple" | "google", proof: string, move: boolean): Promise<void> {
  const res =
    shop === "google"
      ? await authFetch("/billing/google/purchase", {
          method: "POST",
          body: JSON.stringify({ purchase_token: proof, move }),
        })
      : await authFetch("/billing/apple/transaction", {
          method: "POST",
          body: JSON.stringify({ signed_transaction: proof, move }),
        });
  // Not res.ok: a 202 is Google still waiting for the money, so there is no access yet.
  if (res.status !== 204) {
    throw new StoreTransactionError(
      await extractErrorDetail(res, getI18n().t("billing.app.notSettled")),
      res.status,
    );
  }
}


// --- Password reset (both endpoints are unauthenticated) ---

export async function requestPasswordReset(email: string): Promise<void> {
  // Resolves on any 2xx. The endpoint returns 204 for unknown addresses
  // too, on purpose (no account enumeration), so the caller must
  // show the SAME neutral confirmation regardless — do not branch on "found".
  const res = await authFetch("/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  const { t } = getI18n();
  if (res.status === 429) throw new Error(t("auth.changePassword.rateLimited"));
  // 422 = malformed email (Pydantic EmailStr). Anything else is unexpected.
  if (res.status === 422) throw new Error(t("auth.changeEmail.invalidEmail"));
  if (!res.ok) throw new Error(`${t("auth.forgot.failed")} (${res.status})`);
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const res = await authFetch("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, new_password: newPassword }),
  });
  if (res.ok) return;
  const { t } = getI18n();
  if (res.status === 429) throw new Error(t("auth.changePassword.rateLimited"));
  // 400 carries a friendly `detail` string (invalid / expired / used link). A
  // 422 is a weak password, which the dialog's own rules stop before this.
  const detail = await extractErrorDetail(res, t("auth.reset.failed"));
  throw res.status === 400 ? new ResetLinkDeadError(detail) : new Error(detail);
}

export async function fetchUserProfile(): Promise<UserProfile> {
  const res = await authFetch("/users");
  if (!res.ok) throw new Error(`Profile fetch failed: ${res.status}`);
  return res.json();
}

export async function updateUserProfile(
  data: Partial<Pick<UserProfile, "country" | "language" | "measurement_system" | "variability" | "include_spices" | "track_snacks" | "show_pieces" | "show_nutrition" | "need_to_use_enabled" | "onboarding_completed" | "default_day_layout" | "tastes" | "questions_seen">>
): Promise<UserProfile> {
  const res = await authFetch("/users", {
    method: "PATCH",
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(`Profile update failed: ${res.status}`);
  return res.json();
}

export async function scanReceipt(
  file: File,
  source: ScanSource,
  copy: RequestCopy,
): Promise<ScannedItemsResponse> {
  await allowAi();
  const formData = new FormData();
  formData.append("file", file);

  let res: Response;
  try {
    res = await authFetch(`/fridge/scan?source=${source}`, {
      method: "POST",
      body: formData,
    });
  } catch {
    // No Response at all (network down, aborted): the browser's own message
    // ("Failed to fetch", "Load failed") is English and tells the user nothing.
    throw new Error(copy.fallback);
  }
  if (res.status === 402) throw new PaywallError();
  if (res.status === 429) {
    // Two different 429s share this status. The usage cap
    // (deps.require_generation_budget) carries its sentence in `user_detail`
    // under `code: "usage_cap_reached"`; slowapi's per-minute limit carries
    // nothing a person should read, whatever shape its envelope has. So branch
    // on the code, never on whether a `detail` happens to be present.
    let detail: { code?: unknown; user_detail?: unknown } | null | undefined;
    try {
      detail = (await res.json())?.detail;
    } catch {
      // non-JSON body: the rate limit
    }
    if (detail?.code === "usage_cap_reached" && typeof detail.user_detail === "string") {
      throw new Error(detail.user_detail);
    }
    throw new Error(copy.rateLimited);
  }
  if (!res.ok) {
    // The email-confirmation gate makes 403 a ROUTINE state here, and its
    // detail ("Please confirm your email address…") is user-facing copy.
    throw new Error(await extractErrorDetail(res, copy.fallback));
  }
  return res.json();
}

export async function fetchPlan(planId: number): Promise<MealPlanResponse> {
  const res = await authFetch(`/plan/${planId}`);
  if (!res.ok) {
    throw new Error(`Failed to load plan: ${res.status}`);
  }
  return res.json();
}

export async function fetchPlanNutrition(planId: number): Promise<PlanNutrition> {
  const res = await authFetch(`/plan/${planId}/nutrition`);
  if (!res.ok) throw new Error(`Failed to load nutrition: ${res.status}`);
  return res.json();
}

/** What is known of an item added by hand: its FoodKeeper fridge time, null
 *  when the table gives none, and its usual tin when it is a tinned food. A
 *  POST body, so food names stay out of URLs. */
export async function lookupKeepTime(name: string, signal?: AbortSignal): Promise<FoodLookup> {
  const res = await authFetch("/fridge/keep-time", {
    method: "POST",
    body: JSON.stringify({ name }),
    signal,
  });
  if (!res.ok) throw new Error(`Failed to look up the fridge time: ${res.status}`);
  return res.json();
}

/** The cooking-temperature lines for a dish in cook mode. Only the fields
 *  the server keys on, plus the amount its model requires. */
export async function fetchCookTemperatures(
  ingredients: IngredientAmount[],
  mealEntryId: number | null,
): Promise<CookTemperatures> {
  const res = await authFetch("/plan/cook-temperatures", {
    method: "POST",
    body: JSON.stringify({
      ingredients: ingredients.map(({ name, name_en, quantity_grams, is_spice }) => ({
        name, name_en: name_en ?? null, quantity_grams, is_spice: is_spice ?? false,
      })),
      meal_entry_id: mealEntryId,
    }),
  });
  if (!res.ok) throw new Error(`Failed to load cooking temperatures: ${res.status}`);
  return res.json();
}

export async function generateRecipe(
  payload: SingleRecipeRequest,
): Promise<SingleRecipeResponse> {
  await allowAi();
  const res = await authFetch("/recipe/generate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (res.status === 402) throw new PaywallError();
  if (!res.ok) {
    // Surface the backend `detail` — including the fail-closed allergen message
    // (422) — rather than dumping the raw JSON body into the alert.
    throw new Error(await extractErrorDetail(res, getI18n().t("cookNow.generateFailed")));
  }
  return res.json();
}

async function askWhatInstead(path: string, body: object, headers?: HeadersInit): Promise<MissingIngredientResponse> {
  await allowAi();
  const res = await authFetch(path, { method: "POST", body: JSON.stringify(body), headers });
  if (res.status === 402) throw new PaywallError();
  if (!res.ok) throw new Error(await extractErrorDetail(res, getI18n().t("missing.failed")));
  return res.json();
}

/** What to do about the food of a planned meal that is not at home, or not enough. */
export function missingFromMeal(
  planId: number, dayIndex: number, mealIndex: number, asked: MissingFoods,
): Promise<MissingIngredientResponse> {
  return askWhatInstead(`/plan/${planId}/days/${dayIndex}/meals/${mealIndex}/missing`, asked);
}

/**
 * The same for a Cook Now recipe, which only the browser has. `writtenIn` is
 * the recipe's language, not the app's when that was switched since: the
 * server reads the foods for allergens in it.
 */
export function missingFromRecipe(
  payload: SingleRecipeRequest & MissingFoods & { recipe: PlannedMeal },
  writtenIn: Locale,
): Promise<MissingIngredientResponse> {
  return askWhatInstead("/recipe/missing", payload, { "Accept-Language": writtenIn });
}

/** The allergens an edit brought back into a Cook Now recipe. Nothing is saved. */
export async function checkEditedRecipe(
  payload: Pick<CookRecipeRequest, "meal_type" | "diet_types" | "allergens" | "eaters" | "people" | "recipe">,
): Promise<AllergenWarning[]> {
  const res = await authFetch("/recipe/check-edit", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Recipe edit check failed: ${res.status}`);
  return res.json();
}

export async function cookRecipe(
  payload: CookRecipeRequest,
): Promise<MealEntrySummary> {
  const res = await authFetch("/recipe/cook", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await extractErrorDetail(res, getI18n().t("cookNow.saveFailed")));
  }
  return res.json();
}

export async function favoriteRecipe(
  payload: FavoriteRecipeRequest,
): Promise<MealEntrySummary> {
  const res = await authFetch("/recipe/favorite", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Recipe favorite failed: ${res.status} - ${txt}`);
  }
  return res.json();
}

export async function updateMeal(
  planId: number,
  dayIndex: number,
  mealIndex: number,
  body: MealEditRequest,
): Promise<MealEditResponse> {
  const res = await authFetch(
    `/plan/${planId}/days/${dayIndex}/meals/${mealIndex}`,
    { method: "PATCH", body: JSON.stringify(body) },
  );
  if (!res.ok) {
    // Surface the backend's human-readable `detail` (e.g. "steps[0] exceeds
    // 1000 characters", "Cannot edit a finished plan…") rather than dumping raw
    // FastAPI JSON into the UI.
    const detail = await extractErrorDetail(res, getI18n().t("planner.saveFailed"));
    throw res.status === 409 ? new ConflictError(detail) : new Error(detail);
  }
  return res.json();
}

// --- Admin stats (require an admin session; the backend gates with 403) ---

function statRange(from?: string, to?: string, granularity?: StatGranularity): string {
  const p = new URLSearchParams();
  if (from) p.set("from", from);
  if (to) p.set("to", to);
  if (granularity) p.set("granularity", granularity);
  const qs = p.toString();
  return qs ? `?${qs}` : "";
}

export async function fetchAdminOverview(): Promise<OverviewStats> {
  const res = await authFetch("/admin/stats/overview");
  if (!res.ok) throw new Error(`Admin overview failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminUsage(
  from?: string,
  to?: string,
  granularity: StatGranularity = "day",
): Promise<UsageStatsResponse> {
  const res = await authFetch(`/admin/stats/usage${statRange(from, to, granularity)}`);
  if (!res.ok) throw new Error(`Admin usage failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminActivity(
  from?: string,
  to?: string,
  granularity: StatGranularity = "day",
): Promise<ActivityStatsResponse> {
  const res = await authFetch(`/admin/stats/activity${statRange(from, to, granularity)}`);
  if (!res.ok) throw new Error(`Admin activity failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminRevenue(): Promise<RevenueStats> {
  const res = await authFetch("/admin/stats/revenue");
  if (!res.ok) throw new Error(`Admin revenue failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminFunnel(): Promise<FunnelStatsResponse> {
  const res = await authFetch("/admin/stats/funnel");
  if (!res.ok) throw new Error(`Admin funnel failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminFeatures(): Promise<FeatureUseResponse> {
  const res = await authFetch("/admin/stats/features");
  if (!res.ok) throw new Error(`Admin features failed: ${res.status}`);
  return res.json();
}

/** The names of the buttons tapped since the last call (utils/featureUse.ts). `keepalive` lets it outlive the page. */
export async function reportFeatures(names: string[]): Promise<void> {
  await authFetch("/feature-use", { method: "POST", keepalive: true, body: JSON.stringify({ names }) });
}

export async function fetchAdminSteps(): Promise<PageStepsResponse> {
  const res = await authFetch("/admin/stats/steps");
  if (!res.ok) throw new Error(`Admin steps failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminWorkflows(days: number): Promise<WorkflowsResponse> {
  const res = await authFetch(`/admin/stats/workflows?days=${days}`);
  if (!res.ok) throw new Error(`Admin workflows failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminCosts(): Promise<CostStatsResponse> {
  const res = await authFetch("/admin/stats/costs");
  if (!res.ok) throw new Error(`Admin costs failed: ${res.status}`);
  return res.json();
}

/** What the Costs tab writes down. `path` is one of /admin/costs/…: an item, a
 *  provider's bill or the goal. */
export async function writeAdminCosts(
  method: "POST" | "PUT" | "DELETE",
  path: `/admin/costs/${string}`,
  body?: CostItemBody | { month: string; provider: string; czk: number } | { in_profit_by: string | null },
): Promise<void> {
  const res = await authFetch(path, {
    method,
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Not saved"));
}

export async function fetchAdminAds(): Promise<AdMoneyResponse> {
  const res = await authFetch("/admin/stats/ads");
  if (!res.ok) throw new Error(`Admin ads failed: ${res.status}`);
  return res.json();
}

// --- User management (admin; the backend gates all of these with 403) ---

export interface AdminUserQuery {
  q?: string;
  status?: AdminUserStatusFilter;
  role?: AdminUserRoleFilter;
  limit?: number;
  offset?: number;
}

/** Pull the backend's `detail` (a plain string on 400/404/409, or the first
 * Pydantic message on a 422) so admin mutation errors surface a real reason.
 *
 * A thin wrapper, not a second implementation: this used to be a near-copy of
 * `extractErrorDetail` whose only real difference was rendering a 422's field
 * errors, which the shared helper now takes as an opt-in. Kept as a named
 * function purely so the thirteen admin call sites don't each repeat the
 * option — delete it the day admin stops wanting field errors. */
function adminErrorDetail(res: Response, fallback: string): Promise<string> {
  return extractErrorDetail(res, fallback, { fieldErrors: true });
}

export async function fetchAdminUsers(
  query: AdminUserQuery = {},
): Promise<AdminUserListResponse> {
  const p = new URLSearchParams();
  if (query.q) p.set("q", query.q);
  if (query.status && query.status !== "all") p.set("status", query.status);
  if (query.role && query.role !== "all") p.set("role", query.role);
  if (query.limit != null) p.set("limit", String(query.limit));
  if (query.offset != null) p.set("offset", String(query.offset));
  const qs = p.toString();
  const res = await authFetch(`/admin/users${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error(`Admin users failed: ${res.status}`);
  return res.json();
}

export async function createAdminUser(body: {
  email: string;
  password: string;
  is_admin?: boolean;
  is_comped?: boolean;
}): Promise<AdminUser> {
  const res = await authFetch("/admin/users", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not create the user"));
  return res.json();
}

export async function updateAdminUser(
  id: number,
  body: AdminUserUpdate,
): Promise<AdminUser> {
  const res = await authFetch(`/admin/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not update the user"));
  return res.json();
}

export async function resetAdminUserOnboarding(id: number): Promise<AdminUser> {
  const res = await authFetch(`/admin/users/${id}/reset-onboarding`, { method: "POST" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not reset onboarding"));
  return res.json();
}

/** Force-confirm a stuck user's address (POST /admin/users/{id}/verify-email).
 *  Server-audited — it bypasses the email-confirmation gate. */
export async function verifyAdminUserEmail(id: number): Promise<AdminUser> {
  const res = await authFetch(`/admin/users/${id}/verify-email`, { method: "POST" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not verify the email"));
  return res.json();
}

export async function forceLogoutAdminUser(id: number): Promise<void> {
  const res = await authFetch(`/admin/users/${id}/logout`, { method: "POST" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not log the user out"));
}

export async function deleteAdminUser(id: number): Promise<void> {
  const res = await authFetch(`/admin/users/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not delete the user"));
}

// --- Admin: invite links ---

export async function createInvite(
  body: InviteCreateRequest = {},
): Promise<InviteCreateResponse> {
  const res = await authFetch("/admin/invites", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not generate the invite"));
  return res.json();
}

export async function fetchInvites(): Promise<InviteListResponse> {
  const res = await authFetch("/admin/invites");
  if (!res.ok) throw new Error(`Admin invites failed: ${res.status}`);
  return res.json();
}

export async function revokeInvite(id: number): Promise<InviteListItem> {
  const res = await authFetch(`/admin/invites/${id}/revoke`, { method: "POST" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not revoke the invite"));
  return res.json();
}

// --- Policy-change notice email (admin "Notices" tab) ---

export async function fetchPolicyNotice(): Promise<PolicyNoticePreview> {
  const res = await authFetch("/admin/policy-notice");
  if (!res.ok) throw new Error(`Policy notice preview failed: ${res.status}`);
  return res.json();
}

/** Queue the notice. `confirmRecipients` is the eligible count the admin was
 *  shown; the server refuses (409, with the reason) if it no longer matches. */
export async function sendPolicyNotice(
  confirmRecipients: number,
): Promise<PolicyNoticeSendResponse> {
  const res = await authFetch("/admin/policy-notice/send", {
    method: "POST",
    body: JSON.stringify({ confirm_recipients: confirmRecipients }),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not send the notice"));
  return res.json();
}

// --- Email confirmation ---

/**
 * Redeem a confirmation link. Unauthenticated on purpose — the token IS the
 * proof, and these links are routinely opened from a phone mail client rather
 * than the browser that registered. Throws on an invalid/expired/used token so
 * the caller can offer a resend.
 */
export async function verifyEmail(token: string): Promise<void> {
  const res = await fetch(`${API_BASE}/auth/verify-email`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) {
    throw new Error("This confirmation link is invalid or has expired.");
  }
}

/** Re-send the confirmation link to the CURRENT user's own address. */
/** The banner showed a version the server no longer asks for (a deploy landed
 *  while the tab was open). Nothing was recorded. */
export class TermsVersionStaleError extends Error {}

/**
 * Record "I agree" for the legal change the banner showed.
 *
 * Sends only the version; the server stamps its own clock and version. A 409
 * means that version is stale, which the caller handles by re-reading the
 * profile; anything else is a plain failure to retry.
 */
export async function acceptTermsVersion(version: string): Promise<AuthLoginResponse> {
  const res = await authFetch("/users/terms/accept", {
    method: "POST",
    body: JSON.stringify({ version }),
  });
  if (res.status === 409) throw new TermsVersionStaleError();
  if (!res.ok) throw new Error("Could not record your agreement.");
  return (await res.json()) as AuthLoginResponse;
}

/** The consent checkbox showed a text the server no longer asks for (a deploy
 *  landed while the tab was open). Nothing was recorded. */
export class HealthConsentStaleError extends Error {}

/**
 * Record explicit consent to process diets, allergens and ingredients to avoid.
 * Sends only the version of the sentence the checkbox showed; the server stamps
 * its own clock and version and answers 409 when that text is out of date.
 */
export async function grantHealthConsentRequest(version: string): Promise<AuthLoginResponse> {
  const res = await authFetch("/users/health-consent", {
    method: "POST",
    body: JSON.stringify({ version }),
  });
  if (res.status === 409) throw new HealthConsentStaleError();
  if (!res.ok) throw new Error(await extractErrorDetail(res));
  return (await res.json()) as AuthLoginResponse;
}

/** Withdraw that consent. The server also empties those fields in saved plans. */
export async function withdrawHealthConsentRequest(): Promise<AuthLoginResponse> {
  const res = await authFetch("/users/health-consent", { method: "DELETE" });
  if (!res.ok) throw new Error(await extractErrorDetail(res));
  return (await res.json()) as AuthLoginResponse;
}

export async function resendVerificationEmail(): Promise<void> {
  // English on purpose: the banner never shows this message, only its own
  // translated "couldn't resend" line.
  const failed = "Could not resend the confirmation email.";
  const res = await authFetchWithFreshSession(
    "/auth/resend-verification",
    { method: "POST" },
    failed,
  );
  if (!res.ok) throw new Error(failed);
}

/**
 * Move the account to a different address.
 *
 * The server re-verifies the password, revokes every OTHER session and rotates
 * this device's cookies on the 204 — so the caller must refresh the profile
 * afterwards: `email` changed and `email_verified` is now false again.
 *
 * Errors are surfaced verbatim through extractErrorDetail because every one of
 * them is something the user must act on differently — 401 wrong password, 409
 * address already registered, 400 that is already your address — and a generic
 * "couldn't change it" would leave them guessing which. `copy` (already
 * translated) covers the failures that carry no usable `detail`.
 */
export async function changeEmail(
  currentPassword: string,
  newEmail: string,
  copy: RequestCopy & { invalidEmail: string },
): Promise<void> {
  const res = await authFetchWithFreshSession(
    "/auth/email",
    {
      method: "POST",
      body: JSON.stringify({ current_password: currentPassword, new_email: newEmail }),
    },
    copy.fallback,
  );
  if (res.ok) return;
  // 422 is Pydantic's EmailStr rejection, a LIST detail that extractErrorDetail
  // deliberately will not render. The browser's type="email" check lets through
  // addresses EmailStr refuses ("a@b"), so it is reachable, and the user can fix it.
  if (res.status === 422) throw new Error(copy.invalidEmail);
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

/**
 * The sentences these calls may have to invent, passed in ALREADY TRANSLATED
 * by the component.
 *
 * `api.ts` runs outside React and cannot call `t()`, so any English literal in
 * here is English forever: older calls in this file still carry some (for
 * example requestPasswordReset, resetPassword and redeemInvite), which is the
 * bug this shape avoids rather than the precedent it follows. Everything else
 * the user sees on these paths is a server `detail`, which the backend
 * already localises.
 */
export interface RequestCopy {
  /** Shown on 429 — slowapi's envelope carries no `detail` to render. */
  rateLimited: string;
  /**
   * Shown when there is no server sentence to show: the response carries no
   * usable `detail` (non-JSON body, a Pydantic list). For scanReceipt and the
   * authFetchWithFreshSession calls also when the request never got a
   * Response (network failure), and for the latter when the refresh found the
   * session ended and the request was not sent. The plain authFetch calls let
   * a network failure's browser error through (mergeFridgeItems has its own
   * `connectionLost`).
   */
  fallback: string;
}

/**
 * Download everything the account owns as one JSON file.
 *
 * Goes through `authFetch` rather than a plain `<a download href="/api/…">`,
 * which would be less code: an anchor downloads whatever comes back, so a 401
 * or a 429 lands in the user's Downloads folder as a file full of error JSON,
 * and the silent-refresh retry never runs. Fetching first means a failure is a
 * message on screen and a success is still a real file.
 *
 * The filename comes from the server's Content-Disposition when present — it
 * carries the export date — with a static fallback for the case where a proxy
 * strips the header.
 */
export async function downloadMyData(copy: RequestCopy): Promise<void> {
  const res = await authFetch("/users/export");
  if (!res.ok) {
    // slowapi's 429 envelope has no `detail` key at all, so extractErrorDetail
    // has nothing to render. It is also the likeliest failure here (5/hour).
    if (res.status === 429) throw new Error(copy.rateLimited);
    throw new Error(await extractErrorDetail(res, copy.fallback));
  }
  const match = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "");
  const blob = await res.blob();
  try {
    await saveFile(blob, match?.[1] ?? "mealbot-export.json");
  } catch (err) {
    console.warn("Export not saved", err);
    throw new Error(copy.fallback, { cause: err });
  }
}

/**
 * Permanently delete the caller's own account.
 *
 * The server cancels the Stripe subscription BEFORE deleting and 503s if that
 * fails, so a failure here can mean "nothing happened, try again" — which is
 * why the detail is surfaced verbatim rather than collapsed into one message.
 * On success every cookie is cleared server-side; the caller is responsible for
 * dropping SPA state (there is no session left to refresh).
 */
export async function deleteAccount(
  currentPassword: string,
  copy: RequestCopy,
): Promise<void> {
  const res = await authFetchWithFreshSession(
    "/auth/delete-account",
    { method: "POST", body: JSON.stringify({ current_password: currentPassword }) },
    copy.fallback,
  );
  if (res.ok) return;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

/**
 * Change the caller's password.
 *
 * On the 204 the server has revoked every session, including the one this
 * request came in on, and set fresh cookies for THIS device, so the caller
 * stays signed in here and needs to do nothing further. Other devices are out.
 *
 * The two answers a user can act on, 401 wrong current password and 400 new
 * password equals the current one, are LocalizedHTTPException, so their
 * `detail` already arrives in the user's language and is surfaced verbatim.
 * A 422 (complexity) can only follow a bypassed client-side check and gets the
 * fallback, as does a request that never got a Response.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
  copy: RequestCopy,
): Promise<void> {
  const res = await authFetchWithFreshSession(
    "/auth/password",
    {
      method: "POST",
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    },
    copy.fallback,
  );
  if (res.ok) return;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

// --- Access requests (admin triage of the public landing form) ---

export async function fetchFoodNames(): Promise<FoodNamesResponse> {
  const res = await authFetch("/admin/food-names");
  if (!res.ok) throw new Error(`Admin food names failed: ${res.status}`);
  return res.json();
}

/** What the fridge calls a name from now on; null: it is no food. */
export async function decideFoodName(lang: "cs" | "en", name: string, shelf: string | null): Promise<void> {
  const res = await authFetch("/admin/food-names", { method: "PATCH", body: JSON.stringify({ lang, name, shelf }) });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not save the name"));
}

export async function fetchAccessRequests(
  status?: AccessRequestStatus,
): Promise<AccessRequestListResponse> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await authFetch(`/admin/access-requests${qs}`);
  if (!res.ok) throw new Error(`Admin access requests failed: ${res.status}`);
  return res.json();
}

export async function updateAccessRequest(
  id: number,
  status: "handled" | "dismissed",
): Promise<AccessRequestItem> {
  const res = await authFetch(`/admin/access-requests/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not update the request"));
  return res.json();
}

export async function deleteAccessRequest(id: number): Promise<void> {
  const res = await authFetch(`/admin/access-requests/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not delete the request"));
}

// --- Invite redemption (unauthenticated self-register from an admin link) ---

export async function redeemInvite(
  token: string,
  email: string,
  password: string,
  /**
   * Passed through as the user actually left it, NOT hardcoded true. The form
   * already blocks submission when it is unticked, so sending a constant would
   * work — right up until a bug enables the button without the box, at which
   * point it would silently fabricate consent. Sending the real value means the
   * server's 422 is the backstop.
   */
  acceptTerms: boolean,
): Promise<void> {
  const res = await authFetch("/users/register-invite", {
    method: "POST",
    body: JSON.stringify({ token, email, password, accept_terms: acceptTerms }),
  });
  if (res.ok) return;
  const { t } = getI18n();
  if (res.status === 429) throw new Error(t("auth.changePassword.rateLimited"));
  // A field error, which the server words in English only. The form has checked
  // the password by the server's own rules, so what is left is the address.
  if (res.status === 422) throw new Error(t("auth.changeEmail.invalidEmail"));
  // 400 = invalid/expired/used/revoked link (opaque), 409 = email taken.
  throw new Error(await extractErrorDetail(res));
}

// --- User feedback: submit (authed) + admin moderation (403-gated server-side) ---

export async function submitFeedback(
  body: FeedbackCreateRequest,
): Promise<FeedbackSubmitResponse> {
  await allowAi();
  const res = await authFetch("/feedback", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (res.ok) return res.json();
  // The backend returns a friendly `detail` string on 422 (gate reject), 409
  // (duplicate), 429 (too many open) and 503 (disabled).
  throw new Error(await extractErrorDetail(res, getI18n().t("feedback.failed")));
}

export interface AdminFeedbackQuery {
  status?: FeedbackStatusFilter;
  kind?: string;
  limit?: number;
  offset?: number;
}

export async function fetchAdminFeedback(
  query: AdminFeedbackQuery = {},
): Promise<AdminFeedbackListResponse> {
  const p = new URLSearchParams();
  if (query.status && query.status !== "all") p.set("status", query.status);
  if (query.kind) p.set("kind", query.kind);
  if (query.limit != null) p.set("limit", String(query.limit));
  if (query.offset != null) p.set("offset", String(query.offset));
  const qs = p.toString();
  const res = await authFetch(`/admin/feedback${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error(`Admin feedback failed: ${res.status}`);
  return res.json();
}

export async function fetchAdminFeedbackDetail(id: number): Promise<AdminFeedbackDetail> {
  const res = await authFetch(`/admin/feedback/${id}`);
  if (!res.ok) throw new Error(`Admin feedback detail failed: ${res.status}`);
  return res.json();
}

export async function updateAdminFeedback(
  id: number,
  status: FeedbackModerationStatus,
): Promise<AdminFeedbackDetail> {
  const res = await authFetch(`/admin/feedback/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not update the report"));
  return res.json();
}

export async function retriageAdminFeedback(id: number): Promise<AdminFeedbackDetail> {
  const res = await authFetch(`/admin/feedback/${id}/retriage`, { method: "POST" });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not re-run triage"));
  return res.json();
}

/** The money-mover: mark accepted, grant the €1 credit (if eligible), open a ticket.
 *  Idempotent server-side (never double-credits). */
export async function acceptAdminFeedback(
  id: number,
  comment: string | null,
): Promise<AdminFeedbackDetail> {
  const res = await authFetch(`/admin/feedback/${id}/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ comment }),
  });
  if (!res.ok) throw new Error(await adminErrorDetail(res, "Could not accept the report"));
  return res.json();
}

/**
 * Post "ate it / threw it out" answers.
 *
 * Separate from the fridge write on purpose: PUT /fridge replaces the whole
 * list, so the server cannot infer that an item was removed, let alone why.
 * Callers fire this AFTER the fridge edit is away — the answers are optional
 * metadata and must never be able to cost the user their edit.
 */
export async function recordWaste(entries: WasteEntry[]): Promise<WasteRecordedResponse> {
  const res = await authFetch(`/fridge/waste`, {
    method: "POST",
    body: JSON.stringify(entries),
  });
  if (!res.ok) throw new Error(`Waste capture failed: ${res.status}`);
  return res.json();
}

export async function mergeFridgeItems(
  items: StockItem[],
  generationIds: number[],
  copy: RequestCopy & { connectionLost: string },
): Promise<StockItem[]> {
  // One generation_id per scan rides as a repeated query param so the merge
  // body stays a bare item array; the server owner-checks each for telemetry.
  // ponytail: the server refuses more than 20 ids, so a longer list sends none
  // (that save's edit telemetry is skipped). A prefix would be compared with
  // the whole list and record corrections nobody made.
  const qs = new URLSearchParams(
    (generationIds.length > 20 ? [] : generationIds).map((id) => ["generation_id", String(id)]),
  ).toString();
  let res: Response;
  try {
    res = await authFetch(`/fridge/merge${qs ? `?${qs}` : ""}`, {
      method: "POST",
      body: JSON.stringify(items),
    });
  } catch {
    // No Response: the merge may have committed before the connection dropped,
    // and it is not idempotent, so "try again" could add everything twice.
    throw new Error(copy.connectionLost);
  }
  if (res.status === 429) throw new Error(copy.rateLimited);
  if (!res.ok) throw new Error(await extractErrorDetail(res, copy.fallback));
  return res.json();
}

/** Roughly how many whole meals for `people` the food at home is enough for. */
export async function fetchMealsAtHome(people: number): Promise<number> {
  const res = await authFetch(`/fridge/meals?people=${people}`);
  if (!res.ok) throw new Error(`Meals at home failed: ${res.status}`);
  return ((await res.json()) as { meals: number }).meals;
}

// --- Start fresh prompt (docs/restock-design.md, "Return after an absence") ---

export async function fetchRestockStatus(): Promise<RestockStatus> {
  const res = await authFetch("/fridge/restock");
  if (!res.ok) throw new Error(`Restock status failed: ${res.status}`);
  return res.json();
}

/** Whether a scan named a food right. Only counted, so a failure is nobody's problem. */
export async function answerNameQuestion(name: string, good: boolean): Promise<void> {
  try {
    await authFetch("/fridge/name-answer", { method: "POST", body: JSON.stringify({ name, good }) });
  } catch {
    // Offline: the next scan asks again.
  }
}

/** Either answer to the prompt. A failure shows nothing: the prompt is already
 *  closed and stays closed for the session. */
export async function answerRestockPrompt(): Promise<RestockStatus> {
  const res = await authFetch("/fridge/restock/answer", { method: "POST" });
  if (!res.ok) throw new Error(`Restock answer failed: ${res.status}`);
  return res.json();
}

// --- Households (docs/household-design.md, "Join and leave") ---
//
// Every refusal here carries a server `detail` in the user's language; the copy
// covers only a 429 and a body without one (see RequestCopy).

export async function fetchHousehold(): Promise<Household> {
  const res = await authFetch("/household");
  if (!res.ok) throw new Error(`Household failed: ${res.status}`);
  return res.json();
}

export async function createHouseholdInvite(
  email: string,
  copy: RequestCopy,
): Promise<HouseholdInviteCreated> {
  const res = await authFetch("/household/invites", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  if (res.ok) return res.json();
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

export async function revokeHouseholdInvite(id: number, copy: RequestCopy): Promise<void> {
  const res = await authFetch(`/household/invites/${id}`, { method: "DELETE" });
  if (res.ok) return;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

/** On success this account is in another household: reload the page. */
export async function joinHousehold(code: string, copy: RequestCopy): Promise<void> {
  const res = await authFetch("/household/join", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
  if (res.ok) return;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

/** On success this account is in a household of its own: reload the page.
 *  `people`: who of those without an account comes along. */
export async function leaveHousehold(copy: RequestCopy, people: number[]): Promise<void> {
  const res = await authFetch("/household/leave", {
    method: "POST",
    body: JSON.stringify({ people }),
  });
  if (res.ok) return;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

async function peopleRequest(path: string, init: RequestInit, copy: RequestCopy): Promise<Response> {
  const res = await authFetch(`/household/people${path}`, init);
  if (res.ok) return res;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

export async function addPerson(body: PersonBody, copy: RequestCopy): Promise<HouseholdPerson> {
  const res = await peopleRequest("", { method: "POST", body: JSON.stringify(body) }, copy);
  return res.json();
}

export async function changePerson(
  id: number,
  body: PersonBody,
  copy: RequestCopy,
): Promise<HouseholdPerson> {
  const res = await peopleRequest(`/${id}`, { method: "PUT", body: JSON.stringify(body) }, copy);
  return res.json();
}

export async function deletePerson(id: number, copy: RequestCopy): Promise<void> {
  await peopleRequest(`/${id}`, { method: "DELETE" }, copy);
}

export async function savePersonDiet(
  id: number,
  body: PersonDietBody,
  copy: RequestCopy,
): Promise<HouseholdPerson> {
  const res = await peopleRequest(`/${id}/diet`, { method: "PUT", body: JSON.stringify(body) }, copy);
  return res.json();
}

/** Back to "nobody has said what they must avoid". */
export async function deletePersonDiet(id: number, copy: RequestCopy): Promise<void> {
  await peopleRequest(`/${id}/diet`, { method: "DELETE" }, copy);
}

export async function fetchDietaryProfile(): Promise<DietaryProfile | null> {
  const res = await authFetch("/users/dietary-profile");
  if (!res.ok) throw new Error(`Dietary profile failed: ${res.status}`);
  return res.json();
}

export async function saveDietaryProfile(
  body: DietaryProfileBody,
  copy: RequestCopy,
): Promise<DietaryProfile> {
  const res = await authFetch("/users/dietary-profile", {
    method: "PUT",
    body: JSON.stringify(body),
  });
  if (res.ok) return res.json();
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}

export async function deleteDietaryProfile(copy: RequestCopy): Promise<void> {
  const res = await authFetch("/users/dietary-profile", { method: "DELETE" });
  if (res.ok) return;
  if (res.status === 429) throw new Error(copy.rateLimited);
  throw new Error(await extractErrorDetail(res, copy.fallback));
}
