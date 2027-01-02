import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { useLocaleStore, DEFAULT_LOCALE } from "../../store/useLocaleStore";
import { PaywallModal } from "./PaywallModal";
import { setMobileViewport } from "../../test/media";
import ui from "../../theme/ui.module.css";
import { pressAndRelease } from "../../test/pointer";

const { startTrial, startCheckout, openPortal, reset, billingState, authState } = vi.hoisted(() => ({
  startTrial: vi.fn(),
  startCheckout: vi.fn(),
  openPortal: vi.fn(),
  reset: vi.fn(),
  billingState: { checkoutPending: false, portalPending: false, error: null as string | null, alreadySubscribed: false },
  authState: {
    annualBillingAvailable: false,
    trialAvailable: true,
    trialWithoutCard: false,
    subscriptionStatus: "none",
    cancelAtPeriodEnd: false,
    currentPeriodEnd: null as string | null,
    appleSubscription: null as { will_renew: boolean; payment_failed: boolean } | null,
    googleSubscription: null as { will_renew: boolean; payment_failed: boolean } | null,
    householdAccessEmail: null as string | null,
    householdsEnabled: true,
  },
}));

vi.mock("../../hooks/useBilling", () => ({
  useBilling: () => ({
    startTrial,
    startCheckout,
    openPortal,
    checkoutPending: billingState.checkoutPending,
    portalPending: billingState.portalPending,
    error: billingState.error,
    alreadySubscribed: billingState.alreadySubscribed,
    reset,
  }),
}));

// PaywallModal now reads annualBillingAvailable from auth context; mock it so the
// tests control whether the plan toggle renders (no AuthProvider/api needed).
vi.mock("../../contexts/AuthContext", () => ({
  useAuth: () => authState,
}));

function firePaywall() {
  act(() => {
    window.dispatchEvent(new Event("mealbot:paywall"));
  });
}

const GOOGLE_PLAY = "https://play.google.com/store/account/subscriptions";

describe("PaywallModal", () => {
  beforeEach(() => {
    startTrial.mockReset();
    startCheckout.mockClear();
    openPortal.mockClear();
    reset.mockClear();
    billingState.checkoutPending = false;
    billingState.portalPending = false;
    billingState.error = null;
    billingState.alreadySubscribed = false;
    authState.annualBillingAvailable = false;
    authState.trialAvailable = true;
    authState.trialWithoutCard = false;
    authState.cancelAtPeriodEnd = false;
    authState.currentPeriodEnd = null;
    authState.subscriptionStatus = "none";
    authState.appleSubscription = null;
    authState.googleSubscription = null;
    authState.householdAccessEmail = null;
    authState.householdsEnabled = true;
    setMobileViewport(false);
  });

  describe("the trial without a card", () => {
    beforeEach(() => {
      authState.trialWithoutCard = true;
      authState.annualBillingAvailable = true;
    });

    it("starts with one tap, says so, and leaves the page where it was", async () => {
      startTrial.mockResolvedValue(true);
      render(<PaywallModal />);
      firePaywall();
      const offer = screen.getByRole("dialog", { name: "10 days free, no card needed" });
      // Nothing to choose yet; the price is in the sentence.
      expect(within(offer).queryByRole("group", { name: "Billing plan" })).not.toBeInTheDocument();
      expect(offer).toHaveTextContent(/ends by itself.*€4\.99 a month or €35\.88 a year/);
      expect(offer).not.toHaveTextContent(/by subscribing/i);
      fireEvent.click(within(offer).getByRole("button", { name: "Start free trial" }));

      const started = await screen.findByRole("dialog", { name: "Your free trial has started" });
      expect(startTrial).toHaveBeenCalledTimes(1);
      expect(startCheckout).not.toHaveBeenCalled();
      fireEvent.click(within(started).getByRole("button", { name: "Continue" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      // Not said again when the dialog comes up for another reason.
      authState.trialAvailable = false;
      firePaywall();
      expect(screen.getByRole("dialog", { name: "Subscription required" })).toBeInTheDocument();
    });

    it("keeps the offer, with the server's reason, when it did not start", async () => {
      startTrial.mockResolvedValue(false);
      billingState.error = "Too many trials today.";
      render(<PaywallModal />);
      firePaywall();
      fireEvent.click(screen.getByRole("button", { name: "Start free trial" }));
      await waitFor(() => expect(startTrial).toHaveBeenCalled());
      expect(screen.getByRole("dialog", { name: "10 days free, no card needed" })).toHaveTextContent("Too many trials today.");
    });

    it("finds its trial running when the answer to the first tap was lost", () => {
      // The server answers 409 and the profile is read again: nothing of Stripe's page.
      Object.assign(authState, { trialAvailable: false, subscriptionStatus: "trialing", cancelAtPeriodEnd: true });
      billingState.alreadySubscribed = true;
      render(<PaywallModal />);
      firePaywall();
      expect(screen.getByRole("dialog", { name: "Keep Mealbot after the trial" })).not.toHaveTextContent(/stripe/i);
    });

    it("afterwards says nothing of a card that had a trial", () => {
      authState.trialAvailable = false;
      render(<PaywallModal />);
      firePaywall();
      fireEvent.click(screen.getByRole("button", { name: "About the free trial" }));
      expect(screen.getByRole("tooltip")).toHaveTextContent(/one free trial per account and household/i);
      expect(screen.getByRole("tooltip")).not.toHaveTextContent(/card/i);
    });

    it("during it sells the subscription that follows, both plans", () => {
      Object.assign(authState, {
        trialAvailable: false,
        subscriptionStatus: "trialing",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: "2027-01-12T10:00:00Z",
      });
      render(<PaywallModal />);
      firePaywall();
      const dialog = screen.getByRole("dialog", { name: "Keep Mealbot after the trial" });
      expect(dialog).toHaveTextContent("Your free trial runs until Jan 12, 2027. You can subscribe now and lose none of it: the checkout page shows the day of the first payment.");
      fireEvent.click(within(dialog).getByRole("button", { name: /Annual/ }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Subscribe" }));
      expect(startCheckout).toHaveBeenCalledWith("annual");
      expect(startTrial).not.toHaveBeenCalled();
    });
  });

  it("sells nothing to somebody whose household turns out to be covered", () => {
    // Another member subscribed while this dialog was open; the server refused.
    authState.annualBillingAvailable = true;
    billingState.error = "Someone in your household already has access.";
    authState.householdAccessEmail = "partner@example.com";
    render(<PaywallModal />);
    firePaywall();
    const dialog = screen.getByRole("dialog", { name: "You already have access" });
    expect(dialog).toHaveTextContent(/partner@example\.com has access for your whole household/);
    // Not a failure to them, so no error under the good news.
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("group", { name: "Billing plan" })).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toContain("Close");
    expect(within(dialog).queryByRole("button", { name: /trial|subscribe|later/i })).not.toBeInTheDocument();
  });

  it("names the whole household among what it covers, only while households are on", () => {
    const { rerender } = render(<PaywallModal />);
    firePaywall();
    expect(screen.getByText("Everyone in your household, up to 6 accounts")).toBeInTheDocument();
    authState.householdsEnabled = false;
    rerender(<PaywallModal />);
    expect(screen.queryByText(/up to 6 accounts/)).not.toBeInTheDocument();
  });

  it("sends an unpaid subscription to the card, not to a second Checkout", async () => {
    // The subscription still exists at Stripe, waiting for its open invoice. A
    // plan sold here would be a second one beside it.
    authState.subscriptionStatus = "unpaid";
    authState.annualBillingAvailable = true;
    authState.trialAvailable = false;
    const { rerender } = render(<PaywallModal />);
    firePaywall();
    expect(
      screen.getByRole("dialog", { name: "Payment failed, update your card" }),
    ).toHaveTextContent(/pay the open invoice/i);
    expect(screen.queryByRole("group", { name: "Billing plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Subscribe" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "About the free trial" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Update payment" }));
    expect(openPortal).toHaveBeenCalledTimes(1);
    expect(startCheckout).not.toHaveBeenCalled();

    // Leaving for the Portal holds the dialog as leaving for Checkout does.
    billingState.portalPending = true;
    rerender(<PaywallModal />);
    expect(screen.getByRole("button", { name: "Maybe later" })).toBeDisabled();
  });

  it("leads someone the server knows as subscribed to the Portal, not to another Checkout", async () => {
    authState.annualBillingAvailable = true;
    const { rerender } = render(<PaywallModal />);
    firePaywall();
    await userEvent.click(screen.getByRole("button", { name: /start free trial/i }));
    // What the 409 leaves behind (useBilling).
    billingState.alreadySubscribed = true;
    rerender(<PaywallModal />);
    expect(
      screen.getByRole("dialog", { name: "You already have a subscription" }),
    ).toHaveTextContent(/did not start another one/i);
    expect(screen.queryByRole("group", { name: "Billing plan" })).not.toBeInTheDocument();
    expect(screen.queryByText(/by subscribing you agree/i)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Manage" }));
    expect(openPortal).toHaveBeenCalledTimes(1);
    expect(startCheckout).toHaveBeenCalledTimes(1);
  });

  it("asks for the card when the subscription they already have is unpaid", () => {
    authState.subscriptionStatus = "unpaid";
    billingState.alreadySubscribed = true;
    render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("button", { name: "Update payment" })).toBeInTheDocument();
  });

  it("sends a failed App Store payment to Apple, never to a Checkout beside it", () => {
    authState.appleSubscription = { will_renew: true, payment_failed: true };
    authState.annualBillingAvailable = true;
    render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("dialog", { name: "App Store payment failed" })).toHaveTextContent(
      /everything you have saved stays/i,
    );
    expect(screen.getByRole("link", { name: "Update payment at Apple" })).toHaveAttribute(
      "href",
      "https://apps.apple.com/account/billing",
    );
    expect(screen.queryByRole("button", { name: /start free trial|subscribe|manage/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Billing plan" })).not.toBeInTheDocument();
    expect(screen.queryByText(/by subscribing you agree/i)).not.toBeInTheDocument();
  });

  it("leads a Checkout refused over an App Store subscription to Apple, not to the Portal", async () => {
    const { rerender } = render(<PaywallModal />);
    firePaywall();
    await userEvent.click(screen.getByRole("button", { name: /start free trial/i }));
    // What the 409 leaves behind: the profile read again, with the subscription in it.
    billingState.alreadySubscribed = true;
    authState.appleSubscription = { will_renew: true, payment_failed: false };
    rerender(<PaywallModal />);
    expect(screen.getByRole("dialog", { name: "You already have a subscription" })).toHaveTextContent(/App Store/);
    expect(screen.getByRole("link", { name: "Open my Apple account" })).toHaveAttribute(
      "href",
      "https://apps.apple.com/account/subscriptions",
    );
    expect(screen.queryByRole("button", { name: "Manage" })).not.toBeInTheDocument();
  });

  it("leads somebody who pays at Google to Google Play, never to a Checkout beside it", () => {
    authState.googleSubscription = { will_renew: true, payment_failed: true };
    const { unmount } = render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("dialog", { name: "Google Play payment failed" })).toHaveTextContent(/Google could not take/);
    expect(screen.getByRole("link", { name: "Fix the payment in Google Play" })).toHaveAttribute("href", GOOGLE_PLAY);
    expect(screen.queryByRole("button", { name: /start free trial|subscribe|manage/i })).not.toBeInTheDocument();
    unmount();

    // A 409 at Checkout, and the profile read again.
    billingState.alreadySubscribed = true;
    authState.googleSubscription = { will_renew: true, payment_failed: false };
    render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("dialog", { name: "You already have a subscription" })).toHaveTextContent(/from Google Play/);
    expect(screen.getByRole("link", { name: "Open Google Play" })).toHaveAttribute("href", GOOGLE_PLAY);
  });

  it("promises no trial to an account that has had one", async () => {
    // Its Checkout has no trial (Gate A), so "Start free trial" would be a
    // promise the checkout page breaks with a price due today.
    authState.trialAvailable = false;
    render(<PaywallModal />);
    firePaywall();
    expect(screen.queryByRole("button", { name: /start free trial/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/no charge until it ends/i)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Subscription required" })).toBeInTheDocument();
    expect(screen.getByText(/shows the full price before you pay/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^subscribe$/i }));
    expect(startCheckout).toHaveBeenCalledWith("monthly");
  });

  it("is closed until the paywall event fires", () => {
    render(<PaywallModal />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    firePaywall();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/first 10 days are free/i)).toBeInTheDocument();
  });

  it("starts checkout on the trial button (monthly by default)", async () => {
    render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("dialog", { name: "Your first 10 days are free" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /start free trial/i }));
    expect(startCheckout).toHaveBeenCalledTimes(1);
    expect(startCheckout).toHaveBeenCalledWith("monthly");
  });

  it("hides the plan toggle when annual is unavailable", () => {
    authState.annualBillingAvailable = false;
    render(<PaywallModal />);
    firePaywall();
    expect(screen.queryByRole("group", { name: /billing plan/i })).not.toBeInTheDocument();
  });

  it("shows the plan toggle and checks out the selected annual plan", async () => {
    authState.annualBillingAvailable = true;
    render(<PaywallModal />);
    firePaywall();
    const group = screen.getByRole("group", { name: /billing plan/i });
    expect(group).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /annual/i }));
    await userEvent.click(screen.getByRole("button", { name: /start free trial/i }));
    expect(startCheckout).toHaveBeenCalledWith("annual");
  });

  it.each([
    ["monthly only", false],
    ["with the annual toggle", true],
  ])("explains the AI allowance and the one-trial rule (%s)", async (_layout, annual) => {
    authState.annualBillingAvailable = annual;
    const user = userEvent.setup();
    render(<PaywallModal />);
    expect(screen.queryByRole("button", { name: "About the AI allowance" })).not.toBeInTheDocument();
    firePaywall();

    // Beside the title, not inside it: the h3 names the dialog.
    expect(screen.getByRole("dialog", { name: "Your first 10 days are free" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "About the AI allowance" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent(/one per calendar month/i);
    await user.click(screen.getByRole("button", { name: "About the free trial" }));
    // The card rule charges nothing; only a repeat account pays, at a price it sees.
    expect(screen.getByRole("tooltip")).toHaveTextContent(/no trial starts and nothing is charged/i);
    expect(screen.getByRole("tooltip")).not.toHaveTextContent(/charged straight away/i);
  });

  it("Escape closes an open hint first, and only the next one closes the paywall", async () => {
    // Regression: the paywall's Escape listener sits in the window CAPTURE
    // phase and registers before any hint's, so it ran first and closed the
    // whole dialog over the hint the user was reading.
    const user = userEvent.setup();
    render(<PaywallModal />);
    firePaywall();
    await user.click(screen.getByRole("button", { name: "About the free trial" }));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("dismisses on 'Maybe later' without starting checkout", async () => {
    render(<PaywallModal />);
    firePaywall();
    await userEvent.click(screen.getByRole("button", { name: /maybe later/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(startCheckout).not.toHaveBeenCalled();
  });

  // A drag between the panel and the backdrop clicks their common ancestor, the
  // backdrop. Closing on mousedown instead closed it on a press that only
  // STARTED on the backdrop.
  it.each([
    ["starts and ends on the backdrop closes it", "backdrop", "backdrop", false],
    ["starts in the panel and ends on the backdrop leaves it open", "panel", "backdrop", true],
    ["starts on the backdrop and ends in the panel leaves it open", "backdrop", "panel", true],
  ] as const)("a press that %s", (_, from, to, staysOpen) => {
    render(<PaywallModal />);
    firePaywall();
    const at = { backdrop: screen.getByRole("dialog"), panel: screen.getByRole("heading", { name: /first 10 days are free/i }) };
    pressAndRelease(at[from], at[to]);
    expect(screen.queryByRole("dialog") !== null).toBe(staysOpen);
  });

  it("ignores a backdrop click while checkout is pending", () => {
    billingState.checkoutPending = true;
    render(<PaywallModal />);
    firePaywall();
    const backdrop = screen.getByRole("dialog");
    pressAndRelease(backdrop, backdrop);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("moves focus into the dialog on open (a11y)", () => {
    render(<PaywallModal />);
    firePaywall();
    // Focus lands on the non-committal control, not the obscured page behind.
    expect(screen.getByRole("button", { name: /maybe later/i })).toHaveFocus();
  });

  it("clears any stale billing error when reopened", () => {
    render(<PaywallModal />);
    firePaywall();
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("pins focus to the dialog while checkout is pending (both buttons disabled)", () => {
    billingState.checkoutPending = true;
    render(<PaywallModal />);
    firePaywall();
    // With both controls disabled, focus must stay inside the dialog, not revert
    // to <body> and let Tab escape to the page behind the backdrop.
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("fills a phone's screen, and floats as a panel on a computer", () => {
    setMobileViewport(true);
    const { unmount } = render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("dialog").firstElementChild).toHaveClass(ui.dialog, ui.dialogFull);
    unmount();

    setMobileViewport(false);
    render(<PaywallModal />);
    firePaywall();
    const panel = screen.getByRole("dialog").firstElementChild;
    expect(panel).toHaveClass(ui.dialog);
    expect(panel).not.toHaveClass(ui.dialogFull);
  });

  it("says what the subscription covers where it sells one, not where one exists", () => {
    const { unmount } = render(<PaywallModal />);
    firePaywall();
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(5);
    unmount();

    authState.subscriptionStatus = "unpaid";
    render(<PaywallModal />);
    firePaywall();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it.each([
    [true, ["Start free trial", "Maybe later"]],
    [false, ["Maybe later", "Start free trial"]],
  ])("phone %s: the buttons read in the order they show", (phone, order) => {
    setMobileViewport(phone);
    render(<PaywallModal />);
    firePaywall();
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names.filter((name) => order.includes(name ?? ""))).toEqual(order);
  });

  it("puts a failed checkout's error under the buttons, where it moves none of them", () => {
    billingState.error = "Payments are briefly unavailable.";
    render(<PaywallModal />);
    firePaywall();
    const start = screen.getByRole("button", { name: /start free trial/i });
    expect(start.compareDocumentPosition(screen.getByRole("alert")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // The legal links are asserted in BOTH locales, because the bug was not a
  // missing translation — the markup was correct English and the hrefs were
  // correct for English. Only a Czech reader saw the wrong document, and no
  // English-locale test could ever have noticed.
  it("links English readers to the English contract", () => {
    render(<PaywallModal />);
    firePaywall();
    expect(screen.getByRole("link", { name: /terms of service/i })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(screen.getByRole("link", { name: /privacy policy/i })).toHaveAttribute(
      "href",
      "/privacy",
    );
  });

  describe("in Czech", () => {
    beforeEach(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    afterEach(() =>
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }),
    );

    it("links to the CZECH contract, not the English one", () => {
      // #396 made the two editions equally authoritative, and the Czech one is
      // what binds a Czech consumer. Sending them to /terms one click from
      // paying pointed at the wrong binding document.
      render(<PaywallModal />);
      firePaywall();
      const links = screen.getAllByRole("link");
      expect(links.map((a) => a.getAttribute("href"))).toEqual([
        "/cs/terms",
        "/cs/privacy",
      ]);
    });

    it("renders no English, with the plan toggle shown", () => {
      authState.annualBillingAvailable = true;
      render(<PaywallModal />);
      firePaywall();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });

    it("renders no English for an unpaid subscription", () => {
      authState.subscriptionStatus = "unpaid";
      render(<PaywallModal />);
      firePaywall();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
      expect(screen.getByRole("button", { name: "Aktualizovat kartu" })).toBeInTheDocument();
    });

    it("renders no English for someone who already subscribes", () => {
      billingState.alreadySubscribed = true;
      render(<PaywallModal />);
      firePaywall();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
      expect(screen.getByRole("dialog", { name: "Předplatné už máte" })).toBeInTheDocument();
    });

    it("renders no English in the trial without a card, before and after it starts", async () => {
      authState.trialWithoutCard = true;
      startTrial.mockResolvedValue(true);
      render(<PaywallModal />);
      firePaywall();
      expect(screen.getByRole("dialog", { name: "10 dní zdarma, bez karty" })).toBeInTheDocument();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Vyzkoušet zdarma" }));
      expect(await screen.findByRole("dialog", { name: "Zkušební období začalo" })).toBeInTheDocument();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });

    it("renders no English without a trial to offer", () => {
      authState.trialAvailable = false;
      render(<PaywallModal />);
      firePaywall();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
      expect(screen.getByRole("button", { name: "Aktivovat předplatné" })).toBeInTheDocument();
    });

    it("writes the price with a decimal comma", () => {
      authState.annualBillingAvailable = true;
      render(<PaywallModal />);
      firePaywall();
      // "€4.99" is not a number a Czech reader parses as four euros ninety-nine.
      expect(screen.getByText("4,99 €")).toBeInTheDocument();
      expect(screen.queryByText(/€4\.99/)).not.toBeInTheDocument();
    });
  });
});
