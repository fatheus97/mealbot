import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TodayEmpty } from "./TodayEmpty";
import { AuthProvider } from "../contexts/AuthContext";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import type { MealPlanSummary } from "../types";

vi.mock("../api", () => ({
  authFetch: vi.fn(),
  fetchPlan: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  fetchHousehold: vi.fn(),
}));

import { authFetch, fetchPlan } from "../api";

const mockedAuthFetch = vi.mocked(authFetch);

const plan = (id: number, over: Partial<MealPlanSummary>): MealPlanSummary => ({
  id, created_at: "2026-12-01T12:00:00Z", days: 3, meals_per_day: 3, people_count: 2, start_date: null,
  status: "active", total_meals: 9, meals_to_cook: 9, cooked_meals: 4, finished_at: null, ...over,
});
const OLDER = plan(1, { start_date: "2026-11-10" });
const ENDED = plan(2, { start_date: "2026-12-19" });
const TOMORROW = plan(3, { start_date: "2026-12-23", status: "planned", cooked_meals: 0 });
const LATER = plan(4, { start_date: "2026-12-30", status: "planned", cooked_meals: 0 });

function show(plans: MealPlanSummary[]) {
  mockedAuthFetch.mockImplementation(async (url) => ({
    ok: true,
    json: async () => (String(url).includes("/finish/preview") ? { returned_meals: 5, past_date: [], fridge_version: "v" } : [...plans]),
  }) as Response);
  const onOpenPlan = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}>
      <AuthProvider><TodayEmpty onOpenPlan={onOpenPlan} /></AuthProvider>
    </QueryClientProvider>,
  );
  return { container, onOpenPlan };
}
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  // Only the date is faked: the timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 8));
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  window.history.replaceState(null, "", "/app");
  localStorage.setItem("mealbot_user_id", "1");
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("Today on a day no plan covers", () => {
  it("the morning after, says the last plan ended and offers the next one", async () => {
    show([ENDED, OLDER]);
    expect(await screen.findByText("Your plan for Dec 19 to Dec 21 has ended. 4 of 9 cooked.")).toBeInTheDocument();
    expect(screen.getByText(/Food leaves your fridge list only when/)).toBeInTheDocument();
    fireEvent.click(button("Plan the next one"));
    expect(window.location.pathname).toContain("new");
  });

  it("finishes the ended plan on the spot, and keeps the focus on the screen", async () => {
    const plans = [ENDED];
    show(plans);
    await screen.findByText(/has ended/);
    fireEvent.click(button("Finish"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(mockedAuthFetch.mock.calls.map(([url]) => String(url))).toContain("/plan/2/finish/preview?today=2026-12-22"));
    plans[0] = { ...ENDED, status: "finished", finished_at: "2026-12-22T08:00:00Z" };
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Finish Plan" }));
    await screen.findByText(/No plan is open/);
    await waitFor(() => expect(button("New meal")).toHaveFocus());
  });

  it("opens the ended plan, to tick off what was cooked", async () => {
    const whole = { plan_id: 2 } as Awaited<ReturnType<typeof fetchPlan>>;
    vi.mocked(fetchPlan).mockResolvedValue(whole);
    const { onOpenPlan } = show([ENDED]);
    await screen.findByText(/has ended/);
    fireEvent.click(button("Open the plan"));
    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(whole, undefined));
    expect(fetchPlan).toHaveBeenCalledWith(2);
  });

  it("does not ask to tick off leftovers: they are not cooked", async () => {
    show([{ ...ENDED, meals_to_cook: 6, cooked_meals: 6 }]);
    expect(await screen.findByText(/has ended\. 6 of 6 cooked/)).toBeInTheDocument();
    expect(screen.queryByText(/Food leaves your fridge/)).not.toBeInTheDocument();
  });

  it("does not talk about food left over when everything was cooked", async () => {
    show([{ ...ENDED, cooked_meals: 9 }]);
    expect(await screen.findByText(/9 of 9 cooked/)).toBeInTheDocument();
    expect(screen.queryByText(/listed in your fridge/)).not.toBeInTheDocument();
  });

  it("points to the plan that starts soonest, before the one that ended", async () => {
    show([LATER, ENDED, TOMORROW]);
    expect(await screen.findByText("Your plan for Dec 23 to Dec 25 hasn't started yet.")).toBeInTheDocument();
    expect(screen.queryByText(/has ended/)).not.toBeInTheDocument();
    expect(button("Open the plan")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Finish" })).not.toBeInTheDocument();
  });

  it("with only finished plans, sends to the list as before", async () => {
    show([{ ...ENDED, status: "finished", finished_at: "2026-12-21T20:00:00Z" }]);
    await waitFor(() => expect(button("Meal plans")).toBeInTheDocument());
    expect(screen.getByText(/No plan is open/)).toBeInTheDocument();
  });

  it("speaks Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { container } = show([ENDED]);
    expect(await screen.findByText("Jídelníček na 19. 12. až 21. 12. skončil. Uvařeno 4 z 9.")).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});
