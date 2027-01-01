import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/test-utils";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { EaterPicker, NotCookedFor, WhoEats } from "./EaterPicker";
import { NotChecked } from "./NotChecked";
import { formatDate } from "../i18n/localeFormat";
import { headCount, useEaterChoice } from "../hooks/useEaterChoice";
import { usePreferencesStore } from "../store/usePreferencesStore";
import { FEEDBACK_PRIVATE_ATTR } from "../feedback/context";
import * as AuthCtx from "../contexts/AuthContext";
import * as api from "../api";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import type { AuthState, DietaryProfile, Household, HouseholdMember, HouseholdPerson } from "../types";

function authState(over: Partial<AuthState> = {}): AuthState {
  return { userId: 1, householdsEnabled: true, healthConsent: true, ...over } as unknown as AuthState;
}

function profile(over: Partial<DietaryProfile> = {}): DietaryProfile {
  return { diet_types: [], allergens: [], avoid_ingredients: [], updated_at: "2026-11-05T10:00:00Z", ...over };
}

const ME: HouseholdMember = {
  id: 1,
  email: "me@example.com",
  profile: profile({ diet_types: ["vegetarian"], allergens: ["milk"] }),
  needs_consent: false,
};
const PARTNER: HouseholdMember = {
  id: 2,
  email: "partner@example.com",
  profile: profile({ allergens: ["eggs", "milk"], avoid_ingredients: ["coriander"] }),
  needs_consent: false,
};
const THIRD: HouseholdMember = { id: 3, email: "third@example.com", profile: null, needs_consent: false };
// What the server sends for a member whose consent lapsed: no profile.
const LAPSED: HouseholdMember = { ...PARTNER, profile: null, needs_consent: true };

/** The month of birth of a child exactly this many months old today, counted
 *  from the last day of it. */
function bornMonthsAgo(months: number): string {
  const now = new Date();
  const born = new Date(now.getFullYear(), now.getMonth() - months - 1, 1);
  return `${born.getFullYear()}-${String(born.getMonth() + 1).padStart(2, "0")}-01`;
}

function person(id: number, name: string, over: Partial<HouseholdPerson> = {}): HouseholdPerson {
  return { id, name, born: null, portion: 1, diet: profile(), diet_hidden: false, diet_yours: true, ...over };
}
const MAX = person(5, "Max", { born: bornMonthsAgo(40), portion: 0.46, diet: profile({ allergens: ["eggs"] }) });
const ELLA = person(6, "Ella", { born: bornMonthsAgo(8), portion: 0, diet: profile({ allergens: ["milk"] }) });
const GRANDMA = person(7, "Grandma");

function household(members: HouseholdMember[], people?: HouseholdPerson[]): Household {
  return { members, people, invites: [], max_members: 6, max_live_invites: 3 };
}

/** The picker plus what the form would send, as JSON. */
function Harness() {
  const choice = useEaterChoice();
  const byHand = usePreferencesStore();
  return (
    <>
      <EaterPicker choice={choice} />
      <NotCookedFor choice={choice} />
      <output data-testid="sent">{JSON.stringify(choice.request)}</output>
      <output data-testid="in-part">{String(choice.childrenInPart)}</output>
      <output data-testid="count">{headCount(choice, byHand.peopleCount, byHand.peopleCountFor)}</output>
      <button onClick={() => byHand.setPeopleCount(8, choice.who)}>cook for eight</button>
      <output data-testid="you-need-consent">{String(choice.youNeedConsent)}</output>
      <output data-testid="unused">{JSON.stringify(choice.unusedProfile)}</output>
    </>
  );
}
const sent = () => JSON.parse(screen.getByTestId("sent").textContent ?? "") as { eaters?: number[]; people?: number[] };
const count = () => Number(screen.getByTestId("count").textContent);

/** Without the harness's JSON outputs, which are not UI text. */
function EaterPickerOnly() {
  return <EaterPicker choice={useEaterChoice()} />;
}
function RepeatPickerOnly() {
  return <EaterPicker choice={useEaterChoice()} purpose="repeat" />;
}

function setUp(members: HouseholdMember[] = [ME, PARTNER], state: AuthState = authState(), people?: HouseholdPerson[]) {
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue(state);
  return vi.spyOn(api, "fetchHousehold").mockResolvedValue(household(members, people));
}

beforeEach(() => {
  vi.restoreAllMocks();
  usePreferencesStore.getState().reset();
});
afterEach(() => act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false })));

describe("EaterPicker", () => {
  it("shows nothing to someone alone in their household, and sends nothing", async () => {
    const fetched = setUp([ME]);
    renderWithProviders(<Harness />);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    // Let the household arrive and render before looking.
    await act(async () => {
      await fetched.mock.results[0].value;
    });
    expect(screen.queryByText("Who's eating")).toBeNull();
    expect(sent()).toEqual({});
  });

  it("hands the form your saved profile when you are alone, the one case it does not apply", async () => {
    setUp([ME]);
    renderWithProviders(<Harness />);
    await vi.waitFor(() => expect(JSON.parse(screen.getByTestId("unused").textContent ?? "")).toEqual(ME.profile));
  });

  it("has no unused profile in a shared household, nor one your consent does not cover", async () => {
    setUp([ME, PARTNER]);
    const { unmount } = renderWithProviders(<Harness />);
    await screen.findByLabelText("me@example.com (you)");
    expect(screen.getByTestId("unused")).toHaveTextContent("null");
    unmount();

    const fetched = setUp([{ ...ME, profile: null, needs_consent: true }]);
    renderWithProviders(<Harness />);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    await act(async () => {
      await fetched.mock.results[0].value;
    });
    expect(screen.getByTestId("unused")).toHaveTextContent("null");
  });

  it("names the traces of those who are ticked", async () => {
    setUp([ME, { ...PARTNER, profile: profile({ allergens: ["eggs", "milk"], traces: ["eggs", "milk"] }) }]);
    renderWithProviders(<Harness />);
    expect(await screen.findByText("Traces too: Eggs, Milk / dairy")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("partner@example.com"));
    expect(screen.queryByText(/Traces too/)).toBeNull();
  });

  it("asks for nothing while households are off", () => {
    const fetched = setUp([ME, PARTNER], authState({ householdsEnabled: false }));
    renderWithProviders(<Harness />);
    expect(fetched).not.toHaveBeenCalled();
    expect(screen.queryByText("Who's eating")).toBeNull();
  });

  it("ticks everyone, marks you, and shows the union of what they saved", async () => {
    setUp();
    renderWithProviders(<Harness />);
    const me = await screen.findByLabelText("me@example.com (you)");
    expect(me).toBeChecked();
    expect(screen.getByLabelText("partner@example.com")).toBeChecked();
    expect(screen.getByText("Diets: Vegetarian")).toBeInTheDocument();
    expect(screen.getByText("Allergies: Milk / dairy, Eggs")).toBeInTheDocument();
    expect(screen.getByText("Avoid: coriander")).toBeInTheDocument();
    expect(sent()).toEqual({});
  });

  it("keeps the members, the summary and their notes out of a feedback report", async () => {
    setUp([ME, LAPSED]);
    renderWithProviders(<Harness />);
    const isPrivate = (el: Element) => el.closest(`[${FEEDBACK_PRIVATE_ATTR}]`) !== null;
    expect(isPrivate(await screen.findByLabelText("me@example.com (you)"))).toBe(true);
    expect(isPrivate(screen.getByLabelText("partner@example.com"))).toBe(true);
    expect(isPrivate(screen.getByText(/^Allergies:/))).toBe(true);
    expect(isPrivate(screen.getByText(/partner@example\.com.*consent/i))).toBe(true);
    expect(isPrivate(screen.getByText("Who's eating"))).toBe(false);
  });

  it("drops an unticked person's diets from the summary and sends who is left", async () => {
    setUp();
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("partner@example.com"));
    expect(sent()).toEqual({ eaters: [1] });
    expect(screen.getByText("Allergies: Milk / dairy")).toBeInTheDocument();
    expect(screen.queryByText(/^Avoid:/)).toBeNull();
  });

  it("goes back to everyone, which sends nothing, once all are ticked again", async () => {
    setUp();
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    const partner = await screen.findByLabelText("partner@example.com");
    await user.click(partner);
    await user.click(partner);
    expect(sent()).toEqual({});
  });

  it("always keeps someone ticked, so a plan is never checked against nobody", async () => {
    setUp([ME, PARTNER, THIRD]);
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("partner@example.com"));
    await user.click(screen.getByLabelText("third@example.com"));
    expect(sent()).toEqual({ eaters: [1] });

    const me = screen.getByLabelText("me@example.com (you)");
    expect(me).toBeDisabled();
    await user.click(me);
    expect(me).toBeChecked();
    expect(sent()).toEqual({ eaters: [1] });

    // Ticking someone back frees you again.
    await user.click(screen.getByLabelText("partner@example.com"));
    expect(me).toBeEnabled();
  });

  it("never sends someone who left the household since they were picked", async () => {
    const fetched = setUp([ME, PARTNER, THIRD]);
    const { queryClient } = renderWithProviders(<Harness />);
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("third@example.com"));
    expect(sent()).toEqual({ eaters: [1, 2] });

    // The partner leaves from their phone; the household reloads without them.
    fetched.mockResolvedValue(household([ME, THIRD]));
    await act(() => queryClient.invalidateQueries({ queryKey: ["household"] }));
    await vi.waitFor(() => expect(screen.queryByLabelText("partner@example.com")).toBeNull());

    expect(sent()).toEqual({ eaters: [1] });
    // Ticking the one left out is everyone again, so nothing is sent.
    await user.click(screen.getByLabelText("third@example.com"));
    expect(sent()).toEqual({});
  });

  it("says so when nobody ticked has anything saved", async () => {
    setUp([
      { ...ME, profile: null },
      { ...PARTNER, profile: null },
    ]);
    renderWithProviders(<Harness />);
    expect(await screen.findByText("The people ticked have no diets or allergies saved.")).toBeInTheDocument();
  });

  it("warns that baby food applies to every meal", async () => {
    setUp([ME, { ...PARTNER, profile: profile({ diet_types: ["baby_food"] }) }]);
    renderWithProviders(<Harness />);
    expect(await screen.findByText(/Baby food applies to every meal/)).toBeInTheDocument();
  });

  it("names someone ticked whose consent the server says is missing, and stops once they are unticked", async () => {
    setUp([ME, LAPSED]);
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    expect(await screen.findByText(/partner@example.com hasn't confirmed consent/)).toBeInTheDocument();
    // Their data is not shown without consent, so the summary is only yours.
    expect(screen.getByText("Allergies: Milk / dairy")).toBeInTheDocument();
    await user.click(screen.getByLabelText("partner@example.com"));
    expect(screen.queryByText(/hasn't confirmed consent/)).toBeNull();
  });

  it("does not claim nothing is saved next to someone whose data needs consent", async () => {
    setUp([{ ...ME, profile: null }, LAPSED]);
    renderWithProviders(<Harness />);
    expect(await screen.findByText(/partner@example.com hasn't confirmed consent/)).toBeInTheDocument();
    expect(screen.queryByText(/have no diets or allergies saved/)).toBeNull();
  });

  it("names nobody the server does not flag", async () => {
    setUp([ME, { ...PARTNER, profile: null }]);
    renderWithProviders(<Harness />);
    await screen.findByLabelText("partner@example.com");
    expect(screen.queryByText(/hasn't confirmed consent/)).toBeNull();
  });

  it("asks you, not about you, when your own saved data needs consent", async () => {
    setUp([{ ...ME, profile: null, needs_consent: true }, PARTNER]);
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    expect(await screen.findByText(/Your saved diets and allergies are used only with your consent/)).toBeInTheDocument();
    expect(screen.queryByText(/me@example.com hasn't confirmed consent/)).toBeNull();
    expect(screen.getByTestId("you-need-consent")).toHaveTextContent("true");

    await user.click(screen.getByLabelText("me@example.com (you)"));

    expect(screen.queryByText(/used only with your consent/)).toBeNull();
    expect(screen.getByTestId("you-need-consent")).toHaveTextContent("false");
  });

  it("says, above the plan list, that a repeated copy is made for them", async () => {
    setUp();
    renderWithProviders(<RepeatPickerOnly />);
    expect(await screen.findByText("Their saved diets and allergies, which the copy is made for:")).toBeInTheDocument();
    expect(screen.queryByText(/added to what you pick below/)).toBeNull();
  });

  it("is all Czech for Repeat too", async () => {
    setUp();
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    renderWithProviders(<RepeatPickerOnly />);
    expect(await screen.findByText("Jejich uložené diety a alergie, pro které se kopie vytvoří:")).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it("is all Czech in a Czech UI", async () => {
    setUp([{ ...ME, needs_consent: true, profile: null }, LAPSED]);
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    renderWithProviders(<EaterPickerOnly />);
    expect(await screen.findByText("Kdo bude jíst")).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});

describe("children and guests without an account", () => {
  const box = (name: string) => screen.getByLabelText(name);

  it("counts somebody you added from then on, and your own saved profile with them", async () => {
    setUp([ME], authState(), [MAX]);
    renderWithProviders(<Harness />);
    expect(await screen.findByLabelText("Max")).toBeChecked();
    expect(box("me@example.com (you)")).toBeChecked();
    expect(screen.getByText("Allergies: Milk / dairy, Eggs")).toBeInTheDocument();
    expect(screen.getByText(/what a child under 5 should not get/)).toBeInTheDocument();
    expect(sent()).toEqual({});
    expect(screen.getByTestId("unused")).toHaveTextContent("null");
  });

  it("remembers whom you unticked, and says so beside Generate", async () => {
    setUp([ME], authState(), [MAX, GRANDMA]);
    const { unmount } = renderWithProviders(<Harness />);
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("Max"));
    await user.click(box("Grandma"));
    expect(sent()).toEqual({ people: [] });
    // Grandma has nothing to avoid: leaving her out changes no food.
    expect(screen.getByText("Not cooking for: Max (Eggs).")).toBeInTheDocument();
    expect(screen.queryByText(/child under 5/)).toBeNull();
    unmount();

    renderWithProviders(<Harness />);
    expect(await screen.findByLabelText("Max")).not.toBeChecked();
    await user.click(box("Max"));
    expect(sent()).toEqual({ people: [5] });
    expect(screen.queryByText(/Not cooking for/)).toBeNull();
  });

  it("cooks for the child alone, and never for nobody", async () => {
    const fetched = setUp([ME], authState(), [MAX]);
    const { queryClient } = renderWithProviders(<Harness />);
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("me@example.com (you)"));
    // Everybody saved is ticked, but no list beside `eaters: []` is refused.
    expect(sent()).toEqual({ eaters: [], people: [5] });
    expect(box("Max")).toBeDisabled();

    // Max is deleted on another phone, and only a guest is left beside you.
    fetched.mockResolvedValue(household([ME], [ELLA]));
    await act(() => queryClient.invalidateQueries({ queryKey: ["household"] }));
    await screen.findByLabelText("Ella");
    expect(box("me@example.com (you)")).toBeChecked();
    expect(sent()).toEqual({ people: [] });
  });

  it("leaves a baby out until it is ticked by hand, and always says which", async () => {
    setUp([ME], authState(), [ELLA]);
    const { unmount } = renderWithProviders(<Harness />);
    const user = userEvent.setup();
    expect(await screen.findByLabelText("Ella")).not.toBeChecked();
    expect(screen.getByText("Ella: tick a baby and everything is cooked as baby food, for everyone.")).toBeInTheDocument();
    expect(screen.getByText("Not cooking for: Ella (Milk / dairy).")).toBeInTheDocument();
    // Without a list the server would count what she must avoid.
    expect(sent()).toEqual({ people: [] });

    await user.click(box("Ella"));
    // Named although everybody is ticked: with no list her age would not count.
    expect(sent()).toEqual({ people: [6] });
    expect(screen.getByText(/Baby food applies to every meal/)).toBeInTheDocument();
    expect(screen.queryByText(/tick a baby/)).toBeNull();
    unmount();

    renderWithProviders(<Harness />);
    expect(await screen.findByLabelText("Ella")).not.toBeChecked();
  });

  it("ends the baby's exception on the first birthday, and offers nobody under six months", async () => {
    setUp([ME], authState(), [
      person(6, "Ella", { born: bornMonthsAgo(12) }),
      person(8, "Tom", { born: bornMonthsAgo(5), diet: null }),
    ]);
    renderWithProviders(<Harness />);
    expect(await screen.findByLabelText("Ella")).toBeChecked();
    expect(box("Tom")).toBeDisabled();
    expect(box("Tom")).not.toBeChecked();
    const now = new Date();
    const from = formatDate(new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(), "en");
    expect(screen.getByText(`Tom: we don't plan meals for a baby under six months. You can tick them from ${from}.`)).toBeInTheDocument();
    expect(sent()).toEqual({ people: [6] });
  });

  it("says beforehand whom the server would refuse to cook for, and what helps", async () => {
    setUp([ME], authState({ healthConsent: false }), [
      person(5, "Max", { diet: null }),
      person(6, "Eva", { diet: null, diet_hidden: true, diet_yours: false }),
      // What you saved yourself comes also without your consent.
      person(7, "Grandma", { diet: profile({ allergens: ["fish"] }) }),
    ]);
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    expect(await screen.findByText(/^Max: nobody has filled in/)).toBeInTheDocument();
    expect(screen.getByText(/^Eva: the member who filled in/)).toBeInTheDocument();
    expect(screen.getByText(/^Grandma: what you saved is used only with your consent/)).toBeInTheDocument();
    expect(screen.getByTestId("you-need-consent")).toHaveTextContent("true");
    expect(screen.queryByText(/Allergies:.*Fish/)).toBeNull();
    await user.click(box("Grandma"));
    expect(screen.getByTestId("you-need-consent")).toHaveTextContent("false");
    // Something is saved there, although nobody may see what.
    expect(screen.getByText("Not cooking for: Grandma.")).toBeInTheDocument();
  });

  it.each([
    [[], 1], [[0.33], 2], [[0.33, 0.64], 2], [[0.78], 2], [[0.46, 0.46, 0.46], 2], [[1, 0.33], 2], [[1, 0.46, 0.64], 3], [Array(12).fill(1), 10],
  ] as [number[], number][])("counts you with people who eat %j of a portion as %i", async (portions, people) => {
    setUp([ME, ...(portions.length === 0 ? [PARTNER] : [])], authState(), portions.map((p, i) => person(i + 5, `child ${i}`, { portion: p })));
    renderWithProviders(<Harness />);
    await screen.findByLabelText("me@example.com (you)");
    if (portions.length === 0) await userEvent.setup().click(box("partner@example.com"));
    expect(count()).toBe(people);
    expect(screen.getByTestId("in-part")).toHaveTextContent(String(people < 1 + portions.length && people < 10));
  });

  it("changes only the one you click, also when everybody left out shows ticked", async () => {
    // The device remembers both parents out, from an evening the baby ate alone.
    usePreferencesStore.setState({ leftOut: ["m1", "m2"] });
    setUp([ME, PARTNER], authState(), [ELLA]);
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    expect(await screen.findByLabelText("partner@example.com")).toBeChecked();
    await user.click(box("Ella"));
    expect(sent()).toEqual({ people: [6] }); // both parents too
    expect([box("me@example.com (you)"), box("partner@example.com"), box("Ella")].map((b) => (b as HTMLInputElement).checked)).toEqual([true, true, true]);
    await user.click(box("partner@example.com"));
    expect(box("me@example.com (you)")).toBeChecked();
    expect(usePreferencesStore.getState().leftOut).toEqual(["m2"]);
  });

  it("keeps a number set by hand for the same people only", async () => {
    setUp([ME, PARTNER], authState(), [MAX]);
    const { unmount } = renderWithProviders(<Harness />);
    const user = userEvent.setup();
    await screen.findByLabelText("Max");
    expect(count()).toBe(2); // Max eats 0.46 of a portion
    await user.click(screen.getByText("cook for eight"));
    expect(count()).toBe(8);
    unmount();
    renderWithProviders(<Harness />);
    await screen.findByLabelText("Max");
    expect(count()).toBe(8);
    await user.click(box("Max"));
    expect(count()).toBe(2);
    await user.click(box("Max"));
    expect(count()).toBe(8);
  });

  it("keeps names, notes and what they avoid out of a feedback report", async () => {
    setUp([ME], authState(), [person(5, "Max", { diet: null }), ELLA]);
    renderWithProviders(<Harness />);
    await screen.findByLabelText("Max");
    for (const text of [/^Max: nobody/, /^Ella: tick/, /^Not cooking for/]) {
      expect(screen.getByText(text).closest(`[${FEEDBACK_PRIVATE_ATTR}]`)).not.toBeNull();
    }
  });

  it("leads to the people in Settings while they can be saved, also before there is anybody", async () => {
    setUp([ME], authState({ peopleEnabled: true }));
    const { unmount } = renderWithProviders(<Picker />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Children and guests you cook for" }));
    expect(window.location.pathname).toBe("/app/settings/household");
    unmount();
    window.history.replaceState(null, "", "/");

    setUp([ME, PARTNER], authState(), [MAX]);
    renderWithProviders(<Picker />);
    expect(await screen.findByLabelText("Max")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Children and guests/ })).toBeNull();
  });

  it("is all Czech", async () => {
    setUp([ME], authState({ peopleEnabled: true }), [
      { ...MAX, name: "Tomáš" }, { ...ELLA, name: "Eliška" }, person(8, "Eva", { diet: null }),
      person(9, "Jan", { born: bornMonthsAgo(2) }), person(10, "Babi", { diet: null, diet_hidden: true, diet_yours: false }),
      person(11, "Honza", { diet: profile({ allergens: ["fish"] }) }),
    ]);
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    renderWithProviders(<Picker />);
    expect(await screen.findByText("Nevaří se pro: Eliška (Mléko).")).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});

describe("NotChecked", () => {
  it("says nothing while everything saved may be used", async () => {
    const fetched = setUp([ME, PARTNER], authState(), [MAX, GRANDMA]);
    renderWithProviders(<NotChecked />);
    await act(async () => { await fetched.mock.results[0].value; });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says nothing to somebody alone, whose saved profile is not used anyway", async () => {
    setUp([{ ...ME, profile: null, needs_consent: true }], authState({ healthConsent: false }));
    const { queryClient } = renderWithProviders(<NotChecked />);
    await waitFor(() => expect(queryClient.getQueryData(["household", 1])).toBeDefined());
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says that your own is not used, and leads to the consent", async () => {
    setUp([{ ...ME, profile: null, needs_consent: true }, PARTNER], authState({ healthConsent: false }));
    renderWithProviders(<NotChecked />);
    expect(await screen.findByRole("note")).toHaveTextContent(/^The diets and allergies you saved are not used/);
    await userEvent.setup().click(screen.getByRole("button", { name: "Confirm it again" }));
    expect(window.location.pathname).toBe("/app/settings/health");
    window.history.replaceState(null, "", "/");
  });

  it("names the others, privately, and not a child you saved yourself", async () => {
    setUp([ME, LAPSED], authState({ healthConsent: false }), [
      MAX, person(8, "Eva", { diet: null }), person(9, "Jan", { diet: null, diet_hidden: true, diet_yours: false }), GRANDMA,
    ]);
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    renderWithProviders(<NotChecked />);
    const [yours, others] = await screen.findAllByRole("note");
    expect(yours).toHaveTextContent(/Potvrdit znovu$/);
    expect(others).toHaveTextContent("použít: partner@example.com, Eva, Jan.");
    expect(others).toHaveAttribute(FEEDBACK_PRIVATE_ATTR);
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});

function Picker() {
  const choice = useEaterChoice();
  return (
    <>
      <WhoEats choice={choice} />
      <NotCookedFor choice={choice} />
    </>
  );
}
