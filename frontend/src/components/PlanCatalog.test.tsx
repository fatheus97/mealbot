import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PlanCatalog } from "./PlanCatalog";
import { useFinishPlan } from "../hooks/useServerState";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { AuthProvider } from "../contexts/AuthContext";
import { setMobileViewport } from "../test/test-utils";
import { usePreferencesStore } from "../store/usePreferencesStore";

import ui from "../theme/ui.module.css";
import styles from "./PlanCatalog.module.css";
import type { ReactNode } from "react";
import type { MealPlanSummary } from "../types";

vi.mock("../api", () => ({
  authFetch: vi.fn(),
  fetchPlan: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  fetchHousehold: vi.fn(),
}));

import { authFetch, fetchPlan, fetchHousehold } from "../api";
import * as AuthCtx from "../contexts/AuthContext";
import type { AuthState, Household } from "../types";

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchPlan = fetchPlan as ReturnType<typeof vi.fn>;

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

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

const SAMPLE_PLAN: MealPlanSummary = {
  id: 1,
  created_at: "2026-03-10T12:00:00Z",
  days: 2,
  meals_per_day: 3,
  people_count: 2,
  start_date: null,
  status: "planned",
  total_meals: 6,
  cooked_meals: 0,
  finished_at: null,
};
// A week from Thursday 3 December, five of its 21 meals cooked.
const WEEK: MealPlanSummary = {
  ...SAMPLE_PLAN,
  id: 2,
  days: 7,
  start_date: "2026-12-03",
  status: "active",
  total_meals: 21,
  cooked_meals: 5,
};
const DONE: MealPlanSummary = {
  ...SAMPLE_PLAN,
  id: 3,
  start_date: "2026-11-21",
  status: "finished",
  cooked_meals: 6,
  finished_at: "2026-11-23T10:00:00Z",
};

// Your own draft of a week from 10 December: no meals counted before confirm.
const DRAFT: MealPlanSummary = {
  ...SAMPLE_PLAN,
  id: 4,
  days: 7,
  start_date: "2026-12-10",
  status: "draft",
  total_meals: 0,
  cooked_meals: 0,
};

function listPlans(plans: MealPlanSummary[]) {
  mockedAuthFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(plans) });
}

// The card itself opens the plan; its name starts with the plan's title.
const card = (title: RegExp) => screen.getByRole("button", { name: title });
const SAMPLE = /^Made Mar 10, 2026/;

// Yours from July, never finished: its days are over.
const OLD: MealPlanSummary = {
  ...SAMPLE_PLAN,
  id: 5,
  days: 4,
  start_date: "2026-07-18",
  total_meals: 8,
};

beforeEach(() => {
  // Day 3 of WEEK. Only the date is faked: the timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 5, 12));
  vi.stubGlobal("alert", vi.fn());
  // Reset queued mockResolvedValueOnce responses so a test that consumes
  // more mocks than its predecessor (e.g. delete-then-refetch) doesn't
  // leak responses into the next test.
  mockedAuthFetch.mockReset();
  mockedFetchPlan.mockReset();
});

afterEach(() => vi.useRealTimers());

describe("PlanCatalog", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it("leaves no untranslated English when switched to Czech, empty AND populated", async () => {
    // Two states: the empty prompt, and the plan cards. Neither renders in
    // the other.
    loginUser();
    useLocaleStore.setState({ locale: "cs", explicit: true });

    listPlans([]);
    const empty = render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText(/Zatím žádné/)).toBeInTheDocument());
    expect(untranslatedEnglishIn(empty.container)).toEqual([]);
    empty.unmount();

    listPlans([WEEK, DRAFT, OLD, DONE, SAMPLE_PLAN]);
    const populated = render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText("5 z 21 uvařeno")).toBeInTheDocument());
    expect(untranslatedEnglishIn(populated.container)).toEqual([]);
    // The draft group and card (inventory: "Návrh", "Návrh · 7 dní").
    expect(screen.getByRole("region", { name: "Návrh" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Skončilo" })).getAllByRole("listitem")).toHaveLength(1);
    expect(card(/^Od 10\. 12\./)).toHaveTextContent(/^Od 10\. 12\.Návrh · 7 dní$/);

    // …and the delete dialog, whose BODY only exists once it is open.
    await userEvent.click(within(card(/^Od 3\. 12\./).closest("li")!).getByRole("button", { name: "Smazat" }));
    await waitFor(() => expect(screen.getByText(/trvale smažete/)).toBeInTheDocument());
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it("returns null when logged out", () => {
    const { container } = render(
      <PlanCatalog onOpenPlan={vi.fn()} />,
      { wrapper: createWrapper() },
    );
    expect(container.innerHTML).toBe("");
  });

  it("shows empty state when no plans", async () => {
    loginUser();
    listPlans([]);

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText(/no plans yet/i)).toBeInTheDocument();
    });
  });

  it("names a plan by its first day and groups it by whether it is finished", async () => {
    loginUser();
    listPlans([WEEK, DONE, SAMPLE_PLAN]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    const week = await screen.findByRole("button", { name: /^From Dec 3/ });
    expect(week).toHaveTextContent(/^From Dec 3Dec 3 to Dec 9 · 7 days · 21 meals · 2 people5 of 21 cooked$/);
    // A plan with no date yet goes by the day it was made.
    expect(card(SAMPLE)).toHaveTextContent(/2 days · 6 meals · 2 people0 of 6 cooked$/);

    const inProgress = screen.getByRole("region", { name: "In progress" });
    const finished = screen.getByRole("region", { name: "Finished" });
    expect(within(inProgress).getAllByRole("listitem")).toHaveLength(2);
    // A finished plan is history: its name carries the year, or two
    // Decembers would read the same. One in progress needs none.
    expect(within(finished).getByRole("button", { name: /^From Nov 21/ })).toHaveTextContent(
      /^From Nov 21, 2026Nov 21 to Nov 22/,
    );
    // A plan still in progress is the green card; a finished one is not.
    expect(week.closest("li")).toHaveClass(styles.current);
    expect(within(finished).getByRole("listitem")).not.toHaveClass(styles.current);
  });

  it("does not say a plan that starts later is in progress", async () => {
    loginUser();
    const later = { ...WEEK, id: 9, start_date: "2026-12-08", cooked_meals: 0 };
    listPlans([later, WEEK]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    const planned = await screen.findByRole("region", { name: "Planned" });
    const row = within(planned).getByRole("listitem");
    expect(row).toHaveAttribute("data-plan-id", "9");
    expect(row).not.toHaveClass(styles.current);
    // Confirmed all the same: it can be finished from its menu.
    expect(within(row).getByRole("button", { name: "Finish" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "In progress" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("puts your drafts between in progress and finished, each saying it is a draft and how long", async () => {
    loginUser();
    // Newest first from the server, whatever the group.
    listPlans([DONE, DRAFT, WEEK]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    const draft = await screen.findByRole("button", { name: /^From Dec 10/ });
    const [inProgress, drafts, finished] = ["In progress", "Drafts", "Finished"].map((name) =>
      screen.getByRole("region", { name }),
    );
    expect(inProgress.compareDocumentPosition(drafts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(drafts.compareDocumentPosition(finished) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(drafts).getAllByRole("listitem")).toHaveLength(1);
    expect(within(drafts).getByRole("button", { name: /^From Dec 10/ })).toBe(draft);
    // No "0 meals" and no "0 of 0 cooked": a draft counts no meals until confirmed.
    expect(draft).toHaveTextContent(/^From Dec 10Draft · 7 days$/);
    expect(within(draft).getByText("Draft · 7 days")).toHaveClass(styles.meta, styles.draftMeta);
    // Not the green card of a plan under way.
    expect(draft.closest("li")).not.toHaveClass(styles.current);
  });

  it("puts a plan whose days are over in its own group before finished, with every action it had", async () => {
    loginUser();
    listPlans([DONE, OLD, DRAFT, WEEK]);
    const onOpenPlan = vi.fn();
    render(<PlanCatalog onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });

    const past = await screen.findByRole("region", { name: "Ended" });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "In progress",
      "Drafts",
      "Ended",
      "Finished",
    ]);
    const row = within(past).getByRole("listitem");
    expect(row).toHaveAttribute("data-plan-id", "5");
    expect(row).toHaveTextContent(/0 of 8 cooked/);
    // Not the green card of a plan under way.
    expect(row).not.toHaveClass(styles.current);
    expect(within(screen.getByRole("region", { name: "In progress" })).getAllByRole("listitem")).toHaveLength(1);

    // Still confirmed: repeated, moved, finished and deleted from its menu.
    expect(within(row).getByLabelText(/start/i)).toHaveValue("2026-07-18");
    for (const name of ["Repeat", "Finish", "Delete"]) {
      expect(within(row).getByRole("button", { name }), name).toBeEnabled();
    }
    // It opens like any plan, and there its meals can still be cooked.
    const detail = { plan_id: 5, start_date: "2026-07-18", confirmed: true, days: [], shopping_list: [] };
    mockedFetchPlan.mockResolvedValueOnce(detail);
    await userEvent.click(within(row).getByRole("button", { name: /^From Jul 18/ }));
    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(detail, undefined));
  });

  it("opens a draft through the same open as any plan, into its review", async () => {
    loginUser();
    const onOpenPlan = vi.fn();
    listPlans([DRAFT]);
    render(<PlanCatalog onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });
    const detail = { plan_id: 4, start_date: "2026-12-10", confirmed: false, days: [], shopping_list: [] };
    mockedFetchPlan.mockResolvedValueOnce(detail);

    await userEvent.click(await screen.findByRole("button", { name: /^From Dec 10/ }));

    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(detail, undefined));
    expect(mockedFetchPlan).toHaveBeenCalledWith(4);
  });

  it("deletes a draft without promising food back: a draft took none", async () => {
    loginUser();
    listPlans([DRAFT]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const item = (await screen.findByRole("button", { name: /^From Dec 10/ })).closest("li")!;
    await userEvent.click(within(item).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "This will permanently delete the plan for Dec 10 to Dec 16 (7 days). This cannot be undone.",
    );
    expect(dialog).not.toHaveTextContent(/fridge/);
  });

  it("writes Czech dates and counts the Czech way", async () => {
    loginUser();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    listPlans([WEEK, { ...SAMPLE_PLAN, people_count: 1, days: 1, total_meals: 1, cooked_meals: 1 }]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    expect(await screen.findByRole("button", { name: /^Od 3\. 12\./ })).toHaveTextContent(
      "3. 12. až 9. 12. · 7 dní · 21 jídel · 2 lidé5 z 21 uvařeno",
    );
    expect(screen.getByRole("button", { name: /^Vytvořeno/ })).toHaveTextContent("1 den · 1 jídlo · 1 člověk1 z 1 uvařeno");
  });

  it("keeps each plan's actions in its own ⋯ menu", async () => {
    loginUser();
    listPlans([WEEK, SAMPLE_PLAN]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    const menu = await screen.findByLabelText("Options for From Dec 3");
    const panel = menu.closest("details")!;
    expect(within(panel).getByRole("button", { name: "Repeat" })).toHaveClass(ui.menuItem);
    expect(within(panel).getByLabelText("Start date")).toHaveValue("2026-12-03");
    expect(within(panel).getByRole("button", { name: "Delete" })).toHaveClass(styles.danger);
    // An unscheduled plan's date field starts empty.
    const other = screen.getByLabelText(/^Options for Made Mar 10, 2026/).closest("details")!;
    expect(within(other).getByLabelText("Start date")).toHaveValue("");
  });

  it("reschedules a plan from its menu (PATCH)", async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === "PATCH")
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ plan_id: 2, start_date: "2026-12-20" }),
        });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([WEEK]) });
    });

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    const input = within((await screen.findByLabelText("Options for From Dec 3")).closest("details")!).getByLabelText(
      "Start date",
    );
    const move = screen.getByRole("button", { name: "Move to this date" });
    expect(move).toBeDisabled();
    // Typing is not moving: a half-typed year once went to the server digit
    // by digit. The button applies the date.
    fireEvent.change(input, { target: { value: "2026-12-20" } });
    // A mutation calls out a tick later: give one a chance to, or this check
    // could never fail.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockedAuthFetch).not.toHaveBeenCalledWith("/plan/2", expect.objectContaining({ method: "PATCH" }));
    fireEvent.click(move);

    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith("/plan/2", {
        method: "PATCH",
        body: JSON.stringify({ start_date: "2026-12-20" }),
      }),
    );
  });

  it("takes the date off a plan when the field is emptied", async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === "PATCH")
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ plan_id: 2, start_date: null }) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([WEEK]) });
    });
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const panel = (await screen.findByLabelText("Options for From Dec 3")).closest("details")!;
    fireEvent.change(within(panel).getByLabelText("Start date"), { target: { value: "" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Remove the date" }));
    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith("/plan/2", {
        method: "PATCH",
        body: JSON.stringify({ start_date: null }),
      }),
    );
  });

  it("waits while the date is half-typed instead of offering to remove it", async () => {
    loginUser();
    listPlans([WEEK]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const panel = (await screen.findByLabelText("Options for From Dec 3")).closest("details")!;
    const input = within(panel).getByLabelText("Start date");
    // A browser reports a date with a segment cleared as "" and badInput.
    Object.defineProperty(input, "validity", { configurable: true, value: { badInput: true } });
    fireEvent.change(input, { target: { value: "" } });
    expect(within(panel).queryByRole("button", { name: "Remove the date" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Move to this date" })).toBeDisabled();

    Object.defineProperty(input, "validity", { configurable: true, value: { badInput: false } });
    fireEvent.change(input, { target: { value: "2026-12-20" } });
    expect(within(panel).getByRole("button", { name: "Move to this date" })).toBeEnabled();
  });

  it("clears a failed move's message when the next move starts", async () => {
    loginUser();
    let patches = 0;
    mockedAuthFetch.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === "PATCH") {
        patches += 1;
        // The first fails; the second is still under way.
        return patches === 1
          ? Promise.resolve({ ok: false, status: 422, json: () => Promise.resolve({}) })
          : new Promise(() => {});
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve([WEEK]) });
    });
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const panel = (await screen.findByLabelText("Options for From Dec 3")).closest("details")!;
    fireEvent.change(within(panel).getByLabelText("Start date"), { target: { value: "2019-12-20" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Move to this date" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't update that plan's date.");

    fireEvent.change(within(panel).getByLabelText("Start date"), { target: { value: "2026-12-20" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Move to this date" }));
    await waitFor(() => expect(patches).toBe(2));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("puts the date back and says so when a move fails", async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === "PATCH") return Promise.resolve({ ok: false, status: 422, json: () => Promise.resolve({}) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([WEEK]) });
    });
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const panel = (await screen.findByLabelText("Options for From Dec 3")).closest("details")!;
    fireEvent.change(within(panel).getByLabelText("Start date"), { target: { value: "2019-12-20" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Move to this date" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't update that plan's date.");
    expect(within(panel).getByLabelText("Start date")).toHaveValue("2026-12-03");
  });

  it("closes the menu after an action and leaves the focus on its ⋯ button", async () => {
    loginUser();
    listPlans([WEEK]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const summary = await screen.findByLabelText("Options for From Dec 3");
    const menu = summary.closest("details")!;
    await user.click(summary);
    expect(menu).toHaveProperty("open", true);
    await user.click(within(menu).getByRole("button", { name: "Delete" }));
    expect(menu).toHaveProperty("open", false);
    // The chosen item hid with the panel; the dialog took the focus from the
    // ⋯ button and will hand it back there.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(summary).toHaveFocus();
  });

  it("says so, with a way to try again, when the list fails to load", async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({ ok: false, status: 500, json: () => Promise.resolve({}) });
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your plans.");
    expect(alert).toHaveClass(ui.alert);

    listPlans([WEEK]);
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^From Dec 3/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("names the plan in the delete dialog the way its card does", async () => {
    loginUser();
    listPlans([WEEK, SAMPLE_PLAN]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const week = (await screen.findByLabelText("Options for From Dec 3")).closest("details")!;
    await user.click(within(week).getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "This will permanently delete the plan for Dec 3 to Dec 9 (7 days, 21 meals). This cannot be undone.",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    const undated = screen.getByLabelText(/^Options for Made Mar 10, 2026/).closest("details")!;
    await user.click(within(undated).getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("the plan made Mar 10, 2026 (2 days, 6 meals)");
  });

  it("names the screen in a heading, which a phone keeps for screen readers", async () => {
    loginUser();
    listPlans([SAMPLE_PLAN]);
    const { unmount } = render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    expect(await screen.findByRole("heading", { level: 2, name: "My Plans" })).not.toHaveClass(ui.srOnly);
    unmount();

    // The phone's section switch already says "Meal plans" above it.
    setMobileViewport(true);
    listPlans([SAMPLE_PLAN]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    expect(await screen.findByRole("heading", { level: 2, name: "My Plans" })).toHaveClass(ui.srOnly);
  });

  it("opens the plan when its card is clicked", async () => {
    loginUser();
    const onOpenPlan = vi.fn();
    listPlans([SAMPLE_PLAN]);

    render(<PlanCatalog onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });

    // The detail comes from fetchPlan, not authFetch.
    const planDetail = { plan_id: 1, days: [], shopping_list: [] };
    mockedFetchPlan.mockResolvedValueOnce(planDetail);

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: SAMPLE }));

    await waitFor(() => {
      expect(onOpenPlan).toHaveBeenCalledWith(planDetail, undefined);
    });
  });

  it("opens once however often the card is clicked, and keeps the focus on it meanwhile", async () => {
    loginUser();
    listPlans([SAMPLE_PLAN]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    let finish: (v: unknown) => void = () => {};
    mockedFetchPlan.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    const open = await screen.findByRole("button", { name: SAMPLE });
    await user.click(open);
    await user.click(open);

    expect(mockedFetchPlan).toHaveBeenCalledOnce();
    expect(open).toHaveAttribute("aria-busy", "true");
    expect(open).toHaveTextContent(/Loading\.\.\.$/);
    // Not `disabled`: a browser drops the focus of a button that becomes
    // disabled to <body>. jsdom does not, so the focus check alone could
    // never fail; the enabled one can.
    expect(open).toBeEnabled();
    expect(open).toHaveFocus();
    finish({ plan_id: 1, days: [], shopping_list: [] });
    await waitFor(() => expect(open).toHaveAttribute("aria-busy", "false"));
  });

  it("shows delete confirmation dialog on Delete click", async () => {
    loginUser();
    listPlans([SAMPLE_PLAN]);

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText("Delete")).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByText("Delete"));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Delete this plan?")).toBeInTheDocument();
  });

  // Deleting returns what Finish would. Only a plan still holding food for
  // uncooked meals gets the note: a "cooked" plan has nothing left to return
  // and a "finished" one already returned it.
  it.each([
    ["planned", true],
    ["active", true],
    ["cooked", false],
    ["finished", false],
  ] as const)("says deleting returns the food only when there is some (%s)", async (status, notes) => {
    loginUser();
    listPlans([{ ...SAMPLE_PLAN, status }]);

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await waitFor(() => {
      expect(screen.getByText("Delete")).toBeInTheDocument();
    });
    await userEvent.setup().click(screen.getByText("Delete"));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/this cannot be undone/i);
    if (notes) {
      expect(dialog).toHaveTextContent(
        /Food taken for meals not marked Cooked goes back to your fridge\./,
      );
    } else {
      expect(dialog).not.toHaveTextContent(/fridge/i);
    }
  });

  it("translates the delete note (the dialog is behind a click, so no other Czech test sees it)", async () => {
    loginUser();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    listPlans([{ ...SAMPLE_PLAN, status: "active" }]);

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await waitFor(() => {
      expect(screen.getByText("Smazat")).toBeInTheDocument();
    });
    await userEvent.setup().click(screen.getByText("Smazat"));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/nejsou označená jako uvařená, se vrátí do lednice\./);
    expect(untranslatedEnglishIn(dialog)).toEqual([]);
  });

  it("cancels delete on Cancel click", async () => {
    loginUser();
    listPlans([SAMPLE_PLAN]);

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText("Delete")).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByText("Delete"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("fires the delete mutation when the dialog is confirmed", async () => {
    loginUser();
    listPlans([SAMPLE_PLAN]);
    // DELETE /plan/{id}
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 204,
      json: () => Promise.resolve({}),
    });
    // Refetch after delete (empty list)
    listPlans([]);

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText("Delete")).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByText("Delete"));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith(
        expect.stringContaining("/plan/1"),
        expect.objectContaining({ method: "DELETE" }),
      );
    });
  });

  it("shows an alert, in the brand's alert style, when opening a plan fails", async () => {
    // Previously the failure was swallowed into console.error only; the user
    // clicked Open, nothing happened, no feedback. Its colours are tokens, so
    // the CSS guard (test/cssModules.ts) checks them in both schemes.
    loginUser();
    listPlans([SAMPLE_PLAN]);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const onOpenPlan = vi.fn();
    render(<PlanCatalog onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });

    mockedFetchPlan.mockRejectedValueOnce(new Error("Failed to load plan: 500"));

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: SAMPLE }));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toBe("Couldn't open that plan. Please try again.");
    expect(banner).toHaveClass(ui.alert);
    expect(onOpenPlan).not.toHaveBeenCalled();
  });
});

describe("PlanCatalog, two plans that would read the same", () => {
  beforeEach(() => {
    loginUser();
    useLocaleStore.setState({ locale: DEFAULT_LOCALE });
  });
  const titles = async () =>
    (await screen.findAllByRole("listitem")).map((li) => li.querySelector(`.${styles.title}`)?.textContent);
  // Local times, so the hour on the card is the same wherever the test runs.
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString();

  it("tells two plans from the same day apart by when they were made, on the card, its menu and the dialog", async () => {
    listPlans([
      { ...WEEK, id: 10, created_at: at(2, 14) },
      { ...WEEK, id: 11, created_at: at(2, 9) },
    ]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });

    const [later, earlier] = await titles();
    expect(later).toMatch(/^From Dec 3 · Made Dec 2, 2:05\sPM$/);
    expect(earlier).toMatch(/^From Dec 3 · Made Dec 2, 9:05\sAM$/);
    expect(screen.getByLabelText(/^Options for .*9:05\sAM$/)).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole("button", { name: "Delete" })[1]);
    expect(screen.getByRole("dialog")).toHaveTextContent(/the plan made Dec 2, 9:05\sAM \(7 days, 21 meals\)/);
  });

  it("tells two undated plans made the same day apart by the time, keeping the year", async () => {
    const undated = { ...SAMPLE_PLAN, start_date: null };
    listPlans([
      { ...undated, id: 10, created_at: at(2, 14) },
      { ...undated, id: 11, created_at: at(2, 9) },
    ]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const [later, earlier] = await titles();
    expect(later).toMatch(/^Made Dec 2, 2026, 2:05\sPM$/);
    expect(earlier).toMatch(/^Made Dec 2, 2026, 9:05\sAM$/);
  });

  it("leaves names that already differ alone: another day, a draft beside a plan, a finished one", async () => {
    listPlans([
      { ...WEEK, id: 10 },
      { ...WEEK, id: 11, start_date: "2026-12-04" },
      { ...DRAFT, id: 12, start_date: WEEK.start_date },
      { ...DONE, id: 13, start_date: WEEK.start_date },
      { ...SAMPLE_PLAN, id: 14, created_at: at(1, 9) },
      { ...SAMPLE_PLAN, id: 15, created_at: at(2, 9) },
    ]);
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    expect((await titles()).sort()).toEqual([
      "From Dec 3",
      "From Dec 3",
      "From Dec 3, 2026",
      "From Dec 4",
      "Made Dec 1, 2026",
      "Made Dec 2, 2026",
    ]);
  });
});

describe("PlanCatalog — repeat this week", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE });
    mockedAuthFetch.mockReset();
  });

  it("POSTs the plan's own scheduled date to /repeat", async () => {
    loginUser();
    const scheduled: MealPlanSummary = { ...SAMPLE_PLAN, id: 2, start_date: "2026-08-01" };
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.endsWith("/repeat"))
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ plan_id: 99, start_date: "2026-08-01", days: [], shopping_list: [] }),
        });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([scheduled]) });
    });

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));

    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith("/plan/2/repeat", {
        method: "POST",
        body: JSON.stringify({ start_date: "2026-08-01" }),
      }),
    );
  });

  it("says on the card that a copy is under way, the menu having closed", async () => {
    loginUser();
    const scheduled: MealPlanSummary = { ...SAMPLE_PLAN, id: 2, start_date: "2026-08-01" };
    let finish: (v: unknown) => void = () => {};
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.endsWith("/repeat")) return new Promise((resolve) => (finish = resolve));
      return Promise.resolve({ ok: true, json: () => Promise.resolve([scheduled]) });
    });
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));
    const cardButton = screen.getByRole("button", { name: /^From Aug 1/ });
    await waitFor(() => expect(cardButton).toHaveTextContent(/Copying…$/));
    expect(cardButton).toHaveAttribute("aria-busy", "true");
    finish({ ok: true, status: 200, json: () => Promise.resolve({ plan_id: 99, start_date: "2026-08-01", days: [], shopping_list: [] }) });
    await waitFor(() => expect(cardButton).toHaveAttribute("aria-busy", "false"));
  });

  describe("with diets and allergies set in the planner", () => {
    const setUp = (healthConsent: boolean) => {
      usePreferencesStore.setState({ dietTypes: ["baby_food"], allergens: ["tree_nuts"] });
      vi.spyOn(AuthCtx, "useAuth").mockReturnValue({
        userId: 1,
        healthConsent,
        isDemo: false,
        householdsEnabled: false,
      } as unknown as AuthState);
      mockedAuthFetch.mockImplementation((url: string) =>
        Promise.resolve(
          url.endsWith("/repeat")
            ? { ok: false, status: 409, json: () => Promise.resolve({ detail: "Nut roast may not fit." }) }
            : { ok: true, json: () => Promise.resolve([SAMPLE_PLAN]) },
        ),
      );
      render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    };

    afterEach(() => usePreferencesStore.getState().reset());

    it("sends them, and says why the server refused the copy", async () => {
      setUp(true);
      await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Nut roast may not fit.");
      expect(mockedAuthFetch).toHaveBeenCalledWith("/plan/1/repeat", {
        method: "POST",
        body: JSON.stringify({ start_date: null, diet_types: ["baby_food"], allergens: ["tree_nuts"] }),
      });
    });

    it("holds Repeat and asks for your consent first, as Generate does", async () => {
      setUp(false);
      expect(await screen.findByRole("checkbox", { name: /i consent/i })).not.toBeChecked();
      expect(screen.getByRole("button", { name: /repeat/i })).toBeDisabled();
    });
  });

  describe("in a shared household", () => {
    const shared = (meNeedsConsent = false): Household => ({
      members: [
        { id: 1, email: "me@example.com", profile: null, needs_consent: meNeedsConsent },
        {
          id: 2,
          email: "partner@example.com",
          profile: { diet_types: [], allergens: ["eggs"], avoid_ingredients: [], updated_at: "2026-11-05T10:00:00Z" },
          needs_consent: false,
        },
      ],
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    const repeatBodies = () =>
      mockedAuthFetch.mock.calls
        .filter(([url, opts]) => (opts as { method?: string } | undefined)?.method === "POST" && String(url).endsWith("/repeat"))
        .map(([, opts]) => JSON.parse((opts as { body: string }).body) as Record<string, unknown>);

    function setUp(household: Household, healthConsent = true) {
      vi.spyOn(AuthCtx, "useAuth").mockReturnValue({
        userId: 1,
        healthConsent,
        isDemo: false,
        householdsEnabled: true,
      } as unknown as AuthState);
      vi.mocked(fetchHousehold).mockResolvedValue(household);
      mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
        if (opts?.method === "POST" && url.endsWith("/repeat"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ plan_id: 99, start_date: null, days: [], shopping_list: [] }),
          });
        return Promise.resolve({ ok: true, json: () => Promise.resolve([SAMPLE_PLAN]) });
      });
    }

    afterEach(() => vi.restoreAllMocks());

    it("copies for the members ticked, and sends nobody while everyone is", async () => {
      setUp(shared());
      render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      // The picker belongs to Repeat, and nothing else on this screen.
      expect(await screen.findByText("Who to repeat a plan for")).toBeInTheDocument();
      expect(screen.queryByText("Who's eating")).toBeNull();
      expect(screen.getByText(/which the copy is made for/)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /repeat/i }));
      await waitFor(() => expect(repeatBodies()).toHaveLength(1));
      expect(repeatBodies()[0]).toEqual({ start_date: null });

      await user.click(screen.getByLabelText("partner@example.com"));
      await user.click(screen.getByRole("button", { name: /repeat/i }));
      await waitFor(() => expect(repeatBodies()).toHaveLength(2));
      expect(repeatBodies()[1]).toEqual({ start_date: null, eaters: [1] });
    });

    const openDelete = async (plan: MealPlanSummary) => {
      listPlans([plan]);
      render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
      await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
      return screen.getByRole("dialog");
    };

    it.each([["a running plan", WEEK], ["a finished plan", DONE]])(
      "says that deleting %s takes it from everyone",
      async (_, plan) => {
        setUp(shared());
        const dialog = await openDelete(plan);
        await waitFor(() => expect(dialog).toHaveTextContent("The plan disappears for everyone in your household."));
      },
    );

    it("says of a draft only that someone else may hold it: the others do not see yours", async () => {
      setUp(shared());
      const dialog = await openDelete(DRAFT);
      await waitFor(() => expect(dialog).toHaveTextContent("If someone else in your household has this draft too"));
      expect(dialog).not.toHaveTextContent("everyone in your household");
    });

    it("says nothing of a household to someone alone in theirs", async () => {
      const alone = shared();
      setUp({ ...alone, members: alone.members.slice(0, 1) });
      const dialog = await openDelete(WEEK);
      await waitFor(() => expect(fetchHousehold).toHaveBeenCalled());
      await vi.mocked(fetchHousehold).mock.results[0].value;
      expect(dialog).not.toHaveTextContent(/household/);
    });

    it("asks for your consent when your own saved data needs it, and not once you untick yourself", async () => {
      setUp(shared(true), false);
      render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
      const user = userEvent.setup();

      expect(await screen.findByRole("checkbox", { name: /i consent/i })).not.toBeChecked();
      expect(screen.getByRole("button", { name: /repeat/i })).toBeDisabled();

      await user.click(screen.getByLabelText("me@example.com (you)"));

      expect(screen.queryByRole("checkbox", { name: /i consent/i })).toBeNull();
      expect(screen.getByRole("button", { name: /repeat/i })).toBeEnabled();
    });
  });

  it("hands the COPY to the planner, not the source", async () => {
    // The copy is a draft, reviewed and confirmed in the planner. Handing it
    // there is the whole point; handing back the SOURCE would silently reopen
    // last week's plan instead.
    loginUser();
    const onOpenPlan = vi.fn();
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.endsWith("/repeat"))
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ plan_id: 99, start_date: "2026-08-17", days: [], shopping_list: [] }),
        });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([SAMPLE_PLAN]) });
    });

    render(<PlanCatalog onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));

    await waitFor(() => expect(onOpenPlan).toHaveBeenCalledWith(expect.objectContaining({ plan_id: 99 })));
  });

  it("surfaces a failure instead of silently doing nothing", async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.endsWith("/repeat"))
        return Promise.resolve({ ok: false, status: 422, json: () => Promise.resolve({}) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([SAMPLE_PLAN]) });
    });

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't repeat/i);
  });

  it.each([
    // No consent for the plan's diets.
    [402, "An active subscription is required for this feature."],
    [403, "To use your diets, allergies or ingredients to avoid, first give your consent."],
    // The plan's diets were removed, so the copy could not be screened.
    [409, "This plan's diets, allergies and ingredients to avoid were removed, so it can't be repeated safely."],
    // Everyone eating now avoids more ingredients than one plan can take.
    [422, "Together you have 60 ingredients to avoid, and one plan can take at most 50."],
  ])("shows the server's reason for a %i refusal instead of 'try again'", async (status, detail) => {
    // Retrying cannot fix either; the server's localized detail says what will.
    loginUser();
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.endsWith("/repeat"))
        return Promise.resolve({ ok: false, status, json: () => Promise.resolve({ detail }) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([SAMPLE_PLAN]) });
    });

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(detail);
  });
});

describe("PlanCatalog — repeating an unscheduled plan", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE });
    mockedAuthFetch.mockReset();
  });

  it("sends start_date null when the plan has no date", async () => {
    // The other repeat test covers the scheduled case. This is the deliberate
    // design decision from the PR body — an unset date is legitimate, the copy
    // is simply unscheduled — and it was the case with no coverage. A `""` or
    // omitted field here would 422 on the backend's date validator.
    loginUser();
    const undated: MealPlanSummary = { ...SAMPLE_PLAN, id: 3, start_date: null };
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.endsWith("/repeat"))
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ plan_id: 77, start_date: null, days: [], shopping_list: [] }),
        });
      return Promise.resolve({ ok: true, json: () => Promise.resolve([undated]) });
    });

    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole("button", { name: /repeat/i }));

    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith("/plan/3/repeat", {
        method: "POST",
        body: JSON.stringify({ start_date: null }),
      }),
    );
  });
});

describe("PlanCatalog — finishing a plan (B7)", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  type Init = { method?: string; body?: string };
  const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

  /** The list, then the list as a finish of WEEK leaves it. */
  function serve() {
    let plans: MealPlanSummary[] = [WEEK, SAMPLE_PLAN, DRAFT, DONE];
    mockedAuthFetch.mockImplementation((url: string, opts?: Init) => {
      if (url === "/plan") return json(plans);
      if (url.startsWith(`/plan/${WEEK.id}/finish/preview`)) return json({ returned_meals: 16, past_date: [], fridge_version: "1:5" });
      if (url === `/plan/${WEEK.id}/finish` && opts?.method === "POST") {
        plans = plans.map((p) => (p.id === WEEK.id ? { ...p, status: "finished", finished_at: "2026-12-18T10:00:00Z" } : p));
        return json({ status: "finished", finished_at: "2026-12-18T10:00:00Z", returned_meals: 16 });
      }
      return json({});
    });
  }
  const finishCalls = () => mockedAuthFetch.mock.calls.filter(([url]) => url === `/plan/${WEEK.id}/finish`);

  it("offers Finish on plans in progress only", async () => {
    loginUser();
    serve();
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const menuOf = async (label: RegExp) => (await screen.findByLabelText(label)).closest("details")!;

    expect(within(await menuOf(/^Options for From Dec 3/)).getByRole("button", { name: "Finish" })).toHaveClass(ui.menuItem);
    expect(within(await menuOf(/^Options for Made Mar 10, 2026/)).getByRole("button", { name: "Finish" })).toBeInTheDocument();
    // A draft is not confirmed and a finished plan is done: neither offers it.
    expect(within(await menuOf(/^Options for From Dec 10/)).queryByRole("button", { name: "Finish" })).not.toBeInTheDocument();
    expect(within(await menuOf(/^Options for From Nov 21/)).queryByRole("button", { name: "Finish" })).not.toBeInTheDocument();
  });

  it("opens the finish screen, which finishes nothing until asked", async () => {
    loginUser();
    serve();
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const summary = await screen.findByLabelText(/^Options for From Dec 3/);
    await user.click(summary);
    await user.click(within(summary.closest("details")!).getByRole("button", { name: "Finish" }));

    const dialog = await screen.findByRole("dialog", { name: "Finish Plan" });
    expect(await within(dialog).findByText(/for 16 uncooked meals goes back/)).toBeInTheDocument();
    expect(finishCalls()).toEqual([]);

    // Back finishes nothing and hands the focus back to the ⋯ button.
    await user.click(within(dialog).getByRole("button", { name: "Back without finishing" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(finishCalls()).toEqual([]);
    expect(summary).toHaveFocus();
  });

  it("finishing moves the plan to Finished", async () => {
    loginUser();
    serve();
    render(<PlanCatalog onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const summary = await screen.findByLabelText(/^Options for From Dec 3/);
    await user.click(summary);
    await user.click(within(summary.closest("details")!).getByRole("button", { name: "Finish" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish Plan" });
    await within(dialog).findByText(/for 16 uncooked meals/);

    await user.click(within(dialog).getByRole("button", { name: "Finish Plan" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(finishCalls()).toHaveLength(1);
    const finished = screen.getByRole("region", { name: "Finished" });
    await waitFor(() => expect(within(finished).getByRole("button", { name: /^From Dec 3/ })).toBeInTheDocument());
    // The card moved as a new element, taking the old ⋯ button with it: the
    // focus goes to the moved card's ⋯, not to <body>.
    await waitFor(() => expect(within(finished).getByLabelText(/^Options for From Dec 3/)).toHaveFocus());
  });

  it("a finish made elsewhere closes the screen it left open for that plan", async () => {
    // Every screen stays mounted: the plan list keeps its finish screen while
    // Today (or Start fresh) finishes the same plan. Left open, it would offer
    // answers about a fridge that finish already changed.
    loginUser();
    serve();
    function Elsewhere() {
      const finish = useFinishPlan();
      return <button type="button" onClick={() => finish.mutate({ planId: WEEK.id })}>finish elsewhere</button>;
    }
    render(<><PlanCatalog onOpenPlan={vi.fn()} /><Elsewhere /></>, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const summary = await screen.findByLabelText(/^Options for From Dec 3/);
    await user.click(summary);
    await user.click(within(summary.closest("details")!).getByRole("button", { name: "Finish" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish Plan" });
    await within(dialog).findByText(/for 16 uncooked meals/);

    fireEvent.click(screen.getByRole("button", { name: "finish elsewhere" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(finishCalls()).toHaveLength(1);
  });
});
