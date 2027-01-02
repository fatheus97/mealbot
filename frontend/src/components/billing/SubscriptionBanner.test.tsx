import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SubscriptionBanner } from "./SubscriptionBanner";
import ui from "../../theme/ui.module.css";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { useLocaleStore, DEFAULT_LOCALE } from "../../store/useLocaleStore";

const { openPortal, openPaywall } = vi.hoisted(() => ({
  openPortal: vi.fn(),
  openPaywall: vi.fn(),
}));

vi.mock("../../hooks/useBilling", () => ({
  useBilling: () => ({
    openPortal,
    openPaywall,
    portalPending: false,
    error: null,
  }),
}));

vi.mock("../../contexts/AuthContext", () => ({ useAuth: vi.fn() }));
import { useAuth } from "../../contexts/AuthContext";

// Back from Stripe by default: then every state shows its sentence.
let returned = true;
vi.mock("./subscriptionView", async (original) => ({
  ...(await original<typeof import("./subscriptionView")>()),
  backFromStripe: () => returned,
}));
const mockedUseAuth = useAuth as unknown as ReturnType<typeof vi.fn>;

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
    emailVerified: true,
    ...overrides,
  };
}

describe("SubscriptionBanner", () => {
  beforeEach(() => {
    openPortal.mockClear();
    openPaywall.mockClear();
  });

  it("does not remind somebody covered by their household that theirs is ending", () => {
    returned = false;
    const ending = {
      subscriptionStatus: "active",
      isSubscribed: true,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date(Date.now() + 86_400_000).toISOString(),
    };
    mockedUseAuth.mockReturnValue(authState(ending));
    const { unmount } = render(<SubscriptionBanner />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    unmount();
    const partner = { householdAccessEmail: "partner@example.com", householdAccessLasts: true };
    mockedUseAuth.mockReturnValue(authState({ ...ending, ...partner }));
    const covered = render(<SubscriptionBanner />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    covered.unmount();
    // Both are ending: then somebody has to hear it.
    mockedUseAuth.mockReturnValue(authState({ ...ending, ...partner, householdAccessLasts: false }));
    render(<SubscriptionBanner />);
    returned = true;
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("tells two members who both pay on an ordinary visit, not only back from Stripe", () => {
    returned = false;
    const active = { subscriptionStatus: "active", isSubscribed: true };
    mockedUseAuth.mockReturnValue(authState(active));
    const { container, unmount } = render(<SubscriptionBanner />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    mockedUseAuth.mockReturnValue(
      authState({ ...active, householdAccessEmail: "partner@example.com", householdAccessLasts: true }),
    );
    render(<SubscriptionBanner />);
    returned = true;
    expect(screen.getByRole("status")).toHaveTextContent(/One subscription covers the whole household/);
  });

  it("renders nothing when entitled with status none (billing off / bypass)", () => {
    mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, subscriptionStatus: "none" }));
    const { container } = render(<SubscriptionBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing for a comped user even with a stray subscription status", () => {
    // Comped access shouldn't show billing UI — not even a false past_due warning.
    mockedUseAuth.mockReturnValue(
      authState({ isComped: true, isSubscribed: true, subscriptionStatus: "past_due" }),
    );
    const { container } = render(<SubscriptionBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("warns a comped user whose subscription still bills, with Manage → portal", async () => {
    // Free access does not stop Stripe; the Portal is where they cancel.
    mockedUseAuth.mockReturnValue(
      authState({ isComped: true, isSubscribed: true, hasStripeCustomer: true, subscriptionStatus: "past_due" }),
    );
    render(<SubscriptionBanner />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent(/your access is free, but your subscription is still running/i);
    // Not the paying user's card warning: there is nothing to keep access for.
    expect(banner).not.toHaveTextContent(/update your card/i);
    expect(banner).toHaveClass(ui.banner, ui.bannerWarn);
    expect(banner.lastElementChild).toHaveClass(ui.primary, ui.bannerAction);
    await userEvent.click(screen.getByRole("button", { name: "Manage" }));
    expect(openPortal).toHaveBeenCalledTimes(1);
    expect(openPaywall).not.toHaveBeenCalled();
  });

  it("shows the trial banner and Manage → portal", async () => {
    mockedUseAuth.mockReturnValue(
      authState({ isSubscribed: true, subscriptionStatus: "trialing", currentPeriodEnd: "2026-08-01T00:00:00Z" }),
    );
    render(<SubscriptionBanner />);
    expect(screen.getByText(/free trial/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /manage/i }));
    expect(openPortal).toHaveBeenCalledTimes(1);
    expect(openPaywall).not.toHaveBeenCalled();
  });

  it("a trial that ends by itself says so, and its button sells what can follow it", () => {
    mockedUseAuth.mockReturnValue(
      authState({
        isSubscribed: true,
        subscriptionStatus: "trialing",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: "2026-07-28T00:00:00Z",
      }),
    );
    render(<SubscriptionBanner />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("Your free trial runs until Jul 28, 2026 and then ends by itself. Nothing is charged.");
    expect(banner).not.toHaveTextContent(/renews|canceled/i);
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(openPaywall).toHaveBeenCalledTimes(1);
    expect(openPortal).not.toHaveBeenCalled();
  });

  it("says 'canceled — ends' (not 'update your card') when past_due AND canceled", () => {
    mockedUseAuth.mockReturnValue(
      authState({
        isSubscribed: true,
        subscriptionStatus: "past_due",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: "2026-07-28T00:00:00Z",
      }),
    );
    render(<SubscriptionBanner />);
    expect(screen.getByText(/canceled/i)).toBeInTheDocument();
    expect(screen.getByText(/ends/i)).toBeInTheDocument();
    expect(screen.queryByText(/update your card/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /manage/i })).toBeInTheDocument();
  });

  it("shows the past_due warning and Update payment → portal", async () => {
    mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, subscriptionStatus: "past_due" }));
    render(<SubscriptionBanner />);
    expect(screen.getByText(/payment failed/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /update payment/i }));
    expect(openPortal).toHaveBeenCalledTimes(1);
  });

  it("shows a subtle active banner and Manage → portal", async () => {
    mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, subscriptionStatus: "active" }));
    render(<SubscriptionBanner />);
    expect(screen.getByText(/subscribed/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /manage/i }));
    expect(openPortal).toHaveBeenCalledTimes(1);
  });

  it("shows the Subscribe CTA when not entitled → the dialog with both plans", async () => {
    mockedUseAuth.mockReturnValue(authState({ isSubscribed: false, subscriptionStatus: "canceled" }));
    render(<SubscriptionBanner />);
    expect(screen.getByText(/subscribe to keep/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /subscribe/i }));
    expect(openPaywall).toHaveBeenCalledTimes(1);
    expect(openPortal).not.toHaveBeenCalled();
  });

  it("leaves the offer to the Subscription section in Settings, but still says there that a payment failed", () => {
    mockedUseAuth.mockReturnValue(authState());
    const { rerender } = render(<SubscriptionBanner inSettings />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    rerender(<SubscriptionBanner />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    mockedUseAuth.mockReturnValue(authState({ subscriptionStatus: "past_due" }));
    rerender(<SubscriptionBanner inSettings />);
    expect(screen.getByRole("status")).toHaveTextContent("Payment failed");
  });

  it("offers a newcomer the free trial, through the dialog that explains it", async () => {
    mockedUseAuth.mockReturnValue(authState({ trialAvailable: true }));
    render(<SubscriptionBanner />);
    expect(screen.getByText(/first 10 days are free/i)).toBeInTheDocument();
    expect(screen.queryByText(/subscribe to keep/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /free trial/i }));
    expect(openPaywall).toHaveBeenCalledTimes(1);
    expect(openPortal).not.toHaveBeenCalled();
  });

  it.each([
    ["with the trial ahead", { trialAvailable: true }],
    ["with a past subscription", { subscriptionStatus: "canceled" }],
  ])("stays out of the way until the address is confirmed, %s: Checkout would refuse", (_name, over) => {
    mockedUseAuth.mockReturnValue(authState({ emailVerified: false, ...over }));
    const { container } = render(<SubscriptionBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("still lets a paying account with an unconfirmed address manage its subscription", () => {
    mockedUseAuth.mockReturnValue(
      authState({ emailVerified: false, subscriptionStatus: "past_due", isSubscribed: true }),
    );
    render(<SubscriptionBanner />);
    expect(screen.getByRole("button", { name: /update payment/i })).toBeInTheDocument();
  });

  it("says a refused trial charged nothing, and offers Subscribe → the dialog", async () => {
    mockedUseAuth.mockReturnValue(
      authState({ trialRefused: true, subscriptionStatus: "canceled", isSubscribed: false }),
    );
    const { container } = render(<SubscriptionBanner />);
    expect(screen.getByText(/already been used for a free trial/i)).toBeInTheDocument();
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass(ui.bannerWarn);
    await userEvent.click(screen.getByRole("button", { name: /subscribe/i }));
    expect(openPaywall).toHaveBeenCalledTimes(1);
    expect(openPortal).not.toHaveBeenCalled();
  });

  it("never shows 'Free trial' over a refused one, even from a stale trialing read", () => {
    mockedUseAuth.mockReturnValue(
      authState({ trialRefused: true, subscriptionStatus: "trialing", isSubscribed: true }),
    );
    render(<SubscriptionBanner />);
    expect(screen.queryByText(/🎉/)).not.toBeInTheDocument();
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
  });

  it("shows nothing about a refused trial to a comped account", () => {
    mockedUseAuth.mockReturnValue(authState({ trialRefused: true, isComped: true }));
    const { container } = render(<SubscriptionBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("explains that a trial's 'renews' date is the first charge", async () => {
    mockedUseAuth.mockReturnValue(
      authState({ isSubscribed: true, subscriptionStatus: "trialing", currentPeriodEnd: "2026-08-01T00:00:00Z" }),
    );
    const user = userEvent.setup();
    render(<SubscriptionBanner />);
    await user.click(screen.getByRole("button", { name: "About the first payment" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent(/a whole year at once on annual/i);
    // The banner is a polite live region; the bubble mounts inside a part of it
    // that is switched off, so opening the hint is not announced as a status.
    expect(screen.getByRole("tooltip").closest('[aria-live="off"]')).not.toBeNull();
  });

  it.each([
    ["a canceled trial", { subscriptionStatus: "trialing", cancelAtPeriodEnd: true }],
    ["an active subscription", { subscriptionStatus: "active" }],
    ["past_due", { subscriptionStatus: "past_due" }],
  ])("shows no first-payment hint for %s", (_label, overrides) => {
    mockedUseAuth.mockReturnValue(
      authState({ isSubscribed: true, currentPeriodEnd: "2026-08-01T00:00:00Z", ...overrides }),
    );
    render(<SubscriptionBanner />);
    expect(screen.queryByRole("button", { name: "About the first payment" })).not.toBeInTheDocument();
  });

  // The surface says what kind of news it is: paid states on the primary
  // tint, the ones that need the user on the accent, the nudge plain. A
  // canceled subscription is cautionary whatever its status.
  it.each([
    ["a trial", { subscriptionStatus: "trialing", isSubscribed: true }, ui.bannerGood, ui.secondary],
    ["an active subscription", { subscriptionStatus: "active", isSubscribed: true }, ui.bannerGood, ui.secondary],
    ["a failed card", { subscriptionStatus: "past_due", isSubscribed: true }, ui.bannerWarn, ui.primary],
    [
      "a canceled subscription still running",
      { subscriptionStatus: "active", isSubscribed: true, cancelAtPeriodEnd: true },
      ui.bannerWarn,
      ui.secondary,
    ],
    ["no subscription", { subscriptionStatus: "canceled", isSubscribed: false }, ui.bannerPlain, ui.primary],
  ])("puts %s on its token surface", (_label, overrides, surface, button) => {
    mockedUseAuth.mockReturnValue(authState(overrides));
    render(<SubscriptionBanner />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveClass(ui.banner, surface);
    // The banner's own action is its last child (a trial also holds a hint button).
    expect(banner.lastElementChild).toHaveClass(button, ui.bannerAction);
  });

  describe("on an ordinary visit", () => {
    beforeEach(() => {
      returned = false;
      vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00Z"), toFake: ["Date"] });
    });
    afterEach(() => {
      returned = true;
      vi.useRealTimers();
    });
    const later = "2026-12-26T10:00:00Z", soon = "2026-12-25T10:00:00Z";

    it.each([
      ["an active subscription", { subscriptionStatus: "active", currentPeriodEnd: soon }],
      ["a trial with four days left", { subscriptionStatus: "trialing", currentPeriodEnd: later }],
      ["a canceled trial with four days left", { subscriptionStatus: "trialing", cancelAtPeriodEnd: true, currentPeriodEnd: later }],
      ["a canceled subscription with four days left", { subscriptionStatus: "active", cancelAtPeriodEnd: true, currentPeriodEnd: later }],
    ])("stays quiet about %s", (_label, overrides) => {
      mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, ...overrides }));
      const { container } = render(<SubscriptionBanner />);
      expect(container).toBeEmptyDOMElement();
    });

    it.each([
      ["the first charge in three days", { subscriptionStatus: "trialing", currentPeriodEnd: soon }, /free trial, renews/i],
      ["a trial with no known end", { subscriptionStatus: "trialing" }, /free trial/i],
      ["access ending in three days", { subscriptionStatus: "active", cancelAtPeriodEnd: true, currentPeriodEnd: soon }, /canceled, ends/i],
      ["a failed card", { subscriptionStatus: "past_due", currentPeriodEnd: later }, /payment failed/i],
      ["paused access", { subscriptionStatus: "unpaid", isSubscribed: false, currentPeriodEnd: later }, /payment failed/i],
      ["a trial that ends by itself in three days", { subscriptionStatus: "trialing", cancelAtPeriodEnd: true, currentPeriodEnd: soon }, /ends by itself/i],
      ["a trial without a card", { isSubscribed: false, trialAvailable: true, trialWithoutCard: true }, /no card needed/i],
      ["nothing bought yet", { isSubscribed: false, trialAvailable: true }, /first 10 days are free/i],
    ])("speaks up about %s", (_label, overrides, text) => {
      mockedUseAuth.mockReturnValue(authState({ isSubscribed: true, ...overrides }));
      render(<SubscriptionBanner />);
      expect(screen.getByRole("status")).toHaveTextContent(text);
    });
  });

  it.each([
    ["?billing=success&session_id=cs_1", true],
    ["?billing=managed", true],
    ["?billing=cancel", false],
    ["", false],
  ])("knows a visit that came back from Stripe (%s)", async (search, expected) => {
    window.history.replaceState(null, "", `/${search}`);
    vi.resetModules();
    const { backFromStripe } = await vi.importActual<typeof import("./subscriptionView")>("./subscriptionView");
    window.history.replaceState(null, "", "/");
    expect(backFromStripe()).toBe(expected);
  });

  describe("in Czech", () => {
    beforeEach(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    afterEach(() =>
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }),
    );

    // One case per branch of the message selector. The branches ARE the change
    // — they replaced a stem plus a shared "— renews {date}" suffix — so a
    // single smoke render would leave five of the six unproven.
    it.each([
      ["trialing", { subscriptionStatus: "trialing", isSubscribed: true }],
      ["active", { subscriptionStatus: "active", isSubscribed: true }],
      ["past_due", { subscriptionStatus: "past_due", isSubscribed: true }],
      ["unpaid", { subscriptionStatus: "unpaid", isSubscribed: false }],
      ["subscribe", { subscriptionStatus: "canceled", isSubscribed: false }],
      ["trial ahead", { subscriptionStatus: "none", isSubscribed: false, trialAvailable: true }],
      ["trial refused", { subscriptionStatus: "canceled", isSubscribed: false, trialRefused: true }],
      [
        "trial without a card",
        { subscriptionStatus: "none", isSubscribed: false, trialAvailable: true, trialWithoutCard: true },
      ],
      [
        "trial that ends by itself",
        { subscriptionStatus: "trialing", isSubscribed: true, cancelAtPeriodEnd: true },
      ],
      [
        "subscription canceled",
        { subscriptionStatus: "active", isSubscribed: true, cancelAtPeriodEnd: true },
      ],
    ])("renders no English in the %s state", (_label, overrides) => {
      mockedUseAuth.mockReturnValue(
        authState({ currentPeriodEnd: "2026-09-01T00:00:00Z", ...overrides }),
      );
      const { container } = render(<SubscriptionBanner />);
      expect(untranslatedEnglishIn(container)).toEqual([]);
    });

    it("formats the renewal date in Czech, not the browser's locale", () => {
      // jsdom reports navigator.language as en-US, so the old
      // `toLocaleDateString(undefined, …)` rendered "Sep 1, 2026" right here.
      // That is the bug; this asserts it is gone.
      mockedUseAuth.mockReturnValue(
        authState({
          subscriptionStatus: "active",
          isSubscribed: true,
          currentPeriodEnd: "2026-09-01T00:00:00Z",
        }),
      );
      render(<SubscriptionBanner />);
      expect(screen.getByRole("status").textContent).not.toMatch(/Sep/);
    });

    it("uses a separate sentence when there is no date, not an empty hole", () => {
      // Dated and undated are different keys precisely so a null period end
      // cannot leave a dangling ", obnovuje se ." behind.
      mockedUseAuth.mockReturnValue(
        authState({ subscriptionStatus: "active", isSubscribed: true, currentPeriodEnd: null }),
      );
      render(<SubscriptionBanner />);
      const text = screen.getByRole("status").textContent ?? "";
      expect(text).not.toMatch(/\s\.|,\s*\.|,\s*$/);
    });
  });
});
