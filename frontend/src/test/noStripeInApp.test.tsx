/**
 * Both stores turn an app down for showing another way to pay than their own (App
 * Review Guidelines 3.1.1, Google Play's payments policy). Inside our phone apps
 * nobody may ever see a Stripe purchase, nor a link to the other store.
 *
 * So the whole app is rendered as those apps show it, in every state a
 * subscription can be in, everything on the subscription screens is pressed, and
 * one sight of Stripe fails the run. "The walk itself" does the same as a
 * browser, where Stripe has to turn up: that is how we know the walk would see it.
 */
import { runAs, store } from "./shellBridge";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { inApp, thisShop } from "../appstore/mealbotStore";
import { useBilling } from "../hooks/useBilling";
import { AuthProvider } from "../contexts/AuthContext";
import { navigate, openSettings } from "../navigation/view";
import { getI18n } from "../i18n";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { createTestQueryClient, setMobileViewport } from "./test-utils";

const PERIOD_END = "2027-01-03T10:00:00Z";
const PROFILE = {
  id: 1,
  email: "cook@example.com",
  country: "Czechia",
  language: "Czech",
  measurement_system: "metric",
  variability: "medium",
  include_spices: true,
  track_snacks: false,
  show_pieces: false,
  show_nutrition: true,
  need_to_use_enabled: true,
  waste_tracking_enabled: false,
  onboarding_completed: true,
  is_admin: false,
  default_day_layout: null,
  subscription_status: "none",
  current_period_end: null as string | null,
  cancel_at_period_end: false,
  subscription_plan: null as string | null,
  is_subscribed: false,
  is_comped: false,
  has_stripe_customer: false,
  trial_refused: false,
  trial_available: true,
  trial_without_card: false,
  apple_subscription: null as object | null,
  google_subscription: null as object | null,
  apple_purchase_token: null as string | null,
  apple_product_ids: [] as string[],
  google_account_token: null as string | null,
  google_product_id: null as string | null,
  google_base_plan_ids: [] as string[],
  email_verified: true,
  // Its reward is money off the Stripe invoice.
  can_send_feedback: true,
};
const TOKEN = {
  apple_purchase_token: "00000000-0000-4000-8000-000000000001",
  apple_product_ids: ["m", "y"],
  google_account_token: "00000000-0000-4000-8000-000000000001",
  google_product_id: "mealbot",
  google_base_plan_ids: ["monthly", "yearly"],
};
const PAYING = { has_stripe_customer: true, is_subscribed: true, current_period_end: PERIOD_END, subscription_plan: "monthly" };
const APPLE = { plan: "monthly", expires_at: PERIOD_END, will_renew: true, payment_failed: false };

/** Every state of an account. `web`: in a browser its dialog or page shows Stripe. */
const STATES: Record<string, { profile: Partial<typeof PROFILE> | null; web: boolean }> = {
  "signed out": { profile: null, web: true },
  "new, may buy from the store": { profile: TOKEN, web: true },
  "new, nothing to buy from the store": { profile: {}, web: true },
  "had a trial": { profile: { ...TOKEN, trial_available: false }, web: true },
  "unconfirmed address": { profile: { email_verified: false }, web: true },
  trial: { profile: { ...PAYING, subscription_status: "trialing" }, web: true },
  "new, trial without a card": { profile: { trial_without_card: true }, web: true },
  "trial that ends by itself": {
    profile: { ...PAYING, subscription_plan: null, subscription_status: "trialing", cancel_at_period_end: true },
    web: true,
  },
  active: { profile: { ...PAYING, subscription_status: "active" }, web: true },
  "active, annual": { profile: { ...PAYING, subscription_status: "active", subscription_plan: "annual" }, web: true },
  cancelling: { profile: { ...PAYING, subscription_status: "active", cancel_at_period_end: true }, web: true },
  "card failed": { profile: { ...PAYING, subscription_status: "past_due" }, web: true },
  unpaid: { profile: { ...PAYING, is_subscribed: false, subscription_status: "unpaid" }, web: true },
  "ended, has invoices": {
    profile: { ...TOKEN, has_stripe_customer: true, trial_available: false, subscription_status: "canceled" },
    web: true,
  },
  "trial refused": {
    profile: { ...TOKEN, has_stripe_customer: true, trial_refused: true, subscription_status: "canceled" },
    web: true,
  },
  "free access, still billed": { profile: { ...PAYING, is_comped: true, subscription_status: "active" }, web: true },
  "free access": { profile: { is_comped: true, is_subscribed: true }, web: true },
  "bought from Apple": { profile: { is_subscribed: true, apple_subscription: APPLE }, web: true },
  "Apple payment failed": { profile: { apple_subscription: { ...APPLE, payment_failed: true } }, web: false },
  // A store's page sells too, so the other phone's app names it and has no link to it.
  "bought from Google": { profile: { is_subscribed: true, google_subscription: APPLE }, web: true },
  "Google payment failed": { profile: { google_subscription: { ...APPLE, payment_failed: true } }, web: true },
  "pays both": { profile: { ...PAYING, subscription_status: "active", apple_subscription: APPLE }, web: true },
};

// A price in euros is the web's. The store's comes from the fake one in crowns.
const FORBIDDEN = /stripe|€|checkout|platební stránk/i;
// Ours or this phone's store. Anything else, "/" with its prices included, is a finding.
const OURS = /^(#|mailto:|\/app|\/(cs\/)?(terms|privacy)$)/;
const STORE_PAGE = { apple: "https://apps.apple.com/account/", google: "https://play.google.com/store/account/" };

// The buttons that lead to Stripe's page. In the app one would do nothing.
const PORTAL_BUTTONS = ["billing.banner.manage", "billing.banner.updatePayment", "settings.subscription.invoices"] as const;

/** Shows the app to this account (null: nobody is signed in) and presses what
 *  there is. What was wrong. */
async function walk(profile: Partial<typeof PROFILE> | null): Promise<string[]> {
  const found = new Set<string>();
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (/\/billing\/(checkout|portal)/.test(url)) found.add(`request ${url}`);
    if (url.endsWith("/users") && profile) return Response.json({ ...PROFILE, ...profile });
    if (url.endsWith("/config")) {
      return Response.json({ registration_enabled: true, annual_billing_available: true });
    }
    if (url.includes("/billing/")) return Response.json({ url: "#stripe" });
    return Response.json({ detail: "not in this test" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  if (profile) localStorage.setItem("mealbot_user_id", "1");
  else localStorage.removeItem("mealbot_user_id");
  localStorage.removeItem("mealbot_ai_yes");
  const look = () => {
    const text = document.body.textContent ?? "";
    const hit = FORBIDDEN.exec(text);
    if (hit) found.add(`text ${text.slice(Math.max(0, hit.index - 40), hit.index + 40)}`);
    for (const a of document.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") ?? "";
      if (!OURS.test(href) && !href.startsWith(STORE_PAGE[thisShop()])) found.add(`link ${href}`);
    }
    for (const b of document.querySelectorAll("button")) {
      if (PORTAL_BUTTONS.some((key) => b.textContent === getI18n().t(key))) found.add(`button ${b.textContent}`);
    }
  };

  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <App />
    </QueryClientProvider>,
  );
  const asked = profile ? "/users" : "/config";
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith(asked))).toBe(true));
  await act(async () => {});
  look();
  // The app first asks about AI (AskBeforeAi), in place of every other screen.
  const agree = screen.queryByRole("button", { name: getI18n().t("aiAsk.agree") });
  expect(agree !== null).toBe(inApp() && profile !== null);
  if (agree) {
    fireEvent.click(agree);
    await act(async () => {});
    look();
  }

  // First the dialog a 402 opens, then the page with Settings, Subscription on it.
  // Each button once, in the dialog and on the page; a dialog a button opens is next.
  act(() => void window.dispatchEvent(new Event("mealbot:paywall")));
  await screen.findByRole("dialog");
  const pressed = new Set<string>();
  for (;;) {
    await act(async () => {});
    look();
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
    if (!dialog) act(() => openSettings("subscription"));
    const name = (b: Element) => `${dialog ? "dialog" : "page"}: ${b.textContent}`;
    const next = [...(dialog ?? document.body).querySelectorAll("button")].find(
      (b) => !b.disabled && !b.closest("[hidden]") && !pressed.has(name(b)),
    );
    if (next) {
      pressed.add(name(next));
      fireEvent.click(next);
      continue;
    }
    if (!dialog) break;
    fireEvent.keyDown(window, { key: "Escape" });
    if (dialog.isConnected) break; // a browser, on its way to Stripe
  }
  expect(pressed.size).toBeGreaterThan(1); // it did press something
  return [...found];
}

afterEach(() => {
  cleanup();
  runAs("app");
  vi.unstubAllGlobals();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE });
  navigate("today", { replace: true });
});

// Screens that say nothing about money. Everything else in the app is real: the
// banner, Settings, both paywalls, the login screen, the footer and the API calls.
// (Pressing the feedback bubble starts a screenshot, which needs a real browser;
// what the app says about the reward is in Settings.)
vi.mock("../feedback/FeedbackWidget", () => ({ FeedbackWidget: () => null }));
vi.mock("../components/Fridge", () => ({ Fridge: () => null }));
vi.mock("../components/MealPlanner", () => ({ MealPlanner: () => null }));
vi.mock("../components/PlanCatalog", () => ({ PlanCatalog: () => null }));
vi.mock("../components/PlanCalendar", () => ({ PlanCalendar: () => null }));

describe.each(["app", "android", "old app"] as const)("in the %s nobody sees a Stripe purchase", (shell) => {
  it.each(Object.entries(STATES))("%s", async (_name, { profile }) => {
    runAs(shell);
    setMobileViewport(true);
    for (const locale of ["en", "cs"] as const) {
      useLocaleStore.setState({ locale });
      expect(await walk(profile)).toEqual([]);
      cleanup();
    }
    // The way to pay that is left, and only where there is one.
    expect(store.purchase.mock.calls.length > 0).toBe(shell !== "old app" && Boolean(profile?.apple_purchase_token));
  });
});

describe("the walk itself", () => {
  it.each(Object.entries(STATES))("sees Stripe in a browser: %s", async (_name, { profile, web }) => {
    runAs("web");
    setMobileViewport(true);
    expect((await walk(profile)).length > 0).toBe(web);
    expect(store.currentTransactions).not.toHaveBeenCalled();
  });
});

describe("behind the screens", () => {
  it("useBilling starts nothing at Stripe, whoever calls it", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ url: "#stripe" }));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useBilling(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={createTestQueryClient()}>
          <AuthProvider>{children}</AuthProvider>
        </QueryClientProvider>
      ),
    });
    await act(async () => {
      await result.current.startCheckout("monthly");
      await result.current.openPortal();
    });
    expect(fetch.mock.calls.filter(([url]) => String(url).includes("/billing/"))).toEqual([]);
    expect(result.current.checkoutPending || result.current.portalPending).toBe(false);
  });

  it.each(["success&session_id=cs_test_1", "managed", "cancel"])("a return from Stripe is only tidied away: %s", async (query) => {
    window.history.replaceState(null, "", `/app?billing=${query}`);
    expect(await walk(TOKEN)).toEqual([]);
    expect(window.location.search).toBe("");
  });

  it("only the guarded places can reach Stripe at all", () => {
    const src = resolve(process.cwd(), "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf-8" })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.|[\\/]?test[\\/]/.test(f))
      .map((f) => f.replaceAll("\\", "/"));
    const naming = (word: RegExp) => files.filter((f) => word.test(readFileSync(join(src, f), "utf-8"))).sort();
    expect(naming(/createCheckoutSession|createPortalSession/)).toEqual(["api.ts", "hooks/useBilling.ts"]);
    expect(naming(/confirmCheckout/)).toEqual(["api.ts", "components/billing/BillingReturnHandler.tsx"]);
    expect(naming(/<PaywallModal/)).toEqual(["App.tsx"]);
  });
});
