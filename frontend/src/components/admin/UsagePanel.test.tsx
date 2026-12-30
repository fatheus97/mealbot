import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../api";
import { usageStats } from "../../test/adminMoney";
import { renderWithProviders } from "../../test/test-utils";
import { UsagePanel } from "./UsagePanel";

vi.mock("../../api", () => ({
  authFetch: vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })),
  fetchAdminUsage: vi.fn(),
  fetchAdminActivity: vi.fn(),
}));

const text = (el: Element | null) => el?.textContent?.replace(/\u00a0/g, " ");
const inSection = (title: string) => screen.getByRole("heading", { name: title }).closest("section")!;

beforeEach(() => {
  vi.mocked(api.fetchAdminUsage).mockReset().mockResolvedValue(usageStats());
  vi.mocked(api.fetchAdminActivity).mockReset().mockResolvedValue({
    from_date: "2026-12-01", to_date: "2026-12-03", granularity: "day", series: [{ period: "2026-12-01", generations: 4 }],
    by_surface: [{ surface: "meal_plan", count: 4 }],
  });
});

describe("UsagePanel", () => {
  it("leaves the nightly job and deleted accounts out of what a person used", async () => {
    const { by_payer } = usageStats();
    const more = ["job", "gone"].map((key) => ({ ...by_payer[0], key, czk: 500 }));
    vi.mocked(api.fetchAdminUsage).mockResolvedValue(usageStats({ by_payer: [...by_payer, ...more] }));
    renderWithProviders(<UsagePanel />);
    expect(await screen.findByText(/^6,25.Kč each on average$/)).toBeInTheDocument();
    expect(screen.getByText("Deleted accounts")).toBeInTheDocument();
  });

  it("shows crowns first, and one switch turns everything into tokens", async () => {
    renderWithProviders(<UsagePanel />);
    const chart = await screen.findByRole("figure", { name: "Crowns" });
    expect(text(chart.querySelector('[data-bar="3 Dec"]'))).toContain("7,5");
    const what = () => within(inSection("What for")).getAllByRole("listitem").map(text);
    expect(what()).toEqual(["Plans10,00 Kč · 80 % · 1 call", "Scans of receipts and food2,50 Kč · 20 % · 4 calls"]);
    const cards = () => text(document.body)!.match(/Spent by the app12,50 Kč25 % more|Tokens250 000100 % more|200 000 in, 50 000 out/g);
    expect(cards()).toEqual(["Spent by the app12,50 Kč25 % more", "Tokens250 000100 % more", "200 000 in, 50 000 out"]);
    expect(screen.getByText(/^6,25.Kč each on average$/)).toBeInTheDocument();
    expect(screen.getByText(/2,50.Kč each$/)).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Tokens" }));
    expect(text(screen.getByRole("figure", { name: "Tokens" }).querySelector('[data-bar="3 Dec"]'))).toContain("150k");
    // The order follows what is shown.
    expect(what()).toEqual(["Scans of receipts and food200 000 · 80 % · 4 calls", "Plans50 000 · 20 % · 1 call"]);
    expect(cards()).toEqual(["Tokens250 000100 % more", "200 000 in, 50 000 out", "Spent by the app12,50 Kč25 % more"]);
  });

  it("has our own tests as an item of their own, by whole months", async () => {
    renderWithProviders(<UsagePanel />);
    const user = userEvent.setup();
    const whom = () => within(inSection("Whom for")).getAllByRole("listitem").map(text);
    expect(await screen.findByText("all of Dec 2026, by the bill of 30 Dec. On top of what the app spent.")).toBeInTheDocument();
    expect(whom()).toEqual(["Our tests87,50 Kč · 88 % · all of Dec 2026", "Paying customers12,50 Kč · 13 % · 5 calls"]);
    expect(screen.getByText(/The app only\. Our tests are known by the month, “A year”/)).toBeInTheDocument();
    // Nobody knows their tokens.
    await user.click(screen.getByRole("button", { name: "Tokens" }));
    expect(whom()).toEqual(["Paying customers250 000 · 100 % · 5 calls"]);
    expect(screen.getByText(/known by the month, and in crowns/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Crowns" }));

    const { totals, tests } = usageStats();
    vi.mocked(api.fetchAdminUsage).mockResolvedValue(usageStats({
      series: [{ period: "2026-11-01", ...totals, czk: 2 }, { period: "2026-12-01", ...totals }],
      tests: [...tests, { month: "2026-11-01", provider: "gemini", czk: 20, read_on: "2026-12-02" }],
    }));
    await user.click(screen.getByRole("button", { name: "A year" }));
    expect(await screen.findByText(/^all of Nov 2026 to Dec 2026, by the bill of 30 Dec/)).toBeInTheDocument();
    const rows = within(screen.getByRole("figure", { name: "Crowns" })).getAllByRole("row", { hidden: true }).map(text);
    expect(rows.slice(1)).toEqual(["Nov 20262,00 Kč20,00 Kč22,00 Kč", "Dec 202612,50 Kč87,50 Kč100 Kč"]);
  });

  it("says so where no bill was typed in", async () => {
    vi.mocked(api.fetchAdminUsage).mockResolvedValue(usageStats({ tests: [] }));
    renderWithProviders(<UsagePanel />);
    expect(await screen.findByText("no bill typed in for these months yet")).toBeInTheDocument();
    expect(screen.queryByText(/The app only/)).not.toBeInTheDocument();
  });

  it("names people with both their crowns and tokens", async () => {
    renderWithProviders(<UsagePanel />);
    const row = await screen.findByRole("row", { name: /alice/ });
    expect(within(row).getAllByRole("cell").map(text)).toEqual(["alice@example.com", "Paying customers", "3", "190 000", "9,50 Kč", "76 %"]);
  });

  it("asks for the chosen period, in bars that fit it", async () => {
    renderWithProviders(<UsagePanel />);
    await screen.findByRole("figure", { name: "Crowns" });
    const asked = () => {
      const [from, to, bars] = vi.mocked(api.fetchAdminUsage).mock.lastCall!;
      return [(Date.parse(to!) - Date.parse(from!)) / 86_400_000 + 1, bars];
    };
    expect(asked()).toEqual([30, "day"]);
    const user = userEvent.setup();
    for (const [name, days, bars] of [["7 days", 7, "day"], ["90 days", 90, "week"], ["A year", 365, "month"]] as const) {
      await user.click(screen.getByRole("button", { name }));
      expect(asked()).toEqual([days, bars]);
    }
  });

  it("has something to say when there was nothing", async () => {
    const none = { calls: 0, prompt_tokens: 0, total_tokens: 0, czk: 0 };
    vi.mocked(api.fetchAdminUsage).mockResolvedValue(usageStats({
      totals: none, previous: none, people: 0, series: [{ period: "2026-12-01", ...none }], by_surface: [], by_model: [], by_payer: [], top_people: [],
    }));
    renderWithProviders(<UsagePanel />);
    expect(await screen.findAllByText(/^nothing in the 30 days before/)).toHaveLength(2);
    expect(screen.getByText("Nobody in this period")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|undefined/);
  });
});
