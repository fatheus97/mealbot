import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { SubscriptionBanner } from "./SubscriptionBanner";
import { SubscriptionSettings } from "./SubscriptionSettings";
import { useSubscriptionSummary } from "./subscriptionView";
import { useLocaleStore, DEFAULT_LOCALE } from "../../store/useLocaleStore";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { formatDate } from "../../i18n/localeFormat";
import type { BillingPlan } from "../../types";

// Only the auth state is faked. useBilling, the api module and authFetch are
// the real ones, so a click is followed down to the request it puts on the wire.
// The banner is quiet about most states on an ordinary visit. Here it is
// compared state by state, so every one has to show.
vi.mock("./subscriptionView", async (original) => ({
  ...(await original<typeof import("./subscriptionView")>()),
  backFromStripe: () => true,
}));
vi.mock("../../contexts/AuthContext", () => ({ useAuth: vi.fn() }));
import { useAuth } from "../../contexts/AuthContext";
const mockedUseAuth = useAuth as unknown as ReturnType<typeof vi.fn>;

const PERIOD_END = "2027-01-03T10:00:00Z";
const STRIPE_URL = "https://checkout.stripe.test/session_x";

function authState(overrides: Record<string, unknown> = {}) {
  return {
    subscriptionStatus: "none",
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    isSubscribed: false,
    isComped: false,
    trialRefused: false,
    trialAvailable: false,
    trialWithoutCard: false,
    appleSubscription: null,
    googleSubscription: null,
    emailVerified: true,
    ...overrides,
  };
}

interface Sent {
  url: string;
  method: string | undefined;
  body: unknown;
}

const realLocation = window.location;

/** Click the button named `label` in `ui`; every request the click sent, and
 *  where the tab was sent after it. */
async function clickAndRecord(ui: ReactElement, label: string): Promise<{ sent: Sent[]; went: string }> {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ url: STRIPE_URL }),
  });
  vi.stubGlobal("fetch", fetch);
  const location = { href: "http://localhost/app/settings/subscription" };
  vi.stubGlobal("location", location);
  const user = userEvent.setup();
  const { unmount } = render(ui);

  await user.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(location.href).toBe(STRIPE_URL));
  unmount();
  const sent = fetch.mock.calls.map((call) => {
    const [url, init] = call as [string, RequestInit];
    return { url, method: init.method, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
  });
  return { sent, went: location.href };
}

const PORTAL: Sent = { url: "/api/billing/portal", method: "POST", body: undefined };

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
});

afterEach(() => {
  vi.stubGlobal("location", realLocation);
  vi.useRealTimers();
});

describe("two members of a household who both pay", () => {
  const ADVICE = /One subscription covers the whole household, and partner@example\.com has access too/;
  const covered = (over: Record<string, unknown>) =>
    mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, householdAccessEmail: "partner@example.com", householdAccessLasts: true, ...over }));

  it("hear that one is enough, in Settings and in the banner, beside when theirs renews", () => {
    covered({ subscriptionStatus: "trialing", currentPeriodEnd: PERIOD_END });
    const { unmount } = render(<SubscriptionBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(ADVICE);
    expect(screen.getByRole("status")).toHaveTextContent(/Free trial, renews/);
    unmount();
    render(<SubscriptionSettings plan="monthly" />);
    expect(screen.getByText(ADVICE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manage" })).toBeInTheDocument();
  });

  it("hear it beside an App Store subscription too, unless it already ends", () => {
    const apple = { plan: "monthly", expires_at: PERIOD_END, will_renew: true, payment_failed: false };
    covered({ appleSubscription: apple });
    const { unmount } = render(<SubscriptionSettings plan={null} />);
    expect(screen.getByText(ADVICE)).toBeInTheDocument();
    unmount();
    for (const over of [{ appleSubscription: { ...apple, will_renew: false } }, { appleSubscription: apple, householdAccessLasts: false }]) {
      covered(over);
      const ending = render(<SubscriptionSettings plan={null} />);
      expect(screen.queryByText(ADVICE)).not.toBeInTheDocument();
      ending.unmount();
    }
  });

  it("reads in Czech", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    for (const over of [{ subscriptionStatus: "active", currentPeriodEnd: PERIOD_END }, { subscriptionStatus: "past_due" }, {}]) {
      covered(over);
      const { container, unmount } = render(<SubscriptionSettings plan={null} />);
      expect(container).toHaveTextContent("partner@example.com");
      expect(untranslatedEnglishIn(container)).toEqual([]);
      unmount();
    }
  });
});

describe("a trial that ends by itself", () => {
  it("has one button, to a subscription, and nothing of Stripe's pages or of a plan", () => {
    const opened = vi.fn();
    window.addEventListener("mealbot:paywall", opened);
    mockedUseAuth.mockReturnValue(
      authState({ subscriptionStatus: "trialing", isSubscribed: true, cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END }),
    );
    const { container } = render(<SubscriptionSettings plan="monthly" />);
    expect(container).toHaveTextContent(/then ends by itself\. Nothing is charged\./);
    expect(container).not.toHaveTextContent(/stripe|monthly/i);
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(opened).toHaveBeenCalledTimes(1);
    window.removeEventListener("mealbot:paywall", opened);
  });
});

describe("Settings' Subscription section calls exactly what the banner calls", () => {
  // Every state the banner has a button for. Each row: the label both show,
  // and the one request it may send.
  it.each([
    ["a trial", { subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: PERIOD_END }, "Manage", PORTAL],
    ["an active subscription", { subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: PERIOD_END }, "Manage", PORTAL],
    [
      "a subscription that ends at the period end",
      { subscriptionStatus: "active", isSubscribed: true, cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END },
      "Manage",
      PORTAL,
    ],
    ["a failed payment", { subscriptionStatus: "past_due", isSubscribed: true }, "Update payment", PORTAL],
    [
      "a failed payment on a canceled subscription",
      { subscriptionStatus: "past_due", isSubscribed: true, cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END },
      "Manage",
      PORTAL,
    ],
  ])("%s: %s", async (_name, state, label, expected) => {
    mockedUseAuth.mockReturnValue(authState(state));

    const banner = await clickAndRecord(<SubscriptionBanner />, label);
    const pane = await clickAndRecord(<SubscriptionSettings plan="annual" />, label);

    // The same one request, and the tab follows the URL the server sent back.
    expect(banner.sent).toEqual([expected]);
    expect(pane.sent).toEqual(banner.sent);
    expect(pane.went).toBe(STRIPE_URL);
  });

  it.each([
    [
      "a comped account, even with a stray failed payment",
      { isComped: true, isSubscribed: true, subscriptionStatus: "past_due" },
      "Your access is free, so there is nothing to pay.",
    ],
    [
      "an account another member of the household covers",
      { isSubscribed: true, householdAccessEmail: "partner@example.com" },
      "partner@example.com has access for your whole household, so there is nothing for you to pay.",
    ],
    [
      "billing off or an admin",
      { isSubscribed: true, subscriptionStatus: "none" },
      "Your account has full access without a subscription.",
    ],
  ])("%s: says so, and offers nothing that could fail", (_name, state, sentence) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mockedUseAuth.mockReturnValue(authState(state));

    render(<SubscriptionSettings plan={null} />);

    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});

// What granting free access leaves behind (ledger Q87): the period already paid
// for runs out on its own. Nothing to renew, and no access to lose.
describe.each([
  ["en", "Your access is free, so there is nothing to pay.", "Free access"],
  ["cs", "Přístup máte zdarma, nic neplatíte.", "Přístup zdarma"],
] as const)("free access over a subscription that is running out (%s)", (locale, sentence, summary) => {
  it.each(["active", "trialing", "past_due"])("%s: says only that access is free", (status) => {
    useLocaleStore.setState({ locale });
    mockedUseAuth.mockReturnValue(
      authState({ ...COMPED_BILLED, subscriptionStatus: status, cancelAtPeriodEnd: true }),
    );
    const banner = render(<SubscriptionBanner />);
    expect(banner.container).toBeEmptyDOMElement();
    banner.unmount();

    const pane = render(<SubscriptionSettings plan="monthly" />);
    expect(pane.container.textContent).toBe(sentence);
    pane.unmount();

    render(<Summary plan="monthly" />);
    expect(screen.getByText(summary)).toBeInTheDocument();
  });
});

// Free access beside a subscription Stripe still charges (granted before Q87, or
// restarted since): the one way out is the Portal, so both screens must offer it.
const COMPED_BILLED = { isComped: true, isSubscribed: true, hasStripeCustomer: true, currentPeriodEnd: PERIOD_END };
const COMPED_BILLED_EN =
  "⚠️ Your access is free, but your subscription is still running and will be charged. You can cancel it on Stripe's page.";

describe("a comped account whose subscription still bills", () => {
  it.each(["trialing", "active", "past_due"])(
    "%s: the banner and the section both open the Portal, with exactly one request",
    async (status) => {
      mockedUseAuth.mockReturnValue(authState({ ...COMPED_BILLED, subscriptionStatus: status }));

      const banner = await clickAndRecord(<SubscriptionBanner />, "Manage");
      const pane = await clickAndRecord(<SubscriptionSettings plan="monthly" />, "Manage");

      expect(banner.sent).toEqual([PORTAL]);
      expect(pane.sent).toEqual([PORTAL]);
      expect(pane.went).toBe(STRIPE_URL);
    },
  );

  it("says the subscription still runs, and not that there is nothing to pay", () => {
    vi.stubGlobal("fetch", vi.fn());
    mockedUseAuth.mockReturnValue(authState({ ...COMPED_BILLED, subscriptionStatus: "active" }));
    render(<SubscriptionSettings plan="monthly" />);

    expect(screen.getByText(COMPED_BILLED_EN)).toBeInTheDocument();
    expect(screen.queryByText("Your access is free, so there is nothing to pay.")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("keeps the no-button sentence once the subscription is canceled", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mockedUseAuth.mockReturnValue(authState({ ...COMPED_BILLED, subscriptionStatus: "active", cancelAtPeriodEnd: true }));
    render(<SubscriptionSettings plan="monthly" />);

    expect(screen.getByText("Your access is free, so there is nothing to pay.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves no English in Czech", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    mockedUseAuth.mockReturnValue(authState({ ...COMPED_BILLED, subscriptionStatus: "past_due" }));
    for (const ui of [<SubscriptionSettings plan="monthly" />, <SubscriptionBanner />]) {
      const { container, unmount } = render(ui);
      expect(untranslatedEnglishIn(container)).toEqual([]);
      expect(container.textContent).toContain("Přístup máte zdarma");
      unmount();
    }
  });
});

// Bought in the iPhone app: Apple charges for it, and only the customer can
// change or cancel it, in their Apple account.
const APPLE = { plan: "annual" as const, expires_at: PERIOD_END, will_renew: true, payment_failed: false };
const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";
const APPLE_BILLING = "https://apps.apple.com/account/billing";

describe("an App Store subscription", () => {
  it.each([
    ["renews", APPLE, { isSubscribed: true }, /^Your App Store subscription renews .*2027\.$/, APPLE_SUBSCRIPTIONS, /^App Store, renews .*2027$/],
    [
      "is canceled",
      { ...APPLE, will_renew: false },
      { isSubscribed: true },
      /^Your App Store subscription is canceled and ends .*2027\.$/,
      APPLE_SUBSCRIPTIONS,
      /^App Store, ends .*2027$/,
    ],
    // Billing retry: no access, so the server says not subscribed.
    [
      "could not be collected",
      { ...APPLE, payment_failed: true },
      { isSubscribed: false, trialAvailable: true },
      /^Apple could not take the payment/,
      APPLE_BILLING,
      /^App Store payment failed$/,
    ],
    [
      "runs although access is free",
      APPLE,
      { isSubscribed: true, isComped: true },
      /^Your access is free, but your App Store subscription is still running and Apple will charge you again .*2027\.$/,
      APPLE_SUBSCRIPTIONS,
      /^App Store, renews .*2027$/,
    ],
  ])("%s: says so and links to Apple, with nothing of ours to buy or open", (_name, apple, over, sentence, href, summary) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mockedUseAuth.mockReturnValue(authState({ ...over, appleSubscription: apple }));
    render(<SubscriptionSettings plan={null} />);

    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.getByText("Annual")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", href);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/nothing to pay|without a subscription/)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();

    render(<Summary plan={null} />);
    expect(screen.getByText(summary)).toBeInTheDocument();
    const banner = render(<SubscriptionBanner />);
    expect(banner.container).toBeEmptyDOMElement();
  });

  it("is shown beside a Stripe subscription that also runs, each with its own way out", async () => {
    mockedUseAuth.mockReturnValue(
      authState({
        isSubscribed: true,
        hasStripeCustomer: true,
        subscriptionStatus: "active",
        currentPeriodEnd: PERIOD_END,
        appleSubscription: APPLE,
      }),
    );
    const { sent } = await clickAndRecord(<SubscriptionSettings plan="monthly" />, "Manage");
    expect(sent).toEqual([PORTAL]);

    render(<SubscriptionSettings plan="monthly" />);
    expect(screen.getByText(/^✓ Subscribed · renews/)).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", APPLE_SUBSCRIPTIONS);
  });

  it.each([
    ["renews", {}, /Your Google Play subscription renews/, "Open Google Play", /^Google Play, renews/],
    ["ends", { will_renew: false }, /is canceled and ends/, "Open Google Play", /^Google Play, ends/],
    ["failed", { payment_failed: true }, /Google could not take/, "Fix the payment in Google Play", /^Google Play payment failed/],
  ])("shows one from Google Play and where it is managed: %s", (_state, over, sentence, link, summary) => {
    mockedUseAuth.mockReturnValue(authState({ googleSubscription: { ...APPLE, ...over } }));
    const { unmount } = render(<SubscriptionSettings plan={null} />);
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: link })).toHaveAttribute(
      "href",
      "https://play.google.com/store/account/subscriptions",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    unmount();
    render(<Summary plan={null} />);
    expect(screen.getByText(summary)).toBeInTheDocument();
  });

  it("shows both when somebody bought it in both stores", () => {
    mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, appleSubscription: APPLE, googleSubscription: APPLE }));
    render(<SubscriptionSettings plan={null} />);
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Open my Apple account", "Open Google Play"]);
  });

  it("keeps the old Stripe invoices within reach", () => {
    mockedUseAuth.mockReturnValue(
      authState({ isSubscribed: true, hasStripeCustomer: true, subscriptionStatus: "canceled", appleSubscription: APPLE }),
    );
    render(<SubscriptionSettings plan={null} />);
    expect(screen.getByRole("button", { name: "Show my invoices" })).toBeInTheDocument();
    expect(screen.getByRole("link")).toBeInTheDocument();
  });

  it.each([
    ["appleSubscription", "App Stor"], // it declines: "z App Storu"
    ["googleSubscription", "Google Play"],
  ])("leaves no English in Czech, in every state: %s", (field, name) => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    for (const over of [
      { [field]: APPLE },
      { [field]: { ...APPLE, will_renew: false } },
      { [field]: { ...APPLE, payment_failed: true } },
      { [field]: APPLE, isComped: true },
    ]) {
      mockedUseAuth.mockReturnValue(authState(over));
      for (const ui of [<SubscriptionSettings plan={null} />, <Summary plan={null} />]) {
        const { container, unmount } = render(ui);
        expect(container.textContent?.replaceAll("\u00a0", " ")).toContain(name);
        expect(untranslatedEnglishIn(container)).toEqual([]);
        unmount();
      }
    }
  });
});

describe("SubscriptionSettings", () => {
  it("asks for the address to be confirmed before it offers to start anything", () => {
    for (const trialAvailable of [true, false]) {
      mockedUseAuth.mockReturnValue(authState({ trialAvailable, emailVerified: false }));
      const { unmount } = render(<SubscriptionSettings plan={null} />);
      expect(screen.getByText("Confirm your email address first.")).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      unmount();
    }
  });

  // The dialog has both plans. Going straight to Checkout sold the monthly one
  // without saying that the annual one exists.
  it.each([
    ["the trial ahead", { trialAvailable: true }, "Start free trial"],
    ["no subscription", { subscriptionStatus: "none" }, "Subscribe"],
    ["an ended subscription", { subscriptionStatus: "canceled" }, "Subscribe"],
    ["a refused trial", { subscriptionStatus: "canceled", trialRefused: true }, "Subscribe"],
  ])("%s: both screens open the paywall dialog, and call nothing yet", async (_name, state, label) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const opened = vi.fn();
    window.addEventListener("mealbot:paywall", opened);
    mockedUseAuth.mockReturnValue(authState(state));
    for (const ui of [<SubscriptionBanner />, <SubscriptionSettings plan={null} />]) {
      const { unmount } = render(ui);
      await userEvent.click(screen.getByRole("button", { name: label }));
      unmount();
    }
    window.removeEventListener("mealbot:paywall", opened);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["their own", {}],
    ["with free access since", { isComped: true, isSubscribed: true }],
    ["with an unconfirmed address", { emailVerified: false }],
  ])("keeps the invoices of a subscription that ended within reach: %s", async (_name, over) => {
    mockedUseAuth.mockReturnValue(authState({ subscriptionStatus: "canceled", hasStripeCustomer: true, ...over }));
    const { sent, went } = await clickAndRecord(<SubscriptionSettings plan={null} />, "Show my invoices");
    expect(sent).toEqual([PORTAL]);
    expect(went).toBe(STRIPE_URL);
  });

  it("says why the invoices did not open, with free access too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 502, json: () => Promise.resolve({ detail: "Not now." }) }),
    );
    mockedUseAuth.mockReturnValue(
      authState({ subscriptionStatus: "canceled", hasStripeCustomer: true, isComped: true, isSubscribed: true }),
    );
    render(<SubscriptionSettings plan={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Show my invoices" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not now.");
  });

  it.each([
    ["nothing was ever bought", { subscriptionStatus: "none", hasStripeCustomer: true }],
    ["the Portal would refuse", { subscriptionStatus: "canceled", hasStripeCustomer: false }],
    ["a refused trial was never charged", { subscriptionStatus: "canceled", hasStripeCustomer: true, trialRefused: true }],
    ["Manage already leads there", { subscriptionStatus: "active", hasStripeCustomer: true, isSubscribed: true }],
  ])("offers no invoices when %s", (_name, state) => {
    mockedUseAuth.mockReturnValue(authState(state));
    render(<SubscriptionSettings plan={null} />);
    expect(screen.queryByRole("button", { name: "Show my invoices" })).not.toBeInTheDocument();
  });

  it("shows the banner's sentence, the plan and where it is managed", () => {
    mockedUseAuth.mockReturnValue(
      authState({ subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: PERIOD_END }),
    );
    render(<SubscriptionSettings plan="annual" />);

    expect(screen.getByText(/^✓ Subscribed · renews .*2027\.$/)).toBeInTheDocument();
    expect(screen.getByText("Annual")).toBeInTheDocument();
    expect(screen.getByText(/invoices and payment card on Stripe's secure page/)).toBeInTheDocument();
  });

  it("explains a trial's first payment, as the banner does", async () => {
    const user = userEvent.setup();
    mockedUseAuth.mockReturnValue(
      authState({ subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: PERIOD_END }),
    );
    render(<SubscriptionSettings plan="monthly" />);

    await user.click(screen.getByRole("button", { name: "About the first payment" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent(/charged for your plan/);
  });

  it("names no plan and no Stripe page before there is a subscription", () => {
    mockedUseAuth.mockReturnValue(authState({ subscriptionStatus: "none" }));
    render(<SubscriptionSettings plan={null} />);

    expect(screen.getByText(/^Subscribe to keep generating/)).toBeInTheDocument();
    expect(screen.queryByText("Monthly")).not.toBeInTheDocument();
    expect(screen.queryByText(/Stripe's secure page/)).not.toBeInTheDocument();
  });

  it("shows the server's refusal and lets the button be tried again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: () => Promise.resolve({ detail: "The billing page could not be opened." }),
      }),
    );
    const user = userEvent.setup();
    mockedUseAuth.mockReturnValue(authState({ subscriptionStatus: "active", isSubscribed: true }));
    render(<SubscriptionSettings plan="monthly" />);

    await user.click(screen.getByRole("button", { name: "Manage" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The billing page could not be opened.");
    expect(screen.getByRole("button", { name: "Manage" })).toBeEnabled();
  });

  it("leaves no English in Czech, in every state", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const states = [
      { subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: PERIOD_END },
      { subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd: true },
      { subscriptionStatus: "past_due", isSubscribed: true },
      { subscriptionStatus: "none" },
      { subscriptionStatus: "canceled", trialRefused: true },
      { subscriptionStatus: "canceled", hasStripeCustomer: true },
      { isComped: true, isSubscribed: true },
      { isSubscribed: true },
    ];
    for (const state of states) {
      mockedUseAuth.mockReturnValue(authState(state));
      const { container, unmount } = render(<SubscriptionSettings plan="monthly" />);
      expect(untranslatedEnglishIn(container)).toEqual([]);
      unmount();
    }
  });
});

function Summary({ plan }: { plan: BillingPlan | null }) {
  return <p>{useSubscriptionSummary(plan)}</p>;
}

describe("the Subscription row's one-line state", () => {
  beforeEach(() => {
    // Only Date: userEvent and waitFor keep their real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
  });

  it.each<[string, Record<string, unknown>, BillingPlan | null, string]>([
    ["a trial, in whole days left", { subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: "2027-01-02T09:00:00Z" }, "monthly", "Free trial, 3 days left"],
    ["a trial ending tomorrow", { subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: "2026-12-31T09:00:00Z" }, "monthly", "Free trial, 1 day left"],
    ["a trial ending later today", { subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: "2026-12-30T22:00:00Z" }, "monthly", "Free trial"],
    ["a trial with no end on record", { subscriptionStatus: "trialing", isSubscribed: true }, null, "Free trial"],
    ["a trial whose end has passed", { subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: "2026-12-29T10:00:00Z" }, null, "Free trial"],
    ["monthly", { subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: PERIOD_END }, "monthly", "Monthly, renews {date}"],
    ["annual", { subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: PERIOD_END }, "annual", "Annual, renews {date}"],
    ["a plan the server did not name", { subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: PERIOD_END }, null, "Active, renews {date}"],
    ["active with no date", { subscriptionStatus: "active", isSubscribed: true }, "annual", "Active"],
    ["canceled, running to its end", { subscriptionStatus: "active", isSubscribed: true, cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END }, "monthly", "Canceled, ends {date}"],
    ["a trial that ends by itself", { subscriptionStatus: "trialing", isSubscribed: true, cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END }, "monthly", "Free trial, 4 days left"],
    ["canceled with no date", { subscriptionStatus: "active", isSubscribed: true, cancelAtPeriodEnd: true }, "monthly", "Canceled"],
    ["a failed payment", { subscriptionStatus: "past_due", isSubscribed: true }, "monthly", "Payment failed, update your card"],
    ["a payment Stripe has stopped retrying", { subscriptionStatus: "unpaid" }, "monthly", "Payment failed, update your card"],
    ["a refused trial", { subscriptionStatus: "canceled", trialRefused: true }, "monthly", "This card already had a free trial"],
    ["no subscription", { subscriptionStatus: "none" }, null, "No subscription"],
    ["comped", { isComped: true, isSubscribed: true, subscriptionStatus: "active" }, "monthly", "Free access"],
    ["billing off or an admin", { isSubscribed: true }, null, "No subscription needed"],
  ])("%s", (_name, state, plan, line) => {
    mockedUseAuth.mockReturnValue(authState(state));
    const { container } = render(<Summary plan={plan} />);
    expect(container.textContent).toBe(line.replace("{date}", formatDate(PERIOD_END, "en")));
  });

  it("counts the days in Czech plural forms", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const at = (end: string) => {
      mockedUseAuth.mockReturnValue(authState({ subscriptionStatus: "trialing", isSubscribed: true, currentPeriodEnd: end }));
      const { container, unmount } = render(<Summary plan="monthly" />);
      const text = container.textContent;
      unmount();
      return text;
    };
    expect(at("2026-12-31T09:00:00Z")).toBe("Zkušební období, zbývá 1 den");
    expect(at("2027-01-02T09:00:00Z")).toBe("Zkušební období, zbývají 3 dny");
    expect(at("2027-01-08T09:00:00Z")).toBe("Zkušební období, zbývá 9 dní");
  });

  it("says a comped account's subscription still runs, until it is canceled", () => {
    const line = (state: Record<string, unknown>) => {
      mockedUseAuth.mockReturnValue(authState({ ...COMPED_BILLED, ...state }));
      const { container, unmount } = render(<Summary plan="monthly" />);
      const text = container.textContent;
      unmount();
      return text;
    };
    expect(line({ subscriptionStatus: "trialing" })).toBe("Free, subscription still running");
    expect(line({ subscriptionStatus: "active", cancelAtPeriodEnd: true })).toBe("Free access");
    useLocaleStore.setState({ locale: "cs", explicit: true });
    expect(line({ subscriptionStatus: "past_due" })).toBe("Zdarma, předplatné stále běží");
    expect(line({ subscriptionStatus: "canceled" })).toBe("Přístup zdarma");
  });
});
