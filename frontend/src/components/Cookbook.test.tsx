import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Cookbook } from "./Cookbook";
import styles from "./Cookbook.module.css";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { setMobileViewport } from "../test/test-utils";
import { CookTimerProvider } from "../contexts/CookTimerContext";
import { usePreferencesStore } from "../store/usePreferencesStore";

// How many eat follows from the household (headCount); alone here.
let signedIn = { userId: 1, householdsEnabled: false, healthConsent: true };
vi.mock("../contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("../contexts/AuthContext")>()),
  useAuth: () => signedIn,
}));
vi.mock("./Rests", () => ({ RestButton: ({ mealEntryId }: { mealEntryId: number }) => <span>{`Left of ${mealEntryId}`}</span> }));
vi.mock("../api", () => ({
  authFetch: vi.fn(),
  cookRecipe: vi.fn(),
  fetchHousehold: vi.fn(),
  fetchCookTemperatures: vi.fn(),
}));

import { authFetch, cookRecipe, fetchCookTemperatures, fetchHousehold } from "../api";

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedCookRecipe = vi.mocked(cookRecipe);

// vitest runs with css: false, so the look is checked in the sheet's text.
const sheet = readFileSync(resolve(__dirname, "Cookbook.module.css"), "utf8").replace(/\r\n/g, "\n");
/** One rule's body. Throws on a missing selector, so an assertion on it can
 *  never pass vacuously against an empty string. */
const rule = (selector: string) => {
  const at = sheet.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule ${selector}`);
  return sheet.slice(at, sheet.indexOf("}", at));
};

function createWrapper(queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
})) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CookTimerProvider>{children}</CookTimerProvider>
    </QueryClientProvider>
  );
}

const TWO_RECIPES = {
  total: 2,
  items: [
    {
      meal_entry_id: 1,
      name: "Chicken Curry",
      meal_type: "main_course",
      meal_type_label: "Main Course",
      total_time_minutes: 35,
      ingredients: [
        { name: "chicken breast", quantity_grams: 300, is_spice: false },
        { name: "curry powder", quantity_grams: 5, is_spice: true },
      ],
      steps: ["Dice chicken", "Cook with curry"],
      created_at: "2026-04-01T10:00:00Z",
      cooked_at: null,
    },
    {
      meal_entry_id: 2,
      name: "Tomato Soup",
      meal_type: "soup",
      meal_type_label: "Soup",
      total_time_minutes: 20,
      ingredients: [{ name: "tomato", quantity_grams: 400, is_spice: false }],
      steps: ["Simmer", "Blend"],
      created_at: "2026-04-02T10:00:00Z",
      cooked_at: null,
    },
  ],
};

const listOk = { ok: true, status: 200, json: () => Promise.resolve(TWO_RECIPES) };

// TEST DATA that collides with a short UI word, not missed translations: the
// shared fixture's meal_type_label is the English "Soup" (the component
// correctly prefers the server's label). Short labels like this are the cost
// of the 4-character floor, see test/i18nAssertions.ts.
const IGNORED_FIXTURE_KEYS = ["mealType.soup"] as const;

const deletes = () =>
  mockedAuthFetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE");

beforeEach(() => {
  mockedAuthFetch.mockReset();
  mockedAuthFetch.mockResolvedValue(listOk);
  mockedCookRecipe.mockReset();
  vi.mocked(fetchCookTemperatures).mockResolvedValue({ lines: [] });
  localStorage.clear();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  // Pinned so the servings stepper's default (which mirrors this) is the same
  // in every test regardless of run order; a few tests override it.
  usePreferencesStore.setState({ peopleCount: 2 });
  setMobileViewport(false);
});

describe("Cookbook", () => {
  it("leaves no untranslated English in Czech: list, recipe and the remove dialog, on both devices", async () => {
    for (const mobile of [false, true]) {
      setMobileViewport(mobile);
      useLocaleStore.setState({ locale: "cs", explicit: true });
      const { container, unmount } = render(<Cookbook />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      await screen.findByRole("button", { name: /^Chicken Curry/ });
      expect(untranslatedEnglishIn(container, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Odebrat Chicken Curry z kuchařky" }));
      await waitFor(() => expect(screen.getByText(/Recept z režimu Uvařit hned už vrátit nepůjde/)).toBeInTheDocument());
      expect(untranslatedEnglishIn(document.body, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Zrušit" }));

      await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
      await waitFor(() => expect(screen.getByRole("heading", { name: "Tomato Soup" })).toBeInTheDocument());
      expect(screen.getByText("Suroviny")).toBeInTheDocument();
      expect(untranslatedEnglishIn(container, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);
      unmount();
    }
  });

  it("counts the saved recipes in Czech plural forms", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    render(<Cookbook />, { wrapper: createWrapper() });
    expect(await screen.findByText("2 uložené recepty")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Kuchařka" })).toBeInTheDocument();
  });

  it("groups the recipes by meal type, and names each heart by its recipe", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    await screen.findByRole("button", { name: /^Chicken Curry/ });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Main Course",
      "Soup",
      // The recipe beside the list.
      "Chicken Curry",
    ]);
    expect(screen.getByRole("button", { name: "Remove Tomato Soup from cookbook" })).toHaveClass(styles.heart);
  });

  it("on a desktop reads the first recipe beside the list, and the one picked after", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const curry = await screen.findByRole("button", { name: /^Chicken Curry/ });
    expect(curry).toHaveAttribute("aria-pressed", "true");
    const recipe = screen.getByRole("article", { name: "Chicken Curry" });
    expect(within(recipe).getByText("chicken breast")).toBeInTheDocument();
    expect(within(recipe).getByText("300 g")).toBeInTheDocument();
    expect(within(recipe).getByText("Dice chicken")).toBeInTheDocument();
    // Today's recipe look: numbered steps, ingredient rows.
    expect(within(recipe).getByText("01")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Chicken Curry" })).not.toBeInTheDocument();
    expect(curry).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /^Tomato Soup/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows a servings stepper defaulted to the planner's people count, which scales only what's shown", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const recipe = await screen.findByRole("article", { name: "Chicken Curry" });
    expect(within(recipe).getByRole("spinbutton", { name: "Servings" })).toHaveValue(2);
    expect(within(recipe).getByText("300 g")).toBeInTheDocument();

    await user.click(within(recipe).getByRole("button", { name: "More servings" }));
    expect(within(recipe).getByRole("spinbutton", { name: "Servings" })).toHaveValue(3);
    expect(within(recipe).getByText("450 g")).toBeInTheDocument();
    // The spice itself is still shown, just with no amount next to it (as always).
    expect(within(recipe).getByText("curry powder")).toBeInTheDocument();

    // A different recipe starts back at the default, not the last pick's adjustment.
    await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
    const soup = screen.getByRole("article", { name: "Tomato Soup" });
    expect(within(soup).getByRole("spinbutton", { name: "Servings" })).toHaveValue(2);
    expect(within(soup).getByText("400 g")).toBeInTheDocument();
  });

  it.each([
    [0, 1],
    [12, 10],
  ])("clamps a stored peopleCount of %i to %i, and still shows the unscaled amount at that default", async (stored, clamped) => {
    usePreferencesStore.setState({ peopleCount: stored });
    render(<Cookbook />, { wrapper: createWrapper() });
    const recipe = await screen.findByRole("article", { name: "Chicken Curry" });
    expect(within(recipe).getByRole("spinbutton", { name: "Servings" })).toHaveValue(clamped);
    // Unscaled (300 g), not NaN and not scaled down/up by the clamp.
    expect(within(recipe).getByText("300 g")).toBeInTheDocument();
  });

  it("cooks the recipe's own stored grams even after the servings display was adjusted", async () => {
    mockedCookRecipe.mockResolvedValue({
      id: 99, day_index: 1, meal_index: 1, name: "Tomato Soup", meal_type: "soup", cooked_at: "2026-12-18T12:00:00Z", is_favorite: false,
    });
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    const recipe = screen.getByRole("article", { name: "Tomato Soup" });
    await user.click(within(recipe).getByRole("button", { name: "More servings" }));
    expect(within(recipe).getByText("600 g")).toBeInTheDocument();

    await user.click(within(recipe).getByRole("button", { name: "Start cooking" }));
    const dialog = screen.getByRole("dialog", { name: "Tomato Soup" });
    await user.click(within(dialog).getByRole("button", { name: /^Next/ }));
    await user.click(within(dialog).getByRole("button", { name: "Mark as cooked" }));

    await waitFor(() => expect(mockedCookRecipe).toHaveBeenCalledTimes(1));
    expect(mockedCookRecipe.mock.calls[0][0]).toMatchObject({
      recipe: { ingredients: [{ name: "tomato", quantity_grams: 400, is_spice: false }] },
    });
  });

  it("copies the whole recipe as text, name, time, every ingredient and the numbered steps", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await screen.findByRole("button", { name: /^Chicken Curry/ });
    await user.click(screen.getByRole("button", { name: "Copy recipe as text" }));
    expect(await navigator.clipboard.readText()).toBe(
      "Chicken Curry\n35 min\n\nIngredients\n- chicken breast: 300 g\n- curry powder: 5 g\n\nSteps\n1. Dice chicken\n2. Cook with curry",
    );
  });

  // An app's built-in browser (a tapped ad opens in one) may refuse the
  // Clipboard API. Copy did nothing there, without a word.
  it.each([
    ["the older way works", true, "Copied ✓"],
    ["the older way fails too", false, "Could not copy"],
  ])("when the clipboard is refused and %s, the button says how it went", async (_label, works, text) => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Copy recipe as text" });
    const refused = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("", "NotAllowedError"));
    document.execCommand = vi.fn(() => works);
    try {
      await user.click(button);
      await waitFor(() => expect(button).toHaveTextContent(text));
      expect(document.querySelector("textarea")).toBeNull();
    } finally {
      refused.mockRestore();
      Reflect.deleteProperty(document, "execCommand");
    }
  });

  it("the copied label from one recipe never lingers onto the next", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Copy recipe as text" });
    await user.click(button);
    await waitFor(() => expect(button).toHaveTextContent("Copied ✓"));
    await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
    expect(screen.getByRole("button", { name: "Copy recipe as text" }).textContent).toBe("Copy");
  });

  it("draws the picked row on the surface with an ink edge, and the hearts in the brand green", () => {
    expect(rule(".open[aria-pressed=\"true\"]")).toMatch(/border-color: var\(--line-strong\)/);
    expect(rule(".open[aria-pressed=\"true\"]")).toMatch(/background: var\(--surface\)/);
    expect(rule(".heart")).toMatch(/color: var\(--primary-text\)/);
    expect(rule(".heart")).toMatch(/width: 44px/);
    expect(rule(".searchInput")).toMatch(/height: 44px/);
  });

  it("on a phone opens a recipe in the list's place, and Back returns focus to its row", async () => {
    setMobileViewport(true);
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));

    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    const back = screen.getByRole("button", { name: "Back to the cookbook" });
    expect(back).toHaveFocus();

    await user.click(back);
    expect(screen.getByRole("searchbox", { name: "Search recipes" })).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Tomato Soup/ })).toHaveFocus();
  });

  it("on a phone shows the list alone, its groups counted, and no row as a toggle", async () => {
    setMobileViewport(true);
    render(<Cookbook />, { wrapper: createWrapper() });
    const row = await screen.findByRole("button", { name: /^Chicken Curry/ });
    expect(row).not.toHaveAttribute("aria-pressed");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByText("Main Course · 1")).toBeInTheDocument();
    expect(screen.getByText("2 saved recipes")).toBeInTheDocument();
    expect(screen.getByText(/puts these into your plans now and then/)).toBeInTheDocument();
  });

  it("searches after the typing stops", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.type(await screen.findByRole("searchbox", { name: "Search recipes" }), "soup");
    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith(expect.stringContaining("q=soup")),
    );
    expect(mockedAuthFetch).not.toHaveBeenCalledWith(expect.stringContaining("q=s&"));
  });

  it("says when nothing matches the search", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await screen.findByRole("button", { name: /^Chicken Curry/ });
    mockedAuthFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({ total: 0, items: [] }) });
    await user.type(screen.getByRole("searchbox"), "zzz");
    expect(await screen.findByText("No recipes match your search.")).toBeInTheDocument();
  });

  it("renders empty-state copy when the cookbook is empty", async () => {
    mockedAuthFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({ total: 0, items: [] }) });
    render(<Cookbook />, { wrapper: createWrapper() });
    await waitFor(() => screen.getByText(/Your cookbook is empty/));
    expect(screen.queryByText(/into your plans now and then/)).toBeNull();
    expect(screen.getByText(/Tap the heart on a recipe and you'll find it here/)).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("opens a confirm dialog from a row's heart and only deletes after confirm", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Remove Chicken Curry from cookbook" }));

    const confirmDialog = await screen.findByRole("dialog", { name: /Remove from cookbook/i });
    expect(within(confirmDialog).getByText(/Remove "Chicken Curry"/)).toBeInTheDocument();
    expect(deletes()).toEqual([]);

    await user.click(within(confirmDialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deletes().map(([url]) => url)).toEqual(["/cookbook/1"]));
  });

  it("cancels removal and leaves the cookbook untouched", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Remove Chicken Curry from cookbook" }));
    const confirmDialog = await screen.findByRole("dialog", { name: /Remove from cookbook/i });
    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deletes()).toEqual([]);
  });

  it("on a phone, Escape in the confirm dialog closes the dialog only; the next one goes back to the list", async () => {
    setMobileViewport(true);
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    await user.click(screen.getByRole("button", { name: "Remove from cookbook" }));
    await screen.findByRole("dialog", { name: /Remove from cookbook/i });

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Tomato Soup/ })).toHaveFocus();
  });

  it("on a phone, Escape while a removal runs leaves the recipe and its dialog open", async () => {
    setMobileViewport(true);
    mockedAuthFetch.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === "DELETE" ? new Promise(() => {}) : Promise.resolve(listOk),
    );
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    await user.click(screen.getByRole("button", { name: "Remove from cookbook" }));
    const confirmDialog = await screen.findByRole("dialog", { name: /Remove from cookbook/i });
    await user.click(within(confirmDialog).getByRole("button", { name: "Remove" }));
    await within(confirmDialog).findByText("Removing…");

    await user.keyboard("{Escape}");
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("on a desktop, a search that leaves out the picked recipe shows its first match instead", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();

    mockedAuthFetch.mockResolvedValue({
      ok: true, status: 200, json: () => Promise.resolve({ total: 1, items: [TWO_RECIPES.items[0]] }),
    });
    await user.type(screen.getByRole("searchbox"), "curry");
    expect(await screen.findByRole("article", { name: "Chicken Curry" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Tomato Soup" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Chicken Curry/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the last results on screen while a new search runs, and claims nothing about it until it answers", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await screen.findByRole("button", { name: /^Chicken Curry/ });
    let answer: (value: unknown) => void = () => {};
    mockedAuthFetch.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));

    await user.type(screen.getByRole("searchbox"), "zzz");
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith(expect.stringContaining("q=zzz")));
    expect(screen.getByRole("button", { name: /^Chicken Curry/ })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Chicken Curry" })).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();

    await act(async () => answer({ ok: true, status: 200, json: () => Promise.resolve({ total: 0, items: [] }) }));
    expect(await screen.findByText("No recipes match your search.")).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    // A longer search on top of an empty answer: "no matches" belongs to the
    // last query, so it waits for this one.
    await user.type(screen.getByRole("searchbox"), "q");
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith(expect.stringContaining("q=zzzq")));
    expect(screen.queryByText("No recipes match your search.")).not.toBeInTheDocument();
  });

  it("keeps the recipe beside the list in view, scrolling inside when tall", () => {
    const recipe = rule(".recipe");
    expect(recipe).toMatch(/position: sticky/);
    expect(recipe).toMatch(/top: 16px;/);
    expect(recipe).toMatch(/align-self: flex-start/);
    expect(recipe).toMatch(/max-height: calc\(100vh - 32px\)/);
    expect(recipe).toMatch(/box-sizing: border-box/);
    expect(recipe).toMatch(/overflow-y: auto/);
  });

  // jsdom does no layout: place the recipe at `recipeTop`, the list's bottom at 700.
  const layout = (recipeTop: number) =>
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const top = this.tagName === "ARTICLE" ? recipeTop : 0;
      const bottom = this.classList.contains(styles.list) ? 700 : top;
      return { top, bottom, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });

  it("on a desktop scrolls a pick into view where the recipe wrapped below the list", async () => {
    layout(760);
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await screen.findByRole("article", { name: "Chicken Curry" });
    expect(scroll).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(scroll.mock.contexts[0]).toBe(screen.getByRole("article", { name: "Tomato Soup" }));
  });

  it("on a desktop leaves the page alone when the recipe sits beside the list", async () => {
    layout(120);
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("opens each recipe at its top, though the pane keeps one element", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const pane = await screen.findByRole("article", { name: "Chicken Curry" });
    let top = 0;
    Object.defineProperty(pane, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    pane.scrollTop = 240;

    await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBe(pane);
    expect(top).toBe(0);
  });

  it("crossing to a phone with a pick opens its recipe with focus on Back", async () => {
    const { rerender } = render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));

    setMobileViewport(true);
    rerender(<Cookbook />);
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to the cookbook" })).toHaveFocus();
  });

  it("on a phone, Escape aimed at another layer leaves the recipe open", async () => {
    setMobileViewport(true);
    render(<><Cookbook /><input aria-label="another layer" /></>, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    screen.getByRole("textbox", { name: "another layer" }).focus();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
  });

  it("on a phone, Escape with focus nowhere goes back to the list", async () => {
    setMobileViewport(true);
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("on a phone, Escape still goes back to the list while a dialog waits on a hidden screen", async () => {
    setMobileViewport(true);
    // Both ways a dialog waits hidden: a ModalShell inside its hidden screen,
    // and a ConfirmDialog, drawn on <body>, carrying hidden itself (a remove
    // question left open on the fridge, then Back).
    render(
      <>
        <Cookbook />
        <div hidden>
          <div role="dialog" aria-modal="true" aria-label="Feedback">pending</div>
        </div>
        <div role="dialog" aria-modal="true" aria-label="Remove ingredient?" hidden>
          pending
        </div>
      </>,
      { wrapper: createWrapper() },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    (document.activeElement as HTMLElement).blur();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("on a phone, Escape leaves the recipe open while another dialog is open, wherever focus fell", async () => {
    setMobileViewport(true);
    render(<><Cookbook /><div role="dialog" aria-modal="true" aria-label="feedback">form</div></>, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    (document.activeElement as HTMLElement).blur();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
  });

  it("crossing back to a desktop focuses the picked recipe's row", async () => {
    setMobileViewport(true);
    const { rerender } = render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));

    setMobileViewport(false);
    rerender(<Cookbook />);
    expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Tomato Soup/ })).toHaveFocus();
  });

  it("a phone removal that finishes on a desktop leaves no focus target for a later crossing", async () => {
    setMobileViewport(true);
    let finish: (value: unknown) => void = () => {};
    mockedAuthFetch.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === "DELETE" ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(listOk),
    );
    const { rerender } = render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    await user.click(screen.getByRole("button", { name: "Remove from cookbook" }));
    const confirmDialog = await screen.findByRole("dialog", { name: /Remove from cookbook/i });
    await user.click(within(confirmDialog).getByRole("button", { name: "Remove" }));

    setMobileViewport(false);
    rerender(<Cookbook />);
    await act(async () => finish({ ok: true, status: 204, json: async () => ({}) }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    setMobileViewport(true);
    rerender(<Cookbook />);
    expect(screen.getByRole("searchbox")).not.toHaveFocus();
  });

  it("opens the recipe a search switches the pane to at its top", async () => {
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const pane = await screen.findByRole("article", { name: "Chicken Curry" });
    let top = 0;
    Object.defineProperty(pane, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    pane.scrollTop = 240;

    mockedAuthFetch.mockResolvedValue({
      ok: true, status: 200, json: () => Promise.resolve({ total: 1, items: [TWO_RECIPES.items[1]] }),
    });
    await user.type(screen.getByRole("searchbox"), "soup");
    expect(await screen.findByRole("article", { name: "Tomato Soup" })).toBe(pane);
    expect(top).toBe(0);
  });

  it("crossing to a phone after a desktop removal moves no focus", async () => {
    const { rerender } = render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
    await user.click(screen.getByRole("button", { name: "Remove from cookbook" }));
    const confirmDialog = await screen.findByRole("dialog", { name: /Remove from cookbook/i });
    await user.click(within(confirmDialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("article", { name: "Chicken Curry" })).toBeInTheDocument();

    setMobileViewport(true);
    rerender(<Cookbook />);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox")).not.toHaveFocus();
  });

  it("removes the recipe it shows from its own button; a phone then lands on the search", async () => {
    setMobileViewport(true);
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Chicken Curry/ }));
    await user.click(screen.getByRole("button", { name: "Remove from cookbook" }));
    const confirmDialog = await screen.findByRole("dialog", { name: /Remove from cookbook/i });
    await user.click(within(confirmDialog).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
    expect(deletes().map(([url]) => url)).toEqual(["/cookbook/1"]);
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("says a failed removal in the user's language, not the request's", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    mockedAuthFetch.mockImplementation((_url: string, init?: RequestInit) =>
      Promise.resolve(init?.method === "DELETE" ? { ok: false, status: 500, json: async () => ({}) } : listOk),
    );
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Odebrat Chicken Curry z kuchařky" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(within(confirmDialog).getByRole("button", { name: "Odebrat" }));
    expect(await within(confirmDialog).findByText("Recept se nepodařilo odebrat. Zkuste to znovu.")).toBeInTheDocument();
    expect(within(confirmDialog).queryByText(/failed/i)).not.toBeInTheDocument();
  });

  it("a failed background refresh shows no error over a good list", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(<Cookbook />, { wrapper: createWrapper(queryClient) });
    await screen.findByRole("button", { name: /^Chicken Curry/ });

    mockedAuthFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["cookbook"] });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.queryByText(/failed to load cookbook/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Chicken Curry/ })).toBeInTheDocument();
  });

  it("the load failing with no list to show still says so", async () => {
    mockedAuthFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    render(<Cookbook />, { wrapper: createWrapper() });
    expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load cookbook/i);
  });

  it.each([false, true])("says whose allergies it does not check now, also over an open recipe (phone: %s)", async (mobile) => {
    const alone = signedIn;
    signedIn = { userId: 1, householdsEnabled: true, healthConsent: true };
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [
        { id: 1, email: "me@example.com", profile: null, needs_consent: false },
        { id: 2, email: "partner@example.com", profile: null, needs_consent: true },
      ],
      invites: [], max_members: 6, max_live_invites: 3,
    });
    setMobileViewport(mobile);
    try {
      render(<Cookbook />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      expect(await screen.findByText(/must avoid, or can't use it.*partner@example.com/)).toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
      expect(screen.getByText(/must avoid, or can't use it.*partner@example.com/)).toBeInTheDocument();
    } finally {
      signedIn = alone;
    }
  });

  it.each([false, true])("warns about an allergy saved in the household since, on that recipe only (phone: %s)", async (mobile) => {
    const warn = (allergen: string, ingredient: string, source = "ingredient") => ({ allergen, label: "x", ingredient, source });
    mockedAuthFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        total: 2,
        items: [
          { ...TWO_RECIPES.items[0], allergen_warnings: [] },
          {
            ...TWO_RECIPES.items[1],
            allergen_warnings: [warn("milk", "cream"), warn("milk", "butter"), warn("milk", "Melt the butter", "step"), warn("eggs", "Beat in one egg", "step")],
          },
        ],
      }),
    });
    setMobileViewport(mobile);
    render(<Cookbook />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Chicken Curry/ }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    if (mobile) await user.click(screen.getByRole("button", { name: "Back to the cookbook" }));
    await user.click(screen.getByRole("button", { name: /^Tomato Soup/ }));
    const note = within(screen.getByRole("article", { name: "Tomato Soup" })).getByRole("note");
    expect(note).toHaveTextContent("Watch out, someone in your household avoids this: Milk / dairy, Eggs.");
    expect(within(note).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "cream", "butter", "In a step: Beat in one egg",
    ]);
  });

  describe("cooking a saved recipe (B5)", () => {
    const SOUP_KEY = "cookmode:cookbook:2";
    const COOKED = { id: 99, day_index: 1, meal_index: 1, name: "Tomato Soup", meal_type: "soup", cooked_at: "2026-12-18T12:00:00Z", is_favorite: false };

    /** The soup open in cook mode, on its last step. */
    async function cookTheSoup(mobile: boolean) {
      setMobileViewport(mobile);
      render(<Cookbook />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: /^Tomato Soup/ }));
      await user.click(within(screen.getByRole("article", { name: "Tomato Soup" })).getByRole("button", { name: "Start cooking" }));
      const dialog = screen.getByRole("dialog", { name: "Tomato Soup" });
      await user.click(within(dialog).getByRole("button", { name: /^Next/ }));
      return { user, dialog };
    }

    it("offers Start cooking first and Remove after, as board D-Cookbook draws them", async () => {
      render(<Cookbook />, { wrapper: createWrapper() });
      const recipe = await screen.findByRole("article", { name: "Chicken Curry" });
      const names = within(recipe).getAllByRole("button").map((b) => b.textContent);
      expect(names.indexOf("Start cooking")).toBeGreaterThanOrEqual(0);
      expect(names.indexOf("Start cooking")).toBeLessThan(names.indexOf("Remove from cookbook"));
    });

    it.each([false, true])("cooks it through Cook Now's endpoint, which debits the fridge (phone: %s)", async (mobile) => {
      usePreferencesStore.setState({ peopleCount: 3 });
      mockedCookRecipe.mockResolvedValue(COOKED);
      const { user, dialog } = await cookTheSoup(mobile);
      expect(localStorage.getItem(SOUP_KEY)).not.toBeNull();

      await user.click(within(dialog).getByRole("button", { name: "Mark as cooked" }));
      await waitFor(() => expect(mockedCookRecipe).toHaveBeenCalledTimes(1));
      expect(mockedCookRecipe.mock.calls[0][0]).toEqual({
        meal_type: "soup",
        // The planner's people count: the recipe's grams are what is debited.
        people_count: 3,
        taste_preferences: [],
        avoid_ingredients: [],
        ingredients_to_use: [],
        stock_only: false,
        note: null,
        recipe: {
          name: "Tomato Soup",
          meal_type: "soup",
          meal_type_label: "Soup",
          total_time_minutes: 20,
          ingredients: [{ name: "tomato", quantity_grams: 400, is_spice: false }],
          steps: ["Simmer", "Blend"],
        },
        generation_id: null,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByText("✓ Cooked")).toHaveFocus();
      expect(screen.getByText(`Left of ${COOKED.id}`)).toBeInTheDocument(); // the meal just cooked, not the recipe
      expect(localStorage.getItem(SOUP_KEY)).toBeNull();
      // Still in the cookbook, to cook again.
      expect(screen.getByRole("button", { name: "Start cooking" })).toBeInTheDocument();
    });

    it("sends an unknown meal type as a main course, the stored one on the recipe", async () => {
      const unknown = { ...TWO_RECIPES.items[1], meal_type: "elevenses", meal_type_label: "" };
      mockedAuthFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({ total: 1, items: [unknown] }) });
      mockedCookRecipe.mockResolvedValue(COOKED);
      const { user, dialog } = await cookTheSoup(false);
      await user.click(within(dialog).getByRole("button", { name: "Mark as cooked" }));
      await waitFor(() => expect(mockedCookRecipe).toHaveBeenCalledTimes(1));
      expect(mockedCookRecipe.mock.calls[0][0]).toMatchObject({ meal_type: "main_course", recipe: { meal_type: "elevenses" } });
    });

    it("keeps cook mode and its step for a retry when marking it cooked fails", async () => {
      mockedCookRecipe.mockRejectedValue(new Error("Recipe cook failed"));
      const { user, dialog } = await cookTheSoup(false);
      await user.click(within(dialog).getByRole("button", { name: "Mark as cooked" }));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(
        "Couldn't mark as cooked. Check your connection and try again.",
      );
      expect(screen.getByRole("dialog", { name: "Tomato Soup" })).toBe(dialog);
      expect(localStorage.getItem(SOUP_KEY)).not.toBeNull();
      expect(screen.queryByText("✓ Cooked")).not.toBeInTheDocument();
    });

    it("closing cook mode records nothing, keeps the step and gives focus back to Start cooking", async () => {
      const { user, dialog } = await cookTheSoup(true);
      await user.click(within(dialog).getByRole("button", { name: "Close cooking mode" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockedCookRecipe).not.toHaveBeenCalled();
      expect(localStorage.getItem(SOUP_KEY)).not.toBeNull();
      expect(screen.getByRole("button", { name: "Start cooking" })).toHaveFocus();
      // The phone is still on the recipe it cooked from.
      expect(screen.getByRole("article", { name: "Tomato Soup" })).toBeInTheDocument();
    });

    it("offers no cook mode for a recipe without steps", async () => {
      const stepless = { ...TWO_RECIPES.items[0], steps: [] };
      mockedAuthFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({ total: 1, items: [stepless] }) });
      render(<Cookbook />, { wrapper: createWrapper() });
      const recipe = await screen.findByRole("article", { name: "Chicken Curry" });
      expect(within(recipe).queryByRole("button", { name: "Start cooking" })).not.toBeInTheDocument();
      expect(within(recipe).getByRole("button", { name: "Remove from cookbook" })).toBeInTheDocument();
    });
  });

  describe("past the first page", () => {
    const OATS = {
      meal_entry_id: 3,
      name: "Overnight Oats",
      meal_type: "sweet_breakfast",
      meal_type_label: "Breakfast",
      total_time_minutes: 5,
      ingredients: [{ name: "oats", quantity_grams: 80, is_spice: false }],
      steps: ["Soak overnight"],
      created_at: "2026-03-01T10:00:00Z",
      cooked_at: null,
    };
    const page = (items: unknown[], next_offset: number | null, total = 3) => ({
      ok: true, status: 200, json: () => Promise.resolve({ total, items, next_offset }),
    });
    const fail = { ok: false, status: 500, json: async () => ({}) };
    /** The first page holds the two recipes, the second answers `second`. */
    const serve = (second: () => unknown) =>
      mockedAuthFetch.mockImplementation((url: string) =>
        Promise.resolve(url.includes("offset=2") ? second() : page(TWO_RECIPES.items, 2)),
      );

    it("reaches every recipe with Show more, then focuses the first new row and drops the button", async () => {
      // The second page repeats the soup, as when a partner saves a recipe
      // between two loads and the offsets shift: it shows once, and the count
      // is the newer page's.
      serve(() => page([TWO_RECIPES.items[1], OATS], null, 4));
      render(<Cookbook />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      await screen.findByRole("button", { name: /^Chicken Curry/ });
      expect(mockedAuthFetch).toHaveBeenCalledWith("/cookbook?limit=50&offset=0");
      expect(screen.getByText("3 saved recipes")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Overnight Oats/ })).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Show more recipes" }));
      // From the offset the server handed back, not from the items counted.
      expect(mockedAuthFetch).toHaveBeenCalledWith("/cookbook?limit=50&offset=2");
      const oats = await screen.findByRole("button", { name: /^Overnight Oats/ });
      // Breakfast sorts first, so the new row lands above the old ones.
      expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent).slice(0, 3)).toEqual([
        "Breakfast",
        "Main Course",
        "Soup",
      ]);
      expect(oats).toHaveFocus();
      expect(screen.getAllByRole("button", { name: /^Tomato Soup/ })).toHaveLength(1);
      expect(screen.getByText("4 saved recipes")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Show more recipes" })).not.toBeInTheDocument();
    });

    it("says a failed load in Czech and keeps Show more, focused, to retry", async () => {
      useLocaleStore.setState({ locale: "cs", explicit: true });
      let second: unknown = fail;
      serve(() => second);
      const { container } = render(<Cookbook />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      const more = await screen.findByRole("button", { name: "Zobrazit další recepty" });

      await user.click(more);
      expect(await screen.findByRole("alert")).toHaveTextContent("Další recepty se nepodařilo načíst. Zkuste to znovu.");
      expect(untranslatedEnglishIn(container, 4, IGNORED_FIXTURE_KEYS)).toEqual([]);
      expect(more).toHaveFocus();
      // The list it had stays.
      expect(screen.getByRole("button", { name: /^Chicken Curry/ })).toBeInTheDocument();

      second = page([OATS], null);
      await user.click(more);
      expect(await screen.findByRole("button", { name: /^Overnight Oats/ })).toHaveFocus();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("offers no Show more over the last query's results while a new search runs", async () => {
      serve(() => page([OATS], null));
      render(<Cookbook />, { wrapper: createWrapper() });
      const user = userEvent.setup();
      await screen.findByRole("button", { name: "Show more recipes" });
      mockedAuthFetch.mockImplementation(() => new Promise(() => {}));

      await user.type(screen.getByRole("searchbox"), "curry");
      await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith(expect.stringContaining("q=curry")));
      expect(screen.getByRole("button", { name: /^Chicken Curry/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Show more recipes" })).not.toBeInTheDocument();
    });
  });
});
