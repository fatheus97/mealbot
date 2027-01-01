import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { AdminDashboard } from "./AdminDashboard";
import * as api from "../../api";
import { costStats, usageStats } from "../../test/adminMoney";
import type {
  ActivityStatsResponse,
  FunnelStatsResponse,
  OverviewStats,
  RevenueStats,
} from "../../types";

vi.mock("../../api", () => ({
  // AuthProvider calls authFetch("/config") on mount — stub it so no real fetch.
  authFetch: vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })),
  fetchAdminOverview: vi.fn(),
  fetchAdminUsage: vi.fn(),
  fetchAdminCosts: vi.fn(),
  fetchAdminActivity: vi.fn(),
  fetchAdminRevenue: vi.fn(),
  fetchAdminFunnel: vi.fn(),
  fetchAdminAds: vi.fn(),
  fetchAdminFeatures: vi.fn(),
  fetchAdminSteps: vi.fn(),
}));

const OVERVIEW: OverviewStats = {
  total_users: 5,
  active_users_30d: 3,
  admin_users: 1,
  llm_calls: 42,
  prompt_tokens: 100,
  completion_tokens: 50,
  total_tokens: 900,
  generations_by_surface: [{ surface: "meal_plan", count: 10 }],
};

const ACTIVITY: ActivityStatsResponse = {
  from_date: "2026-06-12",
  to_date: "2026-07-12",
  granularity: "day",
  series: [{ period: "2026-07-12", generations: 4 }],
  by_surface: [{ surface: "meal_plan", count: 4 }],
};

const REVENUE: RevenueStats = {
  currency: "eur",
  total_cents: 0,
  sales_count: 0,
  eu_cross_border_b2c_cents: 0,
  cz_domestic_cents: 0,
  non_eur_sales_count: 0,
  eur_czk_rate: 25,
  thresholds: [],
  by_country: [],
  recent: [],
};

const FUNNEL: FunnelStatsResponse = {
  stages: [
    { key: "signed_up", label: "Signed up", count: 5 },
    { key: "verified", label: "Verified their email", count: 4 },
    { key: "generated", label: "Generated a recipe", count: 3 },
    { key: "confirmed", label: "Confirmed a plan", count: 2 },
    { key: "cooked", label: "Cooked a meal", count: 1 },
    { key: "subscribed", label: "Started a subscription", count: 1 },
    { key: "paid", label: "Paid an invoice", count: 1 },
  ],
  by_source: [
    {
      source: "direct",
      signed_up: 5,
      verified: 4,
      generated: 3,
      confirmed: 2,
      cooked: 1,
      subscribed: 1,
      paid: 1,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks(); // reset call history between tests (keeps implementations)
  window.localStorage.clear();
  vi.mocked(api.fetchAdminOverview).mockResolvedValue(OVERVIEW);
  vi.mocked(api.fetchAdminUsage).mockResolvedValue(usageStats());
  vi.mocked(api.fetchAdminCosts).mockResolvedValue(costStats());
  vi.mocked(api.fetchAdminActivity).mockResolvedValue(ACTIVITY);
  vi.mocked(api.fetchAdminRevenue).mockResolvedValue(REVENUE);
  vi.mocked(api.fetchAdminFunnel).mockResolvedValue(FUNNEL);
  vi.mocked(api.fetchAdminAds).mockResolvedValue({ window_days: 60, ads: [] });
  vi.mocked(api.fetchAdminFeatures).mockResolvedValue({ days: 30, since: null, rows: [] });
  vi.mocked(api.fetchAdminSteps).mockResolvedValue({ days: 30, rows: [] });
});

const section = (title: string): HTMLElement => screen.getByRole("heading", { name: title }).closest("section")!;

describe("AdminDashboard", () => {
  it("renders Overview metrics by default for an admin", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    renderWithProviders(<AdminDashboard onExit={() => {}} />);

    expect(screen.getByText("🛠️ Admin Dashboard")).toBeInTheDocument();
    // Overview is the default tab: total_tokens (900) from the overview card.
    expect(await screen.findByText("900")).toBeInTheDocument();
    // The Overview tab is marked selected; the others are not.
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Usage" })).toHaveAttribute("aria-selected", "false");
    // The top-users table lives on the Usage tab, so it isn't in the DOM yet.
    expect(screen.queryByText("alice@example.com")).not.toBeInTheDocument();
  });

  it("wires every tab's aria-controls to a panel present in the DOM", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    renderWithProviders(<AdminDashboard onExit={() => {}} />);
    await screen.findByText("900");

    // All panels render (each with a stable id) even when hidden, so no tab's
    // aria-controls dangles — the axe aria-valid-attr-value guarantee.
    for (const tab of screen.getAllByRole("tab")) {
      const panelId = tab.getAttribute("aria-controls");
      expect(panelId).toBeTruthy();
      expect(document.getElementById(panelId!)).not.toBeNull();
    }
  });

  it("switches to the Usage tab to reveal who used the most", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    const user = userEvent.setup();
    renderWithProviders(<AdminDashboard onExit={() => {}} />);

    // Wait for the default tab to settle, then switch.
    await screen.findByText("900");
    await user.click(screen.getByRole("tab", { name: "Usage" }));

    expect(screen.getByRole("tab", { name: "Usage" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
  });

  it("switches to the Costs tab", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    const user = userEvent.setup();
    renderWithProviders(<AdminDashboard onExit={() => {}} />);
    await user.click(screen.getByRole("tab", { name: "Costs" }));
    expect(await screen.findByRole("heading", { name: "The way to profit" })).toBeInTheDocument();
  });

  it("switches to the Revenue tab", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    const user = userEvent.setup();
    renderWithProviders(<AdminDashboard onExit={() => {}} />);

    await screen.findByText("900");
    await user.click(screen.getByRole("tab", { name: "Revenue" }));

    // The REVENUE fixture has no sales → the panel's empty state.
    expect(await screen.findByText(/no sales recorded yet/i)).toBeInTheDocument();
  });

  it("shows the steps before sign-up and says that they are openings, not people", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    const user = userEvent.setup();
    renderWithProviders(<AdminDashboard onExit={() => {}} />);
    expect(await within(section("Before sign-up, last 30 days")).findByText("Nothing counted yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "About the steps before sign-up" }));
    expect(screen.getByText(/Openings, not people/)).toBeInTheDocument();
  });

  it("lists the buttons people use", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    vi.mocked(api.fetchAdminFeatures).mockResolvedValue({ days: 30, since: "2027-01-04", rows: [{ screen: "Recipe", label: "Heart", customers: 2, ours: 1 }] });
    renderWithProviders(<AdminDashboard onExit={() => {}} />);
    expect(await within(section("Buttons people use, last 30 days")).findByRole("row", { name: "Heart Recipe 2 1" })).toBeInTheDocument();
  });

  it("explains who the activation funnel counts, on the Overview tab only", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    const user = userEvent.setup();
    renderWithProviders(<AdminDashboard onExit={() => {}} />);
    await screen.findByText("900");

    await user.click(screen.getByRole("button", { name: "About the activation funnel" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent(/all-time, counting only users who face the paywall/i);
    // The hint sits beside the heading, not inside it.
    expect(screen.getByRole("heading", { name: "Activation funnel" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Revenue" }));
    expect(screen.queryByRole("button", { name: "About the activation funnel" })).not.toBeInTheDocument();
  });

  it("flags the LLM call and token cards as a lower bound once the overview loads", async () => {
    window.localStorage.setItem("mealbot_is_admin", "true");
    const user = userEvent.setup();
    renderWithProviders(<AdminDashboard onExit={() => {}} />);
    // Not before the overview data is in: the hint rides on the stat card.
    expect(screen.queryByRole("button", { name: "About the LLM call and token counts" })).not.toBeInTheDocument();
    await screen.findByText("900");

    // One hint for both cards, not one each.
    expect(screen.getAllByRole("button", { name: "About the LLM call and token counts" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "About the LLM call and token counts" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent(/a lower bound on ai spend/i);

    await user.click(screen.getByRole("tab", { name: "Usage" }));
    expect(screen.queryByRole("button", { name: "About the LLM call and token counts" })).not.toBeInTheDocument();
  });

  it("blocks a non-admin and never calls the admin endpoints", () => {
    // mealbot_is_admin not set → isAdmin false
    renderWithProviders(<AdminDashboard onExit={() => {}} />);

    expect(screen.getByText(/don't have access/i)).toBeInTheDocument();
    expect(api.fetchAdminOverview).not.toHaveBeenCalled();
    // No tabs render on the no-access screen.
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });
});
