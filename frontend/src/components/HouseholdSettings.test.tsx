import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/test-utils";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { stubLocationReload } from "../test/location";
import { HouseholdSettings } from "./HouseholdSettings";
import { FEEDBACK_PRIVATE_ATTR } from "../feedback/context";
import * as AuthCtx from "../contexts/AuthContext";
import * as api from "../api";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import type { AuthState, Household } from "../types";

function authState(over: Partial<AuthState> = {}): AuthState {
  return {
    userId: 1,
    email: "me@example.com",
    householdsEnabled: true,
    refreshProfile: vi.fn().mockResolvedValue(null),
    ...over,
  } as unknown as AuthState;
}

function household(over: Partial<Household> = {}): Household {
  return {
    members: [{ id: 1, email: "me@example.com", profile: null, needs_consent: false }],
    invites: [],
    max_members: 6,
    max_live_invites: 3,
    ...over,
  };
}

const SHARED = household({
  members: [
    { id: 1, email: "me@example.com", profile: null, needs_consent: false },
    { id: 2, email: "partner@example.com", profile: null, needs_consent: false },
  ],
});

function setUp(state: AuthState = authState(), data: Household = household()) {
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue(state);
  vi.spyOn(api, "fetchDietaryProfile").mockResolvedValue(null);
  return vi.spyOn(api, "fetchHousehold").mockResolvedValue(data);
}

beforeEach(() => {
  vi.restoreAllMocks();
  stubLocationReload();
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }));
});

describe("HouseholdSettings", () => {
  it("shows nothing and asks for nothing while households are off", () => {
    const fetched = setUp(authState({ householdsEnabled: false }));
    const { container } = renderWithProviders(<HouseholdSettings />);
    expect(container).toBeEmptyDOMElement();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("lists the members and marks you", async () => {
    setUp(authState(), SHARED);
    renderWithProviders(<HouseholdSettings />);
    const list = await screen.findByRole("list", { name: "Members" });
    expect(list).toHaveTextContent("me@example.com (you)");
    expect(list).toHaveTextContent("partner@example.com");
    expect(list).not.toHaveTextContent("partner@example.com (you)");
    expect(list).not.toHaveTextContent("confirm their consent");
  });

  it("says who has to confirm the consent, and not beside you: your own Settings say it", async () => {
    setUp(authState(), household({ members: SHARED.members.map((m) => ({ ...m, needs_consent: true })) }));
    renderWithProviders(<HouseholdSettings />);
    const [me, partner] = within(await screen.findByRole("list", { name: "Members" })).getAllByRole("listitem");
    expect(partner).toHaveTextContent(/partner@example.com.*not used until they confirm their consent/);
    expect(me).not.toHaveTextContent("consent");
  });

  it("keeps emails and codes out of a feedback report", async () => {
    const isPrivate = (el: Element) => el.closest(`[${FEEDBACK_PRIVATE_ATTR}]`) !== null;
    setUp(
      authState(),
      household({ invites: [{ id: 5, email: "a@example.com", expires_at: "2026-11-10T10:00:00Z" }] }),
    );
    vi.spyOn(api, "createHouseholdInvite").mockResolvedValue({
      id: 7,
      email: "partner@example.com",
      expires_at: "2026-11-10T10:00:00Z",
      code: "the-secret-code",
    });
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    expect(isPrivate(await screen.findByRole("list", { name: "Members" }))).toBe(true);
    expect(isPrivate(screen.getByText(/a@example\.com/))).toBe(true);
    expect(isPrivate(screen.getByLabelText("Invite link"))).toBe(true);
    await user.type(screen.getByLabelText("Their email address"), "partner@example.com");
    await user.click(screen.getByRole("button", { name: "Create invite link" }));
    expect(isPrivate(await screen.findByDisplayValue(/the-secret-code/))).toBe(true);
    expect(isPrivate(screen.getByRole("button", { name: "Revoke" }))).toBe(true);
    expect(isPrivate(screen.getByRole("button", { name: "Create invite link" }))).toBe(false);
  });

  it("shows a new invite's link once, with a way to copy and to share it", async () => {
    setUp();
    const create = vi.spyOn(api, "createHouseholdInvite").mockResolvedValue({
      id: 7,
      email: "partner@example.com",
      expires_at: "2026-11-10T10:00:00Z",
      code: "the-secret-code",
    });
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    // After setup: it replaces navigator.clipboard with its own.
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "share"));
    const link = `${window.location.origin}/app/settings/household?join=the-secret-code`;

    await user.type(await screen.findByLabelText("Their email address"), " partner@example.com ");
    await user.click(screen.getByRole("button", { name: "Create invite link" }));

    expect(create).toHaveBeenCalledWith("partner@example.com", expect.anything());
    expect(await screen.findByDisplayValue(link)).toBeInTheDocument();
    expect(screen.getByText(/You won't see it again/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(write).toHaveBeenCalledWith(link);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Share" }));
    expect(share).toHaveBeenCalledWith({ text: "Join my household in Mealbot:", url: link });
  });

  it("says why an invite was refused", async () => {
    setUp();
    vi.spyOn(api, "createHouseholdInvite").mockRejectedValue(
      new Error("This person is already in your household."),
    );
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Their email address"), "a@example.com");
    await user.click(screen.getByRole("button", { name: "Create invite link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already in your household");
  });

  // The section is longer than a phone's screen: at its end, an answer to a
  // button at its start went unseen.
  it.each([
    ["createHouseholdInvite", "Create invite link", "Their email address", false],
    ["revokeHouseholdInvite", "Revoke", null, false],
    ["joinHousehold", "Join", "Invite link", false],
    ["leaveHousehold", "Leave", null, true],
  ] as const)("answers a refused %s under its own button", async (call, name, field, shares) => {
    const invites = [{ id: 5, email: "a@example.com", expires_at: "2026-11-10T10:00:00Z" }];
    setUp(authState(), household({ members: shares ? SHARED.members : household().members, invites }));
    vi.spyOn(api, call).mockRejectedValue(new Error("Refused."));
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    if (shares) await user.click(await screen.findByRole("button", { name: "Leave household" }));
    if (field) await user.type(await screen.findByLabelText(field), "a@example.com");
    await user.click(await screen.findByRole("button", { name }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Refused.");
    const above = [...alert.previousElementSibling!.querySelectorAll("button")].map((b) => b.textContent);
    expect(above.filter((b) => b !== "Cancel")).toEqual([name]);
    expect(scrolled.mock.contexts).toContain(alert);
  });

  it("keeps the answer when the invite it could not revoke was the last one, now used", async () => {
    const invites = [{ id: 5, email: "partner@example.com", expires_at: "2026-11-10T10:00:00Z" }];
    setUp(authState(), household({ invites })).mockResolvedValueOnce(household({ invites })).mockResolvedValue(SHARED);
    vi.spyOn(api, "revokeHouseholdInvite").mockRejectedValue(new Error("This invite no longer exists."));
    renderWithProviders(<HouseholdSettings />);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent("This invite no longer exists.");
  });

  it("revokes an open invite", async () => {
    setUp(
      authState(),
      household({ invites: [{ id: 5, email: "a@example.com", expires_at: "2026-11-10T10:00:00Z" }] }),
    );
    const revoke = vi.spyOn(api, "revokeHouseholdInvite").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(revoke).toHaveBeenCalledWith(5, expect.anything());
  });

  it("offers no invite once the household is full", async () => {
    setUp(
      authState(),
      household({
        members: Array.from({ length: 6 }, (_, n) => ({ id: n + 1, email: `m${n}@example.com`, profile: null, needs_consent: false })),
      }),
    );
    renderWithProviders(<HouseholdSettings />);
    expect(await screen.findByText("This household is full (6 members).")).toBeInTheDocument();
    expect(screen.queryByLabelText("Their email address")).toBeNull();
  });

  it.each([
    "  abc123  ",
    "https://trymealbot.com/app/settings/household?join=abc123&fbclid=x",
  ])("joins with a pasted invite (%s) and reloads, since every cache belongs to the old kitchen", async (pasted) => {
    const state = authState();
    setUp(state);
    const join = vi.spyOn(api, "joinHousehold").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Invite link"), pasted);
    await user.click(screen.getByRole("button", { name: "Join" }));
    expect(join).toHaveBeenCalledWith("abc123", expect.anything());
    await waitFor(() => expect(window.location.reload).toHaveBeenCalledTimes(1));
    // Before it: the next page starts from the hints this writes.
    expect(state.refreshProfile).toHaveBeenCalledTimes(1);
  });

  describe("opened from an invite's link", () => {
    beforeEach(() => window.history.replaceState(null, "", "/app/settings/household?join=abc123"));
    afterEach(() => window.history.replaceState(null, "", "/"));

    it("puts joining first, needs no typing, and takes the code out of the address", async () => {
      setUp();
      const join = vi.spyOn(api, "joinHousehold").mockResolvedValue(undefined);
      renderWithProviders(<HouseholdSettings />);
      const button = await screen.findByRole("button", { name: "Join" });
      const members = screen.getByRole("list", { name: "Members" });
      expect(button.compareDocumentPosition(members)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.queryByLabelText("Invite link")).toBeNull();
      expect(window.location.pathname + window.location.search).toBe("/app/settings/household");
      await userEvent.click(button);
      expect(join).toHaveBeenCalledWith("abc123", expect.anything());
    });

    it("offers no joining to someone who already shares one", async () => {
      setUp(authState(), SHARED);
      renderWithProviders(<HouseholdSettings />);
      await screen.findByRole("list", { name: "Members" });
      expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
    });
  });

  it("stays put and says why when a join is refused", async () => {
    setUp();
    vi.spyOn(api, "joinHousehold").mockRejectedValue(new Error("This invite no longer exists."));
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Invite link"), "abc");
    await user.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This invite no longer exists.");
    expect(window.location.reload).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Join" })).toBeEnabled();
  });

  it("offers leaving, not joining, to someone who shares, and leaves only after the confirm", async () => {
    setUp(authState(), SHARED);
    const leave = vi.spyOn(api, "leaveHousehold").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Leave household" }));
    expect(screen.queryByLabelText("Invite link")).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Leave household" })).toBeNull();
    expect(screen.getByText(/You keep your saved profile/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(leave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(window.location.reload).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["covered by another member", { isSubscribed: true, householdAccessEmail: "partner@example.com" }, "partner@example.com's access stops covering you."],
    ["the one whose access they all use", { isSubscribed: true, householdAccessEmail: null }, "You keep your access, but it stops covering the others."],
    ["in a household without any", { isSubscribed: false, householdAccessEmail: null }, null],
  ])("says what leaving does to the subscription: %s", async (_name, who, sentence) => {
    setUp(authState(who), SHARED);
    renderWithProviders(<HouseholdSettings />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Leave household" }));
    if (sentence) expect(screen.getByText(sentence)).toBeInTheDocument();
    else expect(screen.queryByText(/covering/)).toBeNull();
  });

  it("cancelling the leave changes nothing", async () => {
    setUp(authState(), SHARED);
    const leave = vi.spyOn(api, "leaveHousehold").mockResolvedValue(undefined);
    renderWithProviders(<HouseholdSettings />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Leave household" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(leave).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Leave household" })).toBeInTheDocument();
  });

  it("says so when the household cannot be loaded", async () => {
    vi.spyOn(AuthCtx, "useAuth").mockReturnValue(authState());
    vi.spyOn(api, "fetchHousehold").mockRejectedValue(new Error("Household failed: 500"));
    vi.spyOn(api, "fetchDietaryProfile").mockResolvedValue(null);
    renderWithProviders(<HouseholdSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your household.");
  });

  it("holds the saved-profile editor", async () => {
    setUp();
    renderWithProviders(<HouseholdSettings />);
    expect(await screen.findByText("Your saved diets and allergies")).toBeInTheDocument();
  });

  it("is all Czech in a Czech UI", async () => {
    setUp(
      authState(),
      household({
        members: SHARED.members,
        invites: [{ id: 5, email: "a@example.com", expires_at: "2026-11-10T10:00:00Z" }],
      }),
    );
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    renderWithProviders(<HouseholdSettings />);
    expect(await screen.findByRole("list", { name: "Členové" })).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});
