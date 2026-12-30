import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../api";
import { costMonth, costStats } from "../../test/adminMoney";
import { renderWithProviders } from "../../test/test-utils";
import type { CostStatsResponse } from "../../types";
import { CostsPanel } from "./CostsPanel";

vi.mock("../../api", () => ({
  authFetch: vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })),
  fetchAdminCosts: vi.fn(),
  writeAdminCosts: vi.fn(),
}));

const plain = (el: Element) => el.textContent?.replace(/\u00a0/g, " ");
const cells = (name: RegExp) => within(screen.getByRole("row", { name })).getAllByRole("cell").map(plain);
async function open(stats: CostStatsResponse = costStats()) {
  vi.mocked(api.fetchAdminCosts).mockResolvedValue(stats);
  renderWithProviders(<CostsPanel />);
  await screen.findByRole("heading", { name: "The way to profit" });
  return userEvent.setup();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T12:00:00Z") });
  vi.mocked(api.fetchAdminCosts).mockReset();
  vi.mocked(api.writeAdminCosts).mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); });

const missing = (howMany: number) => ({ plans: costStats().break_even.plans.map((p) => ({ ...p, missing: howMany })) });

describe("CostsPanel", () => {
  it("lays the months out as an income statement, the newest first", async () => {
    await open();
    expect(screen.getAllByRole("columnheader").map(plain)).toEqual(expect.arrayContaining(["Together", "Dec 2026", "Nov 2026"]));
    expect(cells(/^Revenue after refunds/)).toEqual(["375", "250", "125"]);
    expect(cells(/^AI, the app/)).toEqual(["< 1", "< 1", "0"]);
    expect(cells(/^AI, our tests/)).toEqual(["41", "41?", "0"]);
    expect(cells(/^Fixed together/)).toEqual(["2 900", "2 650", "250"]);
    expect(cells(/^Result/)).toEqual(["−3 394", "−3 260", "−134"]);
    expect(screen.getByText(/the final bill is not typed in for openai in Dec 2026/)).toBeInTheDocument();
  });

  it("says how many customers are missing and, with a goal, how many a month", async () => {
    const user = await open();
    expect(screen.getByText("3 more paying customers and the fixed costs are covered.")).toBeInTheDocument();
    expect(cells(/^Payment fee -/)).toEqual(["-9,25 Kč", "-2,19 Kč"]);
    expect(cells(/^Leaves us/)).toEqual(["111 Kč", "67,56 Kč"]);
    expect(cells(/^Customers to cover 450/)).toEqual(["5", "7"]);
    vi.mocked(api.fetchAdminCosts).mockResolvedValue(costStats({ break_even: { ...costStats().break_even, in_profit_by: "2027-02-01" } }));
    await user.selectOptions(screen.getByLabelText("In profit by"), "2027-02-01");
    expect(api.writeAdminCosts).toHaveBeenCalledWith("PUT", "/admin/costs/goal", { in_profit_by: "2027-02-01" });
    expect(await screen.findByText(/That is 2 a month until Feb 2027\./)).toBeInTheDocument();
  });

  it.each([
    ["covered", missing(0), "The fixed costs are covered."],
    ["one short", missing(1), "1 more paying customer and the fixed costs are covered."],
    ["not begun", { ...missing(0), fixed_czk: 0 }, "No fixed costs are typed in yet."],
    ["due", { in_profit_by: "2026-12-01" }, "3 more paying customers and the fixed costs are covered. The goal is this month."],
    ["late", { in_profit_by: "2026-11-01" }, "3 more paying customers and the fixed costs are covered. The goal was Nov 2026."],
    ["hopeless", { plans: costStats().break_even.plans.map((p) => ({ ...p, left_czk: -5, needed: null, missing: null })) }, /no number of them is enough/],
  ])("has the right words when it is %s", async (_, over, words) => {
    await open(costStats({ break_even: { ...costStats().break_even, ...over } }));
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it("adds a cost, and a single payment has no end", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Add a cost" }));
    const form = within(screen.getByRole("form", { name: "Add a cost" }));
    await user.type(form.getByLabelText("What"), "Domain");
    await user.type(form.getByLabelText(/^Crowns/), "260.5");
    await user.type(form.getByLabelText(/^Until/), "2027-06-30");
    await user.selectOptions(form.getByLabelText("How often"), "once");
    expect(form.queryByLabelText(/^Until/)).not.toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(api.writeAdminCosts).toHaveBeenCalledWith("POST", "/admin/costs/items", {
      name: "Domain", category: "servers", every: "once", czk: 260.5, starts: "2026-12-30", ends: null, note: "",
    });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add a cost" })).not.toBeInTheDocument());
    expect(api.fetchAdminCosts).toHaveBeenCalledTimes(2);
  });

  it("keeps what was typed when it could not be saved", async () => {
    const user = await open();
    vi.mocked(api.writeAdminCosts).mockRejectedValue(new Error("No connection"));
    await user.click(screen.getByRole("button", { name: "Change Server" }));
    const form = within(screen.getByRole("form", { name: "Change Server" }));
    await user.type(form.getByLabelText(/^Until/), "2027-06-30");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(await form.findByRole("alert")).toHaveTextContent("No connection");
    expect(form.getByLabelText(/^Until/)).toHaveValue("2027-06-30");
    expect(api.writeAdminCosts).toHaveBeenCalledWith("PUT", "/admin/costs/items/7", expect.objectContaining({ ends: "2027-06-30", note: "in Nuremberg" }));
  });

  it("changes one cost at a time, so nothing typed is lost", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Change Server" }));
    expect(screen.getByRole("button", { name: "Change Autumn ads" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Change Autumn ads" })).toBeEnabled();
  });

  it("deletes a cost only after asking", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Delete Autumn ads" }));
    expect(api.writeAdminCosts).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(api.writeAdminCosts).toHaveBeenCalledWith("DELETE", "/admin/costs/items/8");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("types in what a provider billed", async () => {
    const user = await open();
    const form = within(screen.getByRole("form", { name: "Type in a bill" }));
    await user.selectOptions(form.getByLabelText("Month"), "2026-11-01");
    await user.selectOptions(form.getByLabelText("Provider"), "openai");
    await user.type(form.getByLabelText(/^Billed so far/), "12.34");
    await user.click(form.getByRole("button", { name: "Save the bill" }));
    expect(api.writeAdminCosts).toHaveBeenCalledWith("PUT", "/admin/costs/bill", { month: "2026-11-01", provider: "openai", czk: 12.34 });
  });

  it("stands on its own before the first cost", async () => {
    await open(costStats({ months: [costMonth()], items: [], bills: [], break_even: { ...costStats().break_even, fixed_czk: 0, paying: 0, plans: costStats().break_even.plans.map((p) => ({ ...p, needed: 0, missing: 0, ai_czk: 0 })) } }));
    expect(screen.getByText("Nothing yet. The AI and the payment fees count themselves.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|undefined|-0,00/);
  });
});
