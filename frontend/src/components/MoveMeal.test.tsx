import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "../api";
import { useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { addDaysISO, todayISO } from "../utils/planDates";
import type { MealPlanResponse, MoveMealPreview, Rest } from "../types";
import { MoveMeal } from "./MoveMeal";

vi.mock("../api", async (original) => ({ ...(await original<typeof import("../api")>()), authFetch: vi.fn() }));
const fetched = vi.mocked(authFetch);

const PLAN = { plan_id: 7, start_date: "2026-12-27", days: [{ meals: [] }, { meals: [] }, { meals: [] }], shopping_list: [] } as unknown as MealPlanResponse;
const PREVIEW: MoveMealPreview = {
  moves: [
    { name: "Chicken", meal_type: "hot_dinner", is_leftover: false, from_day: 2, to_day: 3 },
    { name: "Leftovers: Chicken", meal_type: "main_course", is_leftover: true, from_day: 3, to_day: 4 },
    { name: "Soup", meal_type: "hot_dinner", is_leftover: false, from_day: 3, to_day: 4 },
  ],
  past_date: ["chicken breast"], expired: [], taken_day: null, content_version: "v1",
};
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function show(plan = PLAN) {
  const onMoved = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MoveMeal plan={plan} planId={7} mealEntryId={5} name="Chicken" onMoved={onMoved} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onMoved, onClose };
}

// What is left at home, asked for by the same dialog.
let rests: Rest[] = [];
vi.mock("../hooks/useServerState", async (original) => ({
  ...(await original<typeof import("../hooks/useServerState")>()), useRests: () => ({ data: rests }),
}));
vi.mock("../contexts/AuthContext", () => ({ useAuth: () => ({ userId: 1 }) }));

describe("MoveMeal", () => {
  beforeEach(() => {
    fetched.mockReset();
    rests = [];
    useLocaleStore.setState({ locale: "en", explicit: true });
  });

  describe("something else is left", () => {
    // The plan's second day is today: the meal on it is the one to eat instead of.
    const DUE = { ...PLAN, start_date: addDaysISO(todayISO(), -1) } as MealPlanResponse;
    const serve = (eaten: Response | null = null) => fetched.mockImplementation(async (_path, init) =>
      init?.method === "PUT" ? eaten ?? answer([]) : answer(init?.method === "POST" ? PLAN : PREVIEW));
    const told = () => fetched.mock.calls.filter(([, i]) => i?.method === "PUT")
      .map(([path, i]) => [path, JSON.parse(String(i!.body))]);
    beforeEach(() => {
      rests = [
        { meal_entry_id: 1, name: "Goulash", portions: 1, until: todayISO() },
        { meal_entry_id: 2, name: "Risotto", portions: 4, until: null },
        { meal_entry_id: 3, name: "Old Stew", portions: 1, until: addDaysISO(todayISO(), -1) },
      ];
    });

    it("takes off the list only the portions they eat, and leaves the rest where it is", async () => {
      serve();
      const { onMoved } = show(DUE);
      await userEvent.click(await screen.findByRole("button", { name: "Risotto: One portion more" }));
      await userEvent.click(screen.getByRole("button", { name: "Risotto: One portion more" }));
      expect(screen.getByRole("spinbutton", { name: "Goulash · 1 portion" })).toHaveValue(0);
      expect(screen.queryByText(/Old Stew/)).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Move" }));
      await waitFor(() => expect(onMoved).toHaveBeenCalledWith(expect.any(String), true));
      expect(told()).toEqual([["/plan/rests/2", { portions: 2, frozen: true }]]);
    });

    it("says it when the meal moved but the portions were not saved", async () => {
      serve(answer({}, 500));
      const { onMoved } = show(DUE);
      await userEvent.click(await screen.findByRole("button", { name: "Goulash: One portion more" }));
      await userEvent.click(screen.getByRole("button", { name: "Move" }));
      await waitFor(() => expect(onMoved).toHaveBeenCalledWith(expect.any(String), false));
    });

    it("does not ask about a later day's meal", async () => {
      serve();
      show({ ...PLAN, start_date: todayISO() } as MealPlanResponse);
      expect(await screen.findByText(/^Chicken moves to/)).toBeInTheDocument();
      expect(screen.queryByText(/Goulash/)).not.toBeInTheDocument();
    });
  });

  it("says what moves where, then moves what it showed", async () => {
    const moved = { ...PLAN, content_version: "v2" };
    fetched.mockImplementation(async (_path, init) => answer(init?.method === "POST" ? moved : PREVIEW));
    const { onMoved } = show();
    expect(await screen.findByText(/^Chicken moves to Tuesday, December 29\./)).toBeInTheDocument();
    // The two meals of one day stand under it once.
    const [day] = screen.getAllByRole("listitem");
    expect(day).toHaveTextContent("Wednesday, December 30Leftovers: ChickenSoup");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Your plan then ends on Wednesday, December 30.")).toBeInTheDocument();
    expect(screen.getByText(/this is past its date: chicken breast\./)).toBeInTheDocument();
    // The leftovers were Tuesday's lunch, and only a dinner comes in their place.
    expect(screen.getByText('The plan will then be missing a main course (Tuesday, December 29). Fill it with "Add a meal".')).toBeInTheDocument();
    expect(fetched).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith("Tuesday, December 29", true));
    const [path, init] = fetched.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect(path).toBe("/plan/7/meals/5/later");
    expect(JSON.parse(String(init?.body))).toEqual({ content_version: "v1" });
  });

  it("says no more than needed when only this meal moves, and counts days without dates", async () => {
    fetched.mockResolvedValue(answer({ ...PREVIEW, moves: PREVIEW.moves.slice(0, 1), past_date: [] }));
    show({ ...PLAN, start_date: null });
    expect(await screen.findByText(/^Chicken moves to Day 3\./)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText(/Your plan then ends|past its date/)).not.toBeInTheDocument();
  });

  it("says when food is past its date already and when another plan has the day", async () => {
    fetched.mockResolvedValue(answer({ ...PREVIEW, past_date: [], expired: ["chicken breast"], taken_day: 4 }));
    show();
    expect(await screen.findByText(/^Past its date already: chicken breast\./)).toBeInTheDocument();
    expect(screen.getByText("You have another plan for Wednesday, December 30. The calendar shows both.")).toBeInTheDocument();
    expect(screen.queryByText(/Freeze/)).not.toBeInTheDocument();
  });

  it("asks again what it would do when the plan changed meanwhile", async () => {
    let version = "v1";
    fetched.mockImplementation(async (_path, init) => {
      if (init?.method !== "POST") return answer({ ...PREVIEW, content_version: version });
      if (JSON.parse(String(init.body)).content_version === "v2") return answer({ ...PLAN, content_version: "v3" });
      version = "v2";
      return answer({ detail: "The plan has changed." }, 409);
    });
    const { onMoved } = show();
    await screen.findByText(/^Chicken moves to/);
    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(await screen.findByText("The plan has changed.")).toBeInTheDocument();
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(3));
    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
  });

  it("shows why it cannot, and moves nothing", async () => {
    fetched.mockResolvedValue(answer({ detail: "This meal can't be moved." }, 409));
    const { onMoved } = show();
    expect(await screen.findByText("This meal can't be moved.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(onMoved).not.toHaveBeenCalled();
  });

  it("is all in Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    fetched.mockResolvedValue(answer({ ...PREVIEW, moves: PREVIEW.moves.map((m) => ({ ...m, name: "Polévka" })), past_date: ["kuře"] }));
    show();
    // No sentence ends in a Czech date, which has a full stop of its own.
    expect(await screen.findByText(/^Jídlo „Chicken“ se posune na úterý 29\. prosince\. Co na něj máte doma/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("..");
    expect(untranslatedEnglishIn(document.body).filter((s) => !s.includes("Chicken"))).toEqual([]);
  });
});
