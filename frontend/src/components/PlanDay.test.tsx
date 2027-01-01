import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { PlanDay } from "./PlanDay";
import { setMobileViewport } from "../test/media";
import { navigate } from "../navigation/view";
import { addDaysISO, dayTitleLabel, todayISO } from "../utils/planDates";
import type { MealPlanResponse } from "../types";
import type { PlanSpot } from "../hooks/useOpenPlan";
import ui from "../theme/ui.module.css";

const meal = (name: string, meal_type: string) => ({ name, meal_type, ingredients: [], steps: [] });

const planFrom = (start_date: string | null): MealPlanResponse => ({
  plan_id: 1,
  start_date,
  confirmed: true,
  days: [
    { meals: [meal("Porridge", "breakfast"), meal("Curry", "hot_dinner")] },
    { meals: [meal("Toast", "breakfast"), meal("Soup", "hot_dinner")] },
    { meals: [meal("Eggs", "breakfast")] },
  ],
  shopping_list: [],
});

function renderDay(plan: MealPlanResponse, { cooked = [] as string[], menu = true, finishAction = undefined as ReactNode } = {}) {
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
      finishAction={finishAction}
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
    expect(prev).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("heading", { name: "Day 1" })).toBeInTheDocument();
    await user.click(prev);
    expect(screen.getByRole("heading", { name: "Day 1" })).toBeInTheDocument();

    await user.click(next);
    await user.click(next);
    expect(screen.getByRole("heading", { name: "Day 3" })).toBeInTheDocument();
    expect(next).toHaveAttribute("aria-disabled", "true");
    await user.click(next);
    expect(screen.getByRole("heading", { name: "Day 3" })).toBeInTheDocument();
    expect(recipe("Eggs")).toBeVisible();
    expect(recipe("Porridge")).not.toBeVisible();
  });

  it("keeps the keyboard focus on the arrow that reaches the last day", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    const next = screen.getByRole("button", { name: "Next day" });
    next.focus();
    await user.keyboard("{Enter}{Enter}");
    expect(screen.getByRole("heading", { name: "Day 3" })).toBeInTheDocument();
    // A disabled button under the focus would drop it to <body>.
    expect(next).toHaveFocus();
  });

  it("shows one meal at a time behind tabs, and a new day starts on its first meal", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null), { cooked: ["0-1"] });
    const tabs = within(screen.getByRole("group", { name: "Meals of the day" })).getAllByRole("button");
    expect(tabs.map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    // The tick is decoration; the name says it.
    expect(tabs[1]).toHaveAccessibleName("Hot dinner, Cooked");
    // The tab strip clips its corners, so the focus ring goes inside each tab.
    for (const tab of tabs) expect(tab).toHaveClass(ui.focusInside);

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

  it("shows the primary action outside the ⋯ menu, never inside it", () => {
    renderDay(planFrom(null), { finishAction: <button type="button">Finish Plan (primary)</button> });
    const primary = screen.getByRole("button", { name: "Finish Plan (primary)" });
    expect(primary.closest("details")).toBeNull();
    const menu = screen.getByLabelText("Plan actions").closest("details")!;
    expect(within(menu).queryByRole("button", { name: "Finish Plan (primary)" })).not.toBeInTheDocument();
  });

  it("renders nothing for the primary action slot when there is none", () => {
    renderDay(planFrom(null));
    expect(screen.queryByRole("button", { name: "Finish Plan (primary)" })).not.toBeInTheDocument();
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

  it("closes the menu when the keyboard leaves it, and a later Escape leaves the focus alone", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    const toggle = screen.getByLabelText("Plan actions");
    const menu = toggle.closest("details")!;
    await user.click(toggle);
    await user.tab(); // Finish Plan
    await user.tab(); // the "i" hint
    expect(menu.open).toBe(true);
    await user.tab(); // out, to the first meal tab
    expect(menu.open).toBe(false);
    const tab = document.activeElement;
    expect(tab).toHaveAttribute("aria-pressed");

    // Opened by pointer, then Escape while the focus is elsewhere.
    menu.open = true;
    await user.keyboard("{Escape}");
    expect(menu.open).toBe(false);
    expect(tab).toHaveFocus();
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

  it("shows the primary action on the day's meal list, but not once a recipe is open", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null), { finishAction: <button type="button">Finish Plan (primary)</button> });
    expect(screen.getByRole("button", { name: "Finish Plan (primary)" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Curry/ }));
    expect(window.location.pathname).toBe("/app/recipe");
    expect(screen.queryByRole("button", { name: "Finish Plan (primary)" })).not.toBeInTheDocument();
  });

  it("shows what is left of the day when the meal on screen moves to another", async () => {
    setMobileViewport(false);
    const plan = planFrom(null);
    const { rerender } = renderDay(plan);
    await userEvent.click(screen.getByRole("button", { name: "Hot dinner" }));
    expect(recipe("Curry")).toBeVisible();
    const moved = { ...plan, days: [{ meals: [plan.days[0].meals[0]] }, ...plan.days.slice(1)] };
    rerender(<PlanDay plan={moved} isFinished={false} isCooked={() => false} renderMeal={(d, m) => <p>{moved.days[d].meals[m].name} recipe</p>} />);
    expect(recipe("Porridge")).toBeVisible();
  });

  it("says eaten of leftovers, on the card and on the tab", () => {
    const plan = planFrom(null);
    plan.days[0].meals[1].leftover_of = { day_index: 0, meal_index: 0 };
    const phone = renderDay(plan, { cooked: ["0-1"] });
    expect(screen.getByRole("list")).toHaveTextContent(/✓ EatenCurry/);
    phone.unmount();
    setMobileViewport(false);
    renderDay(plan, { cooked: ["0-1"] });
    expect(screen.getByRole("button", { name: "Hot dinner, Eaten" })).toBeInTheDocument();
  });

  it("opens a meal as its own screen, and Back steps back to the day", async () => {
    const back = vi.spyOn(window.history, "back");
    const user = userEvent.setup();
    renderDay(planFrom(null));
    await user.click(screen.getByRole("button", { name: /Curry/ }));
    expect(window.location.pathname).toBe("/app/recipe");
    expect(screen.getByRole("heading", { name: "Day 1 of 3" })).toBeInTheDocument();
    expect(recipe("Curry")).toBeVisible();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Plan actions")).not.toBeInTheDocument();
    // The card went with the list; the focus moves to Back.
    expect(screen.getByRole("button", { name: "Back to the day" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Back to the day" }));
    // A step back, not a replace: a replace would leave two /app entries, and
    // the system Back on the day would then do nothing visible.
    expect(back).toHaveBeenCalledOnce();
    await waitFor(() => expect(window.location.pathname).toBe("/app"));
    expect(screen.getByRole("list")).toBeInTheDocument();
    // The keyboard comes back to the card it left from, not to <body>.
    expect(screen.getByRole("button", { name: /Curry/ })).toHaveFocus();
    back.mockRestore();
  });

  it("steps back to whichever screen opened the recipe, as the system Back would", async () => {
    // With a confirmed plan the New screen shows the day under its form.
    window.history.replaceState(null, "", "/app/new");
    const back = vi.spyOn(window.history, "back");
    const user = userEvent.setup();
    renderDay(planFrom(null));
    await user.click(screen.getByRole("button", { name: /Curry/ }));
    await user.click(screen.getByRole("button", { name: "Back to the day" }));
    expect(back).toHaveBeenCalledOnce();
    await waitFor(() => expect(window.location.pathname).toBe("/app/new"));
    back.mockRestore();
  });

  it("replaces a recipe entry the app did not push with the day", async () => {
    window.history.replaceState(null, "", "/app/recipe");
    const back = vi.spyOn(window.history, "back");
    const user = userEvent.setup();
    renderDay(planFrom(null));
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "Back to the day" }));
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/app");
    expect(window.history.length).toBe(before);
    expect(screen.getByRole("button", { name: /Porridge/ })).toHaveFocus();
    back.mockRestore();
  });

  it("switches days from the recipe screen itself, landing on the new day's first meal", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    await user.click(screen.getByRole("button", { name: /Curry/ }));
    expect(window.location.pathname).toBe("/app/recipe");

    await user.click(screen.getByRole("button", { name: "Next day" }));
    expect(screen.getByRole("heading", { name: "Day 2 of 3" })).toBeInTheDocument();
    expect(recipe("Toast")).toBeVisible();
    // Still the recipe screen, not kicked back to the list.
    expect(window.location.pathname).toBe("/app/recipe");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous day" }));
    expect(screen.getByRole("heading", { name: "Day 1 of 3" })).toBeInTheDocument();
    expect(recipe("Porridge")).toBeVisible();
  });

  it("names the day over a recipe of a plan with dates", async () => {
    const user = userEvent.setup();
    renderDay(planFrom("2026-12-07"));
    await user.click(screen.getByRole("button", { name: /Curry/ }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^\w+day, December \d$/);
  });

  it("disables the recipe screen's day switcher at either end of the plan", async () => {
    const user = userEvent.setup();
    renderDay(planFrom(null));
    await user.click(screen.getByRole("button", { name: /Porridge/ }));
    const prev = screen.getByRole("button", { name: "Previous day" });
    expect(prev).toHaveAttribute("aria-disabled", "true");
    await user.click(prev);
    expect(screen.getByRole("heading", { name: "Day 1 of 3" })).toBeInTheDocument();

    const next = screen.getByRole("button", { name: "Next day" });
    await user.click(next);
    await user.click(screen.getByRole("button", { name: "Next day" }));
    expect(next).toHaveAttribute("aria-disabled", "true");
    await user.click(next);
    expect(screen.getByRole("heading", { name: "Day 3 of 3" })).toBeInTheDocument();
  });

  it("says so when the plan left the day empty, on the list and on the recipe screen", () => {
    const plan: MealPlanResponse = { ...planFrom(null), days: [{ meals: [] }] };
    const { unmount } = renderDay(plan);
    expect(screen.getByText("Nothing is planned for this day.")).toBeVisible();
    unmount();
    window.history.replaceState(null, "", "/app/recipe");
    renderDay(plan);
    expect(screen.getByRole("button", { name: "Back to the day" })).toBeInTheDocument();
    expect(screen.getByText("Nothing is planned for this day.")).toBeVisible();
  });
});

describe("PlanDay when the plan's today moves", () => {
  const day = (plan: MealPlanResponse) => (
    <PlanDay plan={plan} isFinished={false} isCooked={() => false} renderMeal={(d, m) => <p>{plan.days[d].meals[m].name} recipe</p>} />
  );
  const resumeAt = (date: Date) => {
    vi.setSystemTime(date);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 18, 23, 50));
  });
  afterEach(() => {
    vi.useRealTimers();
    setMobileViewport(false);
  });

  it("goes on to the new day on a page left open over midnight", () => {
    render(day(planFrom("2026-12-18")));
    expect(recipe("Porridge")).toBeVisible();
    resumeAt(new Date(2026, 11, 19, 7, 30));
    expect(screen.getByText(/Day 2 of 3/)).toBeInTheDocument();
    expect(recipe("Toast")).toBeVisible();
  });

  it("follows the plan to another date", () => {
    const { rerender } = render(day(planFrom("2026-12-18")));
    rerender(day(planFrom("2026-12-16")));
    expect(screen.getByText(/Day 3 of 3/)).toBeInTheDocument();
    expect(recipe("Eggs")).toBeVisible();
  });

  it("stays on the last day once the plan is over", () => {
    render(day(planFrom("2026-12-16")));
    expect(screen.getByText(/Day 3 of 3/)).toBeInTheDocument();
    resumeAt(new Date(2026, 11, 19, 7, 30));
    expect(screen.getByText(/Day 3 of 3/)).toBeInTheDocument();
    expect(recipe("Eggs")).toBeVisible();
  });

  it("goes on from the first day, shown early, once the plan's second has come", () => {
    render(day(planFrom("2026-12-19")));
    expect(screen.getByText(/Day 1 of 3/)).toBeInTheDocument();
    resumeAt(new Date(2026, 11, 20, 7, 30));
    expect(screen.getByText(/Day 2 of 3/)).toBeInTheDocument();
  });

  it("stays on a day the user turned to", async () => {
    render(day(planFrom("2026-12-18")));
    await userEvent.click(screen.getByRole("button", { name: "Next day" }));
    await userEvent.click(screen.getByRole("button", { name: "Next day" }));
    resumeAt(new Date(2026, 11, 19, 7, 30));
    expect(screen.getByText(/Day 3 of 3/)).toBeInTheDocument();
  });

  it("leaves a recipe open on a phone where it is, and shows the new day after it", () => {
    setMobileViewport(true);
    window.history.replaceState(null, "", "/app/recipe");
    render(day(planFrom("2026-12-18")));
    expect(recipe("Porridge")).toBeVisible();
    resumeAt(new Date(2026, 11, 19, 0, 10));
    expect(recipe("Porridge")).toBeVisible();
    act(() => navigate("today", { replace: true }));
    expect(screen.getByText(/Day 2 of 3/)).toBeInTheDocument();
  });
});

describe("PlanDay landing on a calendar chip's meal", () => {
  const spotDay = (plan: MealPlanResponse, spot: PlanSpot | null) => (
    <PlanDay
      plan={plan}
      isFinished={false}
      isCooked={() => false}
      spot={spot}
      renderMeal={(d, m) => <p>{plan.days[d].meals[m].name} recipe</p>}
    />
  );

  it("opens on the chip's day and meal, not on today", () => {
    // The plan covers today (day 1), the chip names day 2's dinner.
    render(spotDay(planFrom(todayISO()), { planId: 1, day: 1, meal: 1 }));
    expect(screen.getByText(/Day 2 of 3/)).toBeInTheDocument();
    expect(recipe("Soup")).toBeVisible();
    expect(recipe("Toast")).not.toBeVisible();
  });

  it("turns an open plan to a new chip's meal without a remount", () => {
    const plan = planFrom(null);
    const { rerender } = render(spotDay(plan, null));
    expect(recipe("Porridge")).toBeVisible();
    rerender(spotDay(plan, { planId: 1, day: 2, meal: 0 }));
    expect(screen.getByText(/Day 3 of 3/)).toBeInTheDocument();
    expect(recipe("Eggs")).toBeVisible();
    // The same chip again, after the user stepped away: a new spot each click.
    rerender(spotDay(plan, { planId: 1, day: 0, meal: 1 }));
    expect(recipe("Curry")).toBeVisible();
  });

  it.each([
    ["another plan's spot", { planId: 2, day: 2, meal: 0 }],
    ["a meal this plan does not have", { planId: 1, day: 2, meal: 1 }],
    ["a day past the plan's end", { planId: 1, day: 9, meal: 0 }],
  ])("ignores %s", (_, spot) => {
    render(spotDay(planFrom(null), spot));
    expect(screen.getByText(/Day 1 of 3/)).toBeInTheDocument();
    expect(recipe("Porridge")).toBeVisible();
  });
});
