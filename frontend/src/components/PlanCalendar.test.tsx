import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { PlanCalendar } from "./PlanCalendar";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { AuthProvider } from "../contexts/AuthContext";
import { setMobileViewport } from "../test/test-utils";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import styles from "./PlanCalendar.module.css";
import { notePlanOpened } from "../hooks/useOpenPlan";
import { dayTitleLabel, todayISO } from "../utils/planDates";
import { checkText } from "../test/contrast";
import { colorValue, type ColorKey } from "../theme/tokens";
import type { CalendarMeal, CalendarPlanEntry, PlanStatus } from "../types";

// vitest runs with css: false, so the rules are read as text.
const sheet = readFileSync(resolve(__dirname, "PlanCalendar.module.css"), "utf8").replace(/\r\n/g, "\n");
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? "" : sheet.slice(at, sheet.indexOf("}", at));
};

vi.mock("../api", () => ({
  authFetch: vi.fn(),
  fetchPlan: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
}));

import { authFetch, fetchPlan } from "../api";

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchPlan = fetchPlan as ReturnType<typeof vi.fn>;

const okJson = (body: unknown) => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve(body),
});


// Every test runs on day 1 of the plan. The calendar opens on that month, so
// the grid (desktop) and the day cards (phone) show the fixture's meals without
// paging; each meal renders once, since the plan rows below carry no names.
const PLAN_START = "2026-12-20";
const PLAN_DAY2 = "2026-12-21";
const TODAY = new Date(2026, 11, 20, 12);

const meal = (name: string, meal_type: string, extra: Partial<CalendarMeal> = {}): CalendarMeal => ({
  name,
  meal_index: 1,
  meal_type,
  cooked: false,
  is_leftover: false,
  source_date: null,
  source_name: null,
  ...extra,
});

// An active plan: day 1's curry is cooked, day 2 is a soup and its same-day
// leftover. Deliberately NOT "Leftovers: Chicken Curry", which would also
// match the /Chicken Curry/ queries.
const CALENDAR: { plans: CalendarPlanEntry[] } = {
  plans: [
    {
      plan_id: 5,
      start_date: PLAN_START,
      status: "active",
      days: [
        { date: PLAN_START, day_index: 1, meals: [meal("Chicken Curry", "hot_dinner", { cooked: true })] },
        {
          date: PLAN_DAY2,
          day_index: 2,
          meals: [
            meal("Tomato Soup", "soup"),
            meal("Leftovers: Tomato Soup", "hot_dinner", {
              meal_index: 2,
              is_leftover: true,
              source_date: PLAN_DAY2,
              source_name: "Tomato Soup",
            }),
          ],
        },
      ],
    },
  ],
};

const withStatus = (status: PlanStatus) => ({ plans: [{ ...CALENDAR.plans[0], status }] });

const PLAN_LIST = [
  {
    id: 5,
    created_at: "2026-08-01T00:00:00Z",
    days: 2,
    meals_per_day: 1,
    people_count: 2,
    start_date: PLAN_START,
    status: "active",
    total_meals: 3, meals_to_cook: 3,
    cooked_meals: 1,
    finished_at: null,
  },
];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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

function routeDefault(calendar: unknown = CALENDAR) {
  mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
    if (url === "/config") return Promise.resolve(okJson({}));
    if (url.startsWith("/plan/calendar")) return Promise.resolve(okJson(calendar));
    if (url === "/plan") return Promise.resolve(okJson(PLAN_LIST));
    if (opts?.method === "PATCH")
      return Promise.resolve(okJson({ plan_id: 5, start_date: "2026-08-20" }));
    return Promise.resolve(okJson({}));
  });
}

beforeEach(() => {
  // Only the date is faked: the timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TODAY);
  localStorage.clear();
  mockedAuthFetch.mockReset();
  mockedFetchPlan.mockReset();
});
afterEach(() => vi.useRealTimers());

// TEST DATA colliding with UI words, not missed translations: the fixture's
// meals are named "Tomato Soup" and "Leftovers: Tomato Soup", which hold the
// English words of these keys. See test/i18nAssertions.ts on why short values
// collide.
const IGNORED_FIXTURE_KEYS = [
  "mealType.soup",
  "meal.leftovers",
  "meal.leftoversShort",
  "meal.leftoversFromTitle",
  "calendar.leftoverFromName",
] as const;

/** The text colour of each meal state's chip against every ground it can sit
 *  on, in both schemes. A transparent chip (or row word) takes its cell's
 *  ground: the surface in the month, the page outside it and on the phone's
 *  day cards. The module guard skips transparent backgrounds, so this is the
 *  only check that sees those pairs. */
function chipTextFailures(css: string): string[] {
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
  };
  const key = (cssVar: string) =>
    cssVar.slice(2).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) as ColorKey;
  const failures: string[] = [];
  for (const state of ["draft", "planned", "cooked", "notCooked"]) {
    const body = rule(`.${state}`);
    const fg = /(?<![-\w])color: var\((--[a-z-]+)\)/.exec(body)?.[1];
    const bg = /background: (?:transparent|var\((--[a-z-]+)\))/.exec(body);
    if (!fg || !bg) {
      failures.push(`.${state}: no text colour and background`);
      continue;
    }
    const grounds = bg[1] ? [bg[1]] : ["--surface", "--bg"];
    for (const scheme of ["light", "dark"] as const) {
      for (const ground of grounds) {
        const r = checkText(colorValue(scheme, key(fg)), colorValue(scheme, key(ground)), 12);
        if (!r.passes) failures.push(`.${state} [${scheme}] ${fg} on ${ground} = ${r.ratio}:1`);
      }
    }
  }
  return failures;
}

const chip = (name: RegExp) => screen.getByRole("button", { name });

describe("PlanCalendar", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it("a month that did not load is said so, not called empty, and can be read again", async () => {
    loginUser();
    mockedAuthFetch.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your plans.");
    expect(screen.queryByText(/No scheduled plans/)).toBeNull();

    routeDefault();
    await userEvent.click(within(alert).getByRole("button"));
    expect(await screen.findByRole("button", { name: /Chicken Curry/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();

    // A later read that fails keeps the month, and says nothing over it.
    const failed = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    mockedAuthFetch.mockImplementation(failed);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(failed).toHaveBeenCalledWith(expect.stringContaining("/plan/calendar")));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    focusManager.setFocused(undefined);
    expect(screen.getByRole("button", { name: /Chicken Curry/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves no untranslated English when switched to Czech, populated AND empty", async () => {
    // WITH plans: the chips, the status tag and the open button only exist in
    // that branch, and the tag and button shipped untranslated because this
    // test used to render the logged-out shell where `plans` stays [].
    loginUser();
    routeDefault();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const populated = render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await screen.findByRole("button", { name: /Chicken Curry/ });
    expect(untranslatedEnglishIn(populated.container, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);
    populated.unmount();

    // …and the empty-month sentence, which the populated render hides.
    routeDefault({ plans: [] });
    const empty = render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(screen.getByText(/nejsou naplánované/)).toBeInTheDocument());
    expect(untranslatedEnglishIn(empty.container, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);
  });

  it("leaves no untranslated English on a phone's day cards", async () => {
    setMobileViewport(true);
    loginUser();
    routeDefault(withStatus("finished"));
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { container } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByRole("button", { name: /Chicken Curry/ });
    expect(untranslatedEnglishIn(container, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);
  });

  it("declines the month for the sentence but not for the heading", async () => {
    // The same month renders in two grammatical roles on this one screen, and
    // untranslatedEnglishIn cannot see the difference — both forms are Czech.
    // The heading is standalone (nominative, "srpen 2026"); the empty-state
    // sentence follows "V" and needs the locative ("v srpnu 2026"). Getting
    // this wrong is invisible to every other guard in the suite.
    loginUser();
    routeDefault({ plans: [] });
    useLocaleStore.setState({ locale: "cs", explicit: true });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });

    const sentence = await screen.findByText(/nejsou naplánované/);
    const monthNow = new Date().getMonth();
    // září is the one month whose two forms coincide, so it can never fail this
    // — skip rather than assert something vacuous when the suite runs in Sept.
    if (monthNow !== 8) {
      expect(sentence.textContent).not.toMatch(
        /\bV (leden|únor|březen|duben|květen|červen|červenec|srpen|říjen|listopad|prosinec)\b/,
      );
    }
    expect(sentence.textContent).toMatch(
      /\bV (lednu|únoru|březnu|dubnu|květnu|červnu|červenci|srpnu|září|říjnu|listopadu|prosinci) \d{4}/,
    );
    // And the heading keeps the standalone form.
    expect(
      screen.getByText(
        /^(leden|únor|březen|duben|květen|červen|červenec|srpen|září|říjen|listopad|prosinec) \d{4}$/,
      ),
    ).toBeInTheDocument();
  });

  it("shows an empty state when nothing is scheduled", async () => {
    loginUser();
    routeDefault({ plans: [] });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await waitFor(() =>
      expect(screen.getByText(/No scheduled plans/i)).toBeInTheDocument(),
    );
  });

  it("opens a plan (fetch + onOpenPlan) from its row's Open, on no meal in particular", async () => {
    loginUser();
    routeDefault();
    mockedFetchPlan.mockResolvedValue({
      plan_id: 5,
      start_date: PLAN_START,
      days: [],
      shopping_list: [],
    });
    const onOpenPlan = vi.fn();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={onOpenPlan} />, {
      wrapper: createWrapper(),
    });

    const open = await screen.findByRole("button", { name: /^open$/i });
    // The ink button of D-Calendar.
    expect(open).toHaveClass(styles.open);
    await user.click(open);

    await waitFor(() => expect(mockedFetchPlan).toHaveBeenCalledWith(5));
    expect(onOpenPlan).toHaveBeenCalledWith(
      expect.objectContaining({ plan_id: 5 }),
      undefined,
    );
  });

  it("opens a chip's plan on that meal: its day and its place in the day", async () => {
    loginUser();
    routeDefault();
    mockedFetchPlan.mockResolvedValue({ plan_id: 5, start_date: PLAN_START, days: [], shopping_list: [] });
    const onOpenPlan = vi.fn();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: /: Leftovers: Tomato Soup/ }));
    await waitFor(() => expect(mockedFetchPlan).toHaveBeenCalledWith(5));
    // Day 2 of the plan (1-based on the wire), its second meal: both 0-based here.
    expect(onOpenPlan).toHaveBeenCalledWith(
      expect.objectContaining({ plan_id: 5 }),
      { planId: 5, day: 1, meal: 1 },
    );
  });

  it("opens a chip on its own meal_index, not its place in the list", async () => {
    loginUser();
    // Meal 2 of the day is gone: the second chip is meal 3 (index 2 here).
    routeDefault({
      plans: [{
        ...CALENDAR.plans[0],
        days: [{
          date: PLAN_START,
          day_index: 1,
          meals: [meal("Porridge", "sweet_breakfast"), meal("Goulash", "hot_dinner", { meal_index: 3 })],
        }],
      }],
    });
    mockedFetchPlan.mockResolvedValue({ plan_id: 5, start_date: PLAN_START, days: [], shopping_list: [] });
    const onOpenPlan = vi.fn();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: /: Goulash/ }));
    await waitFor(() =>
      expect(onOpenPlan).toHaveBeenCalledWith(
        expect.objectContaining({ plan_id: 5 }),
        { planId: 5, day: 0, meal: 2 },
      ),
    );
  });

  it("drops its open when a newer one starts elsewhere (the sidebar sits beside it)", async () => {
    loginUser();
    routeDefault();
    let resolve: (plan: unknown) => void = () => {};
    mockedFetchPlan.mockReturnValue(new Promise((r) => { resolve = r; }));
    const onOpenPlan = vi.fn();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: /^open$/i }));
    await waitFor(() => expect(mockedFetchPlan).toHaveBeenCalledWith(5));
    act(() => notePlanOpened());
    await act(async () => {
      resolve({ plan_id: 5, start_date: PLAN_START, days: [], shopping_list: [] });
    });
    expect(onOpenPlan).not.toHaveBeenCalled();
  });

  it("reschedules a plan via the date input (PATCH)", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });

    const input = await screen.findByLabelText(/start of plan 5/i);
    fireEvent.change(input, { target: { value: "2026-08-20" } });

    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith("/plan/5", {
        method: "PATCH",
        body: JSON.stringify({ start_date: "2026-08-20" }),
      }),
    );
  });

  it("surfaces a reschedule failure instead of failing silently", async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((url: string, opts?: { method?: string }) => {
      if (url === "/config") return Promise.resolve(okJson({}));
      if (url.startsWith("/plan/calendar")) return Promise.resolve(okJson(CALENDAR));
      if (url === "/plan") return Promise.resolve(okJson(PLAN_LIST));
      if (opts?.method === "PATCH")
        return Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({}) });
      return Promise.resolve(okJson({}));
    });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });

    const input = await screen.findByLabelText(/start of plan 5/i);
    fireEvent.change(input, { target: { value: "2026-08-20" } });

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/Couldn't reschedule/i),
    );
    // After the card, never above it: the card and its Open button stay put.
    // (Re-queried: the failed input remounts on the server's date.)
    const card = screen.getByLabelText(/start of plan 5/i).closest(`.${styles.plan}`)!;
    expect(card.compareDocumentPosition(screen.getByRole("alert")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("navigates months (the label changes on Next)", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await screen.findByRole("button", { name: /Chicken Curry/ });

    // The month is the screen's heading, and it changes on Next.
    const heading = screen.getByRole("heading", { level: 2 });
    const before = heading.textContent;
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /next month/i }));
    expect(heading.textContent).not.toBe(before);
    expect(screen.getByRole("region", { name: heading.textContent! })).toBeInTheDocument();
  });

  it("draws the month as a grid of cells: the ground outside it, an ink pill today", async () => {
    loginUser();
    routeDefault();
    const { container } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByRole("button", { name: /Chicken Curry/ });
    const cells = container.querySelectorAll(`.${styles.cell}`);
    expect(cells).toHaveLength(42);
    expect(container.querySelectorAll(`.${styles.today}`)).toHaveLength(1);
    // A 6x7 grid always shows days of the months either side.
    expect(container.querySelectorAll(`.${styles.outside}`).length).toBeGreaterThan(0);
    expect(moduleRule(".outside")).toMatch(/background: var\(--bg\);/);
    // Never dimmed: an opacity on the cell dims the chip buttons inside it too
    // (2.33:1 shipped that way), and no guard but the browser sees it.
    expect(sheet).not.toMatch(/opacity\s*:/);
    expect(moduleRule(".today .date")).toMatch(/background: var\(--fg\);\s+color: var\(--bg\);/);
    // 1px lines between cells: the grid's colour through its gaps.
    expect(moduleRule(".grid")).toMatch(/gap: 1px;[\s\S]*background: var\(--line\);/);
  });

  it("names every meal status in a legend, so a chip's colour is never all it says", async () => {
    loginUser();
    routeDefault();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const legend = screen.getByRole("list", { name: "Stav jídla" });
    const items = within(legend).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "Uvařeno",
      "Naplánováno",
      "Návrh ke schválení",
      "Neuvařeno",
      "↻Ze zbytků",
    ]);
    const looks = [styles.cooked, styles.planned, styles.draft, styles.notCooked];
    looks.forEach((look, i) => expect(items[i].querySelector(`.${styles.swatch}`)).toHaveClass(look));
    await screen.findByRole("button", { name: /Chicken Curry/ });
  });

  it("gives each meal its own chip and status: the cooked one ticked, the rest planned", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const curry = await screen.findByRole("button", { name: /Chicken Curry/ });
    // One chip per meal, not one per plan and day: day 2 has two.
    const day2 = screen.getByRole("button", { name: /: Tomato Soup$/ }).parentElement!;
    expect(within(day2).getAllByRole("button")).toHaveLength(2);

    expect(curry).toHaveClass(styles.chip, styles.cooked);
    expect(curry).toHaveTextContent(/^✓Chicken Curry$/);
    // The name says what the colour and the tick do (D-Calendar's aria).
    expect(curry).toHaveAccessibleName(`${dayTitleLabel(PLAN_START, 0, "en")}, hot dinner, cooked: Chicken Curry`);
    expect(chip(/: Tomato Soup$/)).toHaveClass(styles.planned);
    expect(chip(/: Tomato Soup$/)).toHaveAccessibleName(`${dayTitleLabel(PLAN_DAY2, 0, "en")}, soup, planned: Tomato Soup`);
    // The plan's own status stays on its row below, as a word.
    expect(screen.getByText("active", { selector: `.${styles.status}` })).toHaveClass(styles.active);

    // jsdom applies no cascade, so the order is checked in the sheet: a base
    // rule after the status looks wins the tie and erases their borders.
    const firstLook = sheet.indexOf(".draft {");
    expect(firstLook).toBeLessThan(sheet.indexOf(".planned {"));
    for (const base of [".swatch {", ".chip {", ".rowWord {", ".status {"]) {
      expect(sheet.indexOf(base), base).toBeGreaterThan(-1);
      // lastIndexOf: a second copy further down would win the tie too.
      expect(sheet.lastIndexOf(base), base).toBeLessThan(firstLook);
    }
    // Finished is a dashed edge you can see (board: 1px dashed fgMuted).
    expect(moduleRule(".finished")).toMatch(/border-color: var\(--fg-muted\);[\s\S]*border-style: dashed;/);
  });

  it("marks a leftover with its arrow and keeps where it came from in the title and name", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const leftover = await screen.findByRole("button", { name: /: Leftovers: Tomato Soup/ });
    expect(leftover).toHaveTextContent(/^↻Leftovers: Tomato Soup$/);
    expect(leftover.title).toMatch(/^Leftovers: Tomato Soup \(leftovers from .+ Tomato Soup\)$/);
    expect(leftover.getAttribute("aria-label")).toContain(leftover.title);
  });

  it("wraps a long name, then an ellipsis, and keeps all of it in the title and the name", async () => {
    const long = "Slow-roasted pork shoulder with caramelised onions, apple and a mustard gravy";
    loginUser();
    routeDefault({
      plans: [{ ...CALENDAR.plans[0], days: [{ date: PLAN_START, day_index: 1, meals: [meal(long, "hot_dinner")] }] }],
    });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const button = await screen.findByRole("button", { name: new RegExp(`: ${long}$`) });
    expect(button).toHaveAttribute("title", long);
    expect(button.querySelector(`.${styles.chipName}`)).toHaveTextContent(long);
    // One line cut three meals that all start with "Mediterranean" to the same
    // word, and two lines left two "Mediterranean Roasted ..." alike on a
    // 110px chip; the phone's rows are wider. `anywhere` breaks a single word
    // wider than the cell instead of letting it run out.
    for (const [name, lines] of [[".chipName", 3], [".rowName", 2]] as const) {
      expect(moduleRule(name), name).toMatch(/overflow: hidden;\s+overflow-wrap: anywhere;/);
      expect(moduleRule(name), name).toMatch(new RegExp(`display: -webkit-box;\\s+-webkit-box-orient: vertical;\\s+-webkit-line-clamp: ${lines};`));
      expect(moduleRule(name), name).not.toMatch(/white-space/);
    }
    // One line keeps the board's 24px; more make the chip taller.
    expect(moduleRule(".chip")).toMatch(/^\s+min-height: 24px;/m);
    expect(moduleRule(".chip")).not.toMatch(/^\s+height:/m);
  });

  it("starts the name's first line with the tick or the arrow, so the second line has the whole chip", async () => {
    // Beside the name, the glyph indented the second line too: at 1280px that
    // left 60px, and "Mediterranean" alone filled both lines.
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const curry = await screen.findByRole("button", { name: /Chicken Curry/ });
    const leftover = chip(/: Leftovers: Tomato Soup/);
    for (const [button, glyph] of [[curry, "✓"], [leftover, "↻"]] as const) {
      const first = button.querySelector(`.${styles.chipName}`)!.firstElementChild;
      expect(first).toHaveClass(styles.glyph);
      expect(first).toHaveTextContent(glyph);
      expect(first).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("says a scheduled plan whose days are over has ended, not that it runs or is planned", async () => {
    loginUser();
    const tag = () => screen.getByText(/./, { selector: `.${styles.plan} .${styles.status}` });
    const show = async (status: PlanStatus, now: Date) => {
      vi.setSystemTime(now);
      routeDefault(withStatus(status));
      const view = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
      await screen.findByRole("button", { name: /Chicken Curry/ });
      return view;
    };
    const lastDay = new Date(2026, 11, 21, 12);
    const dayAfter = new Date(2026, 11, 22, 12);

    const running = await show("active", lastDay);
    expect(tag()).toHaveTextContent(/^active$/);
    running.unmount();

    for (const status of ["active", "planned"] as const) {
      const ended = await show(status, dayAfter);
      expect(tag()).toHaveTextContent(/^ended$/);
      expect(tag()).toHaveClass(styles.notCooked);
      expect(tag()).not.toHaveClass(styles[status]);
      ended.unmount();
    }
    // Every meal cooked stays true after the last day, and a draft is a draft.
    for (const status of ["cooked", "draft", "finished"] as const) {
      const kept = await show(status, dayAfter);
      expect(tag()).toHaveTextContent(new RegExp(`^${status}$`));
      kept.unmount();
    }
  });

  it("draws your draft's chips dashed, and names them a draft, which the dashes cannot", async () => {
    loginUser();
    routeDefault(withStatus("draft"));
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const curry = await screen.findByRole("button", { name: /draft to approve: Chicken Curry$/ });
    // A draft has no entries, so nothing in it is cooked: no tick, whatever the flag.
    expect(curry).toHaveClass(styles.chip, styles.draft);
    expect(chip(/draft to approve: Tomato Soup$/)).toHaveClass(styles.draft);
    // The plan row below says it in words, in the same look.
    expect(screen.getByText("draft", { selector: `.${styles.status}` })).toHaveClass(styles.draft);
    // Board: transparent, 1px dashed fgMuted (jsdom applies no CSS: read the sheet).
    expect(moduleRule(".draft")).toMatch(
      /border-color: var\(--fg-muted\);\s+border-style: dashed;\s+background: transparent;\s+color: var\(--fg\);/,
    );
  });

  it("names a draft's chip in Czech", async () => {
    loginUser();
    routeDefault(withStatus("draft"));
    useLocaleStore.setState({ locale: "cs", explicit: true });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const curry = await screen.findByRole("button", { name: /návrh ke schválení: Chicken Curry$/ });
    expect(curry).toHaveAccessibleName(`${dayTitleLabel(PLAN_START, 0, "cs")}, teplá večeře, návrh ke schválení: Chicken Curry`);
  });

  it("marks a finished plan's uncooked meals not cooked, and keeps its cooked one cooked", async () => {
    loginUser();
    routeDefault(withStatus("finished"));
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    expect(await screen.findByRole("button", { name: /cooked: Chicken Curry$/ })).toHaveClass(styles.cooked);
    expect(chip(/, not cooked: Tomato Soup$/)).toHaveClass(styles.notCooked);
  });

  it("keeps every chip's text readable on the cell and on the page, in both schemes", () => {
    expect(chipTextFailures(sheet)).toEqual([]);
    // Negative control: a muted line colour for the text fails on both grounds.
    const broken = sheet.replace(
      /(\.notCooked \{[^}]*?)color: var\(--fg-muted\);/,
      "$1color: var(--line);",
    );
    expect(broken).not.toBe(sheet);
    expect(chipTextFailures(broken)).toHaveLength(4);
  });

  it("keeps the start field at 44px and names it in Czech", async () => {
    loginUser();
    routeDefault();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    // The name starts with the visible label (WCAG 2.5.3): "Začátek" by voice works.
    const input = await screen.findByLabelText("Začátek jídelníčku 5");
    expect(input).toHaveClass(styles.startInput);
    expect(input.closest("label")).toHaveTextContent(/^Začátek/);
    // index.css floors phone fields at min-height 40px !important; a height wins.
    expect(moduleRule(".startInput")).toMatch(/^\s+height: 44px;/m);
  });
});

describe("PlanCalendar on a phone", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    setMobileViewport(true);
  });

  it("has no legend and no grid, but a card per day with meals and the plans below", async () => {
    loginUser();
    routeDefault();
    const { container } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByRole("button", { name: /Chicken Curry/ });
    expect(screen.queryByRole("list", { name: "Meal status" })).not.toBeInTheDocument();
    expect(container.querySelector(`.${styles.grid}`)).toBeNull();
    expect(container.firstElementChild).toHaveClass(styles.phone);
    const cards = container.querySelectorAll(`.${styles.dayCard}`);
    // The date alone: on the 20th and 21st of a month its card also says "Today".
    expect([...cards].map((c) => c.querySelector(`h3 .${styles.dayName}`)!.textContent)).toEqual([
      dayTitleLabel(PLAN_START, 0, "en"),
      dayTitleLabel(PLAN_DAY2, 0, "en"),
    ]);
    // The plan rows still move a start date and open a plan.
    expect(screen.getByLabelText(/start of plan 5/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^open$/i })).toBeInTheDocument();
  });

  it("shows a meal as type / name / status word, with no word for a plain planned meal", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const curry = await screen.findByRole("button", { name: /Chicken Curry/ });
    expect(curry).toHaveTextContent(/^Hot dinnerChicken CurryCooked$/);
    expect(curry.querySelector(`.${styles.rowName}`)).toHaveClass(styles.rowDone);
    expect(curry.querySelector(`.${styles.rowWord}`)).toHaveClass(styles.cooked);
    // 44px rows, though the board draws 20px lines: each one is a tap target.
    expect(moduleRule(".row")).toMatch(/min-height: 44px;/);

    expect(chip(/: Tomato Soup$/)).toHaveTextContent(/^SoupTomato Soup$/);
    const leftover = chip(/: Leftovers: Tomato Soup/);
    expect(leftover).toHaveTextContent(/^Hot dinner↻ Leftovers: Tomato SoupFrom leftovers$/);
    expect(leftover).toHaveAccessibleName(/planned: Leftovers: Tomato Soup \(leftovers from/);
  });

  it("says of leftovers whether they were eaten, not cooked", async () => {
    const over = (cooked: boolean) => ({
      plans: [{
        ...CALENDAR.plans[0], status: "finished" as const,
        days: [{ date: PLAN_DAY2, day_index: 2, meals: [meal("Soup again", "hot_dinner", { cooked, is_leftover: true, source_date: PLAN_START, source_name: "Soup" })] }],
      }],
    });
    for (const [cooked, word] of [[true, "Eaten"], [false, "Not eaten"]] as const) {
      loginUser();
      routeDefault(over(cooked));
      const { unmount } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
      const row = await screen.findByRole("button", { name: new RegExp(`, ${word.toLowerCase()}: Soup again`) });
      expect(row.querySelector(`.${styles.rowWord}`)).toHaveTextContent(word);
      unmount();
    }
  });

  it("says Draft and Not cooked in words on the rows", async () => {
    loginUser();
    routeDefault(withStatus("draft"));
    const draft = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const word = (await screen.findByRole("button", { name: /Chicken Curry/ })).querySelector(`.${styles.rowWord}`);
    expect(word).toHaveTextContent("Draft");
    expect(word).toHaveClass(styles.draft);
    draft.unmount();

    routeDefault(withStatus("finished"));
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const soup = await screen.findByRole("button", { name: /: Tomato Soup$/ });
    expect(soup.querySelector(`.${styles.rowWord}`)).toHaveTextContent("Not cooked");
  });

  it("marks today's card with the primary edge and an ink Today tag", async () => {
    const today = todayISO();
    loginUser();
    routeDefault({
      plans: [{ ...CALENDAR.plans[0], start_date: today, days: [{ date: today, day_index: 1, meals: [meal("Chicken Curry", "hot_dinner")] }] }],
    });
    const { container } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByRole("button", { name: /Chicken Curry/ });
    const card = container.querySelector(`.${styles.dayCard}`)!;
    expect(card).toHaveClass(styles.todayCard);
    expect(card).toHaveAttribute("aria-current", "date");
    expect(within(card as HTMLElement).getByText("Today")).toHaveClass(styles.todayTag);
    expect(moduleRule(".todayCard")).toMatch(/border-color: var\(--primary\);\s+background: var\(--surface\);/);
    expect(moduleRule(".todayTag")).toMatch(/background: var\(--fg\);\s+color: var\(--bg\);/);
  });

  it("lists only the shown month's days", async () => {
    loginUser();
    routeDefault();
    const user = userEvent.setup();
    const { container } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByRole("button", { name: /Chicken Curry/ });
    // The same window answer, a month on: none of its days are in that month.
    await user.click(screen.getByRole("button", { name: /next month/i }));
    await waitFor(() => expect(container.querySelectorAll(`.${styles.dayCard}`)).toHaveLength(0));
  });

  it("opens a row's plan on that meal", async () => {
    loginUser();
    routeDefault();
    mockedFetchPlan.mockResolvedValue({ plan_id: 5, start_date: PLAN_START, days: [], shopping_list: [] });
    const onOpenPlan = vi.fn();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={onOpenPlan} />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole("button", { name: /Chicken Curry/ }));
    await waitFor(() =>
      expect(onOpenPlan).toHaveBeenCalledWith(
        expect.objectContaining({ plan_id: 5 }),
        { planId: 5, day: 0, meal: 0 },
      ),
    );
  });
});
