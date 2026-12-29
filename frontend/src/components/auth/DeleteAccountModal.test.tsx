import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { useLocaleStore, DEFAULT_LOCALE } from "../../store/useLocaleStore";
import { DeleteAccountModal } from "./DeleteAccountModal";
import * as AuthCtx from "../../contexts/AuthContext";
import * as api from "../../api";
import type { AuthState, Household, HouseholdMember } from "../../types";

const ME_ALONE: HouseholdMember = { id: 1, email: "me@example.com", profile: null, needs_consent: false };

function authState(over: Partial<AuthState> = {}): AuthState {
  return {
    userId: 1,
    email: "me@example.com",
    emailVerified: true,
    isAdmin: false,
    isSubscribed: false,
    ...over,
  } as unknown as AuthState;
}

beforeEach(() => vi.restoreAllMocks());

describe("DeleteAccountModal", () => {
  it("sends the current password", async () => {
    const user = userEvent.setup();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    const del = vi.spyOn(api, "deleteAccount").mockResolvedValue(undefined);

    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/current password/i), "Secret123");
    await user.click(screen.getByRole("button", { name: /delete my account/i }));

    await waitFor(() =>
      expect(del).toHaveBeenCalledWith("Secret123", expect.anything()),
    );
  });

  it("cannot be closed while the request runs, and can again once it has an answer", async () => {
    // A deletion cannot be called back once sent; closing mid-request would
    // let the user believe they cancelled it.
    const user = userEvent.setup();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    let fail: (err: Error) => void = () => {};
    vi.spyOn(api, "deleteAccount").mockReturnValue(new Promise<void>((_, rej) => { fail = rej; }));
    const onClose = vi.fn();

    renderWithProviders(<DeleteAccountModal onClose={onClose} />);
    await user.type(screen.getByLabelText(/current password/i), "Secret123");
    await user.click(screen.getByRole("button", { name: /delete my account/i }));

    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toBeDisabled();
    await user.click(cancel);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();

    fail(new Error("Current password is incorrect"));
    await screen.findByRole("alert");
    expect(cancel).toBeEnabled();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog"));
    await user.click(cancel);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["theirs is the only access", { isSubscribed: true, householdAccessEmail: null }, true],
    ["somebody else has access too", { isSubscribed: true, householdAccessEmail: "partner@example.com" }, false],
    ["nobody has any", { isSubscribed: false, householdAccessEmail: null }, false],
  ])("tells someone who shares a household what stays with it: %s", async (_name, who, covering) => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ householdsEnabled: true, ...who }));
    vi.spyOn(api, "fetchHousehold").mockResolvedValue({
      members: [
        { id: 1, email: "me@example.com", profile: null, needs_consent: false },
        { id: 2, email: "partner@example.com", profile: null, needs_consent: false },
      ],
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(await screen.findByText(/Your household keeps the confirmed plans.*Your unconfirmed drafts are deleted/)).toBeInTheDocument();
    expect(screen.queryByText(/Your plans, recipes, cookbook, fridge/)).toBeNull();
    expect(screen.queryAllByText(/they lose it with your account/)).toHaveLength(covering ? 1 : 0);
    expect(screen.queryByText(/about the children and guests/)).toBeNull();
  });

  it("tells them that what they said about children and guests goes with the account", async () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ householdsEnabled: true, peopleEnabled: true }));
    vi.spyOn(api, "fetchHousehold").mockRejectedValue(new Error("down"));
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(await screen.findByText(/about the children and guests you cook for is deleted too/)).toBeInTheDocument();
  });

  it("waits for the household before it can delete, and only until it arrives", async () => {
    const user = userEvent.setup();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ householdsEnabled: true }));
    let arrive: (household: Household) => void = () => {};
    vi.spyOn(api, "fetchHousehold").mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/current password/i), "Secret123");
    const submit = screen.getByRole("button", { name: /delete my account/i });
    expect(submit).toBeDisabled();

    arrive({ members: [ME_ALONE], invites: [], max_members: 6, max_live_invites: 3 });

    await waitFor(() => expect(submit).toBeEnabled());
    expect(screen.getByText(/Your plans, recipes, cookbook, fridge/)).toBeInTheDocument();
  });

  it("says what stays with a household when the household cannot be loaded", async () => {
    const user = userEvent.setup();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ householdsEnabled: true }));
    vi.spyOn(api, "fetchHousehold").mockRejectedValue(new Error("down"));
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(await screen.findByText(/Your household keeps the confirmed plans.*Your unconfirmed drafts are deleted/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/current password/i), "Secret123");
    expect(screen.getByRole("button", { name: /delete my account/i })).toBeEnabled();
  });

  it("asks nothing about households while they are off", () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState({ householdsEnabled: false }));
    const fetched = vi.spyOn(api, "fetchHousehold");
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(screen.getByText(/Your plans, recipes, cookbook, fridge/)).toBeInTheDocument();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("cannot be submitted without a password", () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: /delete my account/i })).toBeDisabled();
  });

  it("drops local session state on success", async () => {
    // The server already destroyed the session, so the SPA must clear its own
    // state WITHOUT posting /auth/logout (a guaranteed 401 for a revocation
    // that already happened). `mealbot:logout` is that signal.
    const user = userEvent.setup();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    vi.spyOn(api, "deleteAccount").mockResolvedValue(undefined);
    const onLogout = vi.fn();
    window.addEventListener("mealbot:logout", onLogout);

    try {
      renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
      await user.type(screen.getByLabelText(/current password/i), "Secret123");
      await user.click(screen.getByRole("button", { name: /delete my account/i }));
      await waitFor(() => expect(onLogout).toHaveBeenCalled());
    } finally {
      window.removeEventListener("mealbot:logout", onLogout);
    }
  });

  it("surfaces the server's reason verbatim", async () => {
    // The three answers need three different responses from the user: 401 is a
    // typo, 403 says this account type cannot self-delete, and 503 means the
    // subscription could not be cancelled so NOTHING was deleted. Collapsing
    // them into "couldn't delete it" would hide the one that means "retry".
    const user = userEvent.setup();
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    vi.spyOn(api, "deleteAccount").mockRejectedValue(
      new Error("We could not cancel your subscription with our payment provider"),
    );

    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    await user.type(screen.getByLabelText(/current password/i), "Secret123");
    await user.click(screen.getByRole("button", { name: /delete my account/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /could not cancel your subscription/i,
    );
    // Still usable: a 503 means nothing was deleted, so retrying is the point.
    expect(screen.getByRole("button", { name: /delete my account/i })).toBeEnabled();
  });

  it.each<[string, Partial<AuthState>, boolean]>([
    ["a subscriber", { isSubscribed: true, hasStripeCustomer: true, subscriptionStatus: "active" }, true],
    // Not entitled any more, but the deletion still cancels it at Stripe.
    ["an unpaid subscription", { isSubscribed: false, hasStripeCustomer: true, subscriptionStatus: "unpaid" }, true],
    ["free access over a running subscription", { isSubscribed: true, isComped: true, hasStripeCustomer: true, subscriptionStatus: "active" }, true],
    ["no subscription", { isSubscribed: false, hasStripeCustomer: false, subscriptionStatus: "none" }, false],
    // Entitled without one: there is nothing to cancel and no paid period.
    ["free access", { isSubscribed: true, isComped: true, hasStripeCustomer: false, subscriptionStatus: "none" }, false],
    ["an admin", { isSubscribed: true, isAdmin: true, hasStripeCustomer: false, subscriptionStatus: "none" }, false],
  ])("warns about the forfeited period only with a subscription: %s", (_name, state, warned) => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState(state));
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(screen.queryAllByText(/not refunded/i)).toHaveLength(warned ? 1 : 0);
  });

  it.each<[string, Partial<AuthState>, boolean]>([
    ["it renews", { isSubscribed: true, appleSubscription: { plan: "monthly", expires_at: "2027-01-03T10:00:00Z", will_renew: true, payment_failed: false } }, true],
    // No access, but Apple is still trying to collect.
    ["its payment failed", { appleSubscription: { plan: "monthly", expires_at: "2027-01-03T10:00:00Z", will_renew: true, payment_failed: true } }, true],
    ["it is already canceled at Apple", { isSubscribed: true, appleSubscription: { plan: "monthly", expires_at: "2027-01-03T10:00:00Z", will_renew: false, payment_failed: false } }, false],
    ["there is none", { isSubscribed: true, appleSubscription: null }, false],
  ])("says that Apple goes on charging, and where to stop it, when %s", (_name, state, warned) => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState(state));
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(screen.queryAllByText(/we can't cancel it for you/i)).toHaveLength(warned ? 1 : 0);
    const link = screen.queryByRole("link", { name: "cancel it in your Apple account" });
    if (warned) expect(link).toHaveAttribute("href", "https://apps.apple.com/account/subscriptions");
    else expect(link).not.toBeInTheDocument();
    // Never the sentence that promises we cancel it.
    expect(screen.queryByText(/is cancelled right away/i)).not.toBeInTheDocument();
  });

  it("says that one from Google Play ends with the account, also when it was canceled there", () => {
    const googleSubscription = { plan: "monthly", expires_at: "2027-01-03T10:00:00Z", will_renew: true, payment_failed: false } as const;
    const user = vi.spyOn(AuthCtx, "useAuth");
    for (const will_renew of [true, false]) {
      user.mockReturnValue(authState({ isSubscribed: true, googleSubscription: { ...googleSubscription, will_renew } }));
      const { unmount } = renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
      expect(screen.getAllByText(/is cancelled right away/i)).toHaveLength(1);
      expect(screen.queryByText(/we can't cancel it for you/i)).not.toBeInTheDocument();
      unmount();
    }
  });

  it("tells the user to export first", () => {
    // The order matters more than the sentence: once this succeeds there is
    // nothing left to export.
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
    expect(screen.getByText(/download your data first/i)).toBeInTheDocument();
  });

  describe("in Czech", () => {
    beforeEach(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    afterEach(() =>
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }),
    );

    it("renders no untranslated English", () => {
      vi.spyOn(AuthCtx, "useAuth").mockReturnValue(
        authState({ isSubscribed: true, appleSubscription: { plan: "monthly", expires_at: "2027-01-03T10:00:00Z", will_renew: true, payment_failed: false } }),
      );
      renderWithProviders(<DeleteAccountModal onClose={vi.fn()} />);
      expect(screen.getByRole("link", { name: "nezrušíte ve svém účtu Apple" })).toBeInTheDocument();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });
  });
});
