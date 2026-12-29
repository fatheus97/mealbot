import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as AuthCtx from "../contexts/AuthContext";
import { useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import type { AuthState, Rest } from "../types";
import { addDaysISO, todayISO } from "../utils/planDates";
import { RestButton, Rests } from "./Rests";

vi.mock("../api", () => ({ authFetch: vi.fn() }));
import { authFetch } from "../api";

const at = (days: number) => addDaysISO(todayISO(), days);
const RISOTTO: Rest = { meal_entry_id: 1, name: "Risotto", portions: 1, until: at(0) };
const STEW: Rest = { meal_entry_id: 2, name: "Stew", portions: 3, until: at(1) };

let rests: Rest[] = [];
let refuse = false;
const sent: unknown[] = [];

beforeEach(() => {
  useLocaleStore.setState({ locale: "en", explicit: true });
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue({ userId: 1 } as unknown as AuthState);
  rests = [RISOTTO, STEW];
  refuse = false;
  sent.length = 0;
  vi.mocked(authFetch).mockImplementation(async (url, opts) => {
    if (opts?.method === "PUT") {
      if (refuse) return new Response("{}", { status: 500 });
      const id = Number(url.split("/").pop());
      const body = JSON.parse(String(opts.body)) as { portions: number; frozen: boolean };
      sent.push([id, body]);
      const known = rests.find((r) => r.meal_entry_id === id) ?? { meal_entry_id: id, name: "Soup", until: at(2), portions: 0 };
      rests = rests.filter((r) => r.meal_entry_id !== id);
      if (body.portions) rests.push({ ...known, portions: body.portions, until: body.frozen ? null : known.until });
    }
    return new Response(JSON.stringify(rests));
  });
});
afterEach(() => vi.restoreAllMocks());

function show(ui = <Rests />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { user: userEvent.setup(), ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) };
}

describe("Rests", () => {
  it("says what is left and until when, and takes one portion a tap", async () => {
    const { user } = show();
    expect(await screen.findByText("1 portion · eat or freeze it today")).toBeInTheDocument();
    expect(screen.getByText("3 portions · eat it by tomorrow")).toBeInTheDocument();

    const one = screen.getByRole("button", { name: "1 portion eaten" });
    expect(one).toHaveAccessibleDescription("Stew");
    await user.click(one);
    expect(await screen.findByText("2 portions · eat it by tomorrow")).toBeInTheDocument();
    expect(one).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Eaten" }));
    await waitFor(() => expect(screen.queryByText("Risotto")).not.toBeInTheDocument());
    // The pressed button went with its line.
    expect(screen.getByRole("heading", { name: "Left from cooking" })).toHaveFocus();
    expect(sent).toEqual([[2, { portions: 2, frozen: false }], [1, { portions: 0, frozen: false }]]);
  });

  it("puts one in the freezer, where it stays when a portion is eaten", async () => {
    const { user } = show();
    await user.click(await screen.findByLabelText("Stew: more options"));
    await user.click(screen.getAllByRole("button", { name: "Put in the freezer" })[1]);
    expect(await screen.findByText("3 portions · in the freezer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1 portion eaten" }));
    expect(await screen.findByText("2 portions · in the freezer")).toBeInTheDocument();
  });

  it("offers no freezer for what was kept too long", async () => {
    rests = [{ ...RISOTTO, until: at(-1) }];
    show();
    expect(await screen.findByText("1 portion · kept too long, better throw it away")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Put in the freezer", hidden: true })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Thrown away", hidden: true })).toBeInTheDocument();
  });

  it("keeps the freezer off Today, and the fridge off the computer's fridge panel", async () => {
    rests = [RISOTTO, { ...STEW, until: null }];
    show(<><div data-testid="today"><Rests kept="fridge" /></div><div data-testid="panel"><Rests kept="freezer" /></div></>);
    expect(await within(screen.getByTestId("today")).findByText("Risotto")).toBeInTheDocument();
    expect(within(screen.getByTestId("today")).queryByText("Stew")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("panel")).getByText("Stew")).toBeInTheDocument();
    expect(within(screen.getByTestId("panel")).queryByText("Risotto")).not.toBeInTheDocument();
    // Side by side on a computer, so each says what it is.
    expect(screen.getByRole("region", { name: "Left from cooking" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Cooked and in the freezer" })).toBeInTheDocument();
  });

  it("shows nothing when nothing is left", async () => {
    rests = [];
    const { container } = show();
    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("says so when it could not be saved", async () => {
    refuse = true;
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: "Eaten" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save that.");
    expect(screen.getByText("Risotto")).toBeInTheDocument();
  });

  it("speaks Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { container } = show();
    expect(await screen.findByText("1 porce · snězte dnes, nebo zamrazte")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Snědena 1 porce" })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe("RestButton", () => {
  it("asks how much is left and where it goes, then says so on the button", async () => {
    const { user } = show(<RestButton mealEntryId={9} />);
    await user.click(await screen.findByRole("button", { name: "Something's left" }));
    const dialog = screen.getByRole("dialog", { name: "How much is left?" });
    expect(dialog).toHaveTextContent(/eat within 2 days/);
    await user.click(within(dialog).getByRole("button", { name: "One portion more" }));
    await user.click(within(dialog).getByRole("switch", { name: "It goes in the freezer" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "2 portions left" })).toBeInTheDocument();
    expect(sent).toEqual([[9, { portions: 2, frozen: true, cooked_today: false }]]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks whether a meal of a day that is over was cooked only today", async () => {
    const { user } = show(<RestButton mealEntryId={9} dayOver />);
    await user.click(await screen.findByRole("button", { name: "Something's left" }));
    await user.click(screen.getByRole("switch", { name: "Cooked only today" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toEqual([[9, { portions: 1, frozen: false, cooked_today: true }]]));
  });

  it("offers no freezer for what was kept too long", async () => {
    rests = [{ ...RISOTTO, until: at(-1) }];
    const { user } = show(<RestButton mealEntryId={1} />);
    await user.click(await screen.findByRole("button", { name: "1 portion left" }));
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("waits for the list, so it never asks about a known rest as a new one", async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response("{}", { status: 500 }));
    show(<RestButton mealEntryId={2} />);
    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Something's left" })).toBeDisabled();
  });

  it("starts from what was said before", async () => {
    const { user } = show(<RestButton mealEntryId={2} />);
    await user.click(await screen.findByRole("button", { name: "3 portions left" }));
    expect(screen.getByRole("spinbutton", { name: "Portions" })).toHaveValue(3);
  });
});
