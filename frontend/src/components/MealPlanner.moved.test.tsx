import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { authFetch, fetchPlanNutrition, fetchUserProfile, missingFromMeal, updateMeal, updateUserProfile } from "../api";
import { AuthProvider } from "../contexts/AuthContext";
import { CookTimerProvider, useOptionalCookTimerActions } from "../contexts/CookTimerContext";
import { canSaveMeals, saveCookedMeal } from "../health/appleHealth";
import { navigate } from "../navigation/view";
import { stubLocationReload } from "../test/location";
import { setMobileViewport } from "../test/media";
import type { MealPlanResponse } from "../types";
import { ConflictError } from "../utils/httpError";
import { addDaysISO, todayISO } from "../utils/planDates";
import { MealPlanner } from "./MealPlanner";
import { FloatingTimers } from "./recipe/FloatingTimers";

vi.mock("../api", () => ({
  authFetch: vi.fn(), fetchUserProfile: vi.fn(), updateUserProfile: vi.fn(), recordWaste: vi.fn(),
  updateMeal: vi.fn(), missingFromMeal: vi.fn(), fetchHousehold: vi.fn(), fetchPlanNutrition: vi.fn(),
}));
vi.mock("../health/appleHealth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../health/appleHealth")>()),
  canSaveMeals: vi.fn(() => false), firstMealSaved: vi.fn(() => false),
  saveCookedMeal: vi.fn(() => Promise.resolve(false)), removeCookedMeal: vi.fn(() => Promise.resolve()),
}));

const ID = 900;
const today = todayISO();
const meal = (name: string) => ({
  name, meal_type: "dinner", ingredients: [{ name: `rice ${name}`, quantity_grams: 100 }], steps: [`Stir ${name}.`],
});
const [stew, soup, pie] = ["Stew", "Soup", "Pie"].map(meal);
const base = { plan_id: ID, start_date: today, confirmed: true, finished_at: null, shopping_list: [] };
// Stew moves to tomorrow: Soup stands in its place now, in the plan and in the list of entries.
const BEFORE = { ...base, content_version: "v1", days: [{ meals: [stew, soup, pie] }], entry_ids: [[11, 12, 13]] };
const AFTER = { ...base, content_version: "v2", days: [{ meals: [soup, pie] }, { meals: [stew] }], entry_ids: [[12, 13], [11]] };
const entry = (id: number, day_index: number, meal_index: number, name: string) => (
  { id, day_index, meal_index, name, meal_type: "dinner", cooked_at: null, is_favorite: false }
);
const ENTRIES = { before: [entry(11, 1, 1, "Stew"), entry(12, 1, 2, "Soup"), entry(13, 1, 3, "Pie")],
  after: [entry(12, 1, 1, "Soup"), entry(13, 1, 2, "Pie"), entry(11, 2, 1, "Stew")] };

const answer = (status: number, body: unknown) => (
  { ok: status < 400, status, json: () => Promise.resolve(body) } as unknown as Response
);
const server = { moved: false, hotter: false, again: 0, entriesFail: false, posts: [] as string[], planReads: 0 };
/** The plan as the server has it, with new entries each time it was confirmed again. */
const planNow = () => {
  const plan = server.moved ? AFTER : BEFORE;
  const days = server.hotter ? [{ meals: [{ ...stew, steps: ["Boil."] }, soup, pie] }] : plan.days;
  return { ...plan, days, entry_ids: plan.entry_ids.map((day) => day.map((id) => id + server.again)) };
};
const entriesNow = () => (server.moved ? ENTRIES.after : ENTRIES.before).map((e) => ({ ...e, id: e.id + server.again }));

function SoupTimer() {
  const timers = useOptionalCookTimerActions();
  return <button type="button" onClick={() => timers?.start(600, "Soup", `cookmode:${ID}:12`)}>soup timer</button>;
}

const card = () => screen.getAllByRole("article").find((a) => !a.closest("[hidden]"))!;
const title = () => within(card()).getByRole("heading", { level: 3 }).textContent;

async function show(wide = true, plan: unknown = BEFORE) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <CookTimerProvider>
          <MealPlanner show="plan" empty={<p>none</p>} initialPlan={plan as MealPlanResponse} />
          <SoupTimer />
          <FloatingTimers />
        </CookTimerProvider>
      </AuthProvider>
    </QueryClientProvider>,
  );
  if (wide) await within(card()).findByRole("button", { name: "Not cooking today" });
}

/** A partner moves Stew, and this phone reads the plan again a minute later. */
async function partnerMovesStew(later = 60_000) {
  server.moved = true;
  const [now, reads] = [Date.now(), server.planReads];
  vi.spyOn(Date, "now").mockReturnValue(now + later);
  act(() => { window.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => expect(server.planReads).toBeGreaterThan(reads));
  await act(async () => { await Promise.resolve(); });
}

async function moveStewHere() {
  await userEvent.click(within(card()).getByRole("button", { name: "Not cooking today" }));
  await screen.findByText(/^Stew moves to/);
  await userEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(title()).toBe("Soup"));
}

const backToSoup = async () => userEvent.click(
  within(screen.getByRole("group", { name: /Soup/ })).getAllByRole("button")[0],
);

describe("a meal that moves to another place in the plan", () => {
  beforeEach(() => {
    stubLocationReload();
    localStorage.setItem("mealbot_token", "test-token");
    localStorage.setItem("mealbot_user_id", "1");
    localStorage.setItem("mealbot_user_email", "test@test.com");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.mocked(updateMeal).mockReset();
    vi.mocked(fetchUserProfile).mockResolvedValue({ id: 1, email: "test@test.com", onboarding_completed: true } as never);
    vi.mocked(canSaveMeals).mockReturnValue(false);
    Object.assign(server, { moved: false, hotter: false, again: 0, entriesFail: false, posts: [], planReads: 0 });
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (init?.method === "POST") {
        server.posts.push(url);
        if (url.endsWith("/later")) server.moved = true;
        if (url.endsWith("/confirm")) server.again = 100;
        return answer(200, url.endsWith("/later") ? AFTER : {});
      }
      if (url.endsWith("/later")) {
        return answer(200, {
          moves: [{ name: "Stew", meal_type: "dinner", is_leftover: false, from_day: 1, to_day: 2 }],
          past_date: [], expired: [], taken_day: null, content_version: "v1",
        });
      }
      if (url === `/plan/${ID}`) {
        server.planReads += 1;
        return answer(200, planNow());
      }
      if (url.endsWith("/meals")) return server.entriesFail ? answer(503, {}) : answer(200, entriesNow());
      if (url.startsWith("/shopping")) return answer(200, { items: [], ticked: [] });
      return answer(200, url === "/config" ? {} : []);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("marks the meal on screen as cooked while the list of entries is still the old one", async () => {
    await show();
    server.entriesFail = true;
    await moveStewHere();
    await userEvent.click(within(card()).getByRole("button", { name: /^Cooked/ }));
    await waitFor(() => expect(server.posts.at(-1)).toBe(`/plan/${ID}/meals/12/cook`));
  });

  it("keeps an open edit on its meal, also when it is saved again", async () => {
    await show();
    await userEvent.click(within(card()).getByRole("button", { name: "Edit" }));
    await userEvent.clear(screen.getByLabelText("Meal name"));
    await userEvent.type(screen.getByLabelText("Meal name"), "My stew");
    await partnerMovesStew();
    expect(screen.getByLabelText("Meal name")).toHaveValue("My stew");

    vi.mocked(updateMeal).mockRejectedValueOnce(new ConflictError("save again"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("save again");
    vi.mocked(updateMeal).mockResolvedValueOnce({ ...stew, name: "My stew" } as never);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateMeal).toHaveBeenCalledTimes(2));
    for (const [, , , body] of vi.mocked(updateMeal).mock.calls) {
      expect([body.meal_entry_id, body.seen?.name, body.name]).toEqual([11, "Stew", "My stew"]);
    }
    // Saved, the plan is taken over as it is now, and Soup is still there.
    await waitFor(() => expect(title()).toBe("Soup"));
  });

  it("asks what to use instead for the meal it was opened for, and changes that one", async () => {
    vi.mocked(missingFromMeal).mockResolvedValue({
      answers: [{
        missing: "rice Stew", have_grams: null, solution: "leave_out", use: "", use_grams: null,
        at_home: false, on_fridge_list: false, note: "",
      }],
      recipe: { ...stew, name: "Stew without rice" }, also_added: [], makes_less: false, suggestion_id: 9,
    } as never);
    vi.mocked(updateMeal).mockResolvedValue({ ...stew, name: "Stew without rice" } as never);
    await show();
    await userEvent.click(within(card()).getByRole("button", { name: "Something's missing" }));
    await partnerMovesStew();
    // The day keeps its meal, and with it the question.
    expect(title()).toBe("Stew");
    await userEvent.click(screen.getByRole("checkbox", { name: /^rice Stew/ }));
    await userEvent.click(screen.getByRole("button", { name: "What can I do?" }));
    await userEvent.click(await screen.findByRole("button", { name: "Change the recipe" }));
    await waitFor(() => expect(updateMeal).toHaveBeenCalled());
    expect(vi.mocked(missingFromMeal).mock.calls[0][3].meal_entry_id).toBe(11);
    const [, , , body] = vi.mocked(updateMeal).mock.calls[0];
    expect([body.meal_entry_id, body.seen?.name]).toEqual([11, "Stew"]);
    await waitFor(() => expect(title()).toBe("Soup"));
  });

  it("saves over nothing but the meal on screen when its entry is gone", async () => {
    await show();
    await userEvent.click(within(card()).getByRole("button", { name: "Edit" }));
    server.again = 100;
    await partnerMovesStew();
    vi.mocked(updateMeal).mockRejectedValue(new ConflictError("save again"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("save again");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateMeal).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateMeal).mock.calls[1][3].seen?.name).toBe("Stew");
  });

  it("saves over what a partner did to the meal and then confirmed again, once that was said", async () => {
    await show();
    await userEvent.click(within(card()).getByRole("button", { name: "Edit" }));
    server.again = 100;
    server.hotter = true;
    const [now, reads] = [Date.now(), server.planReads];
    vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    act(() => { window.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(server.planReads).toBeGreaterThan(reads));
    vi.mocked(updateMeal).mockRejectedValue(new ConflictError("save again"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("save again");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateMeal).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateMeal).mock.calls.map(([, , , body]) => body.seen?.steps[0])).toEqual(["Stir Stew.", "Boil."]);
  });

  it("lets a new plan in when a question was left with Back on a phone", async () => {
    setMobileViewport(true);
    onTestFinished(() => setMobileViewport(false));
    window.history.replaceState(null, "", "/app/today");
    await show(false);
    await userEvent.click(await screen.findByRole("button", { name: /Stew/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Something's missing" }));
    await screen.findByRole("dialog");
    act(() => navigate("today", { replace: true }));
    await partnerMovesStew();
    await waitFor(() => expect(screen.queryByRole("button", { name: /^(?!.*Soup).*Stew/ })).toBeNull());
  });

  it("has its buttons after the plan was un-confirmed and confirmed again", async () => {
    await show();
    await userEvent.click(await screen.findByRole("button", { name: /un-confirm$/i }));
    await userEvent.click(await screen.findByRole("button", { name: /confirm plan/i }));
    await userEvent.click(await within(card()).findByRole("button", { name: /^Cooked/ }));
    await waitFor(() => expect(server.posts.at(-1)).toBe(`/plan/${ID}/meals/111/cook`));
  });

  it("stays in the recipe that is being cooked right after the plan was confirmed", async () => {
    await show();
    await userEvent.click(await screen.findByRole("button", { name: /un-confirm$/i }));
    await userEvent.click(await screen.findByRole("button", { name: /confirm plan/i }));
    await userEvent.click(await within(card()).findByRole("button", { name: "Start cooking" }));
    await partnerMovesStew();
    expect(screen.getByRole("dialog")).toHaveTextContent("Stir Stew.");
  });

  it("reads the entries again when a partner confirmed the plan again", async () => {
    await show();
    // Read a moment ago, so not due for another read: only the plan is.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25_000);
    await userEvent.click(within(card()).getByRole("button", { name: /^Cooked/ }));
    await waitFor(() => expect(server.posts).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    server.again = 100;
    await partnerMovesStew(15_000);
    await waitFor(() => expect(title()).toBe("Soup"));
    await userEvent.click(await within(card()).findByRole("button", { name: /^Cooked/ }));
    await waitFor(() => expect(server.posts.at(-1)).toBe(`/plan/${ID}/meals/112/cook`));
  });

  it("gives the phone's health data the figures of the meal that was cooked", async () => {
    vi.mocked(canSaveMeals).mockReturnValue(true);
    const figure = (kcal: number) => ({ per_serving: { kcal }, withheld_reason: null });
    vi.mocked(fetchPlanNutrition).mockImplementation(() => Promise.resolve({
      available: true, unavailable_reason: null, source: {}, entry_ids: planNow().entry_ids,
      days: server.moved
        ? [{ meals: [figure(200), figure(300)] }, { meals: [figure(100)] }]
        : [{ meals: [figure(100), figure(200), figure(300)] }],
    } as never));
    await show();
    await userEvent.click(screen.getByText("soup timer"));
    await backToSoup();
    await screen.findByRole("dialog");
    const reads = vi.mocked(fetchPlanNutrition).mock.calls.length;
    await partnerMovesStew();
    await waitFor(() => expect(vi.mocked(fetchPlanNutrition).mock.calls.length).toBeGreaterThan(reads));
    await userEvent.click(screen.getByRole("button", { name: "Mark as cooked" }));
    await waitFor(() => expect(saveCookedMeal).toHaveBeenCalledWith(12, "Soup", figure(200), expect.any(Date)));
  });

  it("cooks what they feel like instead, also when the meal moved meanwhile, and remembers it", async () => {
    // A dish of its own has an entry of its own: the dialog's meal is gone before it closes.
    const answered = { ...AFTER, content_version: "v3", days: [AFTER.days[0], { meals: [meal("Fried eggs, sausages on the side")] }], entry_ids: [[12, 13], [21]] };
    const put = vi.fn();
    const usual = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (init?.method === "POST" && url.includes("/days/")) {
        put(url, JSON.parse(String(init.body)));
        return answer(200, url.endsWith("/proposal") ? { meal: answered.days[1].meals[0], proposal: "signed" } : answered);
      }
      return usual(url, init);
    });
    const dinners = ["goulash"];
    vi.mocked(fetchUserProfile).mockImplementation(async () => structuredClone({
      id: 1, email: "test@test.com", onboarding_completed: true, tastes: { breakfasts: [], lunches: [], dinners, likes: ["Italian"] },
    }) as never);
    vi.mocked(updateUserProfile).mockResolvedValue({} as never);
    await show();
    await userEvent.click(await within(card()).findByRole("button", { name: "Not in the mood for this" }));
    await userEvent.type(screen.getByRole("textbox", { name: /What do you feel like/ }), "fried eggs, sausages on the side");
    await partnerMovesStew();
    expect(screen.getByText(/in place of "Stew"/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Suggest a meal" }));
    await userEvent.click(await screen.findByRole("button", { name: "Yes, put it in the plan" }));
    expect(await screen.findByText(/^In your plan now: Fried eggs, sausages on the side\./)).toBeInTheDocument();
    expect(put.mock.calls).toEqual([
      [`/plan/${ID}/days/1/meals/proposal`, { meal_type: "dinner", content_version: "v2", instead_of: 0, wish: "fried eggs, sausages on the side" }],
      [`/plan/${ID}/days/1/meals`, { proposal: "signed" }],
    ]);
    expect(screen.queryByText(/in place of/)).not.toBeInTheDocument();

    // Into the list they see in Preferences, in words they can change, and only when they say so.
    expect(updateUserProfile).not.toHaveBeenCalled();
    const words = screen.getByRole("textbox", { name: "What you like for dinner" });
    expect(words).toHaveValue("Fried eggs");
    await userEvent.type(words, " with asparagus");
    dinners.push("pizza"); // on another device, since this screen read the lists
    // Not over newer lists: without them nothing is saved.
    vi.mocked(fetchUserProfile).mockRejectedValueOnce(new Error("offline"));
    await userEvent.click(screen.getByRole("button", { name: "Remember" }));
    expect(await screen.findByText("It could not be saved. Please try again.")).toBeInTheDocument();
    expect(updateUserProfile).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Remember" }));
    await waitFor(() => expect(updateUserProfile).toHaveBeenCalledExactlyOnceWith({
      tastes: { breakfasts: [], lunches: [], dinners: ["goulash", "pizza", "Fried eggs with asparagus"], likes: ["Italian"] },
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the recipe somebody cooks while another phone swaps the dish", async () => {
    const curry = { ...BEFORE, content_version: "v2", days: [{ meals: [meal("Curry"), soup, pie] }], entry_ids: [[21, 12, 13]] };
    await show();
    await userEvent.click(within(card()).getByRole("button", { name: "Start cooking" }));
    const usual = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      const res = await usual(url, init);
      return url === `/plan/${ID}` ? answer(200, curry) : res;
    });
    await partnerMovesStew();
    expect(screen.getByRole("dialog")).toHaveTextContent("Stir Stew.");
  });

  it.each([["starred", 0], ["of a day that is over", -1]])("does not offer another dish for one %s", async (_what, since) => {
    const start_date = addDaysISO(today, since);
    const starred = { ...BEFORE, start_date, days: BEFORE.days };
    const usual = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (url === `/plan/${ID}`) return answer(200, starred);
      if (url.endsWith("/meals")) return answer(200, entriesNow().map((e) => ({ ...e, is_favorite: since === 0 })));
      return usual(url, init);
    });
    await show(since === 0, starred);
    await within(card()).findByRole("button", { name: "Something's missing" });
    // Its entry is the only copy the cookbook has.
    expect(within(card()).queryByRole("button", { name: "Not in the mood for this" })).not.toBeInTheDocument();
  });

  it("stays in the recipe that is being cooked", async () => {
    await show();
    await userEvent.click(screen.getByText("soup timer"));
    await backToSoup();
    expect(await screen.findByRole("dialog")).toHaveTextContent("Stir Soup.");
    await partnerMovesStew();
    expect(screen.getByRole("dialog")).toHaveTextContent("Stir Soup.");
  });

  it("opens the recipe its timer belongs to", async () => {
    await show();
    await userEvent.click(screen.getByText("soup timer"));
    await moveStewHere();
    await backToSoup();
    expect(await screen.findByRole("dialog")).toHaveTextContent("Stir Soup.");
  });
});
