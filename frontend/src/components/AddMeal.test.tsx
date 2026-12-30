import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "../api";
import { lackingMeal } from "../constants/mealTypes";
import { useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import type { MealPlanResponse } from "../types";
import { asTaste, listFor } from "../utils/tastes";
import { AddMeal } from "./AddMeal";
import { PlanDay } from "./PlanDay";

vi.mock("../api", async (original) => ({ ...(await original<typeof import("../api")>()), authFetch: vi.fn() }));
const fetched = vi.mocked(authFetch);

const meal = (name: string, meal_type: string) => ({ name, meal_type, ingredients: [], steps: [] });
// Without a date no day of it is over.
const PLAN = {
  plan_id: 7, start_date: null, content_version: "v1", shopping_list: [], entry_ids: [[1, 2], [3]],
  days: [{ meals: [meal("Curry", "light_lunch"), meal("Soup", "hot_dinner")] }, { meals: [meal("Pasta", "hot_dinner")] }],
} as unknown as MealPlanResponse;
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function show(plan = PLAN, props: Partial<Parameters<typeof PlanDay>[0]> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <PlanDay plan={plan} isFinished={false} isCooked={() => false} renderMeal={(d, m) => <p>{plan.days[d].meals[m].name}</p>} {...props} />
    </QueryClientProvider>,
  );
}

describe("a meal added to a day", () => {
  beforeEach(() => {
    fetched.mockReset();
    useLocaleStore.setState({ locale: "en", explicit: true });
  });

  it("asks for the meal the day misses and says it is there", async () => {
    fetched.mockImplementation(async () => answer({ ...PLAN, content_version: "v2", entry_ids: [[1, 2], [9, 3]] }));
    const onAdded = vi.fn();
    show(PLAN, { onAdded });
    await userEvent.click(screen.getByRole("button", { name: "Next day" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a meal" }));
    expect(screen.getByText(/^Mealbot writes one meal for Day 2, for the same people/)).toBeInTheDocument();
    // The first day has a light lunch, this one has none.
    expect(screen.getByRole("combobox", { name: "Meal type" })).toHaveValue("light_lunch");
    await userEvent.selectOptions(screen.getByRole("combobox"), "soup");
    await userEvent.click(screen.getByRole("button", { name: "Create the meal" }));

    await waitFor(() => expect(onAdded).toHaveBeenCalledOnce());
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    const [path, init] = fetched.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect(path).toBe("/plan/7/days/1/meals");
    expect(JSON.parse(String(init?.body))).toEqual({ meal_type: "soup", content_version: "v1" });
  });

  it("tries another one in the place of a meal and says which", async () => {
    const now = { ...PLAN, content_version: "v2", days: [{ meals: [meal("Curry", "light_lunch"), meal("Omelette", "hot_dinner")] }, PLAN.days[1]], entry_ids: [[1, 9], [3]] };
    fetched.mockImplementation(async () => answer(now));
    const onAdded = vi.fn();
    const leftovers = { ...meal("Leftovers: Soup", "lunch"), leftover_of: { day_index: 0, meal_index: 1, storage: "fridge" } };
    const plan = { ...PLAN, days: [PLAN.days[0], { meals: [leftovers] }, { meals: [leftovers] }] } as MealPlanResponse;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddMeal plan={plan} planId={7} day={0} insteadOf={1} onAdded={onAdded} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/in place of "Soup"/)).toBeInTheDocument();
    // Somebody who doesn't want it tonight may forget that tomorrow counts on it.
    expect(screen.getByRole("textbox", { name: /What do you feel like/ })).toHaveAccessibleDescription(/To leave some for Day 2 and Day 3/);
    // It keeps its kind.
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create the meal" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1, now, false));
    const [path, init] = fetched.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect(path).toBe("/plan/7/days/0/meals");
    expect(JSON.parse(String(init?.body))).toEqual({ meal_type: "hot_dinner", content_version: "v1", instead_of: 1 });
  });

  it("stays open with the reason when it did not work", async () => {
    fetched.mockImplementation(async () => answer({ detail: "This day has as many meals as a day can hold." }, 409));
    show();
    await userEvent.click(screen.getByRole("button", { name: "Add a meal" }));
    await userEvent.click(screen.getByRole("button", { name: "Create the meal" }));
    expect(await screen.findByText("This day has as many meals as a day can hold.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Create the meal" })).toBeEnabled());
  });

  it("is not offered in a finished plan, while a meal is edited or cooked, or for a day that is over", () => {
    const offered = (plan = PLAN, props = {}) => {
      const { unmount } = show(plan, props);
      const there = screen.queryByRole("button", { name: "Add a meal" }) !== null;
      unmount();
      return there;
    };
    const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("sv");
    expect(offered()).toBe(true);
    expect(offered({ ...PLAN, start_date: iso(3) })).toBe(true);
    expect(offered({ ...PLAN, start_date: iso(0) })).toBe(true);
    expect(offered({ ...PLAN, start_date: iso(-9) })).toBe(false);
    expect(offered({ ...PLAN, start_date: iso(-1) }, { spot: { planId: 7, day: 0, meal: 0 } })).toBe(false);
    expect(offered(PLAN, { isFinished: true })).toBe(false);
    expect(offered(PLAN, { busy: true })).toBe(false);
  });

  it("is all Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    show();
    await userEvent.click(screen.getByRole("button", { name: "Přidat jídlo" }));
    expect(untranslatedEnglishIn(document.body).filter((s) => !/Curry|Soup/.test(s))).toEqual([]);
    expect(screen.getByRole("button", { name: "Vytvořit jídlo" })).toBeInTheDocument();
  });

  it.each([
    [{ name: "Volská oka s chřestem", meal_type: "savory_breakfast" }, "breakfasts", "Volská oka s chřestem"],
    [{ name: "Kuře s rýží, mrkví a hráškem", meal_type: "main_course" }, "lunches", "Kuře s rýží"],
    [{ name: "Zapečené brambory s uzeným masem a kysaným zelím navrch", meal_type: "hot_dinner" }, "dinners", "Zapečené brambory s uzeným masem a kysaným zelím"],
    // A snack has no list. On the list already, or no room.
    [{ name: "Ovoce", meal_type: "snack" }, null, "Ovoce"],
    [{ name: "Guláš, houskový knedlík", meal_type: "dinner" }, null, "Guláš"],
    [{ name: "Omeleta", meal_type: "lunch" }, null, "Omeleta"],
  ])("offers to remember %j in %s", (dish, field, entry) => {
    const tastes = { breakfasts: [], lunches: Array.from({ length: field ? 9 : 10 }, (_, n) => `lunch ${n}`), dinners: ["guláš"], likes: [] };
    expect(listFor(dish, tastes)).toBe(field);
    expect(asTaste(dish.name)).toBe(entry);
  });

  it.each([
    [["savory_breakfast", "main_course", "hot_dinner"], ["savory_breakfast", "hot_dinner"], "main_course"],
    [["light_lunch"], ["main_course"], "hot_dinner"],
    [["hot_dinner"], ["cold_dinner"], "lunch"],
    [["lunch", "dinner"], ["lunch", "dinner"], "snack"],
    [["dinner"], [], "dinner"],
  ])("for a day beside %j that has %j it starts at %s", (other, here, type) => {
    const days = [other, here].map((types) => ({ meals: types.map((meal_type) => ({ meal_type })) }));
    expect(lackingMeal(days, 1)).toBe(type);
  });
});
