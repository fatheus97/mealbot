import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../api";
import { renderWithProviders } from "../../test/test-utils";
import type { WorkflowEval, WorkflowsResponse, WorkflowStep } from "../../types";
import { WorkflowsPanel } from "./WorkflowsPanel";

vi.mock("../../api", () => ({
  authFetch: vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })),
  fetchAdminWorkflows: vi.fn(),
}));

const text = (el: Element | null) => el?.textContent?.replace(/\u00a0/g, " ");
const step = (id: string, more: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, name: `Step ${id}`, what: "", by: "rule", state: "live", path: null, function: null, back: null, live: [], measured: [], ...more,
});
const result = (what: string, more: Partial<WorkflowEval> = {}): WorkflowEval => ({
  day: "2026-12-28", what, before: "3 of 9", after: "9 of 9", how: "9 made-up kitchens", pr: 1060, ...more,
});

const DATA: WorkflowsResponse = {
  since: "2026-12-01",
  flows: [
    {
      id: "plan", group: "Cooking", name: "A plan for the week", why: "From the form to the list.",
      stages: [
        [step("asked", { by: "person" })],
        [
          step("menu", {
            by: "ai", path: "backend/app/services/week_outline.py", function: "draft_week", back: "A dish that is refused comes back",
            live: [
              { label: "Asked", value: 12, of: null, unit: "count", ever: false },
              { label: "Cost", value: 2.5, of: null, unit: "czk", ever: false },
              { label: "Until the answer", value: 12.46, of: null, unit: "seconds", ever: false },
              { label: "Meals with every figure", value: 3, of: 4, unit: "count", ever: true },
              { label: "Plans confirmed", value: 0, of: 0, unit: "count", ever: false },
            ],
            measured: [result("Favourites"), result("Cuisines", { before: null, pr: null }), result("Goulash")],
          }),
          step("home", { state: "ready" }),
        ],
      ],
    },
    { id: "night", group: "Running it", name: "At night", why: "Tidying.", stages: [[step("clean", { by: "job", state: "planned" })]] },
  ],
};

beforeEach(() => void vi.mocked(api.fetchAdminWorkflows).mockReset().mockResolvedValue(DATA));

describe("WorkflowsPanel", () => {
  it("says how much of each workflow runs, and what does not", async () => {
    renderWithProviders(<WorkflowsPanel />);
    const plan = await screen.findByRole("button", { name: /A plan for the week/ });
    expect(plan).toHaveTextContent("2 of 3 steps live · measured 3 times");
    expect(screen.getByRole("button", { name: /At night/ })).toHaveTextContent("0 of 1 steps live");
    expect(screen.getByText("of 4 in 2 workflows")).toBeInTheDocument();
    const waiting = within(screen.getByRole("heading", { name: "Not live yet" }).closest("section")!).getAllByRole("listitem");
    expect(waiting.map(text)).toEqual(["Step homeBuilt, not in use yet · A plan for the week", "Step cleanNot built · At night"]);
  });

  it("draws one workflow step by step, with its numbers and results", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WorkflowsPanel />);
    await user.click(await screen.findByRole("button", { name: /A plan for the week/ }));
    expect(screen.getByRole("heading", { name: "A plan for the week" })).toHaveFocus();
    const card = screen.getByRole("heading", { name: "Step menu" }).parentElement!;
    expect(text(card)).toContain("↩ A dish that is refused comes back.");
    expect(within(card).getAllByRole("listitem").slice(0, 5).map(text)).toEqual([
      "Asked12", "Cost2,50 Kč", "Until the answer12.5 s", "Meals with every figure (as of today)3 of 4 · 75 %", "Plans confirmednone yet",
    ]);
    expect(within(card).getByText("Last 30 days")).toBeInTheDocument();
    expect(text(card)).toContain("Favourites3 of 9 → 9 of 99 made-up kitchens · 28 Dec 2026 · #1060");
    // Without a "before" there is no arrow, and without a pull request no link.
    expect(text(card)).toContain("Cuisines9 of 99 made-up kitchens · 28 Dec 2026");
    expect(within(card).getByText("1 more")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "week_outline.py · draft_week" })).toHaveAttribute(
      "href", "https://github.com/fatheus97/mealbot/blob/main/backend/app/services/week_outline.py",
    );
    expect(text(screen.getByRole("heading", { name: "Step home" }).parentElement)).toContain("Our rule · Built, not in use yet");

    await user.click(screen.getByRole("button", { name: /All workflows/ }));
    expect(screen.getByRole("button", { name: /A plan for the week/ })).toHaveFocus();
  });

  it("opens the workflow of a step that is not live, and keeps it open over other days", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WorkflowsPanel />);
    await user.click(await screen.findByRole("button", { name: "Step clean" }));
    await user.click(screen.getByRole("button", { name: "90 days" }));
    expect(vi.mocked(api.fetchAdminWorkflows).mock.calls).toEqual([[30], [90]]);
    expect(await screen.findByRole("heading", { name: "At night" })).toBeInTheDocument();
  });

  it("keeps the choice of days when one of them cannot be loaded", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WorkflowsPanel />);
    await screen.findByRole("button", { name: /At night/ });
    vi.mocked(api.fetchAdminWorkflows).mockRejectedValueOnce(new Error("Admin workflows failed: 500"));
    await user.click(screen.getByRole("button", { name: "90 days" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /At night/ })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "30 days" }));
    expect(await screen.findByRole("button", { name: /At night/ })).toBeInTheDocument();
  });
});
