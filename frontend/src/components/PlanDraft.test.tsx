import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { PlanDraft } from "./PlanDraft";
import { setMobileViewport } from "../test/media";
import type { MealPlanResponse, PlannedMeal } from "../types";
import type { PlanSpot } from "../hooks/useOpenPlan";
import type { DishAgainState } from "../hooks/useServerState";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import styles from "./PlanDraft.module.css";
import ui from "../theme/ui.module.css";

const meal = (name: string, meal_type: string, extra: Partial<PlannedMeal> = {}): PlannedMeal => ({
  name, meal_type, ingredients: [], steps: [], ...extra,
});

// Thursday 10 December 2026. Day 2 reheats day 1's dinner.
const START = "2026-12-10";
const PLAN: MealPlanResponse = {
  plan_id: 1,
  start_date: null,
  confirmed: false,
  days: [
    { meals: [meal("Porridge", "breakfast", { total_time_minutes: 15 }), meal("Curry", "hot_dinner", { total_time_minutes: 40 })] },
    { meals: [meal("Toast", "breakfast"), meal("Leftovers: Curry", "hot_dinner", { leftover_of: { day_index: 0, meal_index: 1 } })] },
  ],
  shopping_list: [],
};

const tapped = (again: Record<string, Partial<DishAgainState>>) => new Map(Object.entries(again).map(([at, tap]) => {
  const [day, meal] = at.split("-").map(Number);
  return [at, { planId: 1, day, meal, dish: "", status: "pending", error: null, submittedAt: 1, ...tap } as DishAgainState];
}));

function renderDraft({
  plan = PLAN,
  startDate = START as string | null,
  again = {} as Record<string, Partial<DishAgainState>>,
  editing = null as string | null,
  confirming = false,
  dayExtra = ((d: number) => <span>total {d}</span>) as (d: number) => ReactNode,
  onShopping = undefined as (() => void) | undefined,
} = {}) {
  const props = {
    onAgain: vi.fn(),
    onConfirm: vi.fn(),
  };
  render(
    <PlanDraft
      plan={plan}
      startDate={startDate}
      again={tapped(again)}
      confirming={confirming}
      editing={editing}
      renderMeal={(d, m) => <p>{plan.days[d].meals[m].name} recipe</p>}
      dayExtra={dayExtra}
      onShopping={onShopping}
      {...props}
    />,
  );
  return props;
}

// A meal's own button: the arrow beside it names the meal too, and so does
// the note that opens a meal being edited.
const opener = (name: RegExp) =>
  screen.getByRole("button", { name: (n) => !/^(Another meal|Open )/.test(n) && name.test(n) });
const rowOf = (el: HTMLElement) => el.closest<HTMLElement>('[role="row"]')!;

beforeEach(() => window.history.replaceState(null, "", "/app/new"));
afterEach(() => window.history.replaceState(null, "", "/"));

describe("a meal made only from home", () => {
  const plan: MealPlanResponse = { ...PLAN, days: [{ meals: [
    meal("Toast", "breakfast", { total_time_minutes: 10, from_home: true }), meal("Curry", "hot_dinner", { from_home: true }),
    meal("Soup", "soup", { from_home: false }), meal("Stew", "lunch", { from_home: false, home_asked: true }),
  ] }] };

  it.each([false, true])("says so beside its time (phone: %s)", (phone) => {
    setMobileViewport(phone);
    renderDraft({ plan });
    expect(opener(/Toast/)).toHaveTextContent(/From what you have · 10 min/);
    expect(opener(/Curry/)).toHaveTextContent(/From what you have/);
    expect(opener(/Soup/)).not.toHaveTextContent(/have|shopping/);
    // Asked for from home, and the food was not enough for it.
    expect(opener(/Stew/)).toHaveTextContent(/Needs shopping/);
  });
});

it.each([false, true])("says which dish comes from the cookbook (phone: %s)", (phone) => {
  setMobileViewport(phone);
  renderDraft({ plan: { ...PLAN, days: [{ meals: [
    meal("Goulash", "dinner", { total_time_minutes: 90, from_cookbook: true }), meal("Soup", "soup", { from_cookbook: false }),
  ] }] } });
  expect(opener(/Goulash/)).toHaveTextContent(/From your cookbook · 1 h 30 min/);
  expect(opener(/Soup/)).not.toHaveTextContent(/cookbook/);
});

describe("PlanDraft on a desktop", () => {
  it('says which diets and allergies it was made for, or that none are set', () => {
    renderDraft({ plan: { ...PLAN, diet_types: ['vegetarian'], allergens: ['milk'], traces: ['milk'] } });
    expect(screen.getByText('Diets and allergies: Vegetarian, Milk / dairy, traces too')).toBeInTheDocument();
    cleanup();
    renderDraft({ plan: { ...PLAN, diet_types: [], allergens: [] } });
    expect(screen.getByText('No diets or allergies are set.')).toBeInTheDocument();
    cleanup();
    // A plan that lost them must not say that there were none.
    renderDraft({ plan: { ...PLAN, diet_types: null, allergens: null } });
    expect(screen.queryByText(/allergies/)).not.toBeInTheDocument();
  });

  it("lays the days out against their meal types", () => {
    renderDraft();
    expect(screen.getByText("Draft to approve · 2 days · 4 meals")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "From Dec 10" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day", "Breakfast", "Hot dinner"]);
    const [first, second] = screen.getAllByRole("rowheader");
    expect(first).toHaveTextContent(/^ThuDec 10$/);
    expect(second).toHaveTextContent(/^FriDec 11$/);
    // The day's total runs in a row of its own under the day's meals.
    const total = screen.getByText("total 0");
    expect(rowOf(total)).not.toBe(rowOf(first));
    expect(rowOf(first).nextElementSibling).toBe(rowOf(total));
    expect(total.closest('[role="cell"]')).toHaveAttribute("aria-colspan", "3");
    // The column names the type, so a cell says only the time.
    expect(opener(/Porridge/)).toHaveTextContent(/^Porridge15 min$/);
  });

  it("shows a leftover as a link to its meal, with no arrow of its own", () => {
    renderDraft();
    const leftover = opener(/Leftovers: Curry/);
    expect(leftover).toHaveTextContent("LeftoversLeftovers: CurryThu Dec 10 · Hot dinner");
    expect(within(leftover.parentElement!).queryByRole("button", { name: /^Another/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Another meal instead of: / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Another meal instead of: Porridge (Breakfast, Thu Dec 10)",
      "Another meal instead of: Curry (Hot dinner, Thu Dec 10)",
      "Another meal instead of: Toast (Breakfast, Fri Dec 11)",
    ]);
  });

  it("numbers the columns and names each cell's type when the days differ", () => {
    renderDraft({
      plan: { ...PLAN, days: [PLAN.days[0], { meals: [meal("Stew", "hot_dinner")] }] },
    });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day", "Meal 1", "Meal 2"]);
    expect(opener(/Stew/)).toHaveTextContent(/^Hot dinnerStew$/);
    const second = rowOf(screen.getAllByRole("rowheader")[1]);
    expect(within(second).getAllByRole("cell")[1]).toBeEmptyDOMElement();
  });

  it("adds no row for a day with no total", () => {
    renderDraft({ dayExtra: (d) => (d === 0 ? <span>total 0</span> : null) });
    // The header, day 1 and its total, day 2.
    expect(screen.getAllByRole("row")).toHaveLength(4);
  });

  it("widens the grid with its columns, and scrolls past the page instead of squeezing them", () => {
    renderDraft();
    expect(screen.getByRole("table")).toHaveStyle({ minWidth: "640px" });
    const types = ["breakfast", "lunch", "hot_dinner", "cold_dinner"];
    renderDraft({ plan: { ...PLAN, days: [{ meals: types.map((t) => meal(t, t)) }] } });
    // 72px for the day, 186px a meal.
    expect(screen.getAllByRole("table")[1]).toHaveStyle({ minWidth: "816px" });
  });

  it("copes with a day that has no meals", () => {
    renderDraft({ plan: { ...PLAN, days: [{ meals: [] }] } });
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day"]);
  });

  it("opens its shopping list from a button beside the heading, where it is given one", async () => {
    const onShopping = vi.fn();
    renderDraft({ onShopping });
    const button = screen.getByRole("button", { name: "Shopping" });
    expect(button).toHaveClass(ui.secondary, styles.shopping);
    // Beside the heading, in the header row (board P-Result-Draft).
    expect(button.closest("header")).toContainElement(screen.getByRole("heading", { name: "From Dec 10" }));
    await userEvent.click(button);
    expect(onShopping).toHaveBeenCalledTimes(1);
    const css = readFileSync(resolve(process.cwd(), "src/components/PlanDraft.module.css"), "utf8");
    const rule = css.slice(css.indexOf(".shopping {"), css.indexOf("}", css.indexOf(".shopping {")));
    expect(rule).toMatch(/min-height: 44px;/);
  });

  it("has no shopping button where the panel shows the list beside it", () => {
    renderDraft();
    expect(screen.queryByRole("button", { name: "Shopping" })).not.toBeInTheDocument();
  });

  it("names an unscheduled draft by its day numbers", () => {
    renderDraft({ startDate: null });
    expect(screen.getByRole("heading", { name: "Draft plan" })).toBeInTheDocument();
    expect(screen.getAllByRole("rowheader")[0]).toHaveTextContent(/^Day 1/);
    expect(screen.getByRole("button", { name: "Another meal instead of: Porridge (Breakfast, Day 1)" })).toBeInTheDocument();
  });

  const arrow = (dish: RegExp) => screen.getByRole("button", { name: new RegExp(`^Another meal instead of: ${dish.source}`) });

  it("has an arrow that asks for another dish, and says what it does", async () => {
    const user = userEvent.setup();
    const props = renderDraft();
    expect(screen.getByRole("status")).toHaveTextContent("Don't like a meal? Tap the arrow beside it and get another one.");
    await user.click(arrow(/Toast/));
    expect(props.onAgain).toHaveBeenCalledExactlyOnceWith(1, 0);
    await user.click(screen.getByRole("button", { name: /confirm plan/i }));
    expect(props.onConfirm).toHaveBeenCalledOnce();
  });

  it("shows which dishes are being made while the others can be tapped", async () => {
    const user = userEvent.setup();
    const props = renderDraft({ again: { "0-1": {} } });
    expect(screen.getByRole("status")).toHaveTextContent("Making another meal…");
    expect(opener(/^Curry/)).toHaveTextContent("CurryMaking another meal…");
    // Its leftovers will be of the new dish.
    for (const name of ["Curry", "Leftovers: Curry"]) expect(screen.getByText(name)).toHaveClass(styles.goes);
    expect(screen.getByText("Porridge")).not.toHaveClass(styles.goes);
    // Once is enough, and the focus stays on it.
    await user.click(arrow(/Curry/));
    expect(arrow(/Curry/)).toHaveFocus();
    expect(arrow(/Curry/)).toHaveAttribute("aria-disabled", "true");
    await user.click(arrow(/Porridge/));
    expect(props.onAgain).toHaveBeenCalledExactlyOnceWith(0, 0);
    // Confirming would make the household's plan of the dish they turned down.
    expect(within(screen.getByRole("table").parentElement!.parentElement!).getByRole("button", { name: "Making another meal…" })).toBeDisabled();
  });

  it("names the dish that came, and says beside a dish why none did", () => {
    renderDraft({ again: {
      "1-0": { status: "error", error: new Error("No luck.") }, "0-0": { status: "success", dish: "Pancakes" },
    } });
    expect(screen.getByRole("status")).toHaveTextContent('"Porridge" replaces "Pancakes".');
    expect(screen.getByText("Porridge")).toHaveClass(styles.lands);
    expect(within(opener(/Toast/).parentElement!).getByRole("alert")).toHaveTextContent("No luck.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /confirm plan/i })).toBeEnabled();
    // Once is enough: the list hides under each recipe, and would light up on every return.
    // The prefixed name is what React listens for where there is no AnimationEvent, as in jsdom.
    for (const end of ["animationend", "webkitAnimationEnd"]) fireEvent(screen.getByText("Porridge"), new Event(end, { bubbles: true }));
    expect(screen.getByText("Porridge")).not.toHaveClass(styles.lands);
  });

  it("says it on the recipe's own screen too", async () => {
    renderDraft({ again: { "0-0": { status: "success", dish: "Pancakes" } } });
    await userEvent.setup().click(opener(/Porridge/));
    expect(screen.getByRole("status")).toHaveTextContent('"Porridge" replaces "Pancakes".');
  });


  it("holds Confirm and the arrow of a recipe that is being edited, and leads back to it", async () => {
    const user = userEvent.setup();
    renderDraft({ editing: "1-0" });
    expect(screen.getByRole("button", { name: /confirm plan/i })).toBeDisabled();
    expect(arrow(/Toast/)).toHaveAttribute("aria-disabled", "true");
    expect(arrow(/Porridge/)).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByText(/Save or cancel the recipe you are editing first\./)).toBeInTheDocument();
    // The edited recipe stays mounted, out of sight; no other one is.
    expect(screen.getByText("Toast recipe")).not.toBeVisible();
    expect(screen.queryByText("Porridge recipe")).not.toBeInTheDocument();
    // Its meal says so, and the note opens it.
    expect(within(opener(/Toast/)).getByText("Editing")).toBeInTheDocument();
    expect(within(opener(/Porridge/)).queryByText("Editing")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Toast" }));
    expect(window.location.pathname).toBe("/app/recipe");
    expect(screen.getByText("Toast recipe")).toBeVisible();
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
    // The meal's button went with the grid; the focus moves to Back.
    expect(screen.getByRole("button", { name: "Back to the draft" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Back to the draft" }));
    expect(back).toHaveBeenCalledOnce();
    await waitFor(() => expect(window.location.pathname).toBe("/app/new"));
    expect(screen.getByRole("table")).toBeVisible();
    expect(screen.queryByText("Curry recipe")).not.toBeInTheDocument();
    expect(opener(/^Curry/)).toHaveFocus();
  });

  it("opens no recipe while the plan is being confirmed", async () => {
    // Confirm swaps the draft for Today, where the same key is another meal.
    const user = userEvent.setup();
    renderDraft({ confirming: true });
    await user.click(opener(/^Curry/));
    expect(window.location.pathname).toBe("/app/new");
    expect(screen.queryByText("Curry recipe")).not.toBeInTheDocument();
  });

  it("leaves the focus where the user put it when they leave the recipe some other way", async () => {
    const user = userEvent.setup();
    renderDraft();
    await user.click(opener(/^Curry/));
    // A sidebar link, say: the focus is on it as the recipe goes.
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      elsewhere.focus();
      act(() => window.history.back());
      await waitFor(() => expect(window.location.pathname).toBe("/app/new"));
      expect(elsewhere).toHaveFocus();
    } finally {
      elsewhere.remove();
    }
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

  it("unfolds the day a calendar chip opened, now or on a later chip", () => {
    const draft = (spot: PlanSpot | null) => (
      <PlanDraft
        plan={PLAN}
        startDate={START}
        again={new Map()}
        onAgain={vi.fn()}
        onConfirm={vi.fn()}
        confirming={false}
        editing={null}
        spot={spot}
        renderMeal={(d, m) => <p>{PLAN.days[d].meals[m].name} recipe</p>}
      />
    );
    const day = (name: RegExp) => screen.getByRole("button", { name });
    const { rerender } = render(draft({ planId: 1, day: 1, meal: 0 }));
    expect(day(/^Friday/)).toHaveAttribute("aria-expanded", "true");
    expect(day(/^Thursday/)).toHaveAttribute("aria-expanded", "false");
    // Another plan's spot unfolds nothing; this draft's next one adds its day.
    rerender(draft({ planId: 2, day: 0, meal: 0 }));
    expect(day(/^Thursday/)).toHaveAttribute("aria-expanded", "false");
    rerender(draft({ planId: 1, day: 0, meal: 0 }));
    expect(day(/^Thursday/)).toHaveAttribute("aria-expanded", "true");
    expect(day(/^Friday/)).toHaveAttribute("aria-expanded", "true");
  });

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

  it("says above the days what the arrows do", () => {
    renderDraft({ again: { "0-0": {} } });
    const status = screen.getByRole("status");
    const days = screen.getByRole("button", { name: /^Thursday/ });
    expect(status.compareDocumentPosition(days) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(opener(/Porridge/)).toHaveTextContent(/^Breakfast · Making another meal…Porridge$/);
  });
});
