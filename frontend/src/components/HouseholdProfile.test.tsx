import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/test-utils";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { HouseholdProfile } from "./HouseholdProfile";
import * as AuthCtx from "../contexts/AuthContext";
import * as api from "../api";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import type { AuthState, DietaryProfile } from "../types";

function authState(over: Partial<AuthState> = {}): AuthState {
  return {
    userId: 1,
    healthConsent: true,
    healthConsentAt: "2026-11-01T10:00:00",
    grantHealthConsent: vi.fn().mockResolvedValue(undefined),
    ...over,
  } as unknown as AuthState;
}

const SAVED: DietaryProfile = {
  diet_types: ["vegetarian", "something_dropped_later"],
  allergens: ["milk"],
  avoid_ingredients: ["coriander"],
  updated_at: "2026-11-05T10:00:00Z",
};

function setUp(profile: DietaryProfile | null = SAVED, state: AuthState = authState()) {
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue(state);
  vi.spyOn(api, "fetchDietaryProfile").mockResolvedValue(profile);
}

const pressed = (name: string) =>
  screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true";

beforeEach(() => vi.restoreAllMocks());
afterEach(() => act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false })));

describe("HouseholdProfile", () => {
  it("says that changes save by themselves before anything was saved", async () => {
    setUp(null);
    renderWithProviders(<HouseholdProfile />);
    expect(await screen.findByText("Changes save by themselves.")).toBeInTheDocument();
  });

  it("shows what is saved, with no Save button", async () => {
    setUp();
    renderWithProviders(<HouseholdProfile />);
    await screen.findByText(/^Last saved /);
    expect(pressed("Vegetarian")).toBe(true);
    expect(screen.getByText("coriander")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("saves a change at once, leaving out a value the app no longer knows", async () => {
    setUp();
    const save = vi.spyOn(api, "saveDietaryProfile").mockResolvedValue({
      ...SAVED,
      diet_types: ["vegetarian"],
      allergens: ["milk", "eggs"],
    });
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await screen.findByText(/^Last saved /);

    await user.click(screen.getByRole("button", { name: "Eggs" }));

    expect(save).toHaveBeenCalledWith(
      { diet_types: ["vegetarian"], allergens: ["milk", "eggs"], avoid_ingredients: ["coriander"], traces: [] },
      expect.anything(),
    );
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(pressed("Eggs")).toBe(true);
  });

  it("saves traces for every allergy there is, also one chosen later", async () => {
    setUp();
    const save = vi.spyOn(api, "saveDietaryProfile")
      .mockImplementation(async (body) => ({ ...body, updated_at: SAVED.updated_at }));
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await screen.findByText(/^Last saved /);
    await user.click(screen.getByRole("checkbox", { name: "Avoid traces too" }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ traces: ["milk"] }), expect.anything()));
    await user.click(screen.getByRole("button", { name: "Eggs" }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ traces: ["milk", "eggs"] }), expect.anything()),
    );
    // A slip put right: with no allergy left for a moment, the tick is not lost.
    for (const name of ["Milk / dairy", "Eggs", "Fish"]) {
      await user.click(screen.getByRole("button", { name }));
      expect(await screen.findByText("Saved.")).toBeInTheDocument();
    }
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ allergens: ["fish"], traces: ["fish"] }), expect.anything());
  });

  it("saves an ingredient to avoid once it is added", async () => {
    setUp();
    const save = vi.spyOn(api, "saveDietaryProfile").mockResolvedValue(SAVED);
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await screen.findByText(/^Last saved /);

    await user.type(screen.getByLabelText("Ingredients to avoid"), "cel");
    expect(save).not.toHaveBeenCalled();
    await user.keyboard("ery{Enter}");

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ avoid_ingredients: ["coriander", "celery"] }),
      expect.anything(),
    );
  });

  // GDPR Art. 9: health data is never sent before an explicit consent. The
  // change waits beside the consent box, and goes the moment consent is on
  // record, whichever section it was given in.
  it("holds a health-data change until consent, then sends it", async () => {
    const state = authState({ healthConsent: false, healthConsentAt: null });
    setUp(null, state);
    const save = vi.spyOn(api, "saveDietaryProfile").mockResolvedValue({
      ...SAVED,
      diet_types: [],
      allergens: ["milk"],
      avoid_ingredients: [],
    });
    const { rerender } = renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Milk / dairy" }));

    expect(screen.getByRole("checkbox", { name: /i consent/i })).toBeInTheDocument();
    expect(pressed("Milk / dairy")).toBe(true);
    expect(save).not.toHaveBeenCalled();

    // Consent recorded (the AuthContext flips healthConsent).
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue({ ...state, healthConsent: true } as AuthState);
    rerender(<HouseholdProfile />);

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        { diet_types: [], allergens: ["milk"], avoid_ingredients: [], traces: [] },
        expect.anything(),
      ),
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
  });

  it("without consent, still saves a change that leaves no health data", async () => {
    setUp(SAVED, authState({ healthConsent: false, healthConsentAt: null }));
    const save = vi.spyOn(api, "saveDietaryProfile").mockResolvedValue({
      ...SAVED,
      diet_types: [],
      allergens: [],
      avoid_ingredients: [],
    });
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await screen.findByText(/^Last saved /);

    // Each removal but the last still carries health data, so it waits.
    await user.click(screen.getByRole("button", { name: "Vegetarian" }));
    await user.click(screen.getByRole("button", { name: "Milk / dairy" }));
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove coriander" }));

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      { diet_types: [], allergens: [], avoid_ingredients: [], traces: [] },
      expect.anything(),
    );
  });

  describe("a health-data change made while a save is out", () => {
    const ONE_DIET: DietaryProfile = {
      diet_types: ["vegetarian"],
      allergens: [],
      avoid_ingredients: [],
      updated_at: "2026-11-05T10:00:00Z",
    };
    const state = authState({ healthConsent: false, healthConsentAt: null });

    /** Each PUT lands when the test answers it. */
    function heldSaves() {
      const answers: (() => void)[] = [];
      const save = vi.spyOn(api, "saveDietaryProfile").mockImplementation(
        (body) =>
          new Promise((resolve) => {
            answers.push(() => resolve({ ...body, updated_at: "2026-11-06T10:00:00Z" }));
          }),
      );
      return { save, answers };
    }

    // Removing the last diet leaves no health data, so it is sent; ticking one
    // before that save returns carries health data again, so it must wait.
    async function untickThenTick(user: ReturnType<typeof userEvent.setup>) {
      await screen.findByText(/^Last saved /);
      await user.click(screen.getByRole("button", { name: "Vegetarian" }));
      await user.click(screen.getByRole("button", { name: "Vegan" }));
    }

    it("is held beside the consent box, and that save's return keeps it", async () => {
      setUp(ONE_DIET, state);
      const { save, answers } = heldSaves();
      renderWithProviders(<HouseholdProfile />);
      const user = userEvent.setup();
      await untickThenTick(user);

      expect(save).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("checkbox")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();

      await act(async () => answers[0]());
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(pressed("Vegan")).toBe(true);
      expect(screen.getByRole("checkbox")).toBeInTheDocument();
      expect(save).toHaveBeenCalledTimes(1);
    });

    it("cancel puts back the list that save sent, not the one before it", async () => {
      setUp(ONE_DIET, state);
      const { answers } = heldSaves();
      renderWithProviders(<HouseholdProfile />);
      const user = userEvent.setup();
      await untickThenTick(user);

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(pressed("Vegan")).toBe(false);
      expect(pressed("Vegetarian")).toBe(false);

      await act(async () => answers[0]());
      await waitFor(() => expect(screen.getByText("Saved.")).toBeInTheDocument());
      expect(pressed("Vegetarian")).toBe(false);
    });

    it("is sent once that save is answered when consent comes meanwhile", async () => {
      setUp(ONE_DIET, state);
      const { save, answers } = heldSaves();
      const { rerender } = renderWithProviders(<HouseholdProfile />);
      const user = userEvent.setup();
      await untickThenTick(user);

      vi.spyOn(AuthCtx, "useAuth").mockReturnValue({ ...state, healthConsent: true } as AuthState);
      rerender(<HouseholdProfile />);
      expect(save).toHaveBeenCalledTimes(1);

      await act(async () => answers[0]());
      await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
      expect(save).toHaveBeenLastCalledWith(
        { diet_types: ["vegan"], allergens: [], avoid_ingredients: [], traces: [] },
        expect.anything(),
      );
      await act(async () => answers[1]());
      expect(await screen.findByText("Saved.")).toBeInTheDocument();
      expect(pressed("Vegan")).toBe(true);
    });
  });

  it("cancel drops a change waiting for consent and puts back what is saved", async () => {
    setUp(SAVED, authState({ healthConsent: false, healthConsentAt: null }));
    const save = vi.spyOn(api, "saveDietaryProfile");
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await screen.findByText(/^Last saved /);
    await user.click(screen.getByRole("button", { name: "Eggs" }));
    expect(pressed("Eggs")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(pressed("Eggs")).toBe(false);
    expect(screen.queryByRole("checkbox", { name: /i consent/i })).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("cancel drops the tick for traces too", async () => {
    setUp(null, authState({ healthConsent: false, healthConsentAt: null }));
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Eggs" }));
    await user.click(screen.getByRole("checkbox", { name: "Avoid traces too" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Fish" }));
    expect(screen.getByRole("checkbox", { name: "Avoid traces too" })).not.toBeChecked();
  });

  it("puts back what is saved, and says why, when a save is refused", async () => {
    setUp();
    vi.spyOn(api, "saveDietaryProfile").mockRejectedValue(new Error("Consent for this is missing."));
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    await screen.findByText(/^Last saved /);
    await user.click(screen.getByRole("button", { name: "Eggs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Consent for this is missing.");
    expect(pressed("Eggs")).toBe(false);
  });

  it("removes the saved profile only after the confirm", async () => {
    setUp();
    const remove = vi.spyOn(api, "deleteDietaryProfile").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Remove saved diets and allergies" }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByText(/withdraw your consent in Settings, under Diet and allergy data/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove" }));

    expect(remove).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(pressed("Vegetarian")).toBe(false));
    expect(screen.queryByRole("button", { name: "Remove saved diets and allergies" })).toBeNull();
  });

  it("a removal takes the tick for traces with it", async () => {
    setUp();
    vi.spyOn(api, "deleteDietaryProfile").mockResolvedValue(undefined);
    vi.spyOn(api, "saveDietaryProfile")
      .mockImplementation(async (body) => ({ ...body, updated_at: SAVED.updated_at }));
    renderWithProviders(<HouseholdProfile />);
    const user = userEvent.setup();
    const tick = () => screen.getByRole("checkbox", { name: "Avoid traces too" });
    await screen.findByText(/^Last saved /);
    await user.click(tick());
    await screen.findByText("Saved.");
    expect(tick()).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Remove saved diets and allergies" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(pressed("Vegetarian")).toBe(false));
    await user.click(screen.getByRole("button", { name: "Fish" }));
    expect(tick()).not.toBeChecked();
  });

  it("offers no removal when nothing is saved", async () => {
    setUp(null);
    renderWithProviders(<HouseholdProfile />);
    await screen.findByRole("button", { name: "Vegetarian" });
    expect(screen.queryByRole("button", { name: "Remove saved diets and allergies" })).toBeNull();
  });

  it("is all Czech in a Czech UI", async () => {
    setUp();
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    renderWithProviders(<HouseholdProfile />);
    expect(await screen.findByText("Vaše uložené diety a alergie")).toBeInTheDocument();
    await screen.findByText(/Naposledy uloženo/);
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});
