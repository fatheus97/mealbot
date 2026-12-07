import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlanDay } from "./PlanDay";
import { setMobileViewport } from "../test/media";
import { addDaysISO, dayTitleLabel, todayISO } from "../utils/planDates";
import type { MealPlanResponse } from "../types";
import ui from "../theme/ui.module.css";

const meal = (name: string, meal_type: string) => ({ name, meal_type, ingredients: [], steps: [] });

const planFrom = (start_date: string | null): MealPlanResponse => ({
  plan_id: 1,
  start_date,
  days: [
    { meals: [meal("Porridge", "breakfast"), meal("Curry", "hot_dinner")] },
    { meals: [meal("Toast", "breakfast"), meal("Soup", "hot_dinner")] },
    { meals: [meal("Eggs", "breakfast")] },
  ],
  shopping_list: [],
});

function renderDay(plan: MealPlanResponse, { cooked = [] as string[], menu = true } = {}) {
  return render(
    <PlanDay
      plan={plan}
      isFinished={false}
      isCooked={(d, m) => cooked.includes(`${d}-${m}`)}
      renderMeal={(d, m) => <p>{plan.days[d].meals[m].name} recipe</p>}
      menu={
        menu ? (
          <>
            <button type="button" className={ui.menuItem}>Finish Plan</button>
            <button type="button" aria-label="About finishing">i</button>
          </>
        ) : undefined
      }
    />,
  );
}

const recipe = (name: string) => screen.getByText(`${name} recipe`);

beforeEach(() => window.history.replaceState(null, "", "/app"));
afterEach(() => window.history.replaceState(null, "", "/"));

describe("PlanDay on a desktop", () => {
  it("opens on the calendar's today when the plan covers it", () => {
    const start = addDaysISO(todayISO(), -1);
    renderDay(planFrom(start));
    expect(screen.getByRole("heading", { name: dayTitleLabel(start, 1, "en")! })).toBeInTheDocument();
    expect(screen.getByText(/Day 2 of 3/)).toBeInTheDocument();
    expect(recipe("Toast")).toBeVisible();
  });

  it.each([
    ["an unscheduled plan", null],
    ["a plan that starts later", "2999-01-01"],
  ])("opens %s on its first day", (_, start) => {
    renderDay(planFrom(start));
    expect(screen.getByText(/Day 1 of 3/)).toBeInTheDocument();
    expect(recipe("Porridge")).toBeVisible();
  });

  it("steps through the days and stops at either end", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    const prev = screen.getByRole("button", { name: "Previous day" });
    const next = screen.getByRole("button", { name: "Next day" });
    expect(prev).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Day 1" })).toBeInTheDocument();

    await user.click(next);
    await user.click(next);
    expect(screen.getByRole("heading", { name: "Day 3" })).toBeInTheDocument();
    expect(next).toBeDisabled();
    expect(recipe("Eggs")).toBeVisible();
    expect(recipe("Porridge")).not.toBeVisible();
  });

  it("shows one meal at a time behind tabs, and a new day starts on its first meal", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null), { cooked: ["0-1"] });
    const tabs = within(screen.getByRole("group", { name: "Meals of the day" })).getAllByRole("button");
    expect(tabs.map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    // The tick is decoration; the name says it.
    expect(tabs[1]).toHaveAccessibleName("Hot dinner, Cooked");

    await user.click(tabs[1]);
    expect(recipe("Curry")).toBeVisible();
    expect(recipe("Porridge")).not.toBeVisible();

    await user.click(screen.getByRole("button", { name: "Next day" }));
    expect(recipe("Toast")).toBeVisible();
    expect(recipe("Soup")).not.toBeVisible();
  });

  it("keeps every meal mounted, so a hidden one keeps its timers and its editor", () => {
    renderDay(planFrom(null));
    for (const name of ["Porridge", "Curry", "Toast", "Soup", "Eggs"]) {
      expect(recipe(name)).toBeInTheDocument();
    }
  });

  it("shows no tabs for a day with one meal", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    await user.click(screen.getByRole("button", { name: "Next day" }));
    await user.click(screen.getByRole("button", { name: "Next day" }));
    expect(screen.queryByRole("group", { name: "Meals of the day" })).not.toBeInTheDocument();
  });

  it("keeps the plan's actions in the ⋯ menu", () => {
    renderDay(planFrom(null));
    const menu = screen.getByLabelText("Plan actions").closest("details")!;
    expect(within(menu).getByRole("button", { name: "Finish Plan" })).toBeInTheDocument();
  });

  it("closes the menu like a menu: Escape, a click elsewhere, or an action", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    const toggle = screen.getByLabelText("Plan actions");
    const menu = toggle.closest("details")!;

    await user.click(toggle);
    expect(menu.open).toBe(true);
    await user.keyboard("{Escape}");
    expect(menu.open).toBe(false);
    expect(toggle).toHaveFocus();

    await user.click(toggle);
    // The "i" hint explains an action; reading it must not close the menu.
    await user.click(screen.getByRole("button", { name: "About finishing" }));
    expect(menu.open).toBe(true);
    await user.click(screen.getByRole("heading", { name: "Day 1" }));
    expect(menu.open).toBe(false);

    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Finish Plan" }));
    expect(menu.open).toBe(false);
  });
});

describe("PlanDay on a phone", () => {
  beforeEach(() => setMobileViewport(true));

  it("lists the day's meals and shows no recipe", () => {
    renderDay(planFrom(null), { cooked: ["0-0"] });
    const cards = within(screen.getByRole("list")).getAllByRole("button");
    expect(cards.map((card) => card.textContent)).toEqual(["Breakfast✓ CookedPorridge", "Hot dinnerCurry"]);
    expect(recipe("Porridge")).not.toBeVisible();
  });

  it("opens a meal as its own screen, and Back returns to the day", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    await user.click(screen.getByRole("button", { name: /Curry/ }));
    expect(window.location.pathname).toBe("/app/recipe");
    expect(recipe("Curry")).toBeVisible();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Plan actions")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to the day" }));
    await waitFor(() => expect(window.location.pathname).toBe("/app"));
    expect(screen.getByRole("list")).toBeInTheDocument();
  });

  it("replaces a deep-linked recipe with the day instead of leaving the app", async () => {
    window.history.replaceState(null, "", "/app/recipe");
    const user = userEvent.setup();
    renderDay(planFrom(null));
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "Back to the day" }));
    expect(window.location.pathname).toBe("/app");
    expect(window.history.length).toBe(before);
  });
});
