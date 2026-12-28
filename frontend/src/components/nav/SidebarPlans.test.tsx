import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { SidebarPlans } from "./SidebarPlans";
import { notePlanOpened } from "../../hooks/useOpenPlan";
import { AuthProvider } from "../../contexts/AuthContext";
import { useLocaleStore, DEFAULT_LOCALE } from "../../store/useLocaleStore";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { setWideViewport } from "../../test/media";

import type { MealPlanSummary } from "../../types";
import styles from "./SidebarPlans.module.css";

vi.mock("../../api", () => ({
  authFetch: vi.fn(),
  fetchPlan: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  fetchHousehold: vi.fn(),
}));

import { authFetch, fetchPlan } from "../../api";

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchPlan = fetchPlan as ReturnType<typeof vi.fn>;

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

function loginUser() {
  localStorage.setItem("mealbot_token", "test-token");
  localStorage.setItem("mealbot_user_id", "1");
  localStorage.setItem("mealbot_user_email", "test@test.com");
}

const UNDATED: MealPlanSummary = {
  id: 1,
  created_at: "2026-03-10T12:00:00Z",
  days: 2,
  meals_per_day: 3,
  people_count: 2,
  start_date: null,
  status: "planned",
  total_meals: 6, meals_to_cook: 6,
  cooked_meals: 0,
  finished_at: null,
};
const WEEK: MealPlanSummary = {
  ...UNDATED,
  id: 2,
  days: 7,
  start_date: "2026-12-03",
  status: "active",
  total_meals: 21, meals_to_cook: 21,
  cooked_meals: 5,
};
const DONE: MealPlanSummary = {
  ...UNDATED,
  id: 3,
  start_date: "2026-11-21",
  status: "finished",
  cooked_meals: 6,
  finished_at: "2026-11-23T10:00:00Z",
};

// Your own draft of a week from 10 December: no meals counted before confirm.
const DRAFT: MealPlanSummary = {
  ...UNDATED,
  id: 4,
  days: 7,
  start_date: "2026-12-10",
  status: "draft",
  total_meals: 0, meals_to_cook: 0,
  cooked_meals: 0,
};

function listPlans(plans: MealPlanSummary[]) {
  mockedAuthFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(plans) });
}

const rows = () => within(screen.getByRole("list")).getAllByRole("button");

// Yours from July, never finished: its days are over.
const OLD: MealPlanSummary = {
  ...UNDATED,
  id: 5,
  days: 4,
  start_date: "2026-07-18",
  total_meals: 8, meals_to_cook: 8,
};

beforeEach(() => {
  // Day 3 of WEEK. Only the date is faked: the timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 5, 12));
  mockedAuthFetch.mockReset();
  mockedFetchPlan.mockReset();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  window.history.replaceState(null, "", "/app");
  loginUser();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SidebarPlans", () => {
  it("tells two plans from the same day apart, as the plan list does", async () => {
    listPlans([
      { ...WEEK, id: 10, created_at: new Date(2026, 11, 2, 14, 5).toISOString() },
      { ...WEEK, id: 11, created_at: new Date(2026, 11, 2, 9, 5).toISOString() },
    ]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    expect(await screen.findByText(/^From Dec 3 · Made Dec 2, 2:05\sPM$/)).toBeInTheDocument();
    expect(screen.getByText(/^From Dec 3 · Made Dec 2, 9:05\sAM$/)).toBeInTheDocument();
  });

  it("lists plans in progress before finished ones, each with how far it got", async () => {
    // The server sends newest first: a finished plan can be the newest.
    listPlans([DONE, WEEK, UNDATED]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(screen.getByRole("heading", { name: "Meal plans" })).toBeInTheDocument();
    expect(rows().map((row) => row.textContent)).toEqual([
      "From Dec 3In progress · 5 of 21 cooked",
      "Made Mar 10, 2026In progress · 0 of 6 cooked",
      "From Nov 21, 2026Finished",
    ]);
  });

  it("calls a plan that starts later planned, after those in progress", async () => {
    const later = { ...WEEK, id: 9, start_date: "2026-12-08", cooked_meals: 0 };
    listPlans([later, DONE, WEEK]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(rows().map((row) => row.lastElementChild?.textContent)).toEqual([
      "In progress · 5 of 21 cooked",
      "Planned",
      "Finished",
    ]);
  });

  it("lists your drafts to approve between in progress and finished, in the draft colour", async () => {
    listPlans([DONE, DRAFT, WEEK]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(rows().map((row) => row.textContent)).toEqual([
      "From Dec 3In progress · 5 of 21 cooked",
      "From Dec 10Draft to approve",
      "From Nov 21, 2026Finished",
    ]);
    const meta = (name: RegExp) => screen.getByRole("button", { name }).lastElementChild;
    expect(meta(/^From Dec 10/)).toHaveClass(styles.meta, styles.draftMeta);
    expect(meta(/^From Dec 3/)).not.toHaveClass(styles.draftMeta);
    expect(meta(/^From Nov 21/)).not.toHaveClass(styles.draftMeta);
  });

  it("lists a plan whose days are over after your drafts, and does not call it in progress", async () => {
    listPlans([DONE, OLD, DRAFT, WEEK]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(rows().map((row) => row.textContent)).toEqual([
      "From Dec 3In progress · 5 of 21 cooked",
      "From Dec 10Draft to approve",
      "From Jul 18Ended · 0 of 8 cooked",
      "From Nov 21, 2026Finished",
    ]);
  });

  it("keeps your draft on the list whatever else there is", async () => {
    const old = Array.from({ length: 6 }, (_, i) => ({ ...OLD, id: 20 + i }));
    const running = Array.from({ length: 4 }, (_, i) => ({ ...WEEK, id: 30 + i }));
    const later = Array.from({ length: 4 }, (_, i) => ({ ...WEEK, id: 40 + i, start_date: "2026-12-08", cooked_meals: 0 }));
    const metas = () => rows().map((row) => row.lastElementChild?.textContent);

    // Old plans alone, as on the owner's list.
    listPlans([...old, DRAFT]);
    const first = render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(metas()).toEqual(["Draft to approve", ...Array(4).fill("Ended · 0 of 8 cooked")]);
    first.unmount();

    // Eight plans under way or still to start: the last place is the draft's.
    listPlans([...later, ...running, DRAFT, DONE]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(metas()).toEqual([...Array(4).fill("In progress · 5 of 21 cooked"), "Draft to approve"]);
  });

  it("marks a draft Today shows, like any plan, and opens a draft through the shared open", async () => {
    listPlans([WEEK, DRAFT]);
    const onOpenPlan = vi.fn();
    const full = { plan_id: 4, start_date: "2026-12-10", confirmed: false, days: [], shopping_list: [] };
    mockedFetchPlan.mockResolvedValue(full);
    const { rerender } = render(<SidebarPlans onOpenPlan={onOpenPlan} shownPlanId={4} />, { wrapper: createWrapper() });
    const draft = await screen.findByRole("button", { name: /^From Dec 10/ });
    expect(draft).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /^From Dec 3/ })).not.toHaveAttribute("aria-current");

    rerender(<SidebarPlans onOpenPlan={onOpenPlan} shownPlanId={null} />);
    fireEvent.click(draft);
    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(full, undefined));
  });

  it("lists five plans at most, with All plans for the rest", async () => {
    listPlans(Array.from({ length: 7 }, (_, i) => ({ ...WEEK, id: 10 + i })));
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await screen.findByRole("list");
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "All plans" })).toBeInTheDocument();
  });

  it("with no plans keeps the heading and All plans, and no list", async () => {
    listPlans([]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalled());
    expect(screen.getByRole("heading", { name: "Meal plans" })).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All plans" })).toBeInTheDocument();
  });

  it("marks the plan Today shows, and only while Today shows it", async () => {
    listPlans([WEEK, DONE]);
    const { rerender } = render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={2} />, { wrapper: createWrapper() });
    const week = await screen.findByRole("button", { name: /^From Dec 3/ });
    expect(week).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /^From Nov 21/ })).not.toHaveAttribute("aria-current");

    // A recipe of that plan is still Today; the draft's recipe is New.
    window.history.replaceState(null, "", "/app/recipe");
    rerender(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={2} />);
    expect(week).toHaveAttribute("aria-current", "page");
    window.history.replaceState({ from: "new" }, "", "/app/recipe");
    rerender(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={2} />);
    expect(week).not.toHaveAttribute("aria-current");
    window.history.replaceState(null, "", "/app/fridge");
    rerender(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={2} />);
    expect(week).not.toHaveAttribute("aria-current");
  });

  it("on a wide computer still marks it under a fridge or shopping URL, which shows Today in the middle", async () => {
    setWideViewport(true);
    window.history.replaceState(null, "", "/app/shopping");
    listPlans([WEEK, DONE]);
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={2} />, { wrapper: createWrapper() });
    expect(await screen.findByRole("button", { name: /^From Dec 3/ })).toHaveAttribute("aria-current", "page");
  });

  it("opens a plan once, saying so on its row while it loads", async () => {
    listPlans([WEEK]);
    const full = { plan_id: 2, start_date: "2026-12-03", days: [], shopping_list: [] };
    let resolve: (value: unknown) => void = () => {};
    mockedFetchPlan.mockReturnValue(new Promise((r) => (resolve = r)));
    const onOpenPlan = vi.fn();
    render(<SidebarPlans onOpenPlan={onOpenPlan} shownPlanId={null} />, { wrapper: createWrapper() });
    const row = await screen.findByRole("button", { name: /^From Dec 3/ });

    fireEvent.click(row);
    fireEvent.click(row);
    expect(row).toHaveTextContent("From Dec 3Loading...");
    expect(row).toHaveAttribute("aria-busy", "true");
    expect(mockedFetchPlan).toHaveBeenCalledTimes(1);

    resolve(full);
    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(full, undefined));
    expect(row).toHaveAttribute("aria-busy", "false");
  });

  it("says so when a plan fails to open", async () => {
    listPlans([WEEK]);
    mockedFetchPlan.mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onOpenPlan = vi.fn();
    render(<SidebarPlans onOpenPlan={onOpenPlan} shownPlanId={null} />, { wrapper: createWrapper() });
    fireEvent.click(await screen.findByRole("button", { name: /^From Dec 3/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't open that plan. Please try again.");
    expect(onOpenPlan).not.toHaveBeenCalled();
  });

  it("lets the newest open win when two lists open plans at once", async () => {
    // The desktop shows the sidebar beside the plan list: each has its own
    // open, but only the last click may land.
    listPlans([WEEK, DONE]);
    const pending: Record<number, (value: unknown) => void> = {};
    mockedFetchPlan.mockImplementation((id: number) => new Promise((r) => (pending[id] = r)));
    const onOpenPlan = vi.fn();
    const sidebar = render(<SidebarPlans onOpenPlan={onOpenPlan} shownPlanId={null} />, { wrapper: createWrapper() });
    const other = render(<SidebarPlans onOpenPlan={onOpenPlan} shownPlanId={null} />, { wrapper: createWrapper() });
    const week = await within(sidebar.container).findByRole("button", { name: /^From Dec 3/ });
    const done = await within(other.container).findByRole("button", { name: /^From Nov 21/ });

    fireEvent.click(week);
    fireEvent.click(done);
    // The first list stops saying it is loading: its open was overtaken.
    expect(week).toHaveTextContent("In progress · 5 of 21 cooked");
    expect(done).toHaveTextContent("Loading...");

    pending[3]({ plan_id: 3 });
    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith({ plan_id: 3 }, undefined));
    pending[2]({ plan_id: 2 });
    await new Promise((r) => setTimeout(r, 20));
    expect(onOpenPlan).toHaveBeenCalledTimes(1);
  });

  it("drops a failure message once a plan opens from anywhere else", async () => {
    listPlans([WEEK, DONE]);
    mockedFetchPlan.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ plan_id: 3 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sidebar = render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    const other = render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    fireEvent.click(await within(sidebar.container).findByRole("button", { name: /^From Dec 3/ }));
    expect(await within(sidebar.container).findByRole("alert")).toHaveTextContent("Couldn't open that plan.");

    fireEvent.click(await within(other.container).findByRole("button", { name: /^From Nov 21/ }));
    await waitFor(() => expect(within(sidebar.container).queryByRole("alert")).not.toBeInTheDocument());
  });

  it("drops a failure message when a plan opens by another way (the calendar, Repeat)", async () => {
    listPlans([WEEK]);
    mockedFetchPlan.mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    fireEvent.click(await screen.findByRole("button", { name: /^From Dec 3/ }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    act(() => notePlanOpened());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("All plans opens the plan list and is lit there only, not on the calendar", async () => {
    window.history.replaceState(null, "", "/app/fridge");
    listPlans([WEEK]);
    const { rerender } = render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, { wrapper: createWrapper() });
    const all = screen.getByRole("button", { name: "All plans" });
    expect(all).not.toHaveAttribute("aria-current");
    fireEvent.click(all);
    expect(window.location.pathname).toBe("/app/plans");
    expect(all).toHaveAttribute("aria-current", "page");

    // The calendar has its own link in the sidebar.
    window.history.replaceState(null, "", "/app/plans/calendar");
    rerender(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />);
    expect(all).not.toHaveAttribute("aria-current");
  });

  it("leaves no untranslated English in Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    listPlans([WEEK, DRAFT, OLD, DONE]);
    const { container } = render(<SidebarPlans onOpenPlan={vi.fn()} shownPlanId={null} />, {
      wrapper: createWrapper(),
    });
    await screen.findByRole("list");
    expect(rows().map((row) => row.textContent)).toEqual([
      "Od 3. 12.Probíhá · 5 z 21 uvařeno",
      "Od 10. 12.Návrh ke schválení",
      "Od 18. 7.Skončil · 0 z 8 uvařeno",
      "Od 21. 11. 2026Dokončeno",
    ]);
    expect(screen.getByRole("button", { name: "Všechny jídelníčky" })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});
