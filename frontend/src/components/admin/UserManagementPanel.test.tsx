import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { UserManagementPanel } from "./UserManagementPanel";
import * as api from "../../api";
import * as AuthCtx from "../../contexts/AuthContext";
import type { AdminUser, AdminUserListResponse, AuthState } from "../../types";

vi.mock("../../api", () => ({
  // AuthProvider calls authFetch("/config") on mount — stub it.
  authFetch: vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })),
  fetchAdminUsers: vi.fn(),
  createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(),
  resetAdminUserOnboarding: vi.fn(),
  verifyAdminUserEmail: vi.fn(),
  forceLogoutAdminUser: vi.fn(),
  deleteAdminUser: vi.fn(),
}));

function mkUser(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 1,
    email: "alice@example.com",
    created_at: "2026-07-01T00:00:00Z",
    is_active: true,
    is_admin: false,
    is_demo: false,
    is_comped: false,
    onboarding_completed: false,
    country: null,
    subscription_status: "none",
    current_period_end: null,
    cancel_at_period_end: false,
    apple_will_charge: false,
    google_will_charge: false,
    email_verified: true,
    ...overrides,
  };
}

function listResp(users: AdminUser[], total?: number): AdminUserListResponse {
  return { total: total ?? users.length, limit: 25, offset: 0, users };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([mkUser()]));
});

describe("UserManagementPanel", () => {
  it("renders the users table", async () => {
    renderWithProviders(<UserManagementPanel />);
    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
  });

  it("debounces the search box into a filtered fetch", async () => {
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("alice@example.com");

    await user.type(screen.getByLabelText("Search users by email"), "bob");
    await waitFor(() =>
      expect(api.fetchAdminUsers).toHaveBeenCalledWith(expect.objectContaining({ q: "bob" })),
    );
  });

  it("filters by status", async () => {
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("alice@example.com");

    await user.selectOptions(screen.getByLabelText("Filter by status"), "disabled");
    await waitFor(() =>
      expect(api.fetchAdminUsers).toHaveBeenCalledWith(expect.objectContaining({ status: "disabled" })),
    );
  });

  it("makes a user an admin via the row action (no confirm needed)", async () => {
    const u = mkUser({ id: 7, email: "bob@example.com", is_admin: false });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.updateAdminUser).mockResolvedValue({ ...u, is_admin: true });
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("bob@example.com");

    await user.click(screen.getByRole("button", { name: "Make admin" }));
    await waitFor(() =>
      expect(api.updateAdminUser).toHaveBeenCalledWith(7, { is_admin: true }),
    );
  });

  // Noon UTC: the same calendar day in every timezone the suite may run in.
  const PERIOD_END = "2027-01-15T12:00:00Z";

  it.each<[string, Partial<AdminUser>, RegExp]>([
    [
      "a paid period",
      { subscription_status: "active" },
      /will end on Jan 15, 2027 and no more money is taken\. .*no refund\./,
    ],
    [
      "a trial",
      { subscription_status: "trialing" },
      /free trial will end on Jan 15, 2027 without turning into a paid subscription, so no money is taken\./,
    ],
    [
      "a failed payment",
      { subscription_status: "past_due" },
      /last payment failed, so their subscription ends right away and that payment is not collected\./,
    ],
    [
      "a failed payment on a canceled subscription",
      { subscription_status: "past_due", cancel_at_period_end: true },
      /ends right away/,
    ],
    ["a given-up payment", { subscription_status: "unpaid" }, /ends right away/],
    [
      "an unknown period end",
      { subscription_status: "active", current_period_end: null },
      /will end when the paid period is over and no more money is taken\./,
    ],
  ])("free access over %s: says what happens to the subscription first", async (_name, over, says) => {
    const u = mkUser({ id: 8, email: "payer@example.com", current_period_end: PERIOD_END, ...over });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.updateAdminUser).mockResolvedValue({ ...u, is_comped: true });
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("payer@example.com");

    await user.click(screen.getByRole("button", { name: "Comp" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(says);
    expect(dialog).toHaveTextContent(/taking free access away later does not bring the subscription back/i);
    expect(api.updateAdminUser).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Give free access" }));
    await waitFor(() => expect(api.updateAdminUser).toHaveBeenCalledWith(8, { is_comped: true }));
  });

  it.each<[string, string, Partial<AdminUser>]>([
    ["nobody's subscription", "Comp", {}],
    ["a finished subscription", "Comp", { subscription_status: "canceled" }],
    ["a subscription already set to end", "Comp", { subscription_status: "active", cancel_at_period_end: true }],
    ["a trial already set to end", "Comp", { subscription_status: "trialing", cancel_at_period_end: true }],
    ["free access taken away", "Un-comp", { subscription_status: "active", is_comped: true }],
  ])("asks nothing new over %s", async (_name, button, over) => {
    const u = mkUser({ id: 8, email: "payer@example.com", current_period_end: PERIOD_END, ...over });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.updateAdminUser).mockResolvedValue({ ...u, is_comped: !u.is_comped });
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("payer@example.com");

    await user.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(api.updateAdminUser).toHaveBeenCalledWith(8, { is_comped: !u.is_comped }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([
    ["Apple goes on charging them until they cancel it there", { apple_will_charge: true }],
    ["Google doesn't charge them again", { google_will_charge: true }],
  ])("free access over a subscription from a store: says first that %s", async (said, over) => {
    const u = mkUser({ id: 8, email: "payer@example.com", ...over });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.updateAdminUser).mockResolvedValue({ ...u, is_comped: true });
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("payer@example.com");

    await user.click(screen.getByRole("button", { name: "Comp" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(said);
    // Nothing of ours ends here.
    expect(dialog).not.toHaveTextContent(/does not bring the subscription back/i);
    await user.click(within(dialog).getByRole("button", { name: "Give free access" }));
    await waitFor(() => expect(api.updateAdminUser).toHaveBeenCalledWith(8, { is_comped: true }));
  });

  it("keeps the free-access dialog open and says why when billing could not be stopped", async () => {
    const u = mkUser({ id: 8, email: "payer@example.com", subscription_status: "active", current_period_end: PERIOD_END });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    const refused = "Billing wasn't stopped, so free access was not given. Stripe couldn't be reached. Try again shortly.";
    vi.mocked(api.updateAdminUser).mockRejectedValue(new Error(refused));
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("payer@example.com");

    await user.click(screen.getByRole("button", { name: "Comp" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Give free access" }));

    expect(await within(dialog).findByText(refused)).toBeInTheDocument();
    expect(screen.queryByText("Comped", { selector: "span" })).not.toBeInTheDocument();
  });

  it("says a shared member moves out, only while households are on", async () => {
    const u = mkUser({ id: 3, email: "carol@example.com", is_active: true });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    const auth = vi
      .spyOn(AuthCtx, "useAuth")
      .mockReturnValue({ userId: 99, householdsEnabled: true } as unknown as AuthState);
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<UserManagementPanel />);
    await screen.findByText("carol@example.com");
    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(/moved into one of their own/);
    unmount();

    auth.mockReturnValue({ userId: 99, householdsEnabled: false } as unknown as AuthState);
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("carol@example.com");
    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(await screen.findByRole("dialog")).not.toHaveTextContent(/household/);
    auth.mockRestore();
  });

  it.each([
    ["Deactivate", "App Store", /Apple goes on charging them until they cancel it there/, { apple_will_charge: true }],
    ["Delete", "App Store", /Apple goes on charging them until they cancel it there/, { apple_will_charge: true }],
    ["Deactivate", "Google Play", /Google doesn't charge them again/, { google_will_charge: true }],
    ["Delete", "Google Play", /Google doesn't charge them again/, { google_will_charge: true }],
  ])("says before %s what happens to a subscription from %s", async (action, label, what, over) => {
    const charged = mkUser({ id: 3, email: "carol@example.com", ...over });
    const without = mkUser({ id: 4, email: "dave@example.com" });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([charged, without]));
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    const badge = await screen.findByText(label);
    expect(badge.closest("tr")).toHaveTextContent("carol@example.com");

    for (const [email, said] of [["carol@example.com", 1], ["dave@example.com", 0]] as const) {
      const row = screen.getByText(email).closest("tr")!;
      await user.click(within(row).getByRole("button", { name: action }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).queryAllByText(what)).toHaveLength(said);
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    }
  });

  it("deactivates through a confirm dialog", async () => {
    const u = mkUser({ id: 3, email: "carol@example.com", is_active: true });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.updateAdminUser).mockResolvedValue({ ...u, is_active: false });
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("carol@example.com");

    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Deactivate" }));

    await waitFor(() =>
      expect(api.updateAdminUser).toHaveBeenCalledWith(3, { is_active: false }),
    );
  });

  it("surfaces a last-admin 409 inside the confirm dialog and keeps it open", async () => {
    const u = mkUser({ id: 9, email: "solo-admin@example.com", is_active: true, is_admin: true });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.updateAdminUser).mockRejectedValue(
      new Error("Cannot remove the last active admin."),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("solo-admin@example.com");

    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Deactivate" }));

    expect(await within(dialog).findByText(/last active admin/i)).toBeInTheDocument();
    // Dialog stays open on error.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("shows no row actions for a demo account", async () => {
    const demo = mkUser({ id: 5, email: "demo@example.com", is_demo: true });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([demo]));
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("demo@example.com");

    expect(screen.queryByRole("button", { name: "Deactivate" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Make admin" })).not.toBeInTheDocument();
  });

  it("explains the row actions' billing and onboarding side effects once, not per row", async () => {
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(
      listResp([
        mkUser({ id: 1, email: "a@example.com", onboarding_completed: true }),
        mkUser({ id: 2, email: "b@example.com", onboarding_completed: true }),
      ]),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    const billing = screen.getAllByRole("button", { name: "About billing for Comp, Deactivate and Delete" });
    expect(billing).toHaveLength(1);
    await user.click(billing[0]);
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent(/comp and deactivate stop the subscription renewing/i);
    expect(tip).toHaveTextContent(/taking either back doesn't restart it/i);
    expect(tip).toHaveTextContent(/delete cancels it at once/i);
    expect(tip).toHaveTextContent(/none of the three stops an app store subscription/i);
    expect(tip).toHaveTextContent(/if billing can't be stopped, none of them changes anything/i);

    const reset = screen.getAllByRole("button", { name: "About Reset onboarding" });
    expect(reset).toHaveLength(1);
    await user.click(reset[0]);
    expect(screen.getByRole("tooltip")).toHaveTextContent(/first-run welcome screen whenever no plan is open.*saved preferences, fridge and plans stay/i);
  });

  // The hints stay MOUNTED and are hidden via visibility (CLS), so absence is
  // asserted as "in the DOM but not visible": queryByRole returns null for a
  // hidden hint and an unmounted one alike, so it can't tell whether the hint
  // still holds its space. getByLabelText + not.toBeVisible() checks both.
  // getByLabelText, not getByRole({ hidden: true }): a hidden element's computed
  // accessible name is "", so a name-filtered role query cannot find it at all.
  it("hides the row-action hints when no row has actions", async () => {
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(
      listResp([mkUser({ id: 5, email: "demo@example.com", is_demo: true, onboarding_completed: true })]),
    );
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("demo@example.com");

    expect(screen.getByLabelText("About billing for Comp, Deactivate and Delete")).not.toBeVisible();
    expect(screen.getByLabelText("About Reset onboarding")).not.toBeVisible();
  });

  it("hides the Reset onboarding hint when no row offers Reset onboarding", async () => {
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(
      listResp([
        mkUser({ id: 1, email: "a@example.com", onboarding_completed: false }),
        mkUser({ id: 2, email: "b@example.com", onboarding_completed: false }),
      ]),
    );
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    expect(screen.queryByRole("button", { name: "Reset onboarding" })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "About billing for Comp, Deactivate and Delete" }),
    ).toBeVisible();
    expect(screen.getByLabelText("About Reset onboarding")).not.toBeVisible();
  });

  it("badges an unverified user and offers the verify action only for them", async () => {
    const stuck = mkUser({ id: 11, email: "stuck@example.com", email_verified: false });
    const ok = mkUser({ id: 12, email: "fine@example.com", email_verified: true });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([stuck, ok]));
    renderWithProviders(<UserManagementPanel />);

    const stuckRow = (await screen.findByText("stuck@example.com")).closest("tr")!;
    const okRow = screen.getByText("fine@example.com").closest("tr")!;

    expect(within(stuckRow).getByText("Unverified")).toBeInTheDocument();
    expect(within(stuckRow).getByRole("button", { name: "Verify email" })).toBeInTheDocument();
    // A verified user gets neither the badge nor the remediation button.
    expect(within(okRow).queryByText("Unverified")).not.toBeInTheDocument();
    expect(within(okRow).queryByRole("button", { name: "Verify email" })).not.toBeInTheDocument();
  });

  it("never badges a demo account as unverified", async () => {
    // The server derives email_verified=true for demo accounts (no inbox to
    // confirm); this pins that the UI doesn't invent a stuck state for them.
    const demo = mkUser({ id: 13, email: "demo2@example.com", is_demo: true });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([demo]));
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("demo2@example.com");

    expect(screen.queryByText("Unverified")).not.toBeInTheDocument();
  });

  it("force-verifies an email through a confirm dialog", async () => {
    const u = mkUser({ id: 14, email: "bounced@example.com", email_verified: false });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.verifyAdminUserEmail).mockResolvedValue({ ...u, email_verified: true });
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("bounced@example.com");

    await user.click(screen.getByRole("button", { name: "Verify email" }));
    const dialog = await screen.findByRole("dialog");
    // Gated behind a confirm because it bypasses the email gate irreversibly.
    expect(api.verifyAdminUserEmail).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Mark confirmed" }));
    await waitFor(() => expect(api.verifyAdminUserEmail).toHaveBeenCalledWith(14));
  });

  it("surfaces a verify failure inside the confirm dialog and keeps it open", async () => {
    const u = mkUser({ id: 15, email: "oops@example.com", email_verified: false });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.verifyAdminUserEmail).mockRejectedValue(
      new Error("Demo accounts cannot be modified."),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("oops@example.com");

    await user.click(screen.getByRole("button", { name: "Verify email" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mark confirmed" }));

    expect(await within(dialog).findByText(/cannot be modified/i)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("filters by unverified email", async () => {
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("alice@example.com");

    await user.selectOptions(screen.getByLabelText("Filter by status"), "unverified");
    await waitFor(() =>
      expect(api.fetchAdminUsers).toHaveBeenCalledWith(
        expect.objectContaining({ status: "unverified" }),
      ),
    );
  });

  it("force-logs-out through a confirm dialog", async () => {
    const u = mkUser({ id: 4, email: "dave@example.com" });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.forceLogoutAdminUser).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("dave@example.com");

    await user.click(screen.getByRole("button", { name: "Force logout" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(api.forceLogoutAdminUser).toHaveBeenCalledWith(4));
  });

  it("deletes a user only after the email is typed to confirm", async () => {
    const u = mkUser({ id: 8, email: "erase@example.com" });
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp([u]));
    vi.mocked(api.deleteAdminUser).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("erase@example.com");

    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    const confirmBtn = within(dialog).getByRole("button", { name: /Delete permanently/ });
    const field = within(dialog).getByLabelText("Type the email to confirm");

    // Empty → disabled.
    expect(confirmBtn).toBeDisabled();
    // A NON-matching value must keep it disabled — this pins the email-EQUALITY
    // gate (a "non-empty" mutation would wrongly enable here).
    await user.type(field, "wrong@example.com");
    expect(confirmBtn).toBeDisabled();
    // The exact email enables it.
    await user.clear(field);
    await user.type(field, "erase@example.com");
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => expect(api.deleteAdminUser).toHaveBeenCalledWith(8));
  });

  it("selects rows and bulk-deactivates them", async () => {
    const users = [mkUser({ id: 1, email: "a@example.com" }), mkUser({ id: 2, email: "b@example.com" })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockResolvedValue(mkUser());
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    await user.click(screen.getByLabelText("Select all users on this page"));
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    const bar = screen.getByRole("region", { name: "Bulk actions" });
    // The bar floats (position:fixed, out of document flow) so selecting rows
    // never pushes the table down — zero layout shift (CLS).
    expect(bar).toHaveStyle({ position: "fixed" });
    await user.click(within(bar).getByRole("button", { name: "Deactivate" }));

    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith(1, { is_active: false });
      expect(api.updateAdminUser).toHaveBeenCalledWith(2, { is_active: false });
    });
    // Green summary toast, plural-correct ("users", not "user") — also floating,
    // so it doesn't shift the layout either.
    const toast = await screen.findByRole("status");
    expect(toast).toHaveTextContent("Deactivated 2 users.");
    expect(toast).toHaveStyle({ position: "fixed" });
  });

  it("keeps the selection alive once the search-debounce window elapses", async () => {
    // Regression for a mount-timer race: the search-debounce effect runs once on
    // mount (searchInput starts "") and, ~250ms later, fired setSelected(new
    // Set()) — silently wiping a batch the admin had already selected. In prod the
    // real fetch resolves long after 250ms so the timer clears an empty set before
    // any row can be picked; but with the mocked instant fetch the timer overlaps
    // interaction, so under suite-wide load it landed BETWEEN select-all and the
    // bulk click and the action ran on an empty set (0 mutations). Waiting past the
    // 250ms window makes that deterministic: with the fix (no timer is scheduled
    // while the input already equals the applied query) the selection always
    // survives; the pre-fix code wiped it here.
    //
    // Rendered under StrictMode, as the real app is (main.tsx), so the mount
    // effects run under React's dev setup->cleanup->setup double-invoke — the
    // fix's value guard must hold across BOTH setups (unlike a ref-based
    // "skip first run" guard, which is not double-invoke-safe).
    const users = [mkUser({ id: 1, email: "a@example.com" }), mkUser({ id: 2, email: "b@example.com" })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockResolvedValue(mkUser());
    const user = userEvent.setup();
    renderWithProviders(
      <StrictMode>
        <UserManagementPanel />
      </StrictMode>,
    );
    await screen.findByText("a@example.com");

    await user.click(screen.getByLabelText("Select all users on this page"));
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    // Let the (mount) debounce interval fully elapse — real timer, so ≥250ms.
    await new Promise((r) => setTimeout(r, 400));

    // Selection — and the bulk bar — must still be intact.
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    await user.click(
      within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", {
        name: "Deactivate",
      }),
    );

    // The batch still fires for every id — proving the debounce settle did not
    // drop the selection out from under the action.
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith(1, { is_active: false });
      expect(api.updateAdminUser).toHaveBeenCalledWith(2, { is_active: false });
    });
  });

  it("bulk-reactivates the selection", async () => {
    const users = [
      mkUser({ id: 1, email: "a@example.com", is_active: false }),
      mkUser({ id: 2, email: "b@example.com", is_active: false }),
    ];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockResolvedValue(mkUser());
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    await user.click(screen.getByLabelText("Select all users on this page"));
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    await user.click(within(bar).getByRole("button", { name: "Reactivate" }));

    // Distinct payload from Deactivate — is_active:true — for every selected id.
    await waitFor(() => {
      expect(api.updateAdminUser).toHaveBeenCalledWith(1, { is_active: true });
      expect(api.updateAdminUser).toHaveBeenCalledWith(2, { is_active: true });
    });
    expect(await screen.findByText("Reactivated 2 users.")).toBeInTheDocument();
  });

  it("bulk-deletes the selection behind a confirm dialog", async () => {
    const users = [mkUser({ id: 1, email: "a@example.com" }), mkUser({ id: 2, email: "b@example.com" })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.deleteAdminUser).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    // Select ONLY id 1, leaving id 2 unselected.
    await user.click(screen.getByLabelText("Select a@example.com"));
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    await user.click(within(bar).getByRole("button", { name: "Delete" }));

    const dialog = await screen.findByRole("dialog");
    const confirmBtn = within(dialog).getByRole("button", { name: "Delete permanently" });
    const field = within(dialog).getByLabelText("Type DELETE to confirm");
    // Bulk delete has a LARGER blast radius than single delete, so it carries at
    // least as much friction: a typed token, not a one-click confirm. Empty and
    // any non-matching value keep it disabled (pins equality, not "non-empty").
    expect(confirmBtn).toBeDisabled();
    await user.type(field, "nope");
    expect(confirmBtn).toBeDisabled();
    await user.clear(field);
    await user.type(field, "DELETE");
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => expect(api.deleteAdminUser).toHaveBeenCalledWith(1));
    // The acted-on set is NARROWER than the visible set: the unselected id 2 must
    // never be deleted. (Guards the highest-consequence action in the feature.)
    expect(api.deleteAdminUser).toHaveBeenCalledTimes(1);
    expect(api.deleteAdminUser).not.toHaveBeenCalledWith(2);
    // Singular pluralisation branch ("user", not "users").
    expect(await screen.findByText("Deleted 1 user.")).toBeInTheDocument();
  });

  it("bulk-delete acts on the batch frozen at confirm-open, not a later selection change", async () => {
    const users = [mkUser({ id: 1, email: "a@example.com" }), mkUser({ id: 2, email: "b@example.com" })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.deleteAdminUser).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    // Select only id 1, then open the confirm — this FREEZES the batch as [1].
    await user.click(screen.getByLabelText("Select a@example.com"));
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    await user.click(within(bar).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    // Title reflects the frozen count.
    expect(within(dialog).getByText("Delete 1 account?")).toBeInTheDocument();

    // Now ALSO select id 2 while the dialog is open (a live-selection shift).
    // The frozen snapshot must ignore it.
    await user.click(screen.getByLabelText("Select b@example.com"));
    await user.type(within(dialog).getByLabelText("Type DELETE to confirm"), "DELETE");
    await user.click(within(dialog).getByRole("button", { name: "Delete permanently" }));

    await waitFor(() => expect(api.deleteAdminUser).toHaveBeenCalledWith(1));
    expect(api.deleteAdminUser).toHaveBeenCalledTimes(1);
    expect(api.deleteAdminUser).not.toHaveBeenCalledWith(2);
  });

  it("reports per-user failures and continues the batch PAST the failure", async () => {
    // The FIRST user fails and a LATER user succeeds — so a break-on-first-failure
    // regression (which would skip id 2) is caught by the id-2 assertion below.
    const users = [
      mkUser({ id: 1, email: "solo@example.com", is_admin: true }),
      mkUser({ id: 2, email: "ok@example.com" }),
    ];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockImplementation((id: number) =>
      id === 1
        ? Promise.reject(new Error("Cannot remove the last active admin."))
        : Promise.resolve(mkUser()),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("solo@example.com");

    await user.click(screen.getByLabelText("Select all users on this page"));
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    await user.click(within(bar).getByRole("button", { name: "Deactivate" }));

    // id 2 runs AFTER the failing id 1 — proves the loop did not abort.
    await waitFor(() => expect(api.updateAdminUser).toHaveBeenCalledWith(2, { is_active: false }));
    expect(api.updateAdminUser).toHaveBeenCalledWith(1, { is_active: false });
    // The failing user is named with its reason (amber partial banner).
    expect(await screen.findByText(/1 failed/)).toBeInTheDocument();
    expect(screen.getByText(/solo@example.com: Cannot remove the last active admin/)).toBeInTheDocument();
  });

  it("shows an indeterminate select-all for a partial selection and clears it", async () => {
    const users = [mkUser({ id: 1, email: "a@example.com" }), mkUser({ id: 2, email: "b@example.com" })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    const selectAll = screen.getByLabelText("Select all users on this page") as HTMLInputElement;
    // One of two selected → header checkbox is indeterminate, not checked.
    await user.click(screen.getByLabelText("Select a@example.com"));
    expect(selectAll.indeterminate).toBe(true);
    expect(selectAll.checked).toBe(false);
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    // Clear wipes the selection and dismisses the bulk bar.
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    await user.click(within(bar).getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
    expect(selectAll.indeterminate).toBe(false);
  });

  // Real timers here (not fake): fake timers deadlock against react-query +
  // userEvent's internal scheduling. The 5s auto-dismiss makes these ~5s each —
  // worth it to actually pin the timer behaviour rather than only assert it in a
  // comment. Per-test timeouts are bumped accordingly.
  it("auto-dismisses a clean-run result toast after 5s", async () => {
    const users = [mkUser({ id: 1, email: "a@example.com" })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockResolvedValue(mkUser());
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    await user.click(screen.getByLabelText("Select all users on this page"));
    await user.click(
      within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", {
        name: "Deactivate",
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Deactivated 1 user.");

    // The clean-run toast clears itself ~5s later.
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument(), {
      timeout: 7000,
    });
  }, 9000);

  it("keeps a partial-failure toast (no auto-dismiss) until × dismisses it", async () => {
    const users = [mkUser({ id: 1, email: "solo@example.com", is_admin: true })];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockRejectedValue(
      new Error("Cannot remove the last active admin."),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("solo@example.com");

    await user.click(screen.getByLabelText("Select solo@example.com"));
    await user.click(
      within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", {
        name: "Deactivate",
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(/1 failed/);

    // A failure toast carries per-user detail, so it must NOT auto-dismiss — still
    // there well past the 5s success-dismiss window.
    await new Promise((r) => setTimeout(r, 5500));
    expect(screen.getByRole("status")).toBeInTheDocument();

    // The × clears it.
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  }, 9000);

  it("hides a lingering result toast when a new selection starts (no overlap)", async () => {
    const users = [
      mkUser({ id: 1, email: "solo@example.com", is_admin: true }),
      mkUser({ id: 2, email: "ok@example.com" }),
    ];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    vi.mocked(api.updateAdminUser).mockImplementation((id: number) =>
      id === 1
        ? Promise.reject(new Error("Cannot remove the last active admin."))
        : Promise.resolve(mkUser()),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("solo@example.com");

    await user.click(screen.getByLabelText("Select all users on this page"));
    await user.click(
      within(screen.getByRole("region", { name: "Bulk actions" })).getByRole("button", {
        name: "Deactivate",
      }),
    );
    // Partial-failure toast shows; the selection (and bar) are cleared by runBulk.
    expect(await screen.findByRole("status")).toHaveTextContent(/1 failed/);
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();

    // Starting a new selection hides the lingering toast and brings the bar back —
    // they occupy the same pinned spot and must never overlap.
    await user.click(screen.getByLabelText("Select ok@example.com"));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
  });

  it("excludes the acting admin and demo accounts from selection", async () => {
    window.localStorage.setItem("mealbot_user_id", "2"); // acting admin is id 2
    const users = [
      mkUser({ id: 1, email: "a@example.com" }),
      mkUser({ id: 2, email: "me@example.com" }),
      mkUser({ id: 3, email: "demo@example.com", is_demo: true }),
    ];
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(listResp(users));
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("a@example.com");

    expect(screen.getByLabelText("Select a@example.com")).toBeInTheDocument();
    expect(screen.queryByLabelText("Select me@example.com")).not.toBeInTheDocument(); // self
    expect(screen.queryByLabelText("Select demo@example.com")).not.toBeInTheDocument(); // demo
  });

  it("creates a user via the modal form", async () => {
    vi.mocked(api.createAdminUser).mockResolvedValue(
      mkUser({ id: 12, email: "new@example.com" }),
    );
    const user = userEvent.setup();
    renderWithProviders(<UserManagementPanel />);
    await screen.findByText("alice@example.com");

    await user.click(screen.getByRole("button", { name: "+ New user" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Email"), "new@example.com");
    await user.type(within(dialog).getByLabelText("Password"), "NewPass123");
    await user.click(within(dialog).getByLabelText("Admin access"));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(api.createAdminUser).toHaveBeenCalledWith(
        expect.objectContaining({ email: "new@example.com", password: "NewPass123", is_admin: true }),
      ),
    );
  });
});
