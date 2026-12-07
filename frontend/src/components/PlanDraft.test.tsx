import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlanDraft } from "./PlanDraft";
import { setMobileViewport } from "../test/media";
import type { MealPlanResponse, PlannedMeal } from "../types";

const meal = (name: string, meal_type: string, extra: Partial<PlannedMeal> = {}): PlannedMeal => ({
  name, meal_type, ingredients: [], steps: [], ...extra,
});

// Thursday 10 December 2026. Day 2 reheats day 1's dinner.
const START = "2026-12-10";
const PLAN: MealPlanResponse = {
  plan_id: 1,
  start_date: null,
  days: [
    { meals: [meal("Porridge", "breakfast", { total_time_minutes: 15 }), meal("Curry", "hot_dinner", { total_time_minutes: 40 })] },
    { meals: [meal("Toast", "breakfast"), meal("Leftovers: Curry", "hot_dinner", { leftover_of: { day_index: 0, meal_index: 1 } })] },
  ],
  shopping_list: [],
};

function renderDraft({
  plan = PLAN,
  startDate = START as string | null,
  locked = [] as string[],
  editing = null as string | null,
} = {}) {
  const props = {
    onToggleLock: vi.fn(),
    onRegenerate: vi.fn(),
    onConfirm: vi.fn(),
  };
  render(
    <PlanDraft
      plan={plan}
      startDate={startDate}
      locked={new Set(locked)}
      regenerating={false}
      confirming={false}
      editing={editing}
      renderMeal={(d, m) => <p>{plan.days[d].meals[m].name} recipe</p>}
      dayExtra={(d) => <span>total {d}</span>}
      {...props}
    />,
  );
  return props;
}

const opener = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => window.history.replaceState(null, "", "/app/new"));
afterEach(() => window.history.replaceState(null, "", "/"));

describe("PlanDraft on a desktop", () => {
  it("lays the days out against their meal types", () => {
    renderDraft();
    expect(screen.getByText("Draft to approve · 2 days · 4 meals")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "From Dec 10" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day", "Breakfast", "Hot dinner"]);
    const [, first, second] = screen.getAllByRole("row");
    expect(within(first).getByRole("rowheader")).toHaveTextContent("ThuDec 10total 0");
    expect(within(second).getByRole("rowheader")).toHaveTextContent("FriDec 11total 1");
    // The column names the type, so a cell says only the time.
    expect(opener(/Porridge/)).toHaveTextContent(/^Porridge15 min$/);
  });

  it("shows a leftover as a link to its meal, with no lock of its own", () => {
    renderDraft();
    const leftover = opener(/Leftovers: Curry/);
    expect(leftover).toHaveTextContent("LeftoversLeftovers: CurryThu Dec 10 · Hot dinner");
    expect(within(leftover.parentElement!).queryByRole("button", { name: /^Lock/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Lock: / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Lock: Breakfast, Thu Dec 10",
      "Lock: Hot dinner, Thu Dec 10",
      "Lock: Breakfast, Fri Dec 11",
    ]);
  });

  it("numbers the columns and names each cell's type when the days differ", () => {
    renderDraft({
      plan: { ...PLAN, days: [PLAN.days[0], { meals: [meal("Stew", "hot_dinner")] }] },
    });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day", "Meal 1", "Meal 2"]);
    expect(opener(/Stew/)).toHaveTextContent(/^Hot dinnerStew$/);
    const [, , second] = screen.getAllByRole("row");
    expect(within(second).getAllByRole("cell")[1]).toBeEmptyDOMElement();
  });

  it("copes with a day that has no meals", () => {
    renderDraft({ plan: { ...PLAN, days: [{ meals: [] }] } });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day"]);
  });

  it("names an unscheduled draft by its day numbers", () => {
    renderDraft({ startDate: null });
    expect(screen.getByRole("heading", { name: "Draft plan" })).toBeInTheDocument();
    expect(screen.getAllByRole("rowheader")[0]).toHaveTextContent(/^Day 1/);
    expect(screen.getByRole("button", { name: "Lock: Breakfast, Day 1" })).toBeInTheDocument();
  });

  it("locks through its parent and counts what the regenerate keeps", async () => {
    const user = userEvent.setup();
    const props = renderDraft({ locked: ["0-1", "1-1"] });
    expect(screen.getByRole("status")).toHaveTextContent("2 meals locked. Unlocked meals will be regenerated.");
    expect(screen.getByRole("button", { name: "Lock: Hot dinner, Thu Dec 10" })).toHaveAttribute("aria-pressed", "true");
    // The leftover is kept with its meal and says so.
    expect(within(opener(/Leftovers: Curry/)).getByText("Locked with the original meal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Lock: Breakfast, Fri Dec 11" }));
    expect(props.onToggleLock).toHaveBeenCalledWith(1, 0);
    await user.click(screen.getByRole("button", { name: /regenerate unlocked/i }));
    expect(props.onRegenerate).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: /confirm plan/i }));
    expect(props.onConfirm).toHaveBeenCalledOnce();
  });

  it("offers Regenerate only once something is locked", () => {
    renderDraft();
    expect(screen.getByRole("status")).toHaveTextContent("Nothing locked yet.");
    expect(screen.queryByRole("button", { name: /regenerate unlocked/i })).not.toBeInTheDocument();
  });

  it("holds Confirm and Regenerate while a recipe is being edited", () => {
    renderDraft({ locked: ["0-0"], editing: "1-0" });
    expect(screen.getByRole("button", { name: /confirm plan/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /regenerate unlocked/i })).toBeDisabled();
    expect(screen.getByText("Save or cancel the recipe you are editing first.")).toBeInTheDocument();
    // The edited recipe stays mounted, out of sight; no other one is.
    expect(screen.getByText("Toast recipe")).not.toBeVisible();
    expect(screen.queryByText("Porridge recipe")).not.toBeInTheDocument();
  });

  it("opens a meal's recipe as its own screen, and Back returns to the meal", async () => {
    const back = vi.spyOn(window.history, "back");
    const user = userEvent.setup();
    renderDraft();
    await user.click(opener(/^Curry/));
    expect(window.location.pathname).toBe("/app/recipe");
    expect(screen.getByRole("heading", { name: "Thursday, December 10" })).toBeInTheDocument();
    expect(screen.getByText("Curry recipe")).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to the draft" }));
    expect(back).toHaveBeenCalledOnce();
    await waitFor(() => expect(window.location.pathname).toBe("/app/new"));
    expect(screen.getByRole("table")).toBeVisible();
    expect(screen.queryByText("Curry recipe")).not.toBeInTheDocument();
    expect(opener(/^Curry/)).toHaveFocus();
  });

  it("shows the first meal on a recipe entry the app did not push, and replaces it on Back", async () => {
    window.history.replaceState(null, "", "/app/recipe");
    const back = vi.spyOn(window.history, "back");
    const user = userEvent.setup();
    renderDraft();
    expect(screen.getByText("Porridge recipe")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Back to the draft" }));
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/app");
  });

  it("skips an empty first day on such an entry", () => {
    window.history.replaceState(null, "", "/app/recipe");
    renderDraft({ plan: { ...PLAN, days: [{ meals: [] }, PLAN.days[1]] } });
    expect(screen.getByText("Toast recipe")).toBeVisible();
    expect(screen.queryByText("Nothing is planned for this day.")).not.toBeInTheDocument();
  });

  it("never leaves the recipe screen blank", () => {
    window.history.replaceState(null, "", "/app/recipe");
    renderDraft({ plan: { ...PLAN, days: [{ meals: [] }] } });
    expect(screen.getByRole("button", { name: "Back to the draft" })).toBeInTheDocument();
    expect(screen.getByText("Nothing is planned for this day.")).toBeVisible();
  });
});

describe("PlanDraft on a phone", () => {
  beforeEach(() => setMobileViewport(true));

  it("opens the first day and lists the others by their meals", async () => {
    const user = userEvent.setup();
    renderDraft();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const [first, second] = screen.getAllByRole("button", { name: /^(Thursday|Friday)/ });
    expect(first).toHaveAttribute("aria-expanded", "true");
    expect(first).toHaveTextContent("Thursday, December 102 meals");
    expect(second).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveTextContent("Friday, December 11Toast, Leftovers: Curry");
    expect(screen.getByRole("button", { name: /^Breakfast\s?Toast$/, hidden: true })).not.toBeVisible();

    await user.click(second);
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(opener(/^Breakfast\s?Toast$/)).toBeVisible();
    expect(screen.getByText("total 1")).toBeVisible();
  });

  it("names the type and time on each meal, and the source of a leftover", async () => {
    const user = userEvent.setup();
    renderDraft();
    expect(opener(/Porridge/)).toHaveTextContent(/^Breakfast · 15 minPorridge$/);
    await user.click(screen.getByRole("button", { name: /^Friday/ }));
    expect(opener(/Leftovers: Curry/)).toHaveTextContent("Hot dinner · LeftoversLeftovers: CurryThu Dec 10 · Hot dinner");
  });

  it("puts the lock count above the days", () => {
    renderDraft({ locked: ["0-0"] });
    const status = screen.getByRole("status");
    const days = screen.getByRole("button", { name: /^Thursday/ });
    expect(status.compareDocumentPosition(days) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status).toHaveTextContent("1 meal locked.");
  });
});
