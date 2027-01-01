import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MealCard } from "./MealCard";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { CookTimerProvider } from "../contexts/CookTimerContext";
import type { IngredientNutrition, MealEntrySummary, MealNutrition, PlannedMeal, SourceAttribution } from "../types";

// The cooking-temperature box fetches; CookMode.test.tsx covers it. Stubbed
// here so these tests need no QueryClient.
vi.mock('./recipe/CookTemperatures', () => ({ CookTemperatures: () => null }));

// MealCard is purely presentational — no hooks, no react-query, no auth — so it
// renders bare (the cook-mode box it can open fetches, and is stubbed above). These tests pin the affordance-gating matrix (which button shows
// up in which plan state), because that branching is what actually carries risk:
// it was ~150 lines of nested ternaries inline in MealPlanner before extraction.

const MEAL: PlannedMeal = {
  name: "Chicken curry",
  meal_type: "hot_dinner",
  meal_type_label: "Hot dinner",
  ingredients: [{ name: "chicken", quantity_grams: 400 }],
  steps: ["Brown the chicken", "Add sauce"],
  total_time_minutes: 35,
};

// A Czech plan carries its server labels in Czech. The English MEAL label used to
// slip past the dictionary check only because the card upper-cased it in JS.
const MEAL_CS: PlannedMeal = { ...MEAL, meal_type_label: "Teplá večeře" };

const ENTRY: MealEntrySummary = {
  id: 7,
  day_index: 1,
  meal_index: 1,
  name: "Chicken curry",
  meal_type: "hot_dinner",
  cooked_at: null,
  is_favorite: false,
};

function renderCard(overrides: Partial<React.ComponentProps<typeof MealCard>> = {}) {
  const props: React.ComponentProps<typeof MealCard> = {
    meal: MEAL,
    entry: null,
    isCooked: false,
    isEditing: false,
    isCooking: false,
    isConfirmed: false,
    isFinished: false,
    cookStorageKey: "cookmode:1:0:0",
    cookTogglePending: false,
    cookPending: false,
    favoritePending: false,
    savePending: false,
    saveError: null,
    cookFailed: false,
    uncookFailed: false,
    onAgain: vi.fn(),
    onCookToggle: vi.fn(),
    onStartEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onSave: vi.fn(),
    onStartCooking: vi.fn(),
    onStopCooking: vi.fn(),
    onFinishCooking: vi.fn(),
    onFavoriteToggle: vi.fn(),
    ...overrides,
  };
  // MealCard renders CookMode when `isCooking`, and cooking timers now live in
  // an app-level store, so the provider is part of the component's environment.
  return {
    props,
    ...render(
      <CookTimerProvider>
        <MealCard {...props} />
      </CookTimerProvider>,
    ),
  };
}

describe("MealCard", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it("leaves no untranslated English when switched to Czech", () => {
    // Exact dictionary comparison, not a "looks English" regex — most Czech is
    // ASCII. Only sees what is RENDERED, so the conditional branches below get
    // their own cases (see test/i18nAssertions.ts).
    useLocaleStore.setState({ locale: "cs", explicit: true });
    renderCard({ meal: MEAL_CS });
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it("stays translated in the cooked + frozen + leftover states too", () => {
    // Those labels swap on a ternary, so the default render never shows them —
    // the exact shape that let an English string ship twice in earlier slices.
    useLocaleStore.setState({ locale: "cs", explicit: true });
    renderCard({ meal: MEAL_CS, isCooked: true });
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it("says for how many people the amounts are, and portions when they feed leftovers too", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { unmount } = renderCard({ meal: MEAL_CS, people: 2 });
    expect(screen.getByText("· 2 osoby")).toBeInTheDocument();
    unmount();
    renderCard({ meal: MEAL_CS, people: 2, meals: 2 });
    expect(screen.getByText("· 4 porce")).toBeInTheDocument();
  });

  it("says in place of those buttons what Cooked did and how to take it back", () => {
    const note = "The food is out of your fridge. Tap Cooked again to put it back.";
    const planned = { isConfirmed: true, entry: ENTRY, onMissing: vi.fn() };
    const { unmount } = renderCard({ ...planned, isCooked: true });
    expect(screen.getByText(note)).toBeVisible();
    unmount();
    renderCard(planned);
    expect(screen.getByText(note)).not.toBeVisible();
  });

  it("offers Something's missing only while the recipe can still change", async () => {
    const onMissing = vi.fn();
    const shown = (overrides: Partial<React.ComponentProps<typeof MealCard>>) => {
      const { unmount } = renderCard({ onMissing, ...overrides });
      const button = screen.queryByRole("button", { name: "Something's missing" });
      unmount();
      return button !== null;
    };
    const planned = { isConfirmed: true, entry: ENTRY };
    expect(shown(planned)).toBe(true);
    // A draft is shopped for first: nothing is missing yet.
    expect(shown({})).toBe(false);
    expect(shown({ ...planned, isCooked: true })).toBe(false);
    expect(shown({ ...planned, isFinished: true })).toBe(false);
    expect(shown({ ...planned, isEditing: true })).toBe(false);
    expect(shown({ ...planned, isCooking: true })).toBe(false);
    expect(shown({ ...planned, onMissing: undefined })).toBe(false);
    // Reheated, it has no food of its own.
    expect(shown({ ...planned, meal: { ...MEAL, ingredients: [], leftover_of: { day_index: 0, meal_index: 0 } } })).toBe(false);

    renderCard({ ...planned, onMissing });
    await userEvent.click(screen.getByRole("button", { name: "Something's missing" }));
    expect(onMissing).toHaveBeenCalledTimes(1);
  });

  it("warns about an allergy saved after its plan was made", () => {
    const allergen_warnings = [{ allergen: "eggs", label: "Eggs", ingredient: "egg yolk", source: "ingredient" as const }];
    const { unmount } = renderCard({ isConfirmed: true, entry: { ...ENTRY, allergen_warnings } });
    expect(screen.getByRole("note")).toHaveTextContent(/someone in your household avoids this: Eggs/);
    expect(screen.getByRole("note")).toHaveTextContent("egg yolk");
    unmount();
    renderCard({ isConfirmed: true, entry: ENTRY });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("renders the meal type, name and total time", () => {
    renderCard();
    expect(screen.getByText("Hot dinner")).toBeInTheDocument();
    expect(screen.getByText(/Chicken curry/)).toBeInTheDocument();
    expect(screen.getByText(/35 min/)).toBeInTheDocument();
  });

  it("ranks the name under the screen's h2, its sections one below", () => {
    renderCard();
    expect(screen.getByRole("heading", { level: 3, name: "Chicken curry" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "Ingredients" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "Steps" })).toBeInTheDocument();
  });

  it("colours the cookbook heart from the theme, not the fixed red the dark card fails", () => {
    renderCard({ entry: { ...ENTRY, is_favorite: true }, isConfirmed: true });
    expect(screen.getByRole("switch", { name: /cookbook/i }).style.color).toBe("var(--fg)");
  });

  it("omits the time when the meal has none", () => {
    renderCard({ meal: { ...MEAL, total_time_minutes: null } });
    expect(screen.queryByText(/\bmin\b/)).not.toBeInTheDocument();
  });

  describe("pre-confirm", () => {
    it("offers another dish and not Cook", () => {
      renderCard();
      expect(screen.getByRole("button", { name: "Another meal" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Cooked", pressed: false })).not.toBeInTheDocument();
    });

    it("asks for another dish, waits, and says why there is none", async () => {
      const tap = { planId: 1, day: 0, meal: 0, dish: "x", submittedAt: 1, error: null };
      const { props } = renderCard();
      await userEvent.click(screen.getByRole("button", { name: "Another meal" }));
      expect(props.onAgain).toHaveBeenCalledOnce();
      cleanup();

      const waiting = renderCard({ again: { ...tap, status: "pending" } });
      await userEvent.click(screen.getByRole("button", { name: "Making another meal…" }));
      expect(waiting.props.onAgain).not.toHaveBeenCalled();
      // What they would type goes with the dish.
      expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
      cleanup();

      renderCard({ again: { ...tap, status: "error", error: new Error("No luck.") } });
      expect(screen.getByRole("alert")).toHaveTextContent("No luck.");
    });

    it("shows no cookbook heart without a persisted entry", () => {
      // The heart is a role=switch named "Add to cookbook"; querying a
      // "favorite" BUTTON could never find it, so this used to pass vacuously.
      renderCard();
      expect(screen.queryByRole("switch", { name: /cookbook/i })).not.toBeInTheDocument();
    });
  });

  describe("confirmed", () => {
    it("swaps the arrow for Cook and shows the cookbook heart", () => {
      renderCard({ isConfirmed: true, entry: ENTRY });
      expect(screen.queryByRole("button", { name: "Another meal" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cooked", pressed: false })).toBeInTheDocument();
      expect(screen.getByRole("switch", { name: "Add to cookbook" })).toBeInTheDocument();
    });

    it("says a dish is from the cookbook instead of offering to save it again", () => {
      renderCard({ meal: { ...MEAL, from_cookbook: true }, entry: ENTRY, isConfirmed: true });
      expect(screen.getByText("From your cookbook")).toBeInTheDocument();
      expect(screen.queryByRole("switch", { name: "Add to cookbook" })).toBeNull();
    });

    it("says to read the labels where even traces must be avoided, but not at leftovers", () => {
      const note = /^Even traces must be avoided: Peanuts\. Check the label/;
      const { unmount } = renderCard({ traces: ["peanuts"], entry: ENTRY, isConfirmed: true });
      expect(screen.getByText(note)).toBeInTheDocument();
      unmount();
      renderCard({ traces: ["peanuts"], meal: { ...MEAL, leftover_of: { day_index: 0, meal_index: 0 } } });
      expect(screen.queryByText(note)).toBeNull();
    });

    it("disables the cook toggle while either direction is in flight", () => {
      renderCard({ isConfirmed: true, entry: ENTRY, cookTogglePending: true });
      expect(screen.getByRole("button", { name: "Cooked", pressed: false })).toBeDisabled();
    });

    it("offers Start cooking only when the meal is uncooked and has steps", () => {
      renderCard({ isConfirmed: true, entry: ENTRY });
      expect(screen.getByRole("button", { name: /Start cooking/ })).toBeInTheDocument();
    });

    it("hides Start cooking once cooked", () => {
      renderCard({ isConfirmed: true, entry: { ...ENTRY, cooked_at: "2026-07-19T10:00:00Z" }, isCooked: true });
      expect(screen.queryByRole("button", { name: /Start cooking/ })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cooked", pressed: true })).toBeInTheDocument();
    });

    it("hides Start cooking for a meal with no steps", () => {
      renderCard({ isConfirmed: true, entry: ENTRY, meal: { ...MEAL, steps: [] } });
      expect(screen.queryByRole("button", { name: /Start cooking/ })).not.toBeInTheDocument();
    });
  });

  describe("finished", () => {
    it("shows a read-only cooked state and no Edit affordance", () => {
      renderCard({ isConfirmed: true, isFinished: true, entry: ENTRY });
      expect(screen.getByText("Not cooked")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Edit$/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Cooked", pressed: false })).not.toBeInTheDocument();
    });
  });

  describe("editing", () => {
    it("replaces the ingredients/steps body with the editor", () => {
      renderCard({ isEditing: true });
      // The read-only body is gone...
      expect(screen.queryByText("Ingredients:")).not.toBeInTheDocument();
      // ...and the editor's save control is present.
      expect(screen.getByRole("button", { name: /Save/i })).toBeInTheDocument();
    });

    it("surfaces a save error", () => {
      renderCard({ isEditing: true, saveError: "Save failed" });
      expect(screen.getByText("Save failed")).toBeInTheDocument();
    });

    it("shows no ingredient-edit hint outside the editor", () => {
      // The claim is true for a plan meal only (Cook Now debits the edited
      // recipe), which is why MealCard supplies it rather than MealEditor.
      renderCard();
      expect(
        screen.queryByRole("button", { name: "About editing ingredients" }),
      ).not.toBeInTheDocument();
    });

    it("opens the ingredient-edit hint beside the editor's Ingredients legend", async () => {
      const user = userEvent.setup();
      renderCard({ isEditing: true });
      await user.click(screen.getByRole("button", { name: "About editing ingredients" }));
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        /^Changes here update the draft's shopping list\./,
      );
      // The hint sits inside the <legend>, but must not join the group's name:
      // the fieldset is labelled by the legend text alone, open bubble or not.
      expect(screen.getByRole("group", { name: "Ingredients" })).toBeInTheDocument();
    });

    it("says a confirmed meal's edit reaches the shopping list, and that only cooking takes food", async () => {
      const user = userEvent.setup();
      renderCard({ isEditing: true, isConfirmed: true, entry: ENTRY });
      await user.click(screen.getByRole("button", { name: "About editing ingredients" }));
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        /^Changes here update the shopping list\. The food is taken from the fridge when you mark the meal as cooked\./,
      );
    });

    it("fires onStartEdit from the Edit button", async () => {
      const { props } = renderCard();
      await userEvent.click(screen.getByRole("button", { name: /^Edit$/ }));
      expect(props.onStartEdit).toHaveBeenCalledOnce();
    });
  });

  describe("cooking overlay", () => {
    // Assert on the overlay's own control, not the recipe text: while cooking,
    // the card body still renders the same steps underneath, so a step string
    // matches twice.
    // A single-step meal opens cook mode already on its last step, so the done
    // button renders immediately — which also pins the doneLabel passthrough.
    const ONE_STEP: PlannedMeal = { ...MEAL, steps: ["Reheat"] };

    it("renders CookMode only with an entry", () => {
      renderCard({ isConfirmed: true, isCooking: true, entry: ENTRY, meal: ONE_STEP });
      expect(screen.getByRole("button", { name: "Mark as cooked" })).toBeInTheDocument();
    });

    it("hands cook mode the keep line for a dish that later meals reheat", () => {
      // One step, so cook mode opens on its last step, where the note shows.
      renderCard({ isConfirmed: true, isCooking: true, entry: ENTRY, meal: ONE_STEP, leftoverStorage: "freezer" });
      expect(screen.getByText(/planned as leftovers\. Let the extra portions cool/)).toBeInTheDocument();
    });

    it("does not render CookMode without an entry", () => {
      renderCard({ isCooking: true, entry: null, meal: ONE_STEP });
      expect(screen.queryByRole("button", { name: "Mark as cooked" })).not.toBeInTheDocument();
    });

    it("shows the overlay's saving state while the cook mutation is in flight", () => {
      renderCard({ isConfirmed: true, isCooking: true, entry: ENTRY, meal: ONE_STEP, cookPending: true });
      expect(screen.getByRole("button", { name: "Saving…" })).toBeInTheDocument();
    });

    // REGRESSION GUARD for the two-prop split. cookTogglePending covers
    // cook-OR-uncook (it disables the Cook/Cooked toggle); cookPending covers
    // cook alone. Cook mode's done button must follow cookPending only, so an
    // unrelated uncook in flight cannot disable it. This test fails if the two
    // props are ever collapsed back into one -- which no other test would catch.
    it("keeps the overlay's done button enabled while an unrelated uncook is in flight", () => {
      renderCard({
        isConfirmed: true,
        isCooking: true,
        entry: ENTRY,
        meal: ONE_STEP,
        cookTogglePending: true,
        cookPending: false,
      });
      expect(screen.getByRole("button", { name: "Mark as cooked" })).toBeEnabled();
    });

    it("surfaces a cook failure inside the overlay", () => {
      renderCard({ isConfirmed: true, isCooking: true, entry: ENTRY, cookFailed: true });
      expect(screen.getByText(/Couldn't mark as cooked/)).toBeInTheDocument();
    });
  });
});


describe("MealCard — leftovers", () => {
  const LEFTOVER: PlannedMeal = {
    name: "Leftovers: Chicken curry",
    meal_type: "light_lunch",
    meal_type_label: "Light lunch",
    ingredients: [],
    steps: ["Reheat the Chicken curry you cooked earlier and serve."],
    total_time_minutes: 15,
    leftover_of: { day_index: 0, meal_index: 0 },
  };

  const SOURCE_LABEL = "Sun Jul 19 · Hot dinner: Chicken curry";

  it("shows the provenance badge with the full label on desktop", () => {
    renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL, isMobile: false });
    expect(screen.getByText(/Leftovers from Sun Jul 19/)).toBeInTheDocument();
  });

  it("shows the compact badge on mobile with the full label in title", () => {
    renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL, isMobile: true });
    const badge = screen.getByText("↻ Leftovers");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAttribute("title", `Leftovers from ${SOURCE_LABEL}`);
  });

  it("degrades to the compact badge when the source cannot be resolved", () => {
    // A stale link in a stored plan resolves to null rather than throwing.
    renderCard({ meal: LEFTOVER, leftoverSource: null, isMobile: false });
    expect(screen.getByText("↻ Leftovers")).toBeInTheDocument();
  });

  it("says how to keep and reheat it, by where the portions wait", () => {
    // Rendered from i18n under the stored reheat step, never written into it.
    const { unmount } = renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL, leftoverStorage: "fridge" });
    expect(screen.getByText(/eat within 2 days .*at least 75 °C/)).toBeInTheDocument();
    expect(screen.queryByText(/Throw away anything left in the bowl/)).not.toBeInTheDocument();
    unmount();

    renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL, leftoverStorage: "freezer" });
    expect(screen.getByText(/in the freezer within 2 hours .*Throw away anything left in the bowl/)).toBeInTheDocument();
    expect(screen.queryByText(/eat within 2 days/)).not.toBeInTheDocument();
  });

  it("shows no keep line on an ordinary meal, even one that later meals reheat", () => {
    // That one gets it on cook mode's last step instead.
    renderCard({ leftoverStorage: "fridge" });
    expect(screen.queryByText(/eat within 2 days/)).not.toBeInTheDocument();
  });

  it("replaces the ingredients list with a provenance line", () => {
    renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL });
    // An empty "Ingredients:" list would read as a bug — a leftover has none
    // of its own, they were bought with the source.
    expect(screen.queryByText("Ingredients:")).not.toBeInTheDocument();
    expect(screen.getByText(/Nothing extra to buy/)).toBeInTheDocument();
  });

  it("has no arrow: it follows the meal it comes from", () => {
    renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL, isConfirmed: false });
    expect(screen.queryByRole("button", { name: "Another meal" })).not.toBeInTheDocument();
  });

  it("offers another one instead of an ordinary meal of a draft", () => {
    renderCard({ isConfirmed: false });
    expect(screen.getByRole("button", { name: "Another meal" })).toBeInTheDocument();
  });

  it("hides Start cooking even though the leftover has a step", () => {
    // Gated on isLeftover explicitly, NOT on steps.length: the reheat step
    // would otherwise open cook mode and write progress under
    // cookmode:${planId}:${day}:${meal} for a meal that isn't being cooked.
    renderCard({
      meal: LEFTOVER,
      leftoverSource: SOURCE_LABEL,
      isConfirmed: true,
      entry: ENTRY,
    });
    expect(screen.queryByRole("button", { name: /Start cooking/ })).not.toBeInTheDocument();
    // It was cooked with its source meal, so what is left to tick is eaten.
    expect(screen.getByRole("button", { name: "Eaten", pressed: false })).toHaveAttribute("title", "Mark as eaten");
    expect(screen.queryByRole("button", { name: "Cooked" })).not.toBeInTheDocument();
  });

  it("offers to move an ordinary meal, not one that is cooked or finished", async () => {
    const onMove = vi.fn();
    const button = (overrides: Partial<React.ComponentProps<typeof MealCard>>) => {
      document.body.innerHTML = "";
      renderCard({ isConfirmed: true, entry: ENTRY, onMove, ...overrides });
      return screen.queryByRole("button", { name: /Not cooking today|Move to a later day/ });
    };
    expect(button({ isFinished: true })).toBeNull();
    expect(button({ isConfirmed: false })).toBeNull();
    expect(button({ isCooked: true })).toBeNull(); // hidden, and it keeps its place
    expect(button({})).toHaveTextContent("Move to a later day");
    const today = button({ isToday: true });
    expect(today).toHaveTextContent("Not cooking today");
    await userEvent.click(today!);
    expect(onMove).toHaveBeenCalledOnce();
  });

  it("says eaten, never cooked, in every state and in Czech", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    onTestFinished(() => void useLocaleStore.setState({ locale: "en", explicit: true }));
    const shown = (overrides: Partial<React.ComponentProps<typeof MealCard>>) => {
      const { unmount } = renderCard({ meal: LEFTOVER, leftoverSource: SOURCE_LABEL, isConfirmed: true, entry: ENTRY, ...overrides });
      const text = document.body.textContent;
      unmount();
      expect(text).not.toMatch(/uvařen[oé](?! jídlo)/i);
      return text;
    };
    expect(shown({ isCooked: true })).toContain("✓ Snědeno");
    expect(shown({ isFinished: true })).toContain("Nesnědeno");
    expect(shown({ isFinished: true, isCooked: true })).toContain("✓ Snědeno");
    expect(shown({ cookFailed: true })).toContain("Nepodařilo se to uložit.");
  });

  it("leaves an ordinary meal's Start cooking intact", () => {
    renderCard({ isConfirmed: true, entry: ENTRY });
    expect(screen.getByRole("button", { name: /Start cooking/ })).toBeInTheDocument();
  });


  describe("cookbook heart", () => {
    const LEFTOVER_MEAL: PlannedMeal = {
      name: "Leftovers: Chicken curry",
      meal_type: "light_lunch",
      meal_type_label: "Light lunch",
      ingredients: [],
      steps: ["Reheat the Chicken curry you cooked earlier and serve."],
      leftover_of: { day_index: 0, meal_index: 0 },
    };

    it("disables the heart on a leftover and explains why", () => {
      // The backend 422s a favorite on a leftover (it would poison the global
      // RAG corpus with an ingredient-free "recipe"), and useFavoriteMeal has
      // no onError — so an ENABLED heart would be a control that silently never
      // works. Every other gated affordance got an explicit !isLeftover; this
      // one was missed.
      renderCard({
        meal: LEFTOVER_MEAL,
        leftoverSource: "Sun Jul 19 · Hot dinner: Chicken curry",
        isConfirmed: true,
        entry: ENTRY,
      });
      const heart = screen.getByRole("switch");
      expect(heart).toBeDisabled();
      expect(heart).toHaveAttribute("title", expect.stringContaining("Save the original meal"));
    });

    it("does not fire onFavoriteToggle when the leftover's heart is clicked", async () => {
      const { props } = renderCard({
        meal: LEFTOVER_MEAL,
        leftoverSource: "Sun Jul 19 · Hot dinner: Chicken curry",
        isConfirmed: true,
        entry: ENTRY,
      });
      await userEvent.click(screen.getByRole("switch"));
      expect(props.onFavoriteToggle).not.toHaveBeenCalled();
    });

    it("leaves the heart enabled on an ordinary meal", async () => {
      const { props } = renderCard({ isConfirmed: true, entry: ENTRY });
      const heart = screen.getByRole("switch");
      expect(heart).toBeEnabled();
      await userEvent.click(heart);
      expect(props.onFavoriteToggle).toHaveBeenCalledOnce();
    });

    it("still disables the heart while a favorite mutation is in flight", () => {
      renderCard({ isConfirmed: true, entry: ENTRY, favoritePending: true });
      expect(screen.getByRole("switch")).toBeDisabled();
    });
  });

  it("shows no badge on an ordinary meal", () => {
    renderCard({ leftoverSource: null });
    expect(screen.queryByText(/Leftovers/)).not.toBeInTheDocument();
  });
});

// ── Nutrition chip and panel (docs/nutrition-design.md, "What the user sees") ──

const SOURCE: SourceAttribution = {
  name: "Ciqual 2025",
  publisher: "Anses",
  published: "2025-11-19",
  doi: "10.57745/RDMHWY",
};

function ing(over: Partial<IngredientNutrition>): IngredientNutrition {
  return {
    name: "chicken", grams: 400, status: "counted", reason: null, alim_code: 36018, off_id: null, label_products: null,
    source_name: "Chicken, breast, raw", matched_by_ai: false, state: "raw", confidence: "A",
    per_100g: { kcal: 121.1, kj: 510.2, protein: 23.4, fat: 2.1, carbohydrate: 0 },
    contribution: { kcal: 484.4, kj: 2040.8, protein: 93.6, fat: 8.4, carbohydrate: 0 },
    ...over,
  };
}

const FIGURE: MealNutrition = {
  day_index: 0,
  meal_index: 0,
  // 1856 and 7756 round UP to 1,860 / 7,760 when complete and DOWN to
  // 1,850 / 7,750 as a lower bound, so truncation fails both cases.
  per_serving: { kcal: 1856, kj: 7756, protein: 42.3, fat: 0.3, carbohydrate: 120.6 },
  withheld_reason: null,
  servings: 4,
  complete: true,
  coverage: 1,
  ingredients: [
    ing({}),
    ing({
      name: "black pepper", grams: 1, status: "seasoning", alim_code: 11014, source_name: "Pepper, black",
      confidence: "C", per_100g: { kcal: 251, kj: 1050, protein: 10.4, fat: 3.3, carbohydrate: 38.7 },
      contribution: { kcal: 0, kj: 0, protein: 0, fat: 0, carbohydrate: 0 },
    }),
    ing({
      name: "water", grams: 200, status: "water", alim_code: null, source_name: null,
      state: null, confidence: null, per_100g: null, contribution: null,
    }),
  ],
  leftover_of: null,
  sources: ["ciqual"],
};

const PARTIAL: MealNutrition = {
  ...FIGURE,
  complete: false,
  coverage: 0.9,
  ingredients: [
    ing({}),
    ing({ name: "honey", grams: 1, status: "not_counted", reason: "amount_not_given", contribution: null }),
    ing({ name: "oil", grams: 240, status: "not_counted", reason: "frying_fat", contribution: null }),
  ],
};

const panelOf = (chip: HTMLElement): HTMLElement => {
  const panel = document.getElementById(chip.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error("the chip controls no panel");
  return panel;
};

describe("MealCard nutrition", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it("shows no chip without figures (setting off, loading, or none)", () => {
    renderCard();
    expect(screen.queryByRole("button", { name: /kcal|nutrition/i })).not.toBeInTheDocument();
  });

  it.each([
    ["a meal from before the weight rule", "legacy" as const],
    ["a leftover whose source is gone", "leftover_unresolved" as const],
  ])("shows nothing for %s", (_label, reason) => {
    renderCard({ nutrition: { ...FIGURE, per_serving: null, withheld_reason: reason }, nutritionSource: SOURCE });
    expect(screen.queryByRole("button", { name: /kcal|nutrition/i })).not.toBeInTheDocument();
  });

  it("rounds a complete figure to 10 kcal and opens the panel from the chip", async () => {
    const user = userEvent.setup();
    renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });

    const chip = screen.getByRole("button", { name: "≈ 1,860 kcal per serving" });
    expect(chip).toHaveAttribute("aria-expanded", "false");
    // No reference to a panel that is not in the DOM.
    expect(chip).not.toHaveAttribute("aria-controls");
    expect(screen.queryByText("Per serving, approximately")).not.toBeInTheDocument();

    await user.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "true");
    const panel = within(panelOf(chip));
    const text = panelOf(chip).textContent ?? "";
    expect(text).toContain("Per serving, approximately");
    expect(panel.getByRole("cell", { name: "1,860 kcal (7,760 kJ)" })).toBeInTheDocument();
    expect(panel.getByRole("cell", { name: "42 g" })).toBeInTheDocument();
    expect(panel.getByRole("cell", { name: "<1 g" })).toBeInTheDocument(); // fat 0.3 g
    expect(panel.getByRole("cell", { name: "121 g" })).toBeInTheDocument();
    expect(text).toContain("The dish is split into 4 equal servings.");
    expect(text).toContain("not what any one person eats");
    expect(text).not.toContain("adult");
    // Provenance: Ciqual name and code, whole kcal so the sum can be redone.
    expect(panel.getByRole("cell", { name: "Chicken, breast, raw (36018)" })).toBeInTheDocument();
    expect(panel.getByRole("cell", { name: "484" })).toBeInTheDocument();
    expect(panel.getByRole("cell", { name: "121" })).toBeInTheDocument();
    // A seasoning placeholder states no amount, as the recipe states none.
    expect(panel.getByRole("cell", { name: "to taste" })).toBeInTheDocument();
    expect(panel.queryByRole("cell", { name: "1 g" })).not.toBeInTheDocument();
    expect(text).toContain("Confidence: the lowest reliability rating");
    // Water never reaches the table: it is neither counted nor left out.
    expect(panel.getByRole("cell", { name: "chicken" })).toBeInTheDocument();
    expect(panel.queryByRole("cell", { name: "water" })).not.toBeInTheDocument();
    expect(text).toMatch(/insulin/);

    await user.click(chip);
    expect(chip).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Per serving, approximately")).not.toBeInTheDocument();
  });

  // ODbL 4.3 and 4.6 (docs/nutrition-design.md, "Open Food Facts label rows").
  const OFF_NOTICE =
    "Contains information from Open Food Facts, which is made available here under the Open Database License (ODbL). " +
    "We publish the label values we use, under the same licence, in our public repository.";
  const OFF_HREFS: [string, string][] = [
    ["Open Food Facts", "https://world.openfoodfacts.org"],
    ["Open Database License (ODbL)", "https://opendatacommons.org/licenses/odbl/1-0/"],
    ["in our public repository", "https://github.com/fatheus97/mealbot/tree/main/backend/data/nutrition/off"],
  ];
  const dumpling = (over: Partial<IngredientNutrition> = {}) =>
    ing({
      name: "houskový knedlík", grams: 300, alim_code: null, off_id: "off:houskovy-knedlik", label_products: 13,
      source_name: "Bread dumpling (houskový knedlík), packaged", state: "neutral", confidence: null,
      ...over,
    });
  const expectOffNotice = () => {
    for (const [name, href] of OFF_HREFS) {
      const a = screen.getByRole("link", { name });
      expect(a).toHaveAttribute("href", href);
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(screen.getByRole("link", { name: "Open Food Facts" }).parentElement?.textContent).toBe(OFF_NOTICE);
  };

  it("lists a row by either id, so an Open Food Facts row reaches provenance", async () => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...FIGURE, ingredients: [ing({}), dumpling()], sources: ["ciqual", "off"] },
      nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));

    expect(screen.getByRole("cell", { name: "Chicken, breast, raw (36018)" })).toBeInTheDocument();
    expect(
      screen.getByRole("cell", { name: "Bread dumpling (houskový knedlík), packaged (off:houskovy-knedlik)" }),
    ).toBeInTheDocument();
  });

  it("credits the Norwegian table with its licence, and only for its own rows", async () => {
    const user = userEvent.setup();
    const root = ing({ name: "petržel", alim_code: null, mvt_id: "mvt:06.051", source_name: "Parsley root, Norwegian, raw", confidence: null });
    const { unmount } = renderCard({
      nutrition: { ...FIGURE, ingredients: [ing({}), root], sources: ["ciqual", "mvt"] }, nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    const row = screen.getByRole("cell", { name: "Parsley root, Norwegian, raw (Matvaretabellen 06.051)" }).closest("tr");
    expect(within(row!).getByRole("cell", { name: "Matvaretabellen" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Matvaretabellen 2026" })).toHaveAttribute("href", "https://www.matvaretabellen.no");
    expect(screen.getByRole("link", { name: "CC BY 4.0" })).toHaveAttribute("href", "https://creativecommons.org/licenses/by/4.0");
    unmount();

    renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    expect(screen.queryByRole("link", { name: "Matvaretabellen 2026" })).not.toBeInTheDocument();
  });

  it("says how much is left without the bone", async () => {
    const user = userEvent.setup();
    const thighs = ing({ name: "kuřecí stehna s kostí", grams: 800, eaten_grams: 624, alim_code: null, mvt_id: "mvt:03.225" });
    renderCard({ nutrition: { ...FIGURE, ingredients: [ing({ name: "rýže", grams: 200 }), thighs] }, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    expect(screen.getByRole("cell", { name: "800 g (624 g without the bone)" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "200 g" })).toBeInTheDocument();
  });

  it("credits the USDA for a row of the American table, and only then", async () => {
    const user = userEvent.setup();
    const capers = ing({ name: "capers", alim_code: null, usda_id: "usda:172238", source_name: "Capers, canned", confidence: null });
    const { unmount } = renderCard({
      nutrition: { ...FIGURE, ingredients: [ing({}), capers], sources: ["ciqual", "usda"] }, nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    const row = screen.getByRole("cell", { name: "Capers, canned (USDA 172238)" }).closest("tr");
    expect(within(row!).getByRole("cell", { name: "USDA" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "FoodData Central (USDA)" })).toHaveAttribute("href", "https://fdc.nal.usda.gov");
    unmount();

    renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    expect(screen.queryByRole("link", { name: /USDA/ })).not.toBeInTheDocument();
  });

  it("marks a row AI chose, and explains the mark only when there is one", async () => {
    const user = userEvent.setup();
    const hint = /AI chose this row/;
    const { unmount } = renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    unmount();

    const goose = ing({ name: "goose breast", alim_code: 36500, source_name: "Goose, meat, raw", matched_by_ai: true });
    renderCard({ nutrition: { ...FIGURE, ingredients: [ing({}), goose] }, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));
    expect(screen.getByRole("cell", { name: "Goose, meat, raw (36500)*" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Chicken, breast, raw (36018)" })).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
  });

  it("shows the serving first and the sum behind it on a tap, with every credit always visible", async () => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...FIGURE, ingredients: [ing({}), dumpling()], sources: ["ciqual", "off"] },
      nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));

    const matched = screen.getByText("Matched food");
    expect(screen.getByText("Protein")).toBeVisible();
    expect(matched).not.toBeVisible();
    expect(screen.getByText(/Not dietary or medical advice/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Ciqual 2025 (Anses)" })).toBeVisible();
    for (const [name] of OFF_HREFS) expect(screen.getByRole("link", { name })).toBeVisible();

    await user.click(screen.getByText("Where each value comes from"));
    expect(matched).toBeVisible();
  });

  it("credits Open Food Facts and counts the products when a row is a label median", async () => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...FIGURE, ingredients: [ing({}), dumpling()], sources: ["ciqual", "off"] },
      nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));

    expect(screen.getByRole("columnheader", { name: "Matched food" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "label median, 13 products" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "A" })).toBeInTheDocument();
    // The table may be wider than the panel and scroll; its box takes focus, so a
    // keyboard user can scroll it where the browser does not focus scrollers (Safari).
    const scroller = screen.getByRole("region", { name: "Where each value comes from" });
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(within(scroller).getByRole("columnheader", { name: "Matched food" })).toBeInTheDocument();
    // One hint per kind of row listed.
    expect(screen.getByText(/^Confidence: the lowest reliability rating/)).toBeInTheDocument();
    expect(screen.getByText(/^Label median: each value is the middle one/)).toBeInTheDocument();
    expect(screen.getByText(/Rows marked "label median" use the median of the nutrition labels/)).toBeInTheDocument();
    expectOffNotice();
    // The Ciqual attribution stays beside it.
    expect(screen.getByRole("link", { name: "Ciqual 2025 (Anses)" })).toBeInTheDocument();
  });

  it("never credits Open Food Facts for a meal that used only Ciqual", async () => {
    const user = userEvent.setup();
    renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));

    expect(screen.getByText(/^Confidence: the lowest reliability rating/)).toBeInTheDocument();
    expect(screen.queryByText(/Open Food Facts/)).not.toBeInTheDocument();
    expect(screen.queryByText(/label median/i)).not.toBeInTheDocument();
    for (const [name] of OFF_HREFS) expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  });

  it("explains only the label median when every listed row is one", async () => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...FIGURE, ingredients: [dumpling()], sources: ["off"] },
      nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));

    expect(screen.getByText(/^Label median: each value/)).toBeInTheDocument();
    expect(screen.queryByText(/^Confidence: the lowest reliability rating/)).not.toBeInTheDocument();
    expectOffNotice();
  });

  it.each<[string, Partial<MealNutrition>, RegExp]>([
    // Provenance still lists per-100 g values below the coverage floor.
    ["below the coverage floor", { per_serving: null, withheld_reason: "coverage", coverage: 0.4 }, /Not enough data/],
    // A leftover has no rows of its own, only its source dish's sources.
    ["on a leftover", { ingredients: [], leftover_of: { day_index: 0, meal_index: 0 } }, /kcal per serving/],
  ])("credits Open Food Facts %s", async (_label, over, chipName) => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...FIGURE, ingredients: [dumpling()], sources: ["off"], ...over },
      nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: chipName }));
    expectOffNotice();
  });

  it("counts the products in Czech with the form for five and up", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...FIGURE, ingredients: [dumpling({ label_products: 16 })], sources: ["off"] },
      nutritionSource: SOURCE,
    });
    await user.click(screen.getByRole("button", { name: /kcal/ }));

    expect(screen.getByRole("cell", { name: "medián z etiket, 16 výrobků" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "v našem veřejném repozitáři" })).toHaveAttribute(
      "href",
      "https://github.com/fatheus97/mealbot/tree/main/backend/data/nutrition/off",
    );
  });

  it("carries the attribution, with the DOI link and the update date", async () => {
    const user = userEvent.setup();
    renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: /kcal per serving/ }));

    const link = screen.getByRole("link", { name: "Ciqual 2025 (Anses)" });
    expect(link).toHaveAttribute("href", "https://doi.org/10.57745/RDMHWY");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.parentElement?.textContent).toBe("Source: Ciqual 2025 (Anses), updated Nov 19, 2025");
  });

  it("marks a partial figure 'at least' and names what was left out", async () => {
    const user = userEvent.setup();
    renderCard({ nutrition: PARTIAL, nutritionSource: SOURCE });

    await user.click(screen.getByRole("button", { name: "At least 1,850 kcal per serving" }));
    expect(screen.getByText("Per serving, at least")).toBeInTheDocument();
    expect(
      screen.getByText("Not counted: honey (amount not given), oil (frying fat, amount eaten unknown)"),
    ).toBeInTheDocument();
  });

  it("says 'not enough data' below the coverage floor, and still explains why", async () => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...PARTIAL, per_serving: null, withheld_reason: "coverage", coverage: 0.4 },
      nutritionSource: SOURCE,
    });

    await user.click(screen.getByRole("button", { name: "Not enough data for nutrition" }));
    expect(screen.getByText(/Too few of this meal's ingredients/)).toBeInTheDocument();
    expect(screen.queryByText(/Per serving/)).not.toBeInTheDocument();
    expect(screen.getByText(/^Not counted: honey/)).toBeInTheDocument();
    // The panel names its source whatever it shows.
    expect(screen.getByRole("link", { name: "Ciqual 2025 (Anses)" })).toBeInTheDocument();
  });

  it("gives a leftover its source's figure and points back to the original", async () => {
    const user = userEvent.setup();
    const link = { day_index: 0, meal_index: 0 };
    renderCard({
      meal: { ...MEAL, leftover_of: link },
      leftoverSource: "Day 1 · Chicken curry",
      nutrition: { ...FIGURE, ingredients: [], leftover_of: link },
      nutritionSource: SOURCE,
    });

    await user.click(screen.getByRole("button", { name: "≈ 1,860 kcal per serving" }));
    expect(screen.getByText(/Leftovers of an earlier meal/)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Ingredient/ })).not.toBeInTheDocument();
  });

  it("rounds an 'at least' figure down, so the minimum is never overstated", async () => {
    const user = userEvent.setup();
    renderCard({
      nutrition: { ...PARTIAL, per_serving: { kcal: 1859, kj: 7759, protein: 0.4, fat: 0.9, carbohydrate: 120.9 } },
      nutritionSource: SOURCE,
    });

    const chip = screen.getByRole("button", { name: "At least 1,850 kcal per serving" });
    await user.click(chip);
    const panel = within(panelOf(chip));
    expect(panel.getByRole("cell", { name: "1,850 kcal (7,750 kJ)" })).toBeInTheDocument();
    expect(panel.getByRole("cell", { name: "120 g" })).toBeInTheDocument();
    // A lower bound below 1 g is 0, not the "<1" trace of an approximate figure.
    expect(panel.getAllByRole("cell", { name: "0 g" })).toHaveLength(2);
    expect(panel.queryByRole("cell", { name: "<1 g" })).not.toBeInTheDocument();
  });

  it("shows a trace of energy as <10 kcal rather than 0", () => {
    renderCard({
      nutrition: { ...FIGURE, per_serving: { kcal: 4, kj: 17, protein: 0, fat: 0, carbohydrate: 1 } },
      nutritionSource: SOURCE,
    });
    expect(screen.getByRole("button", { name: "≈ <10 kcal per serving" })).toBeInTheDocument();
  });

  it("hides the chip and the open panel while the meal is edited", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: "≈ 1,860 kcal per serving" }));
    expect(screen.getByText("Per serving, approximately")).toBeInTheDocument();

    // The figure describes the saved meal, not the draft in the editor.
    const editing = { ...props, isEditing: true };
    rerender(
      <CookTimerProvider>
        <MealCard {...editing} />
      </CookTimerProvider>,
    );
    expect(screen.queryByRole("button", { name: /kcal/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Per serving, approximately")).not.toBeInTheDocument();

    // Cancel hands back the same meal, so the card returns as it was. A save
    // hands back a new one, which closes the panel (next test).
    rerender(
      <CookTimerProvider>
        <MealCard {...props} />
      </CookTimerProvider>,
    );
    expect(screen.getByRole("button", { name: "≈ 1,860 kcal per serving" })).toHaveAttribute("aria-expanded", "true");
  });

  it("closes the panel when the card shows a different meal", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderCard({ nutrition: FIGURE, nutritionSource: SOURCE });
    await user.click(screen.getByRole("button", { name: "≈ 1,860 kcal per serving" }));
    expect(screen.getByText("Per serving, approximately")).toBeInTheDocument();

    // Regenerate swaps the meal under the same card.
    const swapped = { ...props, meal: { ...MEAL, name: "Lentil soup" } };
    rerender(
      <CookTimerProvider>
        <MealCard {...swapped} />
      </CookTimerProvider>,
    );
    expect(screen.queryByText("Per serving, approximately")).not.toBeInTheDocument();
  });

  it("holds the chip's place with an invisible stand-in while figures load", () => {
    const { container } = renderCard({ nutritionPending: true });
    // Nothing a screen reader or the keyboard can reach...
    expect(screen.queryByRole("button", { name: /kcal|nutrition/i })).not.toBeInTheDocument();
    // ...but a box that takes the chip's space, so nothing jumps when it lands.
    const standIn = container.querySelector('button[aria-hidden="true"]');
    expect(standIn).toBeInstanceOf(HTMLButtonElement);
    expect(standIn).toBeDisabled();
    expect(standIn).toHaveAttribute("tabindex", "-1");
    // visibility: hidden lives in MealNutrition.module.css; jsdom applies no
    // module CSS, so the class is what can be checked here.
    expect(standIn?.className).toMatch(/hidden/);
  });

  it("drops the stand-in once figures arrive", () => {
    const { container } = renderCard({ nutritionPending: true, nutrition: FIGURE, nutritionSource: SOURCE });
    expect(container.querySelector('button[aria-hidden="true"]')).toBeNull();
    expect(screen.getByRole("button", { name: "≈ 1,860 kcal per serving" })).toBeInTheDocument();
  });

  it("shows no stand-in in the editor", () => {
    const { container } = renderCard({ nutritionPending: true, isEditing: true });
    expect(container.querySelector('button[aria-hidden="true"]')).toBeNull();
  });

  it("shortens the chip to kcal on mobile", () => {
    renderCard({ nutrition: PARTIAL, nutritionSource: SOURCE, isMobile: true });
    expect(screen.getByRole("button", { name: "At least 1,850 kcal" })).toBeInTheDocument();
  });

  it("formats Czech numbers and leaves no English behind", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const user = userEvent.setup();
    renderCard({ meal: MEAL_CS, nutrition: PARTIAL, nutritionSource: SOURCE });

    // U+00A0 between thousands: Intl's Czech grouping separator.
    const chip = screen.getByRole("button", { name: "Nejméně 1 850 kcal na porci" });
    await user.click(chip);
    const text = panelOf(chip).textContent ?? "";
    expect(text).toContain("Jídlo je rozdělené na 4 stejné porce.");
    expect(text).toContain("aktualizace 19. 11. 2025");
    expect(text).toContain("honey (množství není uvedené)");
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});
