import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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


/**
 * Fixture dates in the month AFTER today, as YYYY-MM-DD.
 *
 * These used to hardcode a fixed August-2026 start. The calendar opens on the
 * CURRENT month, so while today was earlier than that the plan rendered only in
 * the agenda list and the /Chicken Curry/ assertions matched exactly one node.
 * The moment the real clock reached that month the same plan ALSO rendered in
 * the month grid, two nodes matched, and three tests began failing in a file
 * nobody had touched — a time bomb that fires on a date, not on a change.
 *
 * Deriving from today keeps the plan outside the default grid, so the
 * assertions stay single-match whenever the suite runs. Chosen over
 * vi.setSystemTime, which needs fake timers and would fight userEvent/waitFor
 * in this file.
 *
 * ⚠️ THE DAY MUST BE 15 OR LATER. monthMatrix() always emits a 6x7 = 42-cell
 * grid rewound to THE LOCALE'S FIRST WEEKDAY — Sunday under `en`, Monday under
 * `cs` — and PlanCalendar renders a chip for EVERY cell; `inMonth` only changes
 * styling, not whether the meal name is in the DOM. So the current month's grid
 * spills into next month by
 *
 *     42 - offsetOfFirst - daysInMonth
 *
 * where offsetOfFirst is how far the 1st sits after the locale's first weekday.
 * That still peaks at 42 - 0 - 28 = 14 whichever weekday starts the week: the
 * worst case is a 28-day February whose 1st IS the first weekday, and one
 * exists for both conventions (Feb 2026 opens on a Sunday, Feb 2021 opened on a
 * Monday). So the margin below survived this file gaining a `cs` case.
 * Days 1-14 of next month can therefore land in a rendered cell and make the
 * /Chicken Curry/ assertions multi-match again — the same failure this helper
 * exists to prevent, re-triggered by calendar SHAPE instead of a literal.
 * Day 15+ is the only month-shape-independent safe zone; 20/21 leaves margin.
 */
function nextMonthDay(day: number): string {
  const now = new Date();
  // Day 1 of next month, then set the day — never overflows (no 31 Feb).
  const d = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  d.setDate(day);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

const PLAN_START = nextMonthDay(20);
const PLAN_DAY2 = nextMonthDay(21);

const CALENDAR = {
  plans: [
    {
      plan_id: 5,
      start_date: PLAN_START,
      status: "planned",
      days: [
        // CalendarMeal objects, not name strings. Day 2 is leftovers of day 1
        // so every render path (grid chip, agenda, title) is exercised.
        {
          date: PLAN_START,
          day_index: 1,
          meals: [
            {
              name: "Chicken Curry",
              is_leftover: false,
              source_date: null,
              source_name: null,
            },
          ],
        },
        {
          date: PLAN_DAY2,
          day_index: 2,
          meals: [
            {
              name: "Tomato Soup",
              is_leftover: false,
              source_date: null,
              source_name: null,
            },
            // Same-day leftover of the soup (valid: an earlier slot the same
            // day). Deliberately NOT "Leftovers: Chicken Curry" — that would
            // also match the existing /Chicken Curry/ assertions and make them
            // ambiguous, which is a fixture problem, not a real one.
            {
              name: "Leftovers: Tomato Soup",
              is_leftover: true,
              source_date: PLAN_DAY2,
              source_name: "Tomato Soup",
            },
          ],
        },
      ],
    },
  ],
};

const PLAN_LIST = [
  {
    id: 5,
    created_at: "2026-08-01T00:00:00Z",
    days: 2,
    meals_per_day: 1,
    people_count: 2,
    start_date: PLAN_START,
    status: "planned",
    total_meals: 2,
    cooked_meals: 0,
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
  localStorage.clear();
  mockedAuthFetch.mockReset();
  mockedFetchPlan.mockReset();
});

// TEST DATA colliding with UI words, not missed translations: the fixture's
// meals are named "Tomato Soup" and "Leftovers: Tomato Soup", and its
// meal_type_label is the English "Soup" (the component correctly prefers the
// server's label). See test/i18nAssertions.ts on why short values collide.
const IGNORED_FIXTURE_KEYS = [
  "mealType.soup",
  "meal.leftovers",
  "meal.leftoversShort",
  "meal.leftoversFromTitle",
] as const;

describe("PlanCalendar", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it("leaves no untranslated English when switched to Czech, populated AND empty", async () => {
    // WITH plans: the status chip and the open button only exist in that
    // branch, and both shipped untranslated because this test used to render
    // the logged-out shell where `plans` stays [].
    loginUser();
    routeDefault();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const populated = render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(screen.getByText(/Chicken Curry/)).toBeInTheDocument());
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

  it("lists scheduled plans with their meals", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await waitFor(() =>
      expect(screen.getByText(/Chicken Curry/)).toBeInTheDocument(),
    );
    // The window month nav is present.
    expect(screen.getByRole("button", { name: /next month/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /previous month/i })).toBeInTheDocument();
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

  it("opens a plan (fetch + onOpenPlan) when its entry is clicked", async () => {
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

    await screen.findByText(/Chicken Curry/);
    const open = screen.getByRole("button", { name: /^open$/i });
    // The ink button of D-Calendar.
    expect(open).toHaveClass(styles.open);
    await user.click(open);

    await waitFor(() => expect(mockedFetchPlan).toHaveBeenCalledWith(5));
    expect(onOpenPlan).toHaveBeenCalledWith(
      expect.objectContaining({ plan_id: 5 }),
      expect.objectContaining({ id: 5 }),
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
    await screen.findByText(/Chicken Curry/);
    await user.click(screen.getByRole("button", { name: /^open$/i }));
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

  it("hides the weekday grid on mobile (agenda fallback) but keeps the list", async () => {
    setMobileViewport(true);
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await waitFor(() =>
      expect(screen.getByText(/Chicken Curry/)).toBeInTheDocument(),
    );
    // The desktop 7-column weekday header row is not rendered on mobile.
    expect(screen.queryByText("Sun")).not.toBeInTheDocument();
  });

  it("navigates months (the label changes on Next)", async () => {
    loginUser();
    routeDefault();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, {
      wrapper: createWrapper(),
    });
    await screen.findByText(/Chicken Curry/);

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
    await screen.findByText(/Chicken Curry/);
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

  it("names every status in a legend, so a chip's colour is never all it says", async () => {
    loginUser();
    routeDefault();
    useLocaleStore.setState({ locale: "cs", explicit: true });
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    const legend = screen.getByRole("list", { name: "Stav jídelníčku" });
    const items = within(legend).getAllByRole("listitem");
    // Five since drafts joined the calendar (B1), the draft first.
    expect(items).toHaveLength(5);
    expect(items[0].querySelector(`.${styles.draft}`)).not.toBeNull();
    expect(items[0]).toHaveTextContent("návrh");
    expect(items[1].querySelector(`.${styles.planned}`)).not.toBeNull();
    expect(items[4].querySelector(`.${styles.finished}`)).not.toBeNull();
    await screen.findAllByText(/Chicken Curry/);
  });

  it("gives a chip its plan's status look, and the plan card the same tag", async () => {
    loginUser();
    routeDefault();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByText(/Chicken Curry/);
    // The fixture sits next month: page there so the grid shows its chips.
    await user.click(screen.getByRole("button", { name: /next month/i }));
    const chip = (await screen.findAllByRole("button", { name: /Chicken Curry/ }))[0];
    expect(chip).toHaveClass(styles.chip, styles.planned);
    const tag = screen.getByText("planned", { selector: `.${styles.status}` });
    expect(tag).toHaveClass(styles.planned);
    // jsdom applies no cascade, so the order is checked in the sheet: a base
    // rule after the status looks wins the tie and erases their borders.
    const firstLook = sheet.indexOf(".draft {");
    expect(firstLook).toBeLessThan(sheet.indexOf(".planned {"));
    for (const base of [".swatch {", ".chip {", ".status {"]) {
      expect(sheet.indexOf(base), base).toBeGreaterThan(-1);
      // lastIndexOf: a second copy further down would win the tie too.
      expect(sheet.lastIndexOf(base), base).toBeLessThan(firstLook);
    }
    // Finished is a dashed edge you can see (board: 1px dashed fgMuted).
    expect(moduleRule(".finished")).toMatch(/border-color: var\(--fg-muted\);[\s\S]*border-style: dashed;/);
  });

  it("draws your draft's chip dashed, and names it a draft to a screen reader, which the border cannot", async () => {
    loginUser();
    routeDefault({ plans: [{ ...CALENDAR.plans[0], status: "draft" }] });
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByText(/Chicken Curry/);
    await user.click(screen.getByRole("button", { name: /next month/i }));

    const chip = await screen.findByRole("button", { name: "Draft: Chicken Curry" });
    expect(chip).toHaveClass(styles.chip, styles.draft);
    expect(screen.getByRole("button", { name: "Draft: Tomato Soup, Leftovers: Tomato Soup" })).toHaveClass(styles.draft);
    // The plan card below says it in words, in the same look.
    expect(screen.getByText("draft", { selector: `.${styles.status}` })).toHaveClass(styles.draft);
    // Board: transparent, 1px dashed fgMuted (jsdom applies no CSS: read the sheet).
    expect(moduleRule(".draft")).toMatch(
      /border-color: var\(--fg-muted\);\s+border-style: dashed;\s+background: transparent;\s+color: var\(--fg\);/,
    );
  });

  it("names a plan's chip by its meals only: the label is for drafts", async () => {
    loginUser();
    routeDefault();
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByText(/Chicken Curry/);
    await user.click(screen.getByRole("button", { name: /next month/i }));
    const chip = (await screen.findAllByRole("button", { name: /Chicken Curry/ }))[0];
    expect(chip).not.toHaveAttribute("aria-label");
  });

  it("names a draft's chip in Czech", async () => {
    loginUser();
    routeDefault({ plans: [{ ...CALENDAR.plans[0], status: "draft" }] });
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const user = userEvent.setup();
    render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByText(/Chicken Curry/);
    await user.click(screen.getByRole("button", { name: /další měsíc/i }));
    expect(await screen.findByRole("button", { name: "Návrh: Chicken Curry" })).toHaveClass(styles.draft);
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

  it("has no legend and no grid on a phone, where the list is the whole calendar", async () => {
    setMobileViewport(true);
    loginUser();
    routeDefault();
    const { container } = render(<PlanCalendar onOpenPlan={vi.fn()} />, { wrapper: createWrapper() });
    await screen.findByText(/Chicken Curry/);
    expect(screen.queryByRole("list", { name: "Plan status" })).not.toBeInTheDocument();
    expect(container.querySelector(`.${styles.grid}`)).toBeNull();
    expect(container.firstElementChild).toHaveClass(styles.phone);
  });
});

describe("fixture-date invariant", () => {
  it("keeps the fixture past the grid's maximum spill into next month", () => {
    // monthMatrix() emits a fixed 6x7 grid rewound to Sunday, and every cell
    // renders its chips, so the current month can show up to
    //   42 - weekday(1st) - daysInMonth
    // days of the NEXT month — peaking at 42 - 0 - 28 = 14. A fixture on day
    // 1..14 can therefore appear in the default grid AND the agenda list, which
    // is exactly the multi-match failure this file was fixed for. Guard the
    // invariant rather than trusting a comment.
    const MAX_SPILL = 14;
    for (const iso of [PLAN_START, PLAN_DAY2]) {
      expect(Number(iso.slice(-2))).toBeGreaterThan(MAX_SPILL);
    }
  });

  it("worst-case month shape really does spill 14 days", () => {
    // Proves MAX_SPILL above rather than asserting it from memory: February in
    // a non-leap year starting on a Sunday is the extreme.
    let worst = 0;
    for (let year = 2026; year < 2046; year++) {
      for (let month = 0; month < 12; month++) {
        const first = new Date(year, month, 1);
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        worst = Math.max(worst, 42 - first.getDay() - daysInMonth);
      }
    }
    expect(worst).toBe(14);
  });
});
