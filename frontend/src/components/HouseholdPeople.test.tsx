import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/test-utils";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { stubLocationReload } from "../test/location";
import { FEEDBACK_PRIVATE_ATTR } from "../feedback/context";
import * as AuthCtx from "../contexts/AuthContext";
import * as api from "../api";
import { en } from "../i18n/en";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";
import type { AuthState, Household, HouseholdPerson } from "../types";
import { monthsOld } from "../utils/personAge";
import { HouseholdPeople } from "./HouseholdPeople";
import { HouseholdSettings } from "./HouseholdSettings";

const EGGS = {
  diet_types: ["vegetarian"],
  allergens: ["eggs"],
  avoid_ingredients: ["okra"],
  updated_at: "2026-12-28T10:00:00Z",
};

const person = (over: Partial<HouseholdPerson> = {}): HouseholdPerson => ({
  id: 1,
  name: "Ella",
  born: null,
  diet: EGGS,
  diet_hidden: false,
  diet_yours: true,
  ...over,
});

const household = (people: HouseholdPerson[] = []): Household => ({
  members: [
    { id: 1, email: "me@example.com", profile: null, needs_consent: false },
    { id: 2, email: "partner@example.com", profile: null, needs_consent: false },
  ],
  invites: [],
  max_members: 6,
  max_live_invites: 3,
  people,
  max_people: 10,
});

function signIn(over: Partial<AuthState> = {}) {
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue({
    userId: 1,
    email: "me@example.com",
    householdsEnabled: true,
    peopleEnabled: true,
    healthConsent: true,
    refreshProfile: vi.fn().mockResolvedValue(null),
    ...over,
  } as unknown as AuthState);
}

beforeEach(() => {
  vi.restoreAllMocks();
  signIn();
});
afterEach(() => act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false })));

describe("monthsOld", () => {
  it.each([
    ["2026-05-01", "2026-05-31", 0],
    ["2026-05-01", "2026-06-30", 0], // the 31st may be the birthday
    ["2026-05-01", "2026-07-01", 1],
    ["2026-05-01", "2027-06-01", 12],
  ])("born %s, on %s: %i", (born, today, months) => {
    expect(monthsOld(born, new Date(`${today}T12:00:00`))).toBe(months);
  });
});

describe("HouseholdPeople", () => {
  it("shows nothing while it is off and nobody is saved", () => {
    signIn({ peopleEnabled: false });
    const { container } = renderWithProviders(<HouseholdPeople household={household()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("turned off again, still lets you change and remove who is saved, and adds nobody", async () => {
    signIn({ peopleEnabled: false });
    const remove = vi.spyOn(api, "deletePerson").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdPeople household={household([person()])} />);
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Edit Ella" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Add somebody" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove Ella" }));
    expect(remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(1, expect.anything()));
  });

  it("tells nothing said, nothing to avoid and hidden apart", () => {
    renderWithProviders(
      <HouseholdPeople
        household={household([
          person(),
          person({ id: 2, name: "Max", diet: null }),
          person({ id: 5, name: "Ben", diet: { ...EGGS, traces: ["eggs"] } }),
          person({ id: 3, name: "Grandma", diet: { ...EGGS, diet_types: [], allergens: [], avoid_ingredients: [] } }),
          person({ id: 4, name: "Eva", diet: null, diet_hidden: true }),
        ])}
      />,
    );
    const [ella, max, ben, grandma, eva] = screen.getAllByRole("listitem");
    expect(ella).toHaveTextContent(/Vegetarian.*Eggs.*okra/);
    expect(ella).not.toHaveTextContent("traces");
    expect(ben).toHaveTextContent("Allergies: Eggs, traces too");
    expect(max).toHaveTextContent("Fill in what they must avoid.");
    expect(grandma).toHaveTextContent("No diets or allergies.");
    expect(eva).toHaveTextContent("Another member filled in");
    expect(within(max).queryByRole("button", { name: /Delete it/ })).not.toBeInTheDocument();
    expect(within(eva).getByRole("button", { name: /Delete it/ })).toBeInTheDocument();
    expect(ella.closest(`[${FEEDBACK_PRIVATE_ATTR}]`)).not.toBeNull();
  });

  it("deletes what somebody else said only after a second yes", async () => {
    const forget = vi.spyOn(api, "deletePersonDiet").mockResolvedValue(undefined);
    const remove = vi.spyOn(api, "deletePerson");
    renderWithProviders(<HouseholdPeople household={household([person({ diet: null, diet_hidden: true })])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Delete it/ }));
    expect(forget).not.toHaveBeenCalled();
    expect(screen.getByText(/deleted for good/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(forget).toHaveBeenCalledWith(1, expect.anything()));
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps the keyboard's place when the form opens and closes", async () => {
    renderWithProviders(<HouseholdPeople household={household([person()])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit Ella" }));
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: "People you cook for" })).toHaveFocus();
  });

  it("adds a child: age, what they avoid and your word for it are all asked", async () => {
    const add = vi.spyOn(api, "addPerson").mockResolvedValue(person({ id: 7, diet: null }));
    const diet = vi.spyOn(api, "savePersonDiet").mockResolvedValue(person({ id: 7 }));
    renderWithProviders(<HouseholdPeople household={household()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add somebody" }));
    // Neither is chosen beforehand: a child saved as an adult gets no age rules.
    expect(screen.getByRole("radio", { name: /Adult/ })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /Child/ })).not.toBeChecked();
    await user.type(screen.getByLabelText("Name"), " Ella ");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(add).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: /Child/ }));
    await user.selectOptions(screen.getByLabelText("Month of birth"), "May");
    await user.selectOptions(screen.getByLabelText("Year of birth"), String(new Date().getFullYear() - 1));
    // Baby food follows from the age.
    expect(screen.queryByRole("button", { name: en["diet.baby_food"] })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: en["diet.vegan"] })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(add).not.toHaveBeenCalled(); // "nothing to avoid" is an answer too, and needs your word
    await user.click(screen.getByRole("button", { name: "Eggs" }));
    await user.click(screen.getByRole("checkbox", { name: "Avoid traces too" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(add).not.toHaveBeenCalled(); // not vouched for yet
    await user.click(screen.getByRole("checkbox", { name: /parent or guardian/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(diet).toHaveBeenCalled());
    expect(add.mock.calls[0][0]).toEqual({ name: "Ella", born: `${new Date().getFullYear() - 1}-05-01` });
    expect(diet.mock.calls[0].slice(0, 2)).toEqual([
      7,
      { diet_types: [], allergens: ["eggs"], avoid_ingredients: [], traces: ["eggs"], vouched: true, updated_at: null },
    ]);
    expect(await screen.findByRole("button", { name: "Add somebody" })).toBeInTheDocument();
  });

  it("does not add somebody twice when only their diet was refused", async () => {
    const add = vi.spyOn(api, "addPerson").mockResolvedValue(person({ id: 7, diet: null }));
    const change = vi.spyOn(api, "changePerson").mockResolvedValue(person({ id: 7, diet: null }));
    vi.spyOn(api, "savePersonDiet").mockRejectedValueOnce(new Error("no")).mockResolvedValue(person());
    renderWithProviders(<HouseholdPeople household={household()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add somebody" }));
    await user.type(screen.getByLabelText("Name"), "Eva");
    await user.click(screen.getByRole("radio", { name: /Adult/ }));
    await user.click(screen.getByRole("checkbox", { name: /agreed/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(change).toHaveBeenCalledWith(7, { name: "Eva", born: null }, expect.anything()));
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("a new name alone neither asks for your word nor touches the diet", async () => {
    const change = vi.spyOn(api, "changePerson").mockResolvedValue(person());
    const diet = vi.spyOn(api, "savePersonDiet");
    renderWithProviders(<HouseholdPeople household={household([person({ born: "2024-03-01" })])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit Ella" }));
    await user.type(screen.getByLabelText("Name"), "nka");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith(1, { name: "Ellanka", born: "2024-03-01" }, expect.anything()),
    );
    expect(diet).not.toHaveBeenCalled();
  });

  it("a save names the version the form was opened with, also after the list refreshed", async () => {
    vi.spyOn(api, "changePerson").mockResolvedValue(person());
    const diet = vi.spyOn(api, "savePersonDiet").mockRejectedValue(new Error("changed"));
    const { rerender } = renderWithProviders(<HouseholdPeople household={household([person()])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit Ella" }));
    await user.click(screen.getByRole("button", { name: "Fish" }));
    await user.click(screen.getByRole("checkbox", { name: /agreed/ }));
    rerender(
      <HouseholdPeople
        household={household([person({ diet: { ...EGGS, updated_at: "2026-12-28T11:00:00Z" } })])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(diet).toHaveBeenCalled());
    expect(diet.mock.calls[0][1]).toMatchObject({ allergens: ["eggs", "fish"], updated_at: EGGS.updated_at });
  });

  it("keeps a food still being typed", async () => {
    vi.spyOn(api, "savePersonDiet").mockResolvedValue(person());
    renderWithProviders(<HouseholdPeople household={household([person()])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit Ella" }));
    await user.click(screen.getByRole("checkbox", { name: /agreed/ }));
    await user.type(screen.getByLabelText("Ingredients to avoid"), "kiwi");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.savePersonDiet).toHaveBeenCalled());
    expect(vi.mocked(api.savePersonDiet).mock.calls[0][1].avoid_ingredients).toEqual(["okra", "kiwi"]);
  });

  /** The card in Settings, with what the server says changing behind it. */
  async function openCard(before: HouseholdPerson) {
    const fetched = vi.spyOn(api, "fetchHousehold").mockResolvedValue(household([before]));
    vi.spyOn(api, "fetchDietaryProfile").mockResolvedValue(null);
    const { queryClient } = renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Ella" }));
    const partnerSaves = async (...now: HouseholdPerson[]) => {
      fetched.mockResolvedValue(household(now));
      await act(() => queryClient.invalidateQueries({ queryKey: ["household"] }));
    };
    const card = () => within(screen.getByRole("form", { name: "Edit Ella" }));
    return { user, fetched, partnerSaves, card, queryClient };
  }

  it("does not put back a month of birth a partner has corrected", async () => {
    const change = vi.spyOn(api, "changePerson").mockResolvedValue(person());
    const diet = vi.spyOn(api, "savePersonDiet").mockResolvedValue(person());
    const { user, partnerSaves, card } = await openCard(person({ born: "2023-05-01" }));
    await partnerSaves(person({ born: "2026-05-01" }));
    await user.click(card().getByRole("button", { name: "Fish" }));
    await user.click(card().getByRole("checkbox", { name: /parent or guardian/ }));
    await user.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(diet).toHaveBeenCalled());
    expect(change).not.toHaveBeenCalled();

    await user.click(await screen.findByRole("button", { name: "Edit Ella" }));
    await partnerSaves(person({ born: "2025-05-01" }));
    await user.type(card().getByLabelText("Name"), " B");
    await user.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(change).toHaveBeenCalled());
    expect(change.mock.calls[0][1]).toEqual({ name: "Ella B", born: "2025-05-01" });
  });

  it("refused because a partner saved meanwhile, shows theirs and saves the next time", async () => {
    const diet = vi.spyOn(api, "savePersonDiet").mockRejectedValueOnce(new Error("Look at it first.")).mockResolvedValue(person());
    const { user, fetched, card } = await openCard(person());
    await user.click(card().getByRole("button", { name: "Fish" }));
    await user.click(card().getByRole("checkbox", { name: /agreed/ }));
    const theirs = { ...EGGS, allergens: ["peanuts"], updated_at: "2026-12-28T11:00:00Z" };
    fetched.mockResolvedValue(household([person({ diet: theirs })]));
    await user.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(card().getByRole("button", { name: "Peanuts" })).toHaveAttribute("aria-pressed", "true"));
    expect(card().getByRole("button", { name: "Fish" })).toHaveAttribute("aria-pressed", "false");
    expect(card().getByRole("alert")).toHaveTextContent("Look at it first.");
    // Your word was for what you had filled in, not for theirs.
    expect(card().getByRole("checkbox", { name: /agreed/ })).not.toBeChecked();
    await user.click(card().getByRole("checkbox", { name: /agreed/ }));
    await user.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(diet).toHaveBeenCalledTimes(2));
    expect(diet.mock.calls.map((c) => c[1].updated_at)).toEqual([EGGS.updated_at, theirs.updated_at]);
  });

  it("says that the person whose card is open was removed", async () => {
    const { partnerSaves } = await openCard(person());
    await partnerSaves(person({ id: 2, name: "Max" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit Ella" })).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent("Somebody else has removed this person meanwhile.");
    expect(screen.getByRole("button", { name: "Add somebody" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Edit Max" })).toBeEnabled();
  });

  it("a change reads the cookbook and the plans again, which warn about them", async () => {
    vi.spyOn(api, "changePerson").mockResolvedValue(person());
    const { user, card, queryClient } = await openCard(person());
    const again = vi.spyOn(queryClient, "invalidateQueries");
    await user.type(card().getByLabelText("Name"), " B");
    await user.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(again.mock.calls.map(([f]) => f?.queryKey?.[0])).toEqual(expect.arrayContaining(["cookbook", "mealEntries", "openPlan", "sharedShopping", "household"])));
  });

  it("asks for your consent also when you only vouch for an allergy again", async () => {
    signIn({ healthConsent: false, grantHealthConsent: vi.fn() });
    renderWithProviders(<HouseholdPeople household={household([person()])} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit Ella" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: /agreed/ }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /I consent/i })).toBeInTheDocument();
  });

  it("an allergy waits for your consent", async () => {
    signIn({ healthConsent: false, grantHealthConsent: vi.fn() });
    renderWithProviders(<HouseholdPeople household={household()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add somebody" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Eggs" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /I consent to Mealbot/ })).toBeInTheDocument();
  });

  it("speaks Czech", async () => {
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    const { container } = renderWithProviders(
      <HouseholdPeople household={household([person({ born: "2024-03-01" }), person({ id: 2, name: "Max", diet: null })])} />,
    );
    expect(untranslatedEnglishIn(container)).toEqual([]);
    await userEvent.setup().click(screen.getByRole("button", { name: "Přidat osobu" }));
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe("leaving with them", () => {
  it("takes whoever you filled in unless you say otherwise", async () => {
    stubLocationReload();
    vi.spyOn(api, "fetchDietaryProfile").mockResolvedValue(null);
    vi.spyOn(api, "fetchHousehold").mockResolvedValue(
      household([person(), person({ id: 2, name: "Max", diet_yours: false }), person({ id: 3, name: "Eva" })]),
    );
    const leave = vi.spyOn(api, "leaveHousehold").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Leave household" }));
    const who = screen.getByRole("group", { name: "Who comes with you?" });
    expect(within(who).getByRole("checkbox", { name: "Ella" })).toBeChecked();
    expect(within(who).getByRole("checkbox", { name: "Max" })).not.toBeChecked();
    await user.click(within(who).getByRole("checkbox", { name: "Eva" }));
    await user.click(within(who).getByRole("checkbox", { name: "Max" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(leave).toHaveBeenCalledWith(expect.anything(), [1, 2]));
  });
});
